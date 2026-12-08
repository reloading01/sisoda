import { randomBytes } from 'node:crypto';
import { createServer, request as httpRequest, type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http';
import { connect, type Socket as NetSocket } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { decode, encode } from '@msgpack/msgpack';
import { createAdapter } from '@socket.io/redis-streams-adapter';
import { Server } from 'socket.io';
import {
  ALL_INTENTS,
  Intent,
  intentEvents,
  parseIntents,
  PRIVILEGED_INTENTS,
  type ClientToServerEvents,
  type CommandChoice,
  type IntentName,
  type Message,
  type ServerToClientEvents,
} from '@sisoda/shared';
import { ACCESS_COOKIE, accountBlock, botFromToken, sessionFromAccessToken, toPublicUser } from './auth.ts';
import { prisma, redis } from './db.ts';
import { env } from './env.ts';
import { can, forgetAuthz, getAuthz, permissionsIn } from './permissions.ts';

interface SocketData {
  userId: string;
  sessionId: string;
  serverIds: string[];
  // False once the client said it is in the background or unused; see presence:attention.
  attentive?: boolean;
  // channelId -> last typing:start relayed, for throttling.
  typingAt: Map<string, number>;
  // Bots only: the token hash the socket signed in with, so a renewed token ends recovery.
  botTokenHash?: string;
  // Bots only: the intents asked for in the handshake; null when left out (everything allowed).
  requestedIntents?: number | null;
}

// Between the API's worker processes (serverSideEmit); each handler lives next to the state it changes.
interface InterServerEvents {
  'authz:invalidate': (serverId: string) => void;
  'automod:invalidate': (serverId: string) => void;
  'autocomplete:answer': (interactionId: string, choices: CommandChoice[]) => void;
  'exports:drain': () => void;
  'imports:drain': () => void;
}

const RECOVERY_WINDOW_MS = 2 * 60 * 1000;
const SESSION_KEY_PREFIX = 'sio:session:';

export const io = new Server<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>({
  path: '/socket.io',
  serveClient: false,
  allowRequest: (req, callback) => callback(null, isSameOrigin(req)),
  connectionStateRecovery: { maxDisconnectionDuration: RECOVERY_WINDOW_MS, skipMiddlewares: false },
  // Broadcasts, room changes and fetchSockets reach every worker; recovery replays from the stream.
  adapter: createAdapter(redis, { streamName: 'sisoda:socket.io', sessionKeyPrefix: SESSION_KEY_PREFIX }),
});

io.on('authz:invalidate', forgetAuthz);

const internalPort = (slot: number) => env.PORT + 1 + slot;

// Null for anything but a socket.io request with a session.
function sessionSlot(url: string | undefined) {
  if (!url?.startsWith('/socket.io/')) return null;
  const query = url.split('?')[1];
  const sid = query ? new URLSearchParams(query).get('sid') : null;
  const slot = sid ? Number(sid.split('.')[0]) : NaN;
  return Number.isInteger(slot) && slot >= 0 && slot < env.API_WORKERS ? slot : null;
}

function forwardRequest(slot: number, req: IncomingMessage, res: ServerResponse) {
  const upstream = httpRequest({ host: '127.0.0.1', port: internalPort(slot), method: req.method, path: req.url, headers: req.headers }, (answer) => {
    res.writeHead(answer.statusCode ?? 502, answer.rawHeaders);
    answer.pipe(res);
  });
  upstream.on('error', () => {
    if (!res.headersSent) res.writeHead(502);
    res.end();
  });
  req.pipe(upstream);
}

function forwardUpgrade(slot: number, req: IncomingMessage, socket: NetSocket, head: Buffer) {
  const upstream = connect(internalPort(slot), '127.0.0.1', () => {
    const headers = [];
    for (let i = 0; i < req.rawHeaders.length; i += 2) headers.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`);
    upstream.write(`${req.method} ${req.url} HTTP/1.1\r\n${headers.join('')}\r\n`);
    upstream.write(head);
    socket.pipe(upstream).pipe(socket);
  });
  upstream.on('error', () => socket.destroy());
  socket.on('error', () => upstream.destroy());
}

interface StoredSession {
  sid: string;
  pid: string;
  rooms: string[];
  data: SocketData;
  disconnectedAt: number;
}
const adapter = io.of('/').adapter as unknown as {
  persistSession(session: Omit<StoredSession, 'disconnectedAt'>): void;
  restoreSession(pid: string, offset: string): Promise<unknown>;
};

// Recovery replays what a dropped socket missed. Browsers refetch on reconnect instead, so only bots
// keep a session, recover only with an unchanged token, and without the rooms of servers left since.
const persistSession = adapter.persistSession.bind(adapter);
adapter.persistSession = (session) => {
  if (session.data.botTokenHash) persistSession({ ...session, disconnectedAt: Date.now() } as StoredSession);
};

// The replay happens before the handshake middleware runs, which is why these checks live here. The
// adapter replays by the rooms it stored, so they are corrected in its record (base64 msgpack) first.
const restoreSession = adapter.restoreSession.bind(adapter);
adapter.restoreSession = async (pid, offset) => {
  const key = SESSION_KEY_PREFIX + pid;
  const raw = await redis.get(key);
  if (!raw) return null;
  const session = decode(Buffer.from(raw, 'base64')) as StoredSession;
  const bot = await prisma.user.findUnique({
    where: { id: session.data.userId },
    select: {
      botTokenHash: true,
      botPrivilegedIntents: true,
      suspendedAt: true,
      botOwner: { select: { suspendedAt: true } },
      memberships: { select: { serverId: true, joinedAt: true } },
    },
  });
  if (!bot || bot.botTokenHash !== session.data.botTokenHash || bot.suspendedAt || bot.botOwner?.suspendedAt) {
    await redis.del(key);
    return null;
  }
  // A bot removed and added back meanwhile wasn't a member for part of the gap: no replay for that server.
  const current = new Set(
    bot.memberships.filter((m) => m.joinedAt.getTime() < session.disconnectedAt).map((m) => serverRoom(m.serverId)),
  );
  // Privileged intents turned off meanwhile apply to the replay as well.
  const effective = effectiveIntents(session.data.requestedIntents ?? null, bot.botPrivilegedIntents);
  session.rooms = [
    ...session.rooms.filter(
      (room) => (!room.startsWith('server:') || current.has(room)) && !room.startsWith(INTENT_OFF) && !room.startsWith(NO_CONTENT),
    ),
    ...intentRooms(session.data.userId, effective),
  ];
  await redis.set(key, Buffer.from(encode(session)).toString('base64'), 'KEEPTTL');
  return restoreSession(pid, offset);
};

// Bot sockets sit in intent-off:<name> for each intent they don't get; broadcasts of an event skip the
// room of its intent. Bots without MESSAGE_CONTENT also sit in no-content:<userId>, which gets its own
// copy of messages, emptied unless the bot wrote the message or is mentioned in it.
const INTENT_OFF = 'intent-off:';
const NO_CONTENT = 'no-content:';
const offRoom = (name: IntentName) => `${INTENT_OFF}${name}`;
const noContentRoom = (userId: string) => `${NO_CONTENT}${userId}`;
const intentNames = Object.keys(Intent) as IntentName[];
const intentRooms = (userId: string, effective: number) => [
  ...intentNames.filter((name) => (effective & Intent[name]) === 0).map(offRoom),
  ...((effective & Intent.MESSAGE_CONTENT) === 0 ? [noContentRoom(userId)] : []),
];

const allowedIntents = (privileged: number) => ALL_INTENTS & ~(PRIVILEGED_INTENTS & ~privileged);
const effectiveIntents = (requested: number | null, privileged: number) => (requested ?? ALL_INTENTS) & allowedIntents(privileged);

function stripContent(message: Message): Message {
  return {
    ...message,
    content: '',
    embeds: [],
    richEmbeds: [],
    attachments: [],
    components: [],
    poll: null,
    replyTo: message.replyTo && { ...message.replyTo, content: '' },
    forward: message.forward && { ...message.forward, content: '', attachments: [] },
  };
}

// Content, embeds, attachments, components and polls stay for the bot's own messages and those mentioning it.
export function withoutContent(message: Message, botId: string): Message {
  if (message.author?.id === botId || message.mentionIds.includes(botId)) return message;
  return stripContent(message);
}

interface BroadcastPacket {
  type: number;
  nsp: string;
  data: unknown[];
  id?: number;
}
interface BroadcastOptions {
  rooms: Set<string>;
  except: Set<string>;
  flags?: Record<string, unknown>;
}
const broadcastAdapter = adapter as unknown as { broadcast(packet: BroadcastPacket, opts: BroadcastOptions): void };
const broadcast = broadcastAdapter.broadcast.bind(broadcastAdapter);
broadcastAdapter.broadcast = (packet, opts) => {
  const event = packet.data[0] as keyof ServerToClientEvents;
  const intent = intentEvents[event];
  if (!intent) return broadcast(packet, opts);
  const except = new Set([...opts.except, offRoom(intent)]);
  if (event === 'message:created' || event === 'message:updated') {
    // Sockets are only told apart by room on every worker, so messages must address people.
    const userIds = [...opts.rooms].map((room) => {
      if (!room.startsWith('user:')) throw new Error(`${event} sent to ${room}; only user rooms can be split by intent`);
      return room.slice('user:'.length);
    });
    const payload = packet.data[1] as { serverId: string | null; message: Message };
    const keeps = new Set([payload.message.author?.id, ...payload.message.mentionIds]);
    const send = (ids: string[], message: Message) => {
      if (ids.length === 0) return;
      broadcast(
        { type: packet.type, nsp: packet.nsp, data: [event, { ...payload, message }] },
        { rooms: new Set(ids.map(noContentRoom)), except, flags: opts.flags },
      );
    };
    send(userIds.filter((id) => keeps.has(id)), payload.message);
    send(userIds.filter((id) => !keeps.has(id)), stripContent(payload.message));
    // A new set: the adapter delivers locally only after publishing, reading the options then.
    return broadcast(packet, { ...opts, except: new Set([...except, offRoom('MESSAGE_CONTENT')]) });
  }
  broadcast(packet, { ...opts, except });
};

// Browsers always send Origin on cross-site requests; a mismatch with Host means another site
// is trying to open a socket with this user's cookies.
function isSameOrigin(req: IncomingMessage) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

export function attachRealtime(app: FastifyInstance) {
  io.attach(app.server);
  // The engine session id names the worker that holds it, so polling requests that land on another
  // worker are passed on to it.
  io.engine.generateId = () => `${env.API_WORKER_SLOT}.${randomBytes(15).toString('base64url')}`;
  passOnForeignSessions(app.server);
  // Where other workers pass on requests for this worker's sessions.
  const internal = createServer((req, res) => io.engine.handleRequest(req, res));
  internal.on('upgrade', (req, socket, head) => io.engine.handleUpgrade(req, socket, head));
  app.addHook(
    'onReady',
    () =>
      new Promise<void>((resolve, reject) => {
        internal.once('error', reject);
        internal.listen({ host: '127.0.0.1', port: internalPort(env.API_WORKER_SLOT), exclusive: true }, resolve);
      }),
  );

  io.use((socket, next) => {
    const cookies = app.parseCookie(socket.request.headers.cookie ?? '');
    const botToken: unknown = socket.handshake.auth.token;
    (typeof botToken === 'string' ? authenticateBot(botToken, socket.handshake.auth.intents) : authenticate(cookies[ACCESS_COOKIE])).then(
      (data) => {
        if (data instanceof Error) return next(data);
        socket.data = data;
        next();
      },
      (err: unknown) => {
        app.log.error({ err }, 'socket auth failed');
        next(new Error('INTERNAL'));
      },
    );
  });

  async function authenticate(token: string | undefined): Promise<SocketData | Error> {
    const session = await sessionFromAccessToken(app.jwt.access, token);
    if (!session) return new Error('UNAUTHORIZED');
    const block = accountBlock(session.user);
    if (block) return new Error(block.code);
    return socketData(session.userId, session.id);
  }

  // Bots have no session row; their sockets are dropped through the user room when the token changes.
  async function authenticateBot(token: string, rawIntents: unknown): Promise<SocketData | Error> {
    const bot = await botFromToken(token);
    if (!bot) return new Error('UNAUTHORIZED');
    const requestedIntents = rawIntents === undefined || rawIntents === null ? null : parseIntents(rawIntents);
    if (requestedIntents === null && rawIntents !== undefined && rawIntents !== null) return new Error('INVALID_INTENTS');
    if (requestedIntents !== null && (requestedIntents & ~allowedIntents(bot.botPrivilegedIntents)) !== 0) return new Error('DISALLOWED_INTENTS');
    return { ...(await socketData(bot.id, `bot:${bot.id}`)), botTokenHash: bot.botTokenHash ?? undefined, requestedIntents };
  }

  async function socketData(userId: string, sessionId: string): Promise<SocketData> {
    const memberships = await prisma.serverMember.findMany({ where: { userId }, select: { serverId: true } });
    return { userId, sessionId, serverIds: memberships.map((m) => m.serverId), typingAt: new Map() };
  }

  io.on('connection', (socket) => {
    const { userId, sessionId, serverIds } = socket.data;
    socket.join([userRoom(userId), sessionRoom(sessionId), ...serverIds.map(serverRoom)]);
    if (socket.data.botTokenHash) {
      sendReady(socket).catch((err: unknown) => app.log.error({ err, userId }, 'bot ready failed'));
    }
  });

  async function sendReady(socket: Parameters<Parameters<typeof io.on<'connection'>>[1]>[0]) {
    const bot = await prisma.user.findUniqueOrThrow({ where: { id: socket.data.userId } });
    const intents = effectiveIntents(socket.data.requestedIntents ?? null, bot.botPrivilegedIntents);
    applyIntentRooms(socket, intents);
    socket.emit('ready', {
      user: toPublicUser({ ...bot, tagServer: null }),
      application: { id: bot.id },
      serverIds: socket.data.serverIds,
      intents,
      recovered: socket.recovered,
    });
  }

  // Closing the transports (not disconnectSockets) lets clients see a dropped connection and
  // reconnect to the next API process; a server-side disconnect would make them give up.
  app.addHook('preClose', async () => {
    io.engine.close();
    internal.close();
  });
}

// Runs ahead of the engine's own listeners, which serve this worker's sessions and the rest of the API.
function passOnForeignSessions(server: HttpServer) {
  const onRequest = server.listeners('request') as ((req: IncomingMessage, res: ServerResponse) => void)[];
  const onUpgrade = server.listeners('upgrade') as ((req: IncomingMessage, socket: NetSocket, head: Buffer) => void)[];
  server.removeAllListeners('request');
  server.removeAllListeners('upgrade');
  server.on('request', (req: IncomingMessage, res: ServerResponse) => {
    const slot = sessionSlot(req.url);
    if (slot !== null && slot !== env.API_WORKER_SLOT) return forwardRequest(slot, req, res);
    for (const listener of onRequest) listener.call(server, req, res);
  });
  server.on('upgrade', (req: IncomingMessage, socket: NetSocket, head: Buffer) => {
    const slot = sessionSlot(req.url);
    if (slot !== null && slot !== env.API_WORKER_SLOT) return forwardUpgrade(slot, req, socket, head);
    for (const listener of onUpgrade) listener.call(server, req, socket, head);
  });
}

function applyIntentRooms(socket: { data: { userId: string }; join(room: string): unknown; leave(room: string): unknown }, effective: number) {
  const joined = new Set(intentRooms(socket.data.userId, effective));
  for (const room of [...intentNames.map(offRoom), noContentRoom(socket.data.userId)]) {
    if (joined.has(room)) socket.join(room);
    else socket.leave(room);
  }
}

// After the owner changed the privileged intents: open bot sockets switch to the new set at once.
export async function refreshBotIntents(botId: string, privileged: number) {
  for (const socket of await io.in(userRoom(botId)).fetchSockets()) {
    applyIntentRooms(socket, effectiveIntents(socket.data.requestedIntents ?? null, privileged));
  }
}

// Events only bots get (bans, audit log, invites, webhooks): to the bots of the server that have the permission.
export async function emitToBots<E extends keyof ServerToClientEvents>(
  serverId: string,
  permission: bigint | null,
  event: E,
  ...args: Parameters<ServerToClientEvents[E]>
) {
  const authz = await getAuthz(serverId);
  if (!authz) return;
  const bots = await prisma.user.findMany({ where: { isBot: true, id: { in: [...authz.members.keys()] } }, select: { id: true } });
  const rooms = bots.filter((bot) => permission === null || can(permissionsIn(authz, bot.id), permission)).map((bot) => userRoom(bot.id));
  if (rooms.length > 0) io.to(rooms).emit(event, ...args);
}

export const userRoom = (userId: string) => `user:${userId}`;
export const serverRoom = (serverId: string) => `server:${serverId}`;
const sessionRoom = (sessionId: string) => `session:${sessionId}`;

export function disconnectSession(sessionId: string) {
  io.in(sessionRoom(sessionId)).disconnectSockets(true);
}

// Everyone who can see this user: their own tabs, all their servers' rooms and their friends.
export async function userAudience(userId: string) {
  const [memberships, friendships] = await Promise.all([
    prisma.serverMember.findMany({ where: { userId }, select: { serverId: true } }),
    prisma.friendship.findMany({
      where: { status: 'ACCEPTED', OR: [{ userAId: userId }, { userBId: userId }] },
      select: { userAId: true, userBId: true },
    }),
  ]);
  return [
    userRoom(userId),
    ...memberships.map((m) => serverRoom(m.serverId)),
    ...friendships.map((f) => userRoom(f.userAId === userId ? f.userBId : f.userAId)),
  ];
}
