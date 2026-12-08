import { randomBytes, randomUUID } from 'node:crypto';
import argon2 from 'argon2';
import type { FastifyBaseLogger, FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  addBotSchema,
  ALL_PERMISSIONS,
  AVATAR_MAX_BYTES,
  BOTS_PER_USER,
  bulkCommandsSchema,
  COMMAND_LIMITS,
  commandSchema,
  createBotSchema,
  Intent,
  INTERACTION_ACK_MS,
  Permission,
  privilegedIntents,
  TERMS_VERSION,
  updateBotSchema,
  type BotClientSecretResponse,
  type BotCommand,
  type BotCommandOption,
  type BotCommandResponse,
  type BotCommandsResponse,
  type CommandInput,
  type CommandType,
  type Localizations,
  type BotInfo,
  type BotResponse,
  type BotSecretResponse,
  type BotServersResponse,
  type BotsResponse,
  type InteractionPing,
} from '@sisoda/shared';
import { audit } from '../audit.ts';
import { activeBot, hashToken, perUserLimit, requireBot, requireUser, toPublicUser } from '../auth.ts';
import { prisma } from '../db.ts';
import { ApiError, parse, violatedUniqueIndex } from '../errors.ts';
import { deleteFiles, putFile } from '../files.ts';
import { Prisma, type BotCommand as BotCommandRow, type User } from '../generated/prisma/client.ts';
import { can, getAuthz, permissionsIn, requireMember, requirePermission } from '../permissions.ts';
import { io, refreshBotIntents, userAudience, userRoom } from '../realtime.ts';
import { cropOf, readUpload, toSquareWebp } from '../uploads.ts';
import { deleteAccount } from './account.ts';
import { interactionsPublicKey, newInteractionsKey, postSigned } from './interactions.ts';
import { announceJoin, MAX_JOINED_SERVERS } from './invites.ts';
import { assertGrantable, createRole, emitRolesChanged, parseBits } from './roles.ts';
import { toServerSummary } from './servers.ts';

const id = z.uuid({ error: 'Geçersiz kimlik.' });
const botParams = z.object({ botId: id });
const serverParams = z.object({ serverId: id });
const commandParams = z.object({ commandId: id });
const serverCommandParams = z.object({ serverId: id, commandId: id });

const botNotFound = () => new ApiError(404, 'NOT_FOUND', 'Bot bulunamadı.');
const usernameTaken = () => new ApiError(409, 'USERNAME_TAKEN', 'Bu kullanıcı adı alınmış.');

export const privilegedIntentNames = (bits: number) => privilegedIntents.filter((name) => (bits & Intent[name]) !== 0);

// owner: whether the viewer owns the bot and may see where its interactions go and its OAuth2 settings.
const toBotInfo = (bot: User, owner: boolean): BotInfo => ({
  user: toPublicUser({ ...bot, tagServer: null }),
  about: bot.about,
  public: bot.botPublic,
  createdAt: bot.createdAt.toISOString(),
  interactions:
    owner && bot.botInteractionsKey ? { url: bot.botInteractionsUrl, publicKey: interactionsPublicKey(bot.botInteractionsKey) } : null,
  privilegedIntents: privilegedIntentNames(bot.botPrivilegedIntents),
  termsUrl: bot.botTermsUrl,
  privacyUrl: bot.botPrivacyUrl,
  oauth: owner ? { redirectUris: bot.botRedirectUris, hasClientSecret: bot.botClientSecretHash !== null } : null,
});

export const toBotCommand = (row: BotCommandRow): BotCommand => ({
  id: row.id,
  botId: row.botId,
  type: row.type as CommandType,
  serverId: row.serverId,
  name: row.name,
  nameLocalizations: row.nameLocalizations as Localizations | null,
  description: row.description,
  descriptionLocalizations: row.descriptionLocalizations as Localizations | null,
  options: row.options as unknown as BotCommandOption[],
  defaultMemberPermissions: row.defaultMemberPermissions?.toString() ?? null,
});

const listCommands = async (botId: string, serverId: string | null) =>
  (await prisma.botCommand.findMany({ where: { botId, serverId }, orderBy: [{ type: 'asc' }, { name: 'asc' }] })).map(toBotCommand);

type ParsedCommand = z.output<typeof commandSchema>;

const commandBits = (value: string | null) => (value === null ? null : parseBits(value, ALL_PERMISSIONS, 'defaultMemberPermissions'));

const commandData = (c: ParsedCommand) => ({
  description: c.description,
  options: c.options,
  nameLocalizations: c.nameLocalizations ?? Prisma.DbNull,
  descriptionLocalizations: c.descriptionLocalizations ?? Prisma.DbNull,
  defaultMemberPermissions: commandBits(c.defaultMemberPermissions),
});

const commandsFull = (type: CommandType) =>
  new ApiError(409, 'CONFLICT', `Bu kapsamda en fazla ${COMMAND_LIMITS[type]} komut olabilir.`);

// The command's current form as input, so a PATCH can be checked as a whole command.
const toCommandInput = (command: BotCommand): CommandInput => ({
  type: command.type,
  name: command.name,
  nameLocalizations: command.nameLocalizations ?? undefined,
  description: command.description,
  descriptionLocalizations: command.descriptionLocalizations ?? undefined,
  options: command.options,
  defaultMemberPermissions: command.defaultMemberPermissions,
});

// Replaces the whole list of the scope; commands keep their id while their type and name stay.
async function replaceCommands(botId: string, serverId: string | null, commands: ParsedCommand[]) {
  await prisma.$transaction(async (tx) => {
    const existing = await tx.botCommand.findMany({ where: { botId, serverId }, select: { id: true, type: true, name: true } });
    const keep = new Map(existing.map((row) => [`${row.type}:${row.name}`, row.id]));
    const wanted = new Set(commands.map((c) => `${c.type}:${c.name}`));
    await tx.botCommand.deleteMany({ where: { id: { in: existing.filter((row) => !wanted.has(`${row.type}:${row.name}`)).map((row) => row.id) } } });
    for (const c of commands) {
      const id = keep.get(`${c.type}:${c.name}`);
      if (id) await tx.botCommand.update({ where: { id }, data: commandData(c) });
      else await tx.botCommand.create({ data: { botId, serverId, type: c.type, name: c.name, ...commandData(c) } });
    }
  });
}

// `<botUserId>.<secret>`: the id lets auth find the row without an index on the secret.
const newToken = (botId: string) => `${botId}.${randomBytes(32).toString('base64url')}`;

async function loadOwnBot(botId: string, ownerId: string) {
  const bot = await prisma.user.findFirst({ where: { id: botId, isBot: true, botOwnerId: ownerId } });
  if (!bot) throw botNotFound();
  return bot;
}

// Someone else's private bot, and a suspended bot or one whose owner is, read the same as no bot at all.
async function loadVisibleBot(botId: string, viewerId: string) {
  const bot = await prisma.user.findFirst({
    where: { id: botId, ...activeBot, OR: [{ botPublic: true }, { botOwnerId: viewerId }] },
  });
  if (!bot) throw botNotFound();
  return bot;
}

const emitUserUpdated = async (user: User) => io.to(await userAudience(user.id)).emit('user:updated', { user: toPublicUser({ ...user, tagServer: null }) });

export async function botRoutes(app: FastifyInstance) {
  app.get('/api/bots', async (request): Promise<BotsResponse> => {
    const user = await requireUser(request);
    const where = { botOwnerId: user.id, isBot: true };
    // Bots made before interaction URLs existed get their signing key here; null-guarded so two requests can't both set one.
    for (const { id } of await prisma.user.findMany({ where: { ...where, botInteractionsKey: null }, select: { id: true } })) {
      await prisma.user.updateMany({ where: { id, botInteractionsKey: null }, data: { botInteractionsKey: newInteractionsKey() } });
    }
    const bots = await prisma.user.findMany({ where, orderBy: { createdAt: 'asc' } });
    return { bots: bots.map((bot) => toBotInfo(bot, true)) };
  });

  app.post('/api/bots', { config: perUserLimit(10, '1 hour') }, async (request, reply): Promise<BotSecretResponse> => {
    const user = await requireUser(request);
    const { username } = parse(createBotSchema, request.body);
    if ((await prisma.user.count({ where: { botOwnerId: user.id } })) >= BOTS_PER_USER) {
      throw new ApiError(409, 'CONFLICT', `En fazla ${BOTS_PER_USER} bot oluşturabilirsin.`);
    }
    // Never signs in with a password: the hash is of a secret nobody keeps, and login refuses bots anyway.
    const passwordHash = await argon2.hash(randomBytes(32).toString('hex'));
    let created;
    try {
      created = await prisma.$transaction(async (tx) => {
        const bot = await tx.user.create({
          data: {
            username,
            email: `bot-${randomUUID()}@bots.invalid`,
            passwordHash,
            isBot: true,
            botOwnerId: user.id,
            emailVerifiedAt: new Date(),
            termsVersion: TERMS_VERSION,
            termsAcceptedAt: new Date(),
            botInteractionsKey: newInteractionsKey(),
          },
        });
        const token = newToken(bot.id);
        return { bot: await tx.user.update({ where: { id: bot.id }, data: { botTokenHash: hashToken(token) } }), token };
      });
    } catch (error) {
      if (violatedUniqueIndex(error) === 'users_username_key') throw usernameTaken();
      throw error;
    }
    reply.status(201);
    return { bot: toBotInfo(created.bot, true), token: created.token };
  });

  app.get('/api/bots/:botId', async (request): Promise<BotResponse> => {
    const user = await requireUser(request);
    const { botId } = parse(botParams, request.params);
    const bot = await loadVisibleBot(botId, user.id);
    return { bot: toBotInfo(bot, bot.botOwnerId === user.id) };
  });

  // Each save with an interactions URL makes an outgoing signed request.
  app.patch('/api/bots/:botId', { config: perUserLimit(20, '10 minutes') }, async (request): Promise<BotResponse> => {
    const user = await requireUser(request);
    const { botId } = parse(botParams, request.params);
    const current = await loadOwnBot(botId, user.id);
    const input = parse(updateBotSchema, request.body);
    let key = current.botInteractionsKey;
    if (input.interactionsUrl) {
      key ??= newInteractionsKey();
      const pong = await postSigned(input.interactionsUrl, key, { type: 'ping' } satisfies InteractionPing, INTERACTION_ACK_MS);
      if ((pong as { type?: unknown } | null)?.type !== 'pong') {
        throw new ApiError(400, 'VALIDATION', 'Gönderilen bilgiler geçersiz.', {
          interactionsUrl: 'Adres imzalı denemeye { "type": "pong" } ile yanıt vermedi.',
        });
      }
    }
    let bot: User;
    try {
      bot = await prisma.user.update({
        where: { id: botId },
        data: {
          username: input.username,
          botPublic: input.public,
          about: input.about,
          botInteractionsUrl: input.interactionsUrl,
          botInteractionsKey: key,
          botTermsUrl: input.termsUrl,
          botPrivacyUrl: input.privacyUrl,
          botRedirectUris: input.redirectUris,
          ...(input.privilegedIntents && { botPrivilegedIntents: input.privilegedIntents.reduce((all, name) => all | Intent[name], 0) }),
          ...(input.username !== undefined && { managedRoles: { updateMany: { where: {}, data: { name: input.username } } } }),
        },
      });
    } catch (error) {
      if (violatedUniqueIndex(error) === 'users_username_key') throw usernameTaken();
      throw error;
    }
    if (bot.botPrivilegedIntents !== current.botPrivilegedIntents) await refreshBotIntents(botId, bot.botPrivilegedIntents);
    if (input.username !== undefined) {
      await emitUserUpdated(bot);
      for (const { serverId } of await prisma.role.findMany({ where: { botId }, select: { serverId: true } })) {
        await emitRolesChanged(serverId, false, request.log);
      }
    }
    return { bot: toBotInfo(bot, true) };
  });

  app.put('/api/bots/:botId/avatar', { config: perUserLimit(20, '1 hour') }, async (request): Promise<BotResponse> => {
    const user = await requireUser(request);
    const { botId } = parse(botParams, request.params);
    const current = await loadOwnBot(botId, user.id);
    const upload = await readUpload(request, 'avatar', AVATAR_MAX_BYTES);
    const key = `avatars/${randomUUID()}.webp`;
    await putFile(key, await toSquareWebp(upload.buffer, cropOf(upload.fields)), 'image/webp');
    let bot: User;
    try {
      bot = await prisma.user.update({ where: { id: botId }, data: { avatarKey: key } });
    } catch (error) {
      await deleteFiles([key], request.log);
      throw error;
    }
    if (current.avatarKey) await deleteFiles([current.avatarKey], request.log);
    await emitUserUpdated(bot);
    return { bot: toBotInfo(bot, true) };
  });

  app.delete('/api/bots/:botId/avatar', async (request): Promise<BotResponse> => {
    const user = await requireUser(request);
    const { botId } = parse(botParams, request.params);
    const current = await loadOwnBot(botId, user.id);
    if (!current.avatarKey) return { bot: toBotInfo(current, true) };
    const bot = await prisma.user.update({ where: { id: botId }, data: { avatarKey: null } });
    await deleteFiles([current.avatarKey], request.log);
    await emitUserUpdated(bot);
    return { bot: toBotInfo(bot, true) };
  });

  app.post('/api/bots/:botId/token', { config: perUserLimit(10, '1 hour') }, async (request): Promise<BotSecretResponse> => {
    const user = await requireUser(request);
    const { botId } = parse(botParams, request.params);
    await loadOwnBot(botId, user.id);
    const token = newToken(botId);
    const bot = await prisma.user.update({ where: { id: botId }, data: { botTokenHash: hashToken(token) } });
    // Open sockets were authenticated with the old token.
    io.in(userRoom(botId)).disconnectSockets(true);
    return { bot: toBotInfo(bot, true), token };
  });

  // The OAuth2 client secret, shown once; renewing makes the old one stop working.
  app.post('/api/bots/:botId/client-secret', { config: perUserLimit(10, '1 hour') }, async (request): Promise<BotClientSecretResponse> => {
    const user = await requireUser(request);
    const { botId } = parse(botParams, request.params);
    await loadOwnBot(botId, user.id);
    const clientSecret = randomBytes(32).toString('base64url');
    await prisma.user.update({ where: { id: botId }, data: { botClientSecretHash: hashToken(clientSecret) } });
    return { clientSecret };
  });

  app.delete('/api/bots/:botId', async (request, reply) => {
    const user = await requireUser(request);
    const { botId } = parse(botParams, request.params);
    const bot = await loadOwnBot(botId, user.id);
    await deleteAccount(bot, request.log);
    return reply.status(204).send();
  });

  app.get('/api/bots/:botId/servers', async (request): Promise<BotServersResponse> => {
    const user = await requireUser(request);
    const { botId } = parse(botParams, request.params);
    await loadVisibleBot(botId, user.id);
    const memberships = await prisma.serverMember.findMany({
      where: { userId: user.id },
      select: { server: true },
      orderBy: { joinedAt: 'asc' },
    });
    const servers: BotServersResponse['servers'] = [];
    for (const { server } of memberships) {
      const authz = await getAuthz(server.id);
      if (!authz || !can(permissionsIn(authz, user.id), Permission.MANAGE_SERVER)) continue;
      servers.push({ server: toServerSummary(server), added: authz.members.has(botId) });
    }
    return { servers };
  });

  app.get('/api/bots/:botId/commands', async (request): Promise<BotCommandsResponse> => {
    const user = await requireUser(request);
    const { botId } = parse(botParams, request.params);
    await loadOwnBot(botId, user.id);
    const rows = await prisma.botCommand.findMany({ where: { botId }, orderBy: [{ serverId: { sort: 'asc', nulls: 'first' } }, { type: 'asc' }, { name: 'asc' }] });
    return { commands: rows.map(toBotCommand) };
  });

  // Server commands: the bot must be in the server.
  async function commandScope(request: FastifyRequest, bot: User): Promise<string | null> {
    const params = request.params as { serverId?: string };
    if (params.serverId === undefined) return null;
    const { serverId } = parse(serverParams, { serverId: params.serverId });
    const member = await prisma.serverMember.findUnique({ where: { serverId_userId: { serverId, userId: bot.id } }, select: { userId: true } });
    if (!member) throw new ApiError(404, 'NOT_FOUND', 'Sunucu bulunamadı.');
    return serverId;
  }

  async function loadOwnCommand(request: FastifyRequest, botId: string, serverId: string | null) {
    const { commandId } = parse(serverId ? serverCommandParams : commandParams, request.params);
    const row = await prisma.botCommand.findFirst({ where: { id: commandId, botId, serverId } });
    if (!row) throw new ApiError(404, 'NOT_FOUND', 'Komut bulunamadı.');
    return row;
  }

  const commandTaken = () => new ApiError(409, 'CONFLICT', 'Bu adda bir komut zaten var.');

  for (const base of ['/api/bots/@me/commands', '/api/bots/@me/servers/:serverId/commands']) {
    app.get(base, async (request): Promise<BotCommandsResponse> => {
      const bot = await requireBot(request);
      return { commands: await listCommands(bot.id, await commandScope(request, bot)) };
    });

    app.put(base, { config: perUserLimit(10, '1 minute') }, async (request): Promise<BotCommandsResponse> => {
      const bot = await requireBot(request);
      const serverId = await commandScope(request, bot);
      await replaceCommands(bot.id, serverId, parse(bulkCommandsSchema, request.body));
      return { commands: await listCommands(bot.id, serverId) };
    });

    // Creates a command, or replaces the one with the same type and name.
    app.post(base, { config: perUserLimit(30, '1 minute') }, async (request, reply): Promise<BotCommandResponse> => {
      const bot = await requireBot(request);
      const serverId = await commandScope(request, bot);
      const input = parse(commandSchema, request.body);
      const row = await prisma.$transaction(async (tx) => {
        const existing = await tx.botCommand.findFirst({ where: { botId: bot.id, serverId, type: input.type, name: input.name } });
        if (existing) return tx.botCommand.update({ where: { id: existing.id }, data: commandData(input) });
        if ((await tx.botCommand.count({ where: { botId: bot.id, serverId, type: input.type } })) >= COMMAND_LIMITS[input.type]) {
          throw commandsFull(input.type);
        }
        reply.status(201);
        return tx.botCommand.create({ data: { botId: bot.id, serverId, type: input.type, name: input.name, ...commandData(input) } });
      });
      return { command: toBotCommand(row) };
    });

    app.get(`${base}/:commandId`, async (request): Promise<BotCommandResponse> => {
      const bot = await requireBot(request);
      return { command: toBotCommand(await loadOwnCommand(request, bot.id, await commandScope(request, bot))) };
    });

    // Fields left out keep their value; the type can't change.
    app.patch(`${base}/:commandId`, { config: perUserLimit(30, '1 minute') }, async (request): Promise<BotCommandResponse> => {
      const bot = await requireBot(request);
      const serverId = await commandScope(request, bot);
      const current = toBotCommand(await loadOwnCommand(request, bot.id, serverId));
      const changes = parse(z.record(z.string(), z.unknown()), request.body ?? {});
      const input = parse(commandSchema, { ...toCommandInput(current), ...changes, type: current.type });
      try {
        const row = await prisma.botCommand.update({ where: { id: current.id }, data: { name: input.name, ...commandData(input) } });
        return { command: toBotCommand(row) };
      } catch (error) {
        if (violatedUniqueIndex(error) === 'bot_commands_bot_id_server_id_type_name_key') throw commandTaken();
        throw error;
      }
    });

    app.delete(`${base}/:commandId`, async (request, reply) => {
      const bot = await requireBot(request);
      const row = await loadOwnCommand(request, bot.id, await commandScope(request, bot));
      await prisma.botCommand.delete({ where: { id: row.id } });
      return reply.status(204).send();
    });
  }

  // Managers add a bot directly, without an invite; their own bots or anyone's public ones.
  app.post('/api/servers/:serverId/bots', { config: perUserLimit(20, '10 minutes') }, async (request, reply) => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    const input = parse(addBotSchema, request.body);
    await addBotToServer(user, serverId, input.botId, input.permissions, request.log);
    return reply.status(204).send();
  });
}

// Also the bot scope of OAuth2. permissions: decimal bits for the bot's own role.
export async function addBotToServer(user: User, serverId: string, botId: string, permissionBits: string | undefined, log: FastifyBaseLogger) {
  const { permissions } = await requireMember(serverId, user.id);
  requirePermission(permissions, Permission.MANAGE_SERVER, 'Sunucuyu yönetme iznin yok.');
  const bot = await loadVisibleBot(botId, user.id);
  const requested = permissionBits === undefined ? 0n : parseBits(permissionBits, ALL_PERMISSIONS, 'permissions');
  assertGrantable(permissions, requested);

  await prisma.$transaction(async (tx) => {
    const ban = await tx.ban.findUnique({ where: { serverId_userId: { serverId, userId: botId } } });
    if (ban) throw new ApiError(403, 'FORBIDDEN', 'Bu bot sunucudan yasaklı.');
    const { count } = await tx.serverMember.createMany({ data: { serverId, userId: botId }, skipDuplicates: true });
    if (count === 0) throw new ApiError(409, 'CONFLICT', 'Bu bot zaten sunucuda.');
    if ((await tx.serverMember.count({ where: { userId: botId } })) > MAX_JOINED_SERVERS) {
      throw new ApiError(409, 'CONFLICT', `Bir bot en fazla ${MAX_JOINED_SERVERS} sunucuda olabilir.`);
    }
    if (requested === 0n) return;
    const role = await createRole(tx, { serverId, name: bot.username, permissions: requested, botId });
    await tx.memberRole.create({ data: { serverId, userId: botId, roleId: role.id } });
  });
  await announceJoin(await prisma.server.findUniqueOrThrow({ where: { id: serverId } }), botId);
  if (requested !== 0n) await emitRolesChanged(serverId, false, log);
  await audit(serverId, user.id, 'BOT_ADD', botId, { username: bot.username, permissions: requested.toString() });
}
