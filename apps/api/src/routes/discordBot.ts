import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  discordBotImportSchema,
  discordLinkSchema,
  normalizeTextChannelName,
  Permission,
  type DiscordGuildChannel,
  type DiscordAuthorizeResponse,
  type DiscordGuildChannelsResponse,
  type DiscordImportsResponse,
  type DiscordLinkResponse,
} from '@sisoda/shared';
import { audit } from '../audit.ts';
import { ipKey, perUserLimit, requireUser } from '../auth.ts';
import { prisma, redis } from '../db.ts';
import { authorizeUrl, botEnabled, exchangeBotCode, guildLookup, leaveIfUnused } from '../discordBot.ts';
import { discordAvatarUrl, drainDiscordImports, toDiscordImport } from '../discordImport.ts';
import { ApiError, parse, violatedUniqueIndex } from '../errors.ts';
import type { DiscordGuildLink } from '../generated/prisma/client.ts';
import { can, permissionsIn, requireMember, requirePermission } from '../permissions.ts';
import { createCategory, createChannel } from './servers.ts';

const serverParams = z.object({ serverId: z.uuid({ error: 'Geçersiz kimlik.' }) });
const callbackQuery = z.object({ state: z.string().regex(/^[0-9a-f]{64}$/), code: z.string().min(1).max(200).optional() }).loose();

const STATE_TTL_SECONDS = 10 * 60;
const stateKey = (state: string) => `sisoda-discord-bot-state:${state}`;
interface StoredState {
  userId: string;
  serverId: string;
}

const clipName = (name: string) => name.trim().slice(0, 100) || 'Discord';
const notConfigured = () => new ApiError(404, 'NOT_FOUND', 'Discord botu bu sunucuda kurulu değil.');
const notLinked = () => new ApiError(404, 'NOT_FOUND', 'Bu sunucuya bağlı bir Discord sunucusu yok.');

async function requireManager(serverId: string, userId: string) {
  const member = await requireMember(serverId, userId);
  requirePermission(member.permissions, Permission.MANAGE_SERVER, 'Sunucuyu yönetme iznin yok.');
  return member;
}

const toLinkInfo = (link: DiscordGuildLink) => ({
  guildId: link.guildId,
  guildName: link.guildName,
  iconUrl: link.guildIcon ? discordAvatarUrl(`https://cdn.discordapp.com/icons/${link.guildId}/${link.guildIcon}.png`) : null,
  linkedAt: link.createdAt.toISOString(),
});

async function linkState(serverId: string): Promise<DiscordLinkResponse> {
  const link = await prisma.discordGuildLink.findUnique({ where: { serverId } });
  return { enabled: botEnabled(), link: link && toLinkInfo(link) };
}

const sameName = (a: string, b: string) => a.trim().toLocaleLowerCase('tr-TR') === b.trim().toLocaleLowerCase('tr-TR');

// "New channel" goes into the Sisoda category named like the Discord one (made last if missing), in
// Discord's order. A text channel of that name already there is used instead, so one run never makes
// two channels of the same name, whether it existed before or an earlier entry of this run made it.
async function newChannelResolver(serverId: string, actorId: string, canView: (channelId: string) => boolean) {
  const [categories, channels] = await Promise.all([
    prisma.category.findMany({ where: { serverId }, orderBy: { position: 'asc' }, select: { id: true, name: true } }),
    prisma.channel.findMany({ where: { serverId, type: { in: ['TEXT', 'ANNOUNCEMENT'] } }, select: { id: true, name: true, categoryId: true } }),
  ]);
  return async (source: DiscordGuildChannel) => {
    const categoryName = source.category?.trim().slice(0, 100) || null;
    let category = categoryName ? categories.find((c) => sameName(c.name, categoryName)) : undefined;
    if (categoryName && !category) {
      category = await createCategory(serverId, actorId, categoryName);
      categories.push(category);
    }
    const categoryId = category?.id ?? null;
    const name = normalizeTextChannelName(source.name);
    const existing = channels.find((c) => c.categoryId === categoryId && c.name === name && canView(c.id));
    if (existing) return existing.id;
    const channel = await createChannel(serverId, actorId, { name: source.name, type: source.type, categoryId });
    channels.push(channel);
    return channel.id;
  };
}

export async function discordBotRoutes(app: FastifyInstance) {
  app.get('/api/servers/:serverId/discord-link', async (request): Promise<DiscordLinkResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    await requireManager(serverId, user.id);
    return linkState(serverId);
  });

  app.post(
    '/api/servers/:serverId/discord-link/authorize',
    { config: perUserLimit(20, '1 hour') },
    async (request): Promise<DiscordAuthorizeResponse> => {
      const user = await requireUser(request);
      const { serverId } = parse(serverParams, request.params);
      await requireManager(serverId, user.id);
      if (!botEnabled()) throw notConfigured();
      const state = randomBytes(32).toString('hex');
      await redis.set(stateKey(state), JSON.stringify({ userId: user.id, serverId } satisfies StoredState), 'EX', STATE_TTL_SECONDS);
      return { url: authorizeUrl(state) };
    },
  );

  // Discord sends the browser here. The code is handed to the settings page, which posts it back as
  // the signed-in manager: a state alone must not link someone else's Discord server to a Sisoda one.
  app.get(
    '/api/discord-bot/callback',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: ipKey } } },
    async (request, reply) => {
      const query = callbackQuery.safeParse(request.query);
      const raw = query.success ? await redis.get(stateKey(query.data.state)) : null;
      if (!query.success || !raw) return reply.redirect('/app?discordLink=expired');
      const { serverId } = JSON.parse(raw) as StoredState;
      const target = `/app/servers/${serverId}/settings/discord-import`;
      if (!query.data.code) {
        await redis.del(stateKey(query.data.state));
        return reply.redirect(`${target}?discordLink=cancelled`);
      }
      return reply.redirect(`${target}?${new URLSearchParams({ code: query.data.code, state: query.data.state })}`);
    },
  );

  app.post('/api/servers/:serverId/discord-link', { config: perUserLimit(20, '1 hour') }, async (request): Promise<DiscordLinkResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    await requireManager(serverId, user.id);
    if (!botEnabled()) throw notConfigured();
    const input = parse(discordLinkSchema, request.body);
    const raw = await redis.getdel(stateKey(input.state));
    const stored = raw ? (JSON.parse(raw) as StoredState) : null;
    if (!stored || stored.userId !== user.id || stored.serverId !== serverId) {
      throw new ApiError(400, 'VALIDATION', 'Discord bağlantısının süresi doldu. Yeniden bağla.');
    }
    const guild = await exchangeBotCode(input.code);
    const previous = await prisma.discordGuildLink.findUnique({ where: { serverId }, select: { guildId: true } });
    const data = { guildId: guild.id, guildName: clipName(guild.name), guildIcon: guild.icon ?? null, linkedById: user.id };
    await prisma.discordGuildLink.upsert({ where: { serverId }, create: { serverId, ...data }, update: { ...data, createdAt: new Date() } });
    if (previous && previous.guildId !== guild.id) await leaveIfUnused(previous.guildId).catch((err: unknown) => request.log.warn({ err }, 'discord bot leave failed'));
    await audit(serverId, user.id, 'DISCORD_LINK', null, { name: data.guildName, guildId: guild.id });
    return linkState(serverId);
  });

  app.delete('/api/servers/:serverId/discord-link', { config: perUserLimit(20, '1 hour') }, async (request, reply) => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    await requireManager(serverId, user.id);
    const link = await prisma.discordGuildLink.findUnique({ where: { serverId } });
    if (!link) throw notLinked();
    await prisma.$transaction([
      prisma.discordGuildLink.delete({ where: { serverId } }),
      // A running one notices on its next page.
      prisma.discordImport.updateMany({
        where: { serverId, status: 'PENDING', discordChannelId: { not: null } },
        data: { status: 'FAILED', error: 'UNLINKED', finishedAt: new Date() },
      }),
    ]);
    await audit(serverId, user.id, 'DISCORD_UNLINK', null, { name: link.guildName, guildId: link.guildId });
    await leaveIfUnused(link.guildId).catch((err: unknown) => request.log.warn({ err }, 'discord bot leave failed'));
    return reply.status(204).send();
  });

  app.get(
    '/api/servers/:serverId/discord-link/channels',
    { config: perUserLimit(30, '1 minute') },
    async (request): Promise<DiscordGuildChannelsResponse> => {
      const user = await requireUser(request);
      const { serverId } = parse(serverParams, request.params);
      await requireManager(serverId, user.id);
      if (!botEnabled()) throw notConfigured();
      const link = await prisma.discordGuildLink.findUnique({ where: { serverId } });
      if (!link) throw notLinked();
      return { channels: (await guildLookup(link.guildId)).readable };
    },
  );

  app.post(
    '/api/servers/:serverId/discord-link/imports',
    { config: perUserLimit(10, '1 hour') },
    async (request, reply): Promise<DiscordImportsResponse> => {
      const user = await requireUser(request);
      const { serverId } = parse(serverParams, request.params);
      const { authz, permissions } = await requireManager(serverId, user.id);
      if (!botEnabled()) throw notConfigured();
      const input = parse(discordBotImportSchema, request.body);
      const link = await prisma.discordGuildLink.findUnique({ where: { serverId } });
      if (!link) throw notLinked();
      // The channel list comes from Discord again: only channels the bot can read in the linked server.
      const readable = new Map((await guildLookup(link.guildId)).readable.map((c) => [c.id, c]));
      const picked = input.channels.map((entry) => {
        const source = readable.get(entry.discordChannelId);
        if (!source) throw new ApiError(400, 'VALIDATION', 'Gönderilen bilgiler geçersiz.', { channels: 'Bu Discord kanalı okunamıyor.' });
        return { source, target: entry.target };
      });
      if (picked.some((p) => p.target === 'new')) requirePermission(permissions, Permission.MANAGE_CHANNELS, 'Kanal oluşturma iznin yok.');
      const targets = picked.flatMap((p) => (p.target === 'new' ? [] : [p.target]));
      const existing = new Map(
        (await prisma.channel.findMany({ where: { id: { in: targets }, serverId, type: { in: ['TEXT', 'ANNOUNCEMENT'] } }, select: { id: true } })).map((c) => [
          c.id,
          c,
        ]),
      );
      for (const id of targets) {
        if (!existing.has(id) || !can(permissionsIn(authz, user.id, id), Permission.VIEW_CHANNEL)) throw new ApiError(404, 'NOT_FOUND', 'Kanal bulunamadı.');
      }
      const resolveNew = await newChannelResolver(serverId, user.id, (id) => can(permissionsIn(authz, user.id, id), Permission.VIEW_CHANNEL));
      const created = [];
      for (const { source, target } of picked) {
        const channelId = target === 'new' ? await resolveNew(source) : target;
        const row = await prisma.discordImport
          .create({
            data: {
              serverId,
              channelId,
              requestedById: user.id,
              fileName: `#${source.name}`,
              fileSize: 0,
              sourceChannel: source.name,
              discordChannelId: source.id,
            },
          })
          .catch((error: unknown) => {
            // This Discord channel is already being imported there; the others still go ahead.
            if (violatedUniqueIndex(error)) return null;
            throw error;
          });
        if (!row) continue;
        await audit(serverId, user.id, 'DISCORD_IMPORT', channelId, { fileName: row.fileName, guildId: link.guildId });
        created.push(row);
      }
      if (created.length === 0) throw new ApiError(409, 'CONFLICT', 'Seçilen kanallara zaten içe aktarım yapılıyor.');
      drainDiscordImports(app.log);
      reply.status(202);
      return { imports: created.map(toDiscordImport) };
    },
  );
}
