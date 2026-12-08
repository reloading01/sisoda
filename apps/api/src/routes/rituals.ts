import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  BIRTHDAY_MINUTE,
  isTextChannelType,
  minutesInZone,
  NEWCOMER_DAYS,
  PENDING_QUESTIONS_MAX,
  Permission,
  suggestQuestionSchema,
  updateRitualsSchema,
  type DailyQuestionResponse,
  type DailyQuestionsResponse,
  type DailyQuestionSuggestion,
  type GreetResponse,
  type Newcomer,
  type NewcomersResponse,
  type QuestionLanguage,
  type ServerRituals,
  type ServerRitualsResponse,
} from '@sisoda/shared';
import { audit } from '../audit.ts';
import { perUserLimit, publicUserSelect, requireUser, toPublicUser } from '../auth.ts';
import { channelRooms, loadChannelAccess } from '../channels.ts';
import { DAILY_QUESTIONS } from '../dailyQuestions.ts';
import { prisma } from '../db.ts';
import { isLeader } from '../env.ts';
import { ApiError, parse } from '../errors.ts';
import type { Prisma, Server } from '../generated/prisma/client.ts';
import { requestLanguage } from '../i18n.ts';
import { can, participationBlock, permissionsIn, requireMember, requirePermission, type ServerAuthz } from '../permissions.ts';
import { io } from '../realtime.ts';
import { emitDmUpserted, openDirectDm } from '../social.ts';
import { fanOutNotifications } from './inbox.ts';
import { createMessage, messageInclude, toMessages } from './messages.ts';

const id = z.uuid({ error: 'Geçersiz kimlik.' });
const serverParams = z.object({ serverId: id });
const questionParams = z.object({ serverId: id, questionId: id });
const memberParams = z.object({ serverId: id, userId: id });

const NO_MANAGE = 'Sunucuyu yönetme iznin yok.';

const toRituals = (server: Server): ServerRituals => ({
  questionChannelId: server.questionChannelId,
  questionMinute: server.questionMinute,
  questionLanguage: server.questionLanguage as QuestionLanguage,
  birthdayChannelId: server.birthdayChannelId,
  timeZone: server.ritualTimeZone,
});

// YYYY-MM-DD of the instant in the zone, plus its parts.
function localDate(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  const value = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const [year, month, day] = [value('year'), value('month'), value('day')];
  return { key: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`, year, month, day };
}

const isLeapYear = (year: number) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

async function requireManager(serverId: string, userId: string) {
  const { authz, permissions } = await requireMember(serverId, userId);
  requirePermission(permissions, Permission.MANAGE_SERVER, NO_MANAGE);
  return authz;
}

async function assertRitualChannel(serverId: string, channelId: string | null | undefined, field: string) {
  if (!channelId) return;
  const channel = await prisma.channel.findFirst({ where: { id: channelId, serverId }, select: { type: true } });
  if (!channel || !isTextChannelType(channel.type)) {
    throw new ApiError(400, 'VALIDATION', 'Gönderilen bilgiler geçersiz.', { [field]: 'Metin kanalı bulunamadı.' });
  }
}

// System posts reach the channel's viewers directly: they bypass SEND_MESSAGES like join messages.
async function postSystemMessage(serverId: string, channelId: string, data: Omit<Prisma.MessageUncheckedCreateInput, 'channelId'>) {
  const channel = await prisma.channel.findFirst({ where: { id: channelId, serverId, archivedAt: null }, select: { nsfw: true } });
  if (!channel) return null;
  const row = await prisma.message.create({ data: { ...data, channelId }, include: messageInclude });
  const [message] = await toMessages([row], null);
  if (!message) return null;
  io.to(await channelRooms({ id: channelId, serverId, recipientIds: [], nsfw: channel.nsfw })).emit('message:created', { serverId, message });
  return message;
}

// Approved suggestions first, oldest first; then the built-in list in turn.
async function postQuestion(server: Server) {
  const channelId = server.questionChannelId;
  if (!channelId) return;
  // postSystemMessage skips an archived channel, which would use up a suggestion unposted.
  if ((await prisma.channel.count({ where: { id: channelId, serverId: server.id, archivedAt: null } })) === 0) return;
  const picked = await prisma.$transaction(async (tx) => {
    const suggestion = await tx.dailyQuestion.findFirst({
      where: { serverId: server.id, status: 'APPROVED', askedAt: null },
      orderBy: { createdAt: 'asc' },
    });
    if (suggestion) {
      await tx.dailyQuestion.update({ where: { id: suggestion.id }, data: { askedAt: new Date() } });
      const stillMember = suggestion.authorId
        ? (await tx.serverMember.count({ where: { serverId: server.id, userId: suggestion.authorId } })) > 0
        : false;
      return { text: suggestion.text, authorId: stillMember ? suggestion.authorId : null };
    }
    const list = DAILY_QUESTIONS[server.questionLanguage as QuestionLanguage] ?? DAILY_QUESTIONS.tr;
    const { questionBuiltinIndex } = await tx.server.update({
      where: { id: server.id },
      data: { questionBuiltinIndex: { increment: 1 } },
      select: { questionBuiltinIndex: true },
    });
    return { text: list[(questionBuiltinIndex - 1) % list.length] ?? list[0]!, authorId: null };
  });
  await postSystemMessage(server.id, channelId, { authorId: picked.authorId, content: picked.text, systemType: 'DAILY_QUESTION' });
}

// One message for everyone whose birthday it is today in the server's zone; it mentions them.
async function postBirthdays(server: Server, today: ReturnType<typeof localDate>, log: FastifyBaseLogger) {
  const channelId = server.birthdayChannelId;
  if (!channelId) return;
  const days = [{ birthdayDay: today.day, birthdayMonth: today.month }];
  if (today.month === 2 && today.day === 28 && !isLeapYear(today.year)) days.push({ birthdayDay: 29, birthdayMonth: 2 });
  const members = await prisma.serverMember.findMany({
    where: { serverId: server.id, user: { birthdayVisible: true, isBot: false, deactivatedAt: null, OR: days } },
    select: { userId: true },
    orderBy: { joinedAt: 'asc' },
  });
  if (members.length === 0) return;
  const message = await postSystemMessage(server.id, channelId, {
    authorId: null,
    content: '',
    systemType: 'BIRTHDAY',
    mentions: { createMany: { data: members.map((m) => ({ userId: m.userId })) } },
  });
  if (!message) return;
  // Loaded as the owner, who sees every channel; the fan-out keeps only members who can read it.
  const channel = await loadChannelAccess(channelId, server.ownerId);
  await fanOutNotifications(channel, message, { edited: false }, log);
}

// Each post claims its day on the row first, so a restart or a second instance never posts twice.
async function runRituals(log: FastifyBaseLogger, serverId?: string) {
  const servers = await prisma.server.findMany({
    where: { ...(serverId && { id: serverId }), OR: [{ questionChannelId: { not: null } }, { birthdayChannelId: { not: null } }] },
  });
  const now = new Date();
  for (const server of servers) {
    const today = localDate(now, server.ritualTimeZone);
    const minute = minutesInZone(now, server.ritualTimeZone);
    try {
      if (server.questionChannelId && server.questionLastDate !== today.key && minute >= server.questionMinute) {
        const { count } = await prisma.server.updateMany({
          where: { id: server.id, questionLastDate: server.questionLastDate },
          data: { questionLastDate: today.key },
        });
        if (count > 0) await postQuestion(server);
      }
      if (server.birthdayChannelId && server.birthdayLastDate !== today.key && minute >= BIRTHDAY_MINUTE) {
        const { count } = await prisma.server.updateMany({
          where: { id: server.id, birthdayLastDate: server.birthdayLastDate },
          data: { birthdayLastDate: today.key },
        });
        if (count > 0) await postBirthdays(server, today, log);
      }
    } catch (err) {
      log.error({ err, serverId: server.id }, 'server rituals failed');
    }
  }
}

const toSuggestion = (
  row: Prisma.DailyQuestionGetPayload<{ include: { author: { select: typeof publicUserSelect } } }>,
): DailyQuestionSuggestion => ({
  id: row.id,
  text: row.text,
  author: row.author && toPublicUser(row.author),
  status: row.status as DailyQuestionSuggestion['status'],
  createdAt: row.createdAt.toISOString(),
});

const isGreeter = (authz: ServerAuthz, userId: string) =>
  !!authz.members.get(userId)?.roleIds.some((roleId) => authz.roles.get(roleId)?.greeter);

async function requireGreeter(serverId: string, userId: string) {
  const { authz } = await requireMember(serverId, userId);
  if (!isGreeter(authz, userId)) throw new ApiError(403, 'FORBIDDEN', 'Yeni gelenleri yalnızca karşılama ekibi görebilir.');
  return authz;
}

// Members who joined lately and haven't written anything in the server; system lines don't count.
const newcomerWhere = (authz: ServerAuthz, viewerId: string, userId?: string): Prisma.ServerMemberWhereInput => ({
  serverId: authz.serverId,
  joinedAt: { gt: new Date(Date.now() - NEWCOMER_DAYS * 24 * 60 * 60_000) },
  userId: { notIn: [viewerId, authz.ownerId], ...(userId && { equals: userId }) },
  user: { isBot: false, deactivatedAt: null, messages: { none: { systemType: null, channel: { serverId: authz.serverId } } } },
});

const newcomerSelect = {
  joinedAt: true,
  greetedAt: true,
  user: { select: publicUserSelect },
  greetedBy: { select: publicUserSelect },
} satisfies Prisma.ServerMemberSelect;

async function toNewcomers(rows: Prisma.ServerMemberGetPayload<{ select: typeof newcomerSelect }>[], viewerId: string): Promise<Newcomer[]> {
  const ids = rows.map((r) => r.user.id);
  const friendships = ids.length
    ? await prisma.friendship.findMany({
        where: { status: 'ACCEPTED', OR: [{ userAId: viewerId, userBId: { in: ids } }, { userBId: viewerId, userAId: { in: ids } }] },
        select: { userAId: true, userBId: true },
      })
    : [];
  const friends = new Set(friendships.map((f) => (f.userAId === viewerId ? f.userBId : f.userAId)));
  return rows.map((row) => ({
    user: toPublicUser(row.user),
    joinedAt: row.joinedAt.toISOString(),
    friend: friends.has(row.user.id),
    greetedBy: row.greetedBy && toPublicUser(row.greetedBy),
    greetedAt: row.greetedAt?.toISOString() ?? null,
  }));
}

// The system channel, when the greeter may write there.
async function greetChannelId(authz: ServerAuthz, userId: string) {
  const server = await prisma.server.findUniqueOrThrow({
    where: { id: authz.serverId },
    select: { systemChannelId: true, systemChannel: { select: { archivedAt: true } } },
  });
  const channelId = server.systemChannelId;
  if (!channelId || server.systemChannel?.archivedAt || participationBlock(authz, userId)) return null;
  const perms = permissionsIn(authz, userId, channelId);
  return can(perms, Permission.VIEW_CHANNEL) && can(perms, Permission.SEND_MESSAGES) ? channelId : null;
}

const greetings: Record<'tr' | 'en', (mention: string) => string> = {
  tr: (mention) => `Selam ${mention}, aramıza hoş geldin! 👋`,
  en: (mention) => `Hi ${mention}, welcome to the server! 👋`,
};

export async function ritualRoutes(app: FastifyInstance) {
  const run = () => runRituals(app.log).catch((err: unknown) => app.log.error({ err }, 'server rituals failed'));
  if (isLeader) {
    app.addHook('onReady', async () => void run());
    const timer = setInterval(run, 60_000);
    app.addHook('onClose', async () => clearInterval(timer));
  }

  app.get('/api/servers/:serverId/rituals', async (request): Promise<ServerRitualsResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    await requireManager(serverId, user.id);
    return { rituals: toRituals(await prisma.server.findUniqueOrThrow({ where: { id: serverId } })) };
  });

  app.patch('/api/servers/:serverId/rituals', { config: perUserLimit(30, '1 minute') }, async (request): Promise<ServerRitualsResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    await requireManager(serverId, user.id);
    const input = parse(updateRitualsSchema, request.body);
    await assertRitualChannel(serverId, input.questionChannelId, 'questionChannelId');
    await assertRitualChannel(serverId, input.birthdayChannelId, 'birthdayChannelId');
    const before = await prisma.server.findUniqueOrThrow({ where: { id: serverId } });
    const next = { ...toRituals(before), ...input };
    const questionChanged =
      (input.questionChannelId !== undefined && input.questionChannelId !== before.questionChannelId) ||
      (input.questionMinute !== undefined && input.questionMinute !== before.questionMinute) ||
      (input.timeZone !== undefined && input.timeZone !== before.ritualTimeZone);
    const now = new Date();
    // A time already past today waits for tomorrow; an earlier post today still counts.
    const skipToday = questionChanged && next.questionChannelId && minutesInZone(now, next.timeZone) > next.questionMinute;
    const server = await prisma.server.update({
      where: { id: serverId },
      data: {
        questionChannelId: input.questionChannelId,
        questionMinute: input.questionMinute,
        questionLanguage: input.questionLanguage,
        birthdayChannelId: input.birthdayChannelId,
        ritualTimeZone: input.timeZone,
        ...(skipToday && { questionLastDate: localDate(now, next.timeZone).key }),
        // Servers start at different points of the built-in list.
        ...(input.questionChannelId && !before.questionChannelId && { questionBuiltinIndex: Math.floor(Math.random() * 1000) }),
      },
    });
    const after = toRituals(server);
    const changed = (Object.keys(after) as (keyof ServerRituals)[]).filter((key) => after[key] !== toRituals(before)[key]);
    if (changed.length > 0) {
      await audit(serverId, user.id, 'SERVER_UPDATE', serverId, {
        before: Object.fromEntries(changed.map((key) => [key, toRituals(before)[key]])),
        after: Object.fromEntries(changed.map((key) => [key, after[key]])),
      });
    }
    await runRituals(request.log, serverId);
    return { rituals: after };
  });

  app.get('/api/servers/:serverId/questions', async (request): Promise<DailyQuestionsResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    await requireManager(serverId, user.id);
    const rows = await prisma.dailyQuestion.findMany({
      where: { serverId, askedAt: null },
      include: { author: { select: publicUserSelect } },
      orderBy: { createdAt: 'asc' },
    });
    return { questions: rows.map(toSuggestion) };
  });

  // Any member who may take part can suggest; managers' own suggestions are approved right away.
  app.post('/api/servers/:serverId/questions', { config: perUserLimit(10, '1 hour') }, async (request, reply): Promise<DailyQuestionResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    const { authz, permissions } = await requireMember(serverId, user.id);
    const block = participationBlock(authz, user.id);
    if (block) throw block;
    const { text } = parse(suggestQuestionSchema, request.body);
    const manager = can(permissions, Permission.MANAGE_SERVER);
    if (!manager && (await prisma.dailyQuestion.count({ where: { serverId, status: 'PENDING' } })) >= PENDING_QUESTIONS_MAX) {
      throw new ApiError(409, 'CONFLICT', 'Onay bekleyen çok fazla soru var; yöneticiler bakınca tekrar dene.');
    }
    const row = await prisma.dailyQuestion.create({
      data: { serverId, authorId: user.id, text, status: manager ? 'APPROVED' : 'PENDING' },
      include: { author: { select: publicUserSelect } },
    });
    reply.status(201);
    return { question: toSuggestion(row) };
  });

  app.post('/api/servers/:serverId/questions/:questionId/approve', async (request): Promise<DailyQuestionResponse> => {
    const user = await requireUser(request);
    const { serverId, questionId } = parse(questionParams, request.params);
    await requireManager(serverId, user.id);
    const { count } = await prisma.dailyQuestion.updateMany({ where: { id: questionId, serverId, askedAt: null }, data: { status: 'APPROVED' } });
    if (count === 0) throw new ApiError(404, 'NOT_FOUND', 'Soru bulunamadı.');
    const row = await prisma.dailyQuestion.findUniqueOrThrow({ where: { id: questionId }, include: { author: { select: publicUserSelect } } });
    return { question: toSuggestion(row) };
  });

  app.delete('/api/servers/:serverId/questions/:questionId', async (request, reply) => {
    const user = await requireUser(request);
    const { serverId, questionId } = parse(questionParams, request.params);
    await requireManager(serverId, user.id);
    const { count } = await prisma.dailyQuestion.deleteMany({ where: { id: questionId, serverId } });
    if (count === 0) throw new ApiError(404, 'NOT_FOUND', 'Soru bulunamadı.');
    return reply.status(204).send();
  });

  app.get('/api/servers/:serverId/newcomers', async (request): Promise<NewcomersResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    const authz = await requireGreeter(serverId, user.id);
    const rows = await prisma.serverMember.findMany({
      where: newcomerWhere(authz, user.id),
      select: newcomerSelect,
      orderBy: { joinedAt: 'desc' },
      take: 100,
    });
    return { newcomers: await toNewcomers(rows, user.id), greetChannelId: await greetChannelId(authz, user.id) };
  });

  app.post('/api/servers/:serverId/newcomers/:userId/greet', { config: perUserLimit(30, '10 minutes') }, async (request): Promise<GreetResponse> => {
    const user = await requireUser(request);
    const { serverId, userId } = parse(memberParams, request.params);
    const authz = await requireGreeter(serverId, user.id);
    if ((await prisma.serverMember.count({ where: newcomerWhere(authz, user.id, userId) })) === 0) throw new ApiError(404, 'NOT_FOUND', 'Bu kişi artık yeni gelenler arasında değil.');
    let result: Omit<GreetResponse, 'newcomer'>;
    const dm = (await prisma.friendship.count({
      where: { status: 'ACCEPTED', OR: [{ userAId: user.id, userBId: userId }, { userAId: userId, userBId: user.id }] },
    }))
      ? await openDirectDm(user.id, userId)
      : null;
    if (dm) {
      if (dm.created) await emitDmUpserted(dm.channelId);
      result = { dmChannelId: dm.channelId, channelId: dm.channelId, messageId: null };
    } else {
      const channelId = await greetChannelId(authz, user.id);
      if (!channelId) throw new ApiError(400, 'VALIDATION', 'Bu sunucuda selam verebileceğin bir karşılama kanalı yok.');
      const channel = await loadChannelAccess(channelId, user.id);
      const message = await createMessage(channel, user.id, { content: greetings[requestLanguage(request)](`<@${userId}>`), attachmentIds: [] }, request.log);
      result = { dmChannelId: null, channelId, messageId: message.id };
    }
    await prisma.serverMember.update({
      where: { serverId_userId: { serverId, userId } },
      data: { greetedAt: new Date(), greetedById: user.id },
    });
    const row = await prisma.serverMember.findUniqueOrThrow({ where: { serverId_userId: { serverId, userId } }, select: newcomerSelect });
    const [newcomer] = await toNewcomers([row], user.id);
    return { newcomer: newcomer!, ...result };
  });
}
