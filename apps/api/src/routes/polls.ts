import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createPollSchema, Permission, votePollSchema, type MessageResponse, type PollView } from '@sisoda/shared';
import { perUserLimit, requireUser } from '../auth.ts';
import { assertCanContact, assertCanWrite, channelRooms, loadChannelAccess } from '../channels.ts';
import { prisma } from '../db.ts';
import { ApiError, parse } from '../errors.ts';
import { io, userRoom } from '../realtime.ts';
import { createMessage, messageInclude, toPollView } from './messages.ts';

const id = z.uuid({ error: 'Geçersiz kimlik.' });
const pollInclude = messageInclude.poll.include;

const invalid = (field: string, message: string) =>
  new ApiError(400, 'VALIDATION', 'Gönderilen bilgiler geçersiz.', { [field]: message });

export async function pollRoutes(app: FastifyInstance) {
  app.post(
    '/api/channels/:channelId/polls',
    { config: perUserLimit(5, '1 minute') },
    async (request, reply): Promise<MessageResponse> => {
      const user = await requireUser(request);
      const { channelId } = parse(z.object({ channelId: id }), request.params);
      const channel = await loadChannelAccess(channelId, user.id);
      const input = parse(createPollSchema, request.body);
      const slots = input.slots?.map((slot) => new Date(slot)).sort((a, b) => a.getTime() - b.getTime());
      if (slots) {
        if (new Set(slots.map((s) => s.getTime())).size !== slots.length) throw invalid('slots', 'Zamanlar birbirinden farklı olmalı.');
        if (slots[0]!.getTime() <= Date.now()) throw invalid('slots', 'Zamanlar ileride olmalı.');
      } else if (new Set(input.options.map((o) => o.toLocaleLowerCase('tr'))).size !== input.options.length) {
        throw invalid('options', 'Seçenekler birbirinden farklı olmalı.');
      }
      const message = await createMessage(
        channel,
        user.id,
        {
          content: input.question,
          attachmentIds: [],
          poll: {
            question: input.question,
            options: slots ? slots.map((startsAt) => ({ text: '', startsAt })) : input.options.map((text) => ({ text, startsAt: null })),
            // Everyone ticks every time that suits them.
            multiple: slots ? true : input.multiple,
            expiresAt: input.durationHours === null ? null : new Date(Date.now() + input.durationHours * 3_600_000),
          },
        },
        request.log,
      );
      reply.status(201);
      return { message };
    },
  );

  // Replaces the voter's choices; an empty list takes the vote back.
  app.post('/api/polls/:pollId/votes', { config: perUserLimit(30, '1 minute') }, async (request): Promise<{ poll: PollView }> => {
    const user = await requireUser(request);
    const { pollId } = parse(z.object({ pollId: id }), request.params);
    const { optionIds } = parse(votePollSchema, request.body);
    const target = await prisma.poll.findUnique({ where: { id: pollId }, select: { message: { select: { channelId: true } } } });
    if (!target) throw new ApiError(404, 'NOT_FOUND', 'Anket bulunamadı.');
    const channel = await loadChannelAccess(target.message.channelId, user.id).catch((err: unknown) => {
      throw err instanceof ApiError ? new ApiError(404, 'NOT_FOUND', 'Anket bulunamadı.') : err;
    });
    assertCanWrite(channel, Permission.VIEW_CHANNEL, 'Bu ankete oy veremezsin.');
    await assertCanContact(channel, user.id, 'Bu ankete oy veremezsin.');
    const unique = [...new Set(optionIds)];

    const poll = await prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<{ multiple: boolean; expires_at: Date | null }[]>`
        SELECT multiple, expires_at FROM polls WHERE id = ${pollId}::uuid FOR UPDATE`;
      if (!locked) throw new ApiError(404, 'NOT_FOUND', 'Anket bulunamadı.');
      if (locked.expires_at && locked.expires_at <= new Date()) throw new ApiError(409, 'CONFLICT', 'Anket kapandı.');
      if (!locked.multiple && unique.length > 1) throw invalid('optionIds', 'Bu ankette yalnızca bir seçenek seçilebilir.');
      const valid = await tx.pollOption.count({ where: { pollId, id: { in: unique } } });
      if (valid !== unique.length) throw invalid('optionIds', 'Seçenek bulunamadı.');
      await tx.pollVote.deleteMany({ where: { pollId, userId: user.id } });
      await tx.pollVote.createMany({ data: unique.map((optionId) => ({ pollId, optionId, userId: user.id })) });
      return tx.poll.findUniqueOrThrow({ where: { id: pollId }, include: pollInclude });
    });

    // Others get counts only; the voter's own tabs also get their choices.
    const payload = { serverId: channel.serverId, channelId: channel.id, messageId: poll.messageId };
    io.to(await channelRooms(channel))
      .except(userRoom(user.id))
      .emit('poll:updated', { ...payload, poll: toPollView(poll, null) });
    const mine = toPollView(poll, user.id);
    io.to(userRoom(user.id)).emit('poll:updated', { ...payload, poll: mine });
    return { poll: mine };
  });
}
