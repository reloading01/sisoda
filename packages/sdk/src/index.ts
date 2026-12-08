// Sisoda bot SDK for Node.js 20+: REST with rate-limit handling, the realtime gateway with intents,
// application commands, interaction replies and interactions-URL signature checks.
// Documentation: /developers/docs on your Sisoda site

import { createPublicKey, verify } from 'node:crypto';
import { io, type Socket } from 'socket.io-client';
import type {
  BotCommandResponse,
  BotCommandsResponse,
  ClientToServerEvents,
  CommandInput,
  GatewayReady,
  Interaction,
  InteractionCallback,
  InteractionModal,
  Message,
  MessageResponse,
  ServerToClientEvents,
  UpdateProfileInput,
} from '@sisoda/shared';

export type * from '@sisoda/shared';

// Same bits as @sisoda/shared's Intent, repeated so the single-file build (/sdk/sisoda-bot.mjs) runs without it.
export const Intent = {
  SERVERS: 1 << 0,
  SERVER_MEMBERS: 1 << 1,
  SERVER_MODERATION: 1 << 2,
  SERVER_EXPRESSIONS: 1 << 3,
  SERVER_WEBHOOKS: 1 << 5,
  SERVER_INVITES: 1 << 6,
  SERVER_VOICE_STATES: 1 << 7,
  SERVER_PRESENCES: 1 << 8,
  SERVER_MESSAGES: 1 << 9,
  SERVER_MESSAGE_REACTIONS: 1 << 10,
  SERVER_MESSAGE_TYPING: 1 << 11,
  MESSAGE_CONTENT: 1 << 15,
  SERVER_SCHEDULED_EVENTS: 1 << 16,
  SERVER_MESSAGE_POLLS: 1 << 24,
} as const;

interface ErrorBody {
  error?: { code?: string; message?: string; fields?: Record<string, string>; retryAfter?: number };
}

export class SisodaApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  readonly fields: Record<string, string> | undefined;

  constructor(status: number, body: ErrorBody | null) {
    super(body?.error?.message ?? `HTTP ${status}`);
    this.status = status;
    this.code = body?.error?.code;
    this.fields = body?.error?.fields;
  }
}

export interface RequestOptions {
  // Written to the server's audit log for moderation actions (X-Audit-Log-Reason).
  reason?: string;
  query?: Record<string, string | number | boolean | undefined>;
}

const RETRIES_ON_429 = 3;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export type Rest = ReturnType<typeof createRest>;

// Calls /api/v1 with the bot token. Waits when a bucket is used up and retries 429 answers.
export function createRest({ token, origin }: { token: string; origin: string }) {
  // Bucket id per route, and when each bucket opens again; routes share "global" unless they have their own.
  const routeBuckets = new Map<string, string>();
  const blockedUntil = new Map<string, number>();
  const routeKey = (method: string, path: string) => `${method} ${path.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id')}`;

  async function request<T>(method: string, path: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
    const key = routeKey(method, path);
    const url = new URL(`${origin.replace(/\/+$/, '')}/api/v1${path}`);
    for (const [name, value] of Object.entries(options.query ?? {})) if (value !== undefined) url.searchParams.set(name, String(value));
    for (let attempt = 0; ; attempt++) {
      const bucket = routeBuckets.get(key);
      const wait = bucket ? (blockedUntil.get(bucket) ?? 0) - Date.now() : 0;
      if (wait > 0) await sleep(wait);
      const multipart = body instanceof FormData;
      const res = await fetch(url, {
        method,
        headers: {
          Authorization: `Bot ${token}`,
          ...(body !== undefined && !multipart && { 'Content-Type': 'application/json' }),
          ...(options.reason && { 'X-Audit-Log-Reason': encodeURIComponent(options.reason) }),
        },
        body: body === undefined ? undefined : multipart ? body : JSON.stringify(body),
      });
      const bucketId = res.headers.get('x-ratelimit-bucket');
      if (bucketId) {
        routeBuckets.set(key, bucketId);
        if (res.headers.get('x-ratelimit-remaining') === '0') {
          blockedUntil.set(bucketId, Date.now() + Number(res.headers.get('x-ratelimit-reset') ?? 1) * 1000);
        }
      }
      if (res.status === 204) return null as T;
      const data = (await res.json().catch(() => null)) as (T & ErrorBody) | null;
      if (res.status === 429 && attempt < RETRIES_ON_429) {
        await sleep((data?.error?.retryAfter ?? Number(res.headers.get('retry-after') ?? 1)) * 1000);
        continue;
      }
      if (!res.ok) throw new SisodaApiError(res.status, data);
      return data as T;
    }
  }

  return {
    request,
    get: <T = unknown>(path: string, options?: RequestOptions) => request<T>('GET', path, undefined, options),
    post: <T = unknown>(path: string, body?: unknown, options?: RequestOptions) => request<T>('POST', path, body, options),
    put: <T = unknown>(path: string, body?: unknown, options?: RequestOptions) => request<T>('PUT', path, body, options),
    patch: <T = unknown>(path: string, body?: unknown, options?: RequestOptions) => request<T>('PATCH', path, body, options),
    delete: <T = unknown>(path: string, options?: RequestOptions) => request<T>('DELETE', path, undefined, options),
  };
}

type Reply = string | (Extract<InteractionCallback, { type: 'message' }>['data'] & object);
type Edit = string | Extract<InteractionCallback, { type: 'update' }>['data'];
const asData = <T>(data: string | T) => (typeof data === 'string' ? { content: data } : data);

export type InteractionReplies = ReturnType<typeof interactionReplies>;

// The calls a bot makes to answer one interaction, bound to its id and token (no bot token needed).
export function interactionReplies(interaction: Pick<Interaction, 'id' | 'token'>, rest: Rest) {
  const base = `/interactions/${interaction.id}/${interaction.token}`;
  const callback = (body: InteractionCallback) => rest.post<null>(`${base}/callback`, body);
  return {
    reply: (data: Reply) => callback({ type: 'message', data: asData(data) }),
    defer: ({ ephemeral = false } = {}) => callback({ type: 'defer', data: { ephemeral } }),
    update: (data: Edit) => callback({ type: 'update', data: asData(data) }),
    deferUpdate: () => callback({ type: 'deferUpdate' }),
    showModal: (modal: InteractionModal | Extract<InteractionCallback, { type: 'modal' }>['data']) => callback({ type: 'modal', data: modal }),
    autocomplete: (choices: { name: string; value: string | number }[]) => callback({ type: 'autocomplete', data: { choices } }),
    getReply: async () => (await rest.get<MessageResponse>(`${base}/original`)).message,
    editReply: async (data: Edit) => (await rest.patch<MessageResponse>(`${base}/original`, asData(data))).message,
    deleteReply: () => rest.delete<null>(`${base}/original`),
    followUp: async (data: Reply) => (await rest.post<MessageResponse>(`${base}/followup`, asData(data))).message,
    editFollowUp: async (messageId: string, data: Edit) => (await rest.patch<MessageResponse>(`${base}/messages/${messageId}`, asData(data))).message,
    deleteFollowUp: (messageId: string) => rest.delete<null>(`${base}/messages/${messageId}`),
  };
}

// Options of a command interaction as { name: value }.
export const optionValues = (interaction: Pick<Interaction, 'command'>): Record<string, string | number | boolean> =>
  Object.fromEntries((interaction.command?.options ?? []).map((option) => [option.name, option.value]));

export interface BotOptions {
  token: string;
  origin: string;
  // Intent bits to subscribe to (sum of Intent values); left out, every intent the bot is allowed.
  intents?: number;
  ready?: (ready: GatewayReady) => void;
  interaction?: (interaction: Interaction, replies: InteractionReplies) => unknown;
}

type EventName = keyof ServerToClientEvents;

export type Bot = ReturnType<typeof createBot>;

// Connects to the realtime gateway. ready() runs on every connection; ready.recovered is true when the
// events missed during a short disconnect were delivered, false when the bot should reload its state.
export function createBot({ token, origin, intents, ready, interaction }: BotOptions) {
  const rest = createRest({ token, origin });
  const socket: Socket<ServerToClientEvents, ClientToServerEvents> = io(origin, {
    path: '/socket.io',
    transports: ['websocket'],
    auth: { token, ...(intents !== undefined && { intents }) },
  });
  socket.on('ready', (payload) => ready?.(payload));
  socket.on('connect_error', (err) => {
    // These won't change by retrying.
    if (['UNAUTHORIZED', 'INVALID_INTENTS', 'DISALLOWED_INTENTS'].includes(err.message)) socket.disconnect();
    console.error('Sisoda: could not connect:', err.message);
  });
  // A renewed token ends the connection from the server side; socket.io-client does not retry those.
  socket.on('disconnect', (reason) => {
    if (reason === 'io server disconnect') console.error('Sisoda: the server closed the connection (token renewed?)');
  });
  if (interaction) {
    socket.on('interaction:create', (payload) => {
      Promise.resolve(interaction(payload, interactionReplies(payload, rest))).catch((err: unknown) =>
        console.error('Sisoda: interaction handler failed:', err),
      );
    });
  }

  const commandsPath = (serverId?: string) => (serverId ? `/bots/@me/servers/${serverId}/commands` : '/bots/@me/commands');
  const asContent = (data: string | Record<string, unknown>) => (typeof data === 'string' ? { content: data } : data);

  return {
    rest,
    socket,
    on: <E extends EventName>(event: E, handler: ServerToClientEvents[E]) => {
      socket.on(event, handler as never);
      return () => socket.off(event, handler as never);
    },
    // Global commands, or one server's with serverId. set replaces the whole list of that scope.
    commands: {
      list: async (serverId?: string) => (await rest.get<BotCommandsResponse>(commandsPath(serverId))).commands,
      set: async (commands: CommandInput[], serverId?: string) => (await rest.put<BotCommandsResponse>(commandsPath(serverId), commands)).commands,
      create: async (command: CommandInput, serverId?: string) => (await rest.post<BotCommandResponse>(commandsPath(serverId), command)).command,
      edit: async (commandId: string, changes: Partial<CommandInput>, serverId?: string) =>
        (await rest.patch<BotCommandResponse>(`${commandsPath(serverId)}/${commandId}`, changes)).command,
      delete: (commandId: string, serverId?: string) => rest.delete<null>(`${commandsPath(serverId)}/${commandId}`),
    },
    send: async (channelId: string, data: string | Record<string, unknown>): Promise<Message> =>
      (await rest.post<MessageResponse>(`/channels/${channelId}/messages`, asContent(data))).message,
    edit: async (channelId: string, messageId: string, data: string | Record<string, unknown>): Promise<Message> =>
      (await rest.patch<MessageResponse>(`/channels/${channelId}/messages/${messageId}`, asContent(data))).message,
    remove: (channelId: string, messageId: string, reason?: string) =>
      rest.delete<null>(`/channels/${channelId}/messages/${messageId}`, reason ? { reason } : undefined),
    react: (channelId: string, messageId: string, emoji: string) =>
      rest.put<null>(`/channels/${channelId}/messages/${messageId}/reactions/${encodeURIComponent(emoji)}/@me`),
    typing: (channelId: string) => socket.emit('typing:start', { channelId }),
    setPresence: (presence: Pick<UpdateProfileInput, 'status' | 'customStatus'>) => rest.patch<unknown>('/users/me', presence),
    close: () => socket.disconnect(),
  };
}

// For bots that take interactions at their own HTTPS address: true when the request really came from Sisoda.
// body is the raw request body as a string; publicKey is the hex key from the Developer Portal.
export function verifySignature({
  publicKey,
  signature,
  timestamp,
  body,
  maxAgeSeconds = 300,
}: {
  publicKey: string;
  signature: string | string[] | undefined;
  timestamp: string | string[] | undefined;
  body: string;
  maxAgeSeconds?: number;
}) {
  if (typeof signature !== 'string' || typeof timestamp !== 'string' || Math.abs(Date.now() / 1000 - Number(timestamp)) > maxAgeSeconds) return false;
  const key = createPublicKey({ key: Buffer.from(`302a300506032b6570032100${publicKey}`, 'hex'), format: 'der', type: 'spki' });
  try {
    return verify(null, Buffer.from(timestamp + body), key, Buffer.from(signature, 'hex'));
  } catch {
    return false;
  }
}
