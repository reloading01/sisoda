import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import type { FastifyBaseLogger, FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  AUTOCOMPLETE_WAIT_MS,
  autocompleteSchema,
  commandLeaves,
  commandPath,
  createInteractionSchema,
  INTERACTION_ACK_MS,
  INTERACTION_SIGNATURE_HEADER,
  INTERACTION_TIMESTAMP_HEADER,
  INTERACTION_TTL_SECONDS,
  interactionCallbackSchema,
  interactionEditSchema,
  interactionFollowupSchema,
  Permission,
  type AutocompleteResponse,
  type BotCommandOption,
  type CommandChoice,
  type CommandValueOption,
  type EmbedInput,
  type Interaction,
  type InteractionModal,
  type InteractionOption,
  type InteractionResolved,
  type InteractionResponse,
  type AllowedMentions,
  type ChannelType,
  type CommandType,
  type ModalInputField,
  type Message,
  type MessageComponentRow,
  type MessageResponse,
  type ServerCommandsResponse,
  serverCommandsQuerySchema,
} from '@sisoda/shared';
import { activeBot, hashToken, ipKey, loadPublicUser, noteAuthFailure, perUserLimit, publicUserSelect, requireUser, sameHash, toPublicUser } from '../auth.ts';
import { assertCanWrite, loadChannelAccess, type ChannelAccess } from '../channels.ts';
import { overLimit, prisma, redis, secondsLeft } from '../db.ts';
import { prepareEphemeralEmbeds } from '../embeds.ts';
import { ApiError, parse, rateLimited } from '../errors.ts';
import { can, permissionsIn, requireMember, requirePermission, type ServerAuthz } from '../permissions.ts';
import { io, userRoom } from '../realtime.ts';
import { toBotCommand } from './bots.ts';
import type { User } from '../generated/prisma/client.ts';
import { safeFetch } from '../previews.ts';
import { requestLanguage } from '../i18n.ts';
import { cleanContent, createMessage, deleteMessage, editMessage, loadMessage, toAttachment, toMessages } from './messages.ts';

const id = z.uuid({ error: 'Geçersiz kimlik.' });
const serverParams = z.object({ serverId: id });
const channelParams = z.object({ channelId: id });
const tokenParams = z.object({ interactionId: id, token: z.string().min(1).max(128) });
const followupParams = tokenParams.extend({ messageId: id });

const FOLLOWUPS_PER_INTERACTION = 10;
// Interaction URLs carry their secret like webhook URLs; limited per IP the same way.
const callbackLimit = { rateLimit: { max: 120, timeWindow: '1 minute', keyGenerator: ipKey } };

const invalid = (field: string, message: string) => new ApiError(400, 'VALIDATION', 'Gönderilen bilgiler geçersiz.', { [field]: message });
const unknownInteraction = () => new ApiError(404, 'NOT_FOUND', 'Etkileşim bulunamadı ya da süresi doldu.');
const dummyHash = hashToken('');

// What Redis keeps for INTERACTION_TTL_SECONDS. The token itself is only ever in the bot's payload.
interface StoredInteraction {
  tokenHash: string;
  type: Interaction['type'];
  botId: string;
  userId: string;
  serverId: string;
  channelId: string;
  commandName: string | null;
  // The message the clicked component is on (also for a modal opened from it): update may change it.
  messageId: string | null;
  // That message is an ephemeral one, kept in Redis rather than the database.
  messageEphemeral: boolean;
}

// A modal the bot opened, until the member submits it once.
interface StoredModal {
  modal: InteractionModal;
  botId: string;
  userId: string;
  channelId: string;
  commandName: string | null;
  messageId: string | null;
  messageEphemeral: boolean;
}

// An ephemeral answer, kept while its interaction lives so its components can still be used and edited.
interface StoredEphemeral {
  message: Message;
  botId: string;
  userId: string;
}
const ephemeralKey = (messageId: string) => `ephemeral-message:${messageId}`;

async function loadEphemeral(messageId: string) {
  const raw = await redis.get(ephemeralKey(messageId));
  return raw ? (JSON.parse(raw) as StoredEphemeral) : null;
}

const saveEphemeral = (stored: StoredEphemeral) =>
  redis.set(ephemeralKey(stored.message.id), JSON.stringify(stored), 'EX', INTERACTION_TTL_SECONDS);

const recordKey = (interactionId: string) => `interaction:${interactionId}`;
// How the bot acknowledged: the callback type ("defer:ephemeral" for an ephemeral defer), or "failed"
// once the deadline passed. Set with NX, so exactly one of the bot and the deadline wins.
const ackKey = (interactionId: string) => `interaction:${interactionId}:ack`;
// Id of the answer that PATCH .../original edits; "ephemeral:<id>" when only the member saw it.
const originalKey = (interactionId: string) => `interaction:${interactionId}:original`;
const followupsKey = (interactionId: string) => `interaction:${interactionId}:followups`;
const modalKey = (interactionId: string) => `interaction:${interactionId}:modal`;

// An autocomplete request waits in its worker for the bot's answer, which may reach another worker;
// the key exists while it waits, so exactly one answer is taken and a late one is refused.
const autocompleteWaiters = new Map<string, (choices: CommandChoice[]) => void>();
const waitingKey = (interactionId: string) => `interaction:${interactionId}:waiting`;
io.on('autocomplete:answer', (interactionId, choices) => autocompleteWaiters.get(interactionId)?.(choices));

async function loadInteraction(request: FastifyRequest) {
  const { interactionId, token } = parse(tokenParams, request.params);
  const raw = await redis.get(recordKey(interactionId));
  const record = raw ? (JSON.parse(raw) as StoredInteraction) : null;
  const valid = sameHash(record?.tokenHash ?? dummyHash, hashToken(token));
  if (!record || !valid) {
    await noteAuthFailure(request);
    throw unknownInteraction();
  }
  // The bot may have been suspended or removed from the server since the member used it.
  const bot = await prisma.user.findFirst({
    where: { id: record.botId, ...activeBot, memberships: { some: { serverId: record.serverId } } },
    select: { id: true },
  });
  if (!bot) throw unknownInteraction();
  return { id: interactionId, ...record };
}
type LoadedInteraction = Awaited<ReturnType<typeof loadInteraction>>;

async function requireAcknowledged(interaction: LoadedInteraction) {
  const ack = await redis.get(ackKey(interaction.id));
  if (!ack || ack === 'failed') throw new ApiError(409, 'CONFLICT', 'Önce etkileşimi yanıtlamalısın.');
  return ack;
}

async function resolveMember(serverId: string, authz: ServerAuthz, userId: string) {
  if (!authz.members.has(userId)) return null;
  const member = await prisma.serverMember.findUnique({
    where: { serverId_userId: { serverId, userId } },
    select: { nickname: true, user: { select: publicUserSelect } },
  });
  return member && { ...toPublicUser(member.user), nickname: member.nickname };
}

async function resolveChannel(serverId: string, authz: ServerAuthz, invokerId: string, channelId: string) {
  if (!z.uuid().safeParse(channelId).success) return null;
  const channel = await prisma.channel.findFirst({ where: { id: channelId, serverId }, select: { id: true, name: true, type: true } });
  return channel && can(permissionsIn(authz, invokerId, channel.id), Permission.VIEW_CHANNEL) ? channel : null;
}

function resolveRole(authz: ServerAuthz, roleId: string) {
  const role = authz.roles.get(roleId);
  return role ? { id: role.id, name: role.name, color: role.color } : null;
}

// User, channel, role, mentionable and attachment options arrive as ids and go to the bot with the object they name.
async function resolveOptions(
  definitions: CommandValueOption[],
  values: Record<string, string | number | boolean>,
  authz: ServerAuthz,
  serverId: string,
  channelId: string,
  invokerId: string,
): Promise<InteractionOption[]> {
  for (const name of Object.keys(values)) {
    if (!definitions.some((d) => d.name === name)) throw invalid(`options.${name}`, 'Komutta böyle bir seçenek yok.');
  }
  const resolved: InteractionOption[] = [];
  for (const definition of definitions) {
    const field = `options.${definition.name}`;
    let value = values[definition.name];
    if (typeof value === 'string') value = cleanContent(value);
    if (value === undefined || value === '') {
      if (definition.required) throw invalid(field, 'Bu seçenek zorunlu.');
      continue;
    }
    const option: InteractionOption = { name: definition.name, type: definition.type, value };
    const wrongType = () => invalid(field, 'Değer seçeneğin türüne uymuyor.');
    switch (definition.type) {
      case 'string':
        if (typeof value !== 'string') throw wrongType();
        if (definition.minLength !== undefined && value.length < definition.minLength) throw invalid(field, `En az ${definition.minLength} karakter olmalı.`);
        if (definition.maxLength !== undefined && value.length > definition.maxLength) throw invalid(field, `En fazla ${definition.maxLength} karakter olabilir.`);
        break;
      case 'integer':
      case 'number':
        if (typeof value !== 'number' || (definition.type === 'integer' ? !Number.isSafeInteger(value) : !Number.isFinite(value))) throw wrongType();
        if (definition.minValue !== undefined && value < definition.minValue) throw invalid(field, `En az ${definition.minValue} olmalı.`);
        if (definition.maxValue !== undefined && value > definition.maxValue) throw invalid(field, `En fazla ${definition.maxValue} olabilir.`);
        break;
      case 'boolean':
        if (typeof value !== 'boolean') throw wrongType();
        break;
      case 'user': {
        const user = typeof value === 'string' ? await resolveMember(serverId, authz, value) : null;
        if (!user) throw invalid(field, 'Üye bulunamadı.');
        option.user = user;
        break;
      }
      case 'channel': {
        const channel = typeof value === 'string' ? await resolveChannel(serverId, authz, invokerId, value) : null;
        if (!channel) throw invalid(field, 'Kanal bulunamadı.');
        option.channel = channel;
        break;
      }
      case 'role': {
        const role = typeof value === 'string' ? resolveRole(authz, value) : null;
        if (!role) throw invalid(field, 'Rol bulunamadı.');
        option.role = role;
        break;
      }
      case 'mentionable': {
        const role = typeof value === 'string' ? resolveRole(authz, value) : null;
        const user = typeof value === 'string' && !role ? await resolveMember(serverId, authz, value) : null;
        if (!role && !user) throw invalid(field, 'Üye ya da rol bulunamadı.');
        if (role) option.role = role;
        if (user) option.user = user;
        break;
      }
      case 'attachment': {
        // A file the member uploaded to this channel and hasn't sent in a message.
        const row =
          typeof value === 'string' && z.uuid().safeParse(value).success
            ? await prisma.attachment.findFirst({ where: { id: value, channelId, uploaderId: invokerId, messageId: null } })
            : null;
        if (!row) throw invalid(field, 'Dosya bulunamadı.');
        option.attachment = toAttachment(row);
        break;
      }
    }
    if (definition.choices && !definition.choices.some((c) => c.value === value)) throw invalid(field, 'Bu değer seçeneklerden biri değil.');
    resolved.push(option);
  }
  return resolved;
}

function findComponent(rows: MessageComponentRow[], customId: string) {
  return rows.flatMap((r) => r.components).find((c) => c.customId === customId);
}

interface Answer {
  content?: string | undefined;
  embeds?: EmbedInput[] | undefined;
  components?: MessageComponentRow[] | undefined;
  allowedMentions?: AllowedMentions | undefined;
  silent?: boolean;
  suppressEmbeds?: boolean | undefined;
}

// Never in the database: sent to the member's own sockets and kept in Redis while the interaction lives.
async function sendEphemeral(interaction: LoadedInteraction, answer: Answer, log: FastifyBaseLogger): Promise<Message> {
  await loadChannelAccess(interaction.channelId, interaction.botId);
  const [bot, invoker] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: interaction.botId }, select: publicUserSelect }),
    prisma.user.findUnique({ where: { id: interaction.userId }, select: publicUserSelect }),
  ]);
  const message: Message = {
    id: randomUUID(),
    channelId: interaction.channelId,
    author: toPublicUser(bot),
    content: cleanContent(answer.content ?? ''),
    createdAt: new Date().toISOString(),
    editedAt: null,
    pinnedAt: null,
    replyTo: null,
    attachments: [],
    reactions: [],
    mentionIds: [],
    mentionRoleIds: [],
    everyoneMention: null,
    embeds: [],
    poll: null,
    thread: null,
    webhook: null,
    richEmbeds: await prepareEphemeralEmbeds(answer.embeds ?? [], log),
    components: answer.components ?? [],
    interaction: interaction.commandName ? { commandName: interaction.commandName, user: invoker && toPublicUser(invoker) } : null,
    forward: null,
    publishedAt: null,
    crosspost: null,
    sticker: null,
    silent: false,
    suppressEmbeds: false,
    system: null,
    tts: false,
    ephemeral: true,
  };
  await saveEphemeral({ message, botId: interaction.botId, userId: interaction.userId });
  io.to(userRoom(interaction.userId)).emit('message:ephemeral', { serverId: interaction.serverId, message });
  return message;
}

// Fields left undefined keep their value; edited: false for a component update.
async function editEphemeral(interaction: LoadedInteraction, messageId: string, answer: Answer, edited: boolean, log: FastifyBaseLogger) {
  const stored = await loadEphemeral(messageId);
  if (!stored || stored.botId !== interaction.botId || stored.userId !== interaction.userId) throw new ApiError(404, 'NOT_FOUND', 'Mesaj bulunamadı ya da süresi doldu.');
  await loadChannelAccess(interaction.channelId, interaction.botId);
  const richEmbeds = answer.embeds && (await prepareEphemeralEmbeds(answer.embeds, log));
  const editedAt = edited ? new Date().toISOString() : null;
  const message: Message = {
    ...stored.message,
    ...(answer.content !== undefined && { content: cleanContent(answer.content) }),
    ...(richEmbeds && { richEmbeds }),
    ...(answer.components && { components: answer.components }),
    editedAt: editedAt ?? stored.message.editedAt,
  };
  if (!message.content && message.richEmbeds.length === 0) throw invalid('content', 'Mesaj boş olamaz.');
  await saveEphemeral({ ...stored, message });
  io.to(userRoom(interaction.userId)).emit('message:ephemeralUpdated', {
    channelId: interaction.channelId,
    messageId,
    ...(answer.content !== undefined && { content: message.content }),
    ...(richEmbeds && { richEmbeds }),
    ...(answer.components && { components: answer.components }),
    editedAt,
  });
  return message;
}

// A new message from the bot in the interaction's channel, under the bot's own channel permissions.
async function postAnswer(
  interaction: LoadedInteraction,
  answer: Answer & { ephemeral: boolean },
  options: { original: boolean },
  log: FastifyBaseLogger,
): Promise<Message> {
  if (!cleanContent(answer.content ?? '') && !answer.embeds?.length) throw invalid('content', 'Mesaj boş olamaz.');
  if (answer.ephemeral) return sendEphemeral(interaction, answer, log);
  const channel = await loadChannelAccess(interaction.channelId, interaction.botId);
  return createMessage(
    channel,
    interaction.botId,
    {
      content: answer.content ?? '',
      attachmentIds: [],
      embeds: answer.embeds,
      components: answer.components,
      allowedMentions: answer.allowedMentions ?? { parse: ['users'], repliedUser: true },
      silent: answer.silent ?? false,
      suppressEmbeds: answer.suppressEmbeds ?? false,
      ...(options.original && interaction.commandName && { interaction: { commandName: interaction.commandName, userId: interaction.userId } }),
    },
    log,
  );
}

async function editStored(interaction: LoadedInteraction, messageId: string, answer: Answer, edited: boolean, log: FastifyBaseLogger) {
  const channel = await loadChannelAccess(interaction.channelId, interaction.botId);
  const existing = await loadMessage(interaction.channelId, messageId);
  if (existing.authorId !== interaction.botId) throw new ApiError(403, 'FORBIDDEN', 'Yalnızca kendi mesajını düzenleyebilirsin.');
  return editMessage(
    channel,
    existing,
    { content: answer.content, embeds: answer.embeds, components: answer.components, allowedMentions: answer.allowedMentions, suppressEmbeds: answer.suppressEmbeds },
    log,
    { edited },
  );
}

// ref: a message id, or "ephemeral:<id>" for one only the member sees.
const editAnswer = (interaction: LoadedInteraction, ref: string, answer: Answer, edited: boolean, log: FastifyBaseLogger) =>
  ref.startsWith('ephemeral:')
    ? editEphemeral(interaction, ref.slice('ephemeral:'.length), answer, edited, log)
    : editStored(interaction, ref, answer, edited, log);

async function getAnswer(interaction: LoadedInteraction, ref: string): Promise<Message> {
  if (ref.startsWith('ephemeral:')) {
    const stored = await loadEphemeral(ref.slice('ephemeral:'.length));
    if (!stored) throw new ApiError(404, 'NOT_FOUND', 'Mesaj bulunamadı ya da süresi doldu.');
    return stored.message;
  }
  await loadChannelAccess(interaction.channelId, interaction.botId);
  return (await toMessages([await loadMessage(interaction.channelId, ref)], interaction.botId))[0]!;
}

async function deleteStored(interaction: LoadedInteraction, messageId: string, log: FastifyBaseLogger) {
  const channel = await loadChannelAccess(interaction.channelId, interaction.botId);
  const existing = await loadMessage(interaction.channelId, messageId);
  if (existing.authorId !== interaction.botId) throw new ApiError(403, 'FORBIDDEN', 'Yalnızca kendi mesajını silebilirsin.');
  await deleteMessage(channel, existing, interaction.botId, log);
}

type CommandRow = NonNullable<Awaited<ReturnType<typeof prisma.botCommand.findUnique>>>;

const mayRun = (row: CommandRow, permissions: bigint) => row.defaultMemberPermissions === null || can(permissions, row.defaultMemberPermissions);

function findLeaf(row: CommandRow, group: string | null, subcommand: string | null) {
  const leaf = commandLeaves({ description: row.description, options: row.options as unknown as BotCommandOption[] }).find(
    (l) => l.group === group && l.subcommand === subcommand,
  );
  if (!leaf) throw new ApiError(404, 'NOT_FOUND', 'Komut bulunamadı.');
  return leaf;
}

// By id, or a slash command by bot and name (this server's before the global one). Only commands of bots
// in the server, global or registered for it, that the member may run in the channel.
async function loadRunnableCommand(
  channel: ChannelAccess,
  authz: ServerAuthz,
  input: { commandId?: string | undefined; botId?: string | undefined; name?: string | undefined; group: string | null; subcommand: string | null },
) {
  const scope = { OR: [{ serverId: null }, { serverId: authz.serverId }] };
  const row = input.commandId
    ? await prisma.botCommand.findFirst({ where: { id: input.commandId, ...scope } })
    : await prisma.botCommand.findFirst({
        where: { botId: input.botId ?? '', name: input.name ?? '', type: 'chatInput', ...scope },
        orderBy: { serverId: { sort: 'asc', nulls: 'last' } },
      });
  if (!row || !authz.members.has(row.botId) || !mayRun(row, channel.permissions)) throw new ApiError(404, 'NOT_FOUND', 'Komut bulunamadı.');
  return { row, leaf: findLeaf(row, input.group, input.subcommand) };
}

// Ed25519 key for signing what goes to a bot's interactions URL, PKCS#8 PEM.
export const newInteractionsKey = () => generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

// The raw 32-byte public key in hex, the form signature libraries (tweetnacl, discord-interactions) take.
export const interactionsPublicKey = (privatePem: string) =>
  createPublicKey(createPrivateKey(privatePem)).export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex');

// The parsed JSON answer, or null when the endpoint gave none (other status, not JSON, unreachable).
export async function postSigned(url: string, privatePem: string, payload: unknown, timeoutMs: number): Promise<unknown> {
  const body = JSON.stringify(payload);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = sign(null, Buffer.from(timestamp + body), createPrivateKey(privatePem)).toString('hex');
  const res = await safeFetch(url, {
    accept: 'application/json',
    maxBytes: 256 * 1024,
    truncate: false,
    types: (type) => type === 'application/json',
    send: {
      body,
      headers: { 'content-type': 'application/json', [INTERACTION_SIGNATURE_HEADER]: signature, [INTERACTION_TIMESTAMP_HEADER]: timestamp },
    },
    timeoutMs,
  });
  if (!res) return null;
  try {
    return JSON.parse(res.body.toString('utf8')) as unknown;
  } catch {
    return null;
  }
}

type CallbackInput = z.output<typeof interactionCallbackSchema>;

async function respond(interaction: LoadedInteraction, input: CallbackInput, log: FastifyBaseLogger) {
  if (interaction.type === 'autocomplete') {
    if (input.type !== 'autocomplete') throw invalid('type', 'Otomatik tamamlamaya yalnızca autocomplete ile yanıt verilir.');
    if ((await redis.del(waitingKey(interaction.id))) !== 1) throw new ApiError(409, 'CONFLICT', 'Öneri süresi doldu.');
    const waiter = autocompleteWaiters.get(interaction.id);
    if (waiter) waiter(input.data.choices);
    else io.serverSideEmit('autocomplete:answer', interaction.id, input.data.choices);
    return;
  }
  if (input.type === 'autocomplete') throw invalid('type', 'autocomplete yalnızca otomatik tamamlama etkileşimlerinde kullanılabilir.');
  if (input.type === 'modal' && interaction.type === 'modalSubmit') throw invalid('type', 'Form gönderimine yeni bir formla yanıt verilemez.');
  if ((input.type === 'update' || input.type === 'deferUpdate') && !interaction.messageId) {
    throw invalid('type', 'update ve deferUpdate yalnızca bir mesajdaki bileşenden gelen etkileşimlerde kullanılabilir.');
  }
  if (input.type === 'message' && !cleanContent(input.data.content ?? '') && !input.data.embeds?.length) {
    throw invalid('data.content', 'Mesaj boş olamaz.');
  }
  const ack = input.type === 'defer' && input.data.ephemeral ? 'defer:ephemeral' : input.type;
  if ((await redis.set(ackKey(interaction.id), ack, 'EX', INTERACTION_TTL_SECONDS, 'NX')) !== 'OK') {
    const current = await redis.get(ackKey(interaction.id));
    if (current === 'failed') throw new ApiError(409, 'CONFLICT', 'Yanıt süresi doldu; üye "yanıt vermedi" uyarısını gördü.');
    throw new ApiError(409, 'CONFLICT', 'Bu etkileşim zaten yanıtlandı.');
  }

  const setOriginal = (value: string) => redis.set(originalKey(interaction.id), value, 'EX', INTERACTION_TTL_SECONDS);
  const componentMessage = interaction.messageId && (interaction.messageEphemeral ? `ephemeral:${interaction.messageId}` : interaction.messageId);
  const bot = async () => toPublicUser(await prisma.user.findUniqueOrThrow({ where: { id: interaction.botId }, select: publicUserSelect }));
  if (input.type === 'message') {
    const message = await postAnswer(interaction, input.data, { original: true }, log);
    await setOriginal(message.ephemeral ? `ephemeral:${message.id}` : message.id);
  } else if (input.type === 'update') {
    await editAnswer(interaction, componentMessage!, input.data, false, log);
    await setOriginal(componentMessage!);
  } else if (input.type === 'deferUpdate') {
    await setOriginal(componentMessage!);
  } else if (input.type === 'modal') {
    const stored: StoredModal = {
      modal: input.data,
      botId: interaction.botId,
      userId: interaction.userId,
      channelId: interaction.channelId,
      commandName: interaction.commandName,
      messageId: interaction.messageId,
      messageEphemeral: interaction.messageEphemeral,
    };
    await redis.set(modalKey(interaction.id), JSON.stringify(stored), 'EX', INTERACTION_TTL_SECONDS);
    io.to(userRoom(interaction.userId)).emit('interaction:modal', { id: interaction.id, channelId: interaction.channelId, bot: await bot(), modal: input.data });
  } else {
    io.to(userRoom(interaction.userId)).emit('interaction:deferred', {
      id: interaction.id,
      channelId: interaction.channelId,
      bot: await bot(),
      ephemeral: input.data.ephemeral,
    });
    return;
  }
  // The member's client shows a "thinking" line from the moment it sends; any answer but a defer ends it.
  io.to(userRoom(interaction.userId)).emit('interaction:resolved', { id: interaction.id, channelId: interaction.channelId });
}

// To the bot's interactions URL if it has one (a JSON callback in the response answers it), else its sockets.
async function deliver(interaction: LoadedInteraction, payload: Interaction, log: FastifyBaseLogger) {
  const bot = await prisma.user.findUniqueOrThrow({
    where: { id: interaction.botId },
    select: { botInteractionsUrl: true, botInteractionsKey: true },
  });
  if (!bot.botInteractionsUrl || !bot.botInteractionsKey) {
    io.to(userRoom(interaction.botId)).emit('interaction:create', payload);
    return;
  }
  const timeout = interaction.type === 'autocomplete' ? AUTOCOMPLETE_WAIT_MS : INTERACTION_ACK_MS;
  const answer = await postSigned(bot.botInteractionsUrl, bot.botInteractionsKey, payload, timeout);
  if (answer === null) return;
  const parsed = interactionCallbackSchema.safeParse(answer);
  if (!parsed.success) {
    log.info({ interactionId: interaction.id, issues: parsed.error.issues }, 'interactions URL answered with an invalid callback');
    return;
  }
  await respond(interaction, parsed.data, log);
}

async function startInteraction(
  base: Omit<StoredInteraction, 'tokenHash'>,
  details: Pick<Interaction, 'command' | 'component' | 'modal' | 'message' | 'locale'>,
  user: User,
  channel: ChannelAccess & { authz: ServerAuthz },
): Promise<{ interaction: LoadedInteraction; payload: Interaction }> {
  const interactionId = randomUUID();
  const token = randomBytes(32).toString('base64url');
  const record: StoredInteraction = { tokenHash: hashToken(token), ...base };
  await redis.set(recordKey(interactionId), JSON.stringify(record), 'EX', INTERACTION_TTL_SECONDS);
  const membership = await prisma.serverMember.findUniqueOrThrow({
    where: { serverId_userId: { serverId: base.serverId, userId: user.id } },
    select: { nickname: true },
  });
  const payload: Interaction = {
    id: interactionId,
    token,
    type: base.type,
    serverId: base.serverId,
    channelId: base.channelId,
    user: await loadPublicUser(user.id),
    member: {
      nickname: membership.nickname,
      roleIds: channel.authz.members.get(user.id)?.roleIds ?? [],
      permissions: channel.permissions.toString(),
    },
    appPermissions: permissionsIn(channel.authz, base.botId, channel.parentId ?? channel.id).toString(),
    ...details,
  };
  return { interaction: { id: interactionId, ...record }, payload };
}

export async function interactionRoutes(app: FastifyInstance) {
  const deliverLater = (interaction: LoadedInteraction, payload: Interaction) =>
    // Mostly the bot's own mistakes (a bad inline answer), so not logged as our errors.
    void deliver(interaction, payload, app.log).catch((err: unknown) => app.log.warn({ err, interactionId: interaction.id }, 'interaction delivery failed'));

  app.get('/api/servers/:serverId/commands', async (request): Promise<ServerCommandsResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    const { channelId, type } = parse(serverCommandsQuerySchema, request.query);
    let { permissions } = await requireMember(serverId, user.id);
    if (channelId) {
      const channel = await loadChannelAccess(channelId, user.id);
      if (channel.serverId !== serverId) throw new ApiError(404, 'NOT_FOUND', 'Kanal bulunamadı.');
      permissions = channel.permissions;
    }
    const rows = await prisma.botCommand.findMany({
      where: {
        bot: { ...activeBot, memberships: { some: { serverId } } },
        OR: [{ serverId: null }, { serverId }],
        ...(type !== 'all' && { type }),
      },
      include: { bot: { select: publicUserSelect } },
      orderBy: [{ name: 'asc' }, { serverId: { sort: 'asc', nulls: 'last' } }],
    });
    return { commands: rows.filter((row) => mayRun(row, permissions)).map((row) => ({ ...toBotCommand(row), bot: toPublicUser(row.bot) })) };
  });

  app.post(
    '/api/channels/:channelId/interactions',
    { config: perUserLimit(10, '10 seconds') },
    async (request): Promise<InteractionResponse> => {
      const user = await requireUser(request);
      const { channelId } = parse(channelParams, request.params);
      const channel: ChannelAccess = await loadChannelAccess(channelId, user.id);
      const { serverId, authz } = channel;
      if (!serverId || !authz) throw invalid('channelId', 'Uygulamalar yalnızca sunucu kanallarında kullanılabilir.');
      const input = parse(createInteractionSchema, request.body);

      let botId: string;
      let commandName: string | null = null;
      let messageId: string | null = null;
      let messageEphemeral = false;
      const details: Pick<Interaction, 'command' | 'component' | 'modal' | 'message' | 'locale'> = {
        command: null,
        component: null,
        modal: null,
        message: null,
        locale: requestLanguage(request),
      };
      if (input.type === 'command') {
        assertCanWrite(channel, Permission.SEND_MESSAGES, 'Bu kanala mesaj gönderme iznin yok.');
        const { row, leaf } = await loadRunnableCommand(channel, authz, input);
        botId = row.botId;
        const type = row.type as CommandType;
        let target: NonNullable<Interaction['command']>['target'] = null;
        if (type === 'chatInput') {
          if (input.targetId) throw invalid('targetId', 'Slash komutlarının hedefi olmaz.');
        } else {
          if (!input.targetId) throw invalid('targetId', 'Hedef gerekli.');
          if (type === 'user') {
            const member = await resolveMember(serverId, authz, input.targetId);
            if (!member) throw invalid('targetId', 'Üye bulunamadı.');
            target = { user: member, message: null };
          } else {
            const [message] = await toMessages([await loadMessage(channelId, input.targetId)], botId);
            target = { user: null, message: message ?? null };
          }
        }
        const options = type === 'chatInput' ? await resolveOptions(leaf.options, input.options, authz, serverId, channelId, user.id) : [];
        details.command = { id: row.id, type, name: row.name, group: leaf.group, subcommand: leaf.subcommand, options, target };
        commandName = commandPath(row.name, leaf);
      } else if (input.type === 'component') {
        if (channel.block) throw channel.block;
        const ephemeral = await loadEphemeral(input.messageId);
        let message: Message;
        if (ephemeral) {
          if (ephemeral.userId !== user.id || ephemeral.message.channelId !== channelId) throw invalid('customId', 'Bu bileşen artık kullanılamıyor.');
          message = ephemeral.message;
          messageEphemeral = true;
        } else {
          const row = await loadMessage(channelId, input.messageId);
          if (!row.authorId || !row.author?.isBot) throw invalid('customId', 'Bu bileşen artık kullanılamıyor.');
          message = (await toMessages([row], row.authorId))[0]!;
        }
        const target = findComponent(message.components, input.customId);
        if (!message.author || !target || target.disabled || (target.type === 'button' && target.style === 'link')) {
          throw invalid('customId', 'Bu bileşen artık kullanılamıyor.');
        }
        let values: string[] = [];
        let resolved: InteractionResolved | null = null;
        if (target.type !== 'button') {
          values = input.values ?? [];
          const selectionError = () => invalid('values', 'Seçim geçersiz.');
          if (new Set(values).size !== values.length || values.length < target.minValues || values.length > target.maxValues) throw selectionError();
          if (target.type === 'select') {
            const allowed = new Set(target.options.map((o) => o.value));
            if (!values.every((v) => allowed.has(v))) throw selectionError();
          } else {
            resolved = { users: [], roles: [], channels: [] };
            for (const value of values) {
              const role = target.type === 'roleSelect' || target.type === 'mentionableSelect' ? resolveRole(authz, value) : null;
              if (role) {
                resolved.roles.push(role);
                continue;
              }
              if (target.type === 'userSelect' || target.type === 'mentionableSelect') {
                const member = await resolveMember(serverId, authz, value);
                if (!member) throw selectionError();
                resolved.users.push(member);
              } else if (target.type === 'channelSelect') {
                const picked = await resolveChannel(serverId, authz, user.id, value);
                if (!picked || (target.channelTypes && !target.channelTypes.includes(picked.type as ChannelType))) throw selectionError();
                resolved.channels.push(picked);
              } else {
                throw selectionError();
              }
            }
          }
        }
        botId = message.author.id;
        messageId = input.messageId;
        details.component = { customId: input.customId, type: target.type, values, resolved };
        details.message = message;
      } else {
        if (channel.block) throw channel.block;
        const key = modalKey(input.interactionId);
        const raw = await redis.get(key);
        const stored = raw ? (JSON.parse(raw) as StoredModal) : null;
        if (!stored || stored.userId !== user.id || stored.channelId !== channelId) throw new ApiError(404, 'NOT_FOUND', 'Form bulunamadı ya da süresi doldu.');
        const inputs = stored.modal.fields.filter((f): f is ModalInputField => f.type !== 'text');
        for (const name of Object.keys(input.fields)) {
          if (!inputs.some((f) => f.customId === name)) throw invalid(`fields.${name}`, 'Formda böyle bir alan yok.');
        }
        const fields = inputs.map((field) => {
          const raw = input.fields[field.customId];
          const path = `fields.${field.customId}`;
          if (field.type === 'select') {
            const values = Array.isArray(raw) ? raw : [];
            if (raw !== undefined && !Array.isArray(raw)) throw invalid(path, 'Seçim geçersiz.');
            const allowed = new Set(field.options.map((o) => o.value));
            if (values.length === 0 && field.required) throw invalid(path, 'Bu alan zorunlu.');
            if (new Set(values).size !== values.length || !values.every((v) => allowed.has(v))) throw invalid(path, 'Seçim geçersiz.');
            if (values.length > 0 && (values.length < field.minValues || values.length > field.maxValues)) throw invalid(path, 'Seçim geçersiz.');
            return { customId: field.customId, value: values.join(','), values };
          }
          if (Array.isArray(raw)) throw invalid(path, 'Değer metin olmalı.');
          const value = cleanContent(raw ?? '');
          if (!value && field.required) throw invalid(path, 'Bu alan zorunlu.');
          if (value && field.minLength !== undefined && value.length < field.minLength) throw invalid(path, `En az ${field.minLength} karakter olmalı.`);
          if (field.maxLength !== undefined && value.length > field.maxLength) throw invalid(path, `En fazla ${field.maxLength} karakter olabilir.`);
          return { customId: field.customId, value };
        });
        botId = stored.botId;
        commandName = stored.commandName;
        messageId = stored.messageId;
        messageEphemeral = stored.messageEphemeral;
        details.modal = { customId: stored.modal.customId, fields };
        if (messageId) {
          details.message = messageEphemeral
            ? ((await loadEphemeral(messageId))?.message ?? null)
            : ((await toMessages([await loadMessage(channelId, messageId)], botId))[0] ?? null);
        }
      }

      if (!authz.members.has(botId)) throw new ApiError(404, 'NOT_FOUND', 'Uygulama bu sunucuda değil.');
      const botNeeds = input.type === 'command' ? Permission.VIEW_CHANNEL | Permission.SEND_MESSAGES : Permission.VIEW_CHANNEL;
      requirePermission(permissionsIn(authz, botId, channelId), botNeeds, 'Uygulamanın bu kanalda yazma izni yok.');
      // One submit per form, even when two arrive at once.
      if (input.type === 'modalSubmit' && (await redis.del(modalKey(input.interactionId))) !== 1) {
        throw new ApiError(404, 'NOT_FOUND', 'Form bulunamadı ya da süresi doldu.');
      }

      const { interaction, payload } = await startInteraction(
        { type: input.type, botId, userId: user.id, serverId, channelId, commandName, messageId, messageEphemeral },
        details,
        user,
        { ...channel, authz },
      );
      deliverLater(interaction, payload);

      const bot = toPublicUser(await prisma.user.findUniqueOrThrow({ where: { id: botId }, select: publicUserSelect }));
      setTimeout(() => {
        redis
          .set(ackKey(interaction.id), 'failed', 'EX', INTERACTION_TTL_SECONDS, 'NX')
          .then((won) => {
            if (won === 'OK') io.to(userRoom(user.id)).emit('interaction:failed', { id: interaction.id, channelId, bot });
          })
          .catch((err: unknown) => app.log.error({ err, interactionId: interaction.id }, 'interaction deadline failed'));
      }, INTERACTION_ACK_MS).unref();
      return { interaction: { id: interaction.id } };
    },
  );

  app.post(
    '/api/channels/:channelId/autocomplete',
    { config: perUserLimit(30, '10 seconds') },
    async (request): Promise<AutocompleteResponse> => {
      const user = await requireUser(request);
      const { channelId } = parse(channelParams, request.params);
      const channel = await loadChannelAccess(channelId, user.id);
      const { serverId, authz } = channel;
      if (!serverId || !authz) throw invalid('channelId', 'Uygulamalar yalnızca sunucu kanallarında kullanılabilir.');
      assertCanWrite(channel, Permission.SEND_MESSAGES, 'Bu kanala mesaj gönderme iznin yok.');
      const input = parse(autocompleteSchema, request.body);
      const { row, leaf } = await loadRunnableCommand(channel, authz, input);
      if (!leaf.options.some((o) => o.name === input.focused && o.autocomplete)) throw invalid('focused', 'Bu seçenekte öneri yok.');
      if (row.type !== 'chatInput') throw invalid('focused', 'Bu seçenekte öneri yok.');
      if (!can(permissionsIn(authz, row.botId, channelId), Permission.VIEW_CHANNEL)) return { choices: [] };
      const options: InteractionOption[] = leaf.options.flatMap((o) => {
        const value = input.options[o.name] ?? (o.name === input.focused ? '' : undefined);
        return value === undefined ? [] : [{ name: o.name, type: o.type, value, ...(o.name === input.focused && { focused: true }) }];
      });

      const { interaction, payload } = await startInteraction(
        { type: 'autocomplete', botId: row.botId, userId: user.id, serverId, channelId, commandName: null, messageId: null, messageEphemeral: false },
        {
          command: { id: row.id, type: 'chatInput', name: row.name, group: leaf.group, subcommand: leaf.subcommand, options, target: null },
          component: null,
          modal: null,
          message: null,
          locale: requestLanguage(request),
        },
        user,
        { ...channel, authz },
      );
      const answered = new Promise<CommandChoice[]>((resolve) => {
        autocompleteWaiters.set(interaction.id, resolve);
        setTimeout(() => resolve([]), AUTOCOMPLETE_WAIT_MS).unref();
      });
      await redis.set(waitingKey(interaction.id), '1', 'PX', AUTOCOMPLETE_WAIT_MS);
      try {
        deliverLater(interaction, payload);
        return { choices: await answered };
      } finally {
        autocompleteWaiters.delete(interaction.id);
        await redis.del(waitingKey(interaction.id));
      }
    },
  );

  app.post('/api/interactions/:interactionId/:token/callback', { config: callbackLimit }, async (request, reply) => {
    const interaction = await loadInteraction(request);
    await respond(interaction, parse(interactionCallbackSchema, request.body), request.log);
    return reply.status(204).send();
  });

  app.post(
    '/api/interactions/:interactionId/:token/followup',
    { config: callbackLimit },
    async (request, reply): Promise<MessageResponse> => {
      const interaction = await loadInteraction(request);
      await requireAcknowledged(interaction);
      const input = parse(interactionFollowupSchema, request.body);
      const limitKey = `sisoda-rl-followup:${interaction.id}`;
      if (await overLimit(limitKey, FOLLOWUPS_PER_INTERACTION, INTERACTION_TTL_SECONDS * 1000)) {
        throw rateLimited(await secondsLeft(limitKey), `Bir etkileşime en fazla ${FOLLOWUPS_PER_INTERACTION} ek mesaj gönderilebilir.`);
      }
      const message = await postAnswer(interaction, input, { original: false }, request.log);
      const ref = message.ephemeral ? `ephemeral:${message.id}` : message.id;
      await redis.multi().sadd(followupsKey(interaction.id), ref).expire(followupsKey(interaction.id), INTERACTION_TTL_SECONDS).exec();
      reply.status(201);
      return { message };
    },
  );

  async function loadOriginal(interaction: LoadedInteraction) {
    const original = await redis.get(originalKey(interaction.id));
    if (!original || original === 'creating') throw new ApiError(404, 'NOT_FOUND', 'Henüz bir yanıt yok.');
    return original;
  }

  app.get('/api/interactions/:interactionId/:token/original', { config: callbackLimit }, async (request): Promise<MessageResponse> => {
    const interaction = await loadInteraction(request);
    return { message: await getAnswer(interaction, await loadOriginal(interaction)) };
  });

  // After a defer this posts the answer (ephemeral if the defer was); otherwise it edits it.
  app.patch(
    '/api/interactions/:interactionId/:token/original',
    { config: callbackLimit },
    async (request): Promise<MessageResponse> => {
      const interaction = await loadInteraction(request);
      const ack = await requireAcknowledged(interaction);
      const input = parse(interactionEditSchema, request.body);
      const key = originalKey(interaction.id);

      if (ack.startsWith('defer') && (await redis.set(key, 'creating', 'EX', INTERACTION_TTL_SECONDS, 'NX')) === 'OK') {
        try {
          const ephemeral = ack === 'defer:ephemeral';
          const message = await postAnswer(interaction, { ...input, ephemeral }, { original: true }, request.log);
          await redis.set(key, message.ephemeral ? `ephemeral:${message.id}` : message.id, 'EX', INTERACTION_TTL_SECONDS);
          io.to(userRoom(interaction.userId)).emit('interaction:resolved', { id: interaction.id, channelId: interaction.channelId });
          return { message };
        } catch (error) {
          await redis.del(key);
          throw error;
        }
      }

      const original = await redis.get(key);
      if (!original || original === 'creating') throw new ApiError(409, 'CONFLICT', 'Yanıt hâlâ gönderiliyor.');
      return { message: await editAnswer(interaction, original, input, true, request.log) };
    },
  );

  async function deleteAnswer(interaction: LoadedInteraction, ref: string, log: FastifyBaseLogger) {
    if (ref.startsWith('ephemeral:')) {
      const messageId = ref.slice('ephemeral:'.length);
      await redis.del(ephemeralKey(messageId));
      io.to(userRoom(interaction.userId)).emit('message:deleted', { serverId: interaction.serverId, channelId: interaction.channelId, messageId });
    } else {
      await deleteStored(interaction, ref, log);
    }
  }

  app.delete('/api/interactions/:interactionId/:token/original', { config: callbackLimit }, async (request, reply) => {
    const interaction = await loadInteraction(request);
    await requireAcknowledged(interaction);
    await deleteAnswer(interaction, await loadOriginal(interaction), request.log);
    await redis.del(originalKey(interaction.id));
    return reply.status(204).send();
  });

  // Follow-ups are named by their message id; the set holds "ephemeral:<id>" for ephemeral ones.
  async function loadFollowup(request: FastifyRequest) {
    const interaction = await loadInteraction(request);
    const { messageId } = parse(followupParams, request.params);
    for (const ref of [messageId, `ephemeral:${messageId}`]) {
      if (await redis.sismember(followupsKey(interaction.id), ref)) return { interaction, ref };
    }
    throw new ApiError(404, 'NOT_FOUND', 'Ek mesaj bulunamadı.');
  }

  app.get('/api/interactions/:interactionId/:token/messages/:messageId', { config: callbackLimit }, async (request): Promise<MessageResponse> => {
    const { interaction, ref } = await loadFollowup(request);
    return { message: await getAnswer(interaction, ref) };
  });

  app.patch(
    '/api/interactions/:interactionId/:token/messages/:messageId',
    { config: callbackLimit },
    async (request): Promise<MessageResponse> => {
      const { interaction, ref } = await loadFollowup(request);
      return { message: await editAnswer(interaction, ref, parse(interactionEditSchema, request.body), true, request.log) };
    },
  );

  app.delete('/api/interactions/:interactionId/:token/messages/:messageId', { config: callbackLimit }, async (request, reply) => {
    const { interaction, ref } = await loadFollowup(request);
    await deleteAnswer(interaction, ref, request.log);
    await redis.srem(followupsKey(interaction.id), ref);
    return reply.status(204).send();
  });
}
