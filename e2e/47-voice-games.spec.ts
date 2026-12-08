import { createHash } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { AccessToken } from 'livekit-server-sdk';
import { io, type Socket } from 'socket.io-client';
import { admin, apiEnv, loginAs, member, redisCli, redisKeyExists, resetRateLimits } from './helpers';

// Drives connect four and draw and guess over the API and Socket.IO. Voice participants are
// registered through signed LiveKit webhooks, as LiveKit itself would, without real media.
test.describe.configure({ mode: 'serial' });

const outsider = { email: 'yabanci@ornek.test', password: 'yabanci-sifre-1' };

interface Player {
  page: Page;
  id: string;
  socket: Socket;
}
let host: Player;
let guest: Player;
// A server member who views the channel but is not in the voice room.
let viewer: Player;
let serverId = '';
let voiceId = '';

async function signedIn(browser: Browser, user: { email: string; password: string }): Promise<Player> {
  const page = await (await browser.newContext()).newPage();
  await loginAs(page, user);
  const id = (await (await page.request.get('/api/users/me')).json()).user.id as string;
  const cookies = await page.context().cookies();
  const socket = io('https://localhost:8443', {
    path: '/socket.io',
    transports: ['websocket'],
    rejectUnauthorized: false,
    extraHeaders: { cookie: cookies.map((c) => `${c.name}=${c.value}`).join('; ') },
  });
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', () => resolve());
    socket.once('connect_error', reject);
  });
  return { page, id, socket };
}

async function livekitEvent(page: Page, event: string, userId: string) {
  const body = JSON.stringify({ event, room: { name: voiceId }, participant: { identity: userId, sid: `PA_${userId.slice(0, 8)}` } });
  const token = new AccessToken(apiEnv('LIVEKIT_API_KEY'), apiEnv('LIVEKIT_API_SECRET'));
  token.sha256 = createHash('sha256').update(body).digest('base64');
  const response = await page.request.post('/api/livekit/webhook', {
    data: body,
    headers: { 'content-type': 'application/webhook+json', authorization: await token.toJwt() },
  });
  expect(response.status()).toBeLessThan(300);
}

const act = (player: Player, payload: Record<string, unknown>) =>
  player.socket.timeout(5000).emitWithAck('activity:action', { channelId: voiceId, ...payload });
const start = (player: Player, payload: Record<string, unknown>) =>
  player.socket.timeout(5000).emitWithAck('activity:start', { channelId: voiceId, ...payload });
const draw = (player: Player, payload: Record<string, unknown>) =>
  player.socket.timeout(5000).emitWithAck('activity:draw', { channelId: voiceId, ...payload });
const view = async (player: Player) => (await player.page.request.get(`/api/voice/${voiceId}/activity`)).json();

function nextEvent<T>(socket: Socket, event: string, match: (payload: T) => boolean = () => true) {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no ${event} within 5s`)), 5000);
    const handler = (payload: T) => {
      if (!match(payload)) return;
      clearTimeout(timer);
      socket.off(event, handler);
      resolve(payload);
    };
    socket.on(event, handler);
  });
}

// Moves the running game's deadline, as if that much time had passed.
function setDeadline(msFromNow: number) {
  const activity = JSON.parse(redisCli('HGET', `room:${voiceId}`, 'activity'));
  activity.phaseEndsAt = new Date(Date.now() + msFromNow).toISOString();
  redisCli('HSET', `room:${voiceId}`, 'activity', JSON.stringify(activity));
  return activity;
}

const stroke = { color: '#e5484d', size: 8, points: [10, 10, 500, 500, 900, 120] };

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  host = await signedIn(browser, admin);
  guest = await signedIn(browser, member);
  viewer = await signedIn(browser, outsider);
  const { server } = await (await host.page.request.post('/api/servers', { data: { name: 'Ses Oyunları' } })).json();
  serverId = server.id;
  voiceId = server.channels.find((c: { type: string }) => c.type === 'VOICE').id;
  const { invite } = await (await host.page.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })).json();
  for (const player of [guest, viewer]) {
    expect((await player.page.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
    // The socket joined its server rooms when it connected; reconnect so it sees the new server.
    player.socket.disconnect().connect();
    await new Promise<void>((resolve) => player.socket.once('connect', () => resolve()));
  }
  await livekitEvent(host.page, 'participant_joined', host.id);
  await livekitEvent(host.page, 'participant_joined', guest.id);
});

test.afterAll(async () => {
  await livekitEvent(host.page, 'participant_left', host.id);
  await livekitEvent(host.page, 'participant_left', guest.id);
  await host.page.request.delete(`/api/servers/${serverId}`);
  for (const player of [host, guest, viewer]) {
    player.socket.disconnect();
    await player.page.context().close();
  }
});

test('connect four: seats, turns, a full column and a win with its line and score', async () => {
  resetRateLimits();
  expect(await start(host, { kind: 'connect4' })).toBeNull();
  let { activity } = await view(viewer);
  expect(activity).toMatchObject({ kind: 'connect4', players: [host.id, null], board: '-'.repeat(42), turn: 0, score: [0, 0], round: 1, winLine: null, lastMove: null });

  // No moves while a seat is empty, and nobody outside the room may sit down.
  expect(await act(host, { type: 'drop', column: 0 })).toBe('INVALID_MOVE');
  expect(await act(viewer, { type: 'seat', take: true })).toBe('NOT_IN_CHANNEL');
  expect(await act(guest, { type: 'seat', take: true })).toBeNull();
  expect(await act(guest, { type: 'seat', take: true })).toBeNull();
  expect(await act(guest, { type: 'drop', column: 0 })).toBe('NOT_PLAYER');

  // Fill column 0 (R Y R Y R Y from the bottom), then it is full.
  for (let i = 0; i < 6; i++) expect(await act(i % 2 === 0 ? host : guest, { type: 'drop', column: 0 })).toBeNull();
  ({ activity } = await view(host));
  expect([0, 7, 14, 21, 28, 35].map((cell) => activity.board[cell]).join('')).toBe('YRYRYR');
  expect(activity.lastMove).toBe(0);
  expect(await act(host, { type: 'drop', column: 0 })).toBe('INVALID_MOVE');

  // Red fills the bottom row from column 2 to 5; yellow stacks three in column 6.
  for (const [player, column] of [
    [host, 2],
    [guest, 6],
    [host, 3],
    [guest, 6],
    [host, 4],
    [guest, 6],
  ] as const) {
    expect(await act(player, { type: 'drop', column })).toBeNull();
  }
  expect(await act(host, { type: 'reset' })).toBe('INVALID_MOVE');
  const won = nextEvent<{ activity: { winner: unknown } }>(guest.socket, 'activity:state', (p) => p.activity?.winner === 0);
  expect(await act(host, { type: 'drop', column: 5 })).toBeNull();
  ({ activity } = await won);
  expect(activity).toMatchObject({ winner: 0, winLine: [37, 38, 39, 40], lastMove: 40, score: [1, 0] });
  expect(await act(host, { type: 'drop', column: 1 })).toBe('INVALID_MOVE');

  // Someone watching from the room may not start the next round.
  await livekitEvent(host.page, 'participant_joined', viewer.id);
  expect(await act(viewer, { type: 'reset' })).toBe('NOT_PLAYER');
  await livekitEvent(host.page, 'participant_left', viewer.id);

  // The next round starts empty with yellow first and keeps the score.
  expect(await act(guest, { type: 'reset' })).toBeNull();
  ({ activity } = await view(guest));
  expect(activity).toMatchObject({ board: '-'.repeat(42), round: 2, turn: 1, winner: null, winLine: null, lastMove: null, score: [1, 0] });
  expect(await act(host, { type: 'drop', column: 3 })).toBe('NOT_PLAYER');
  expect(await act(guest, { type: 'drop', column: 3 })).toBeNull();

  expect(await act(guest, { type: 'seat', take: false })).toBeNull();
  ({ activity } = await view(host));
  expect(activity.players).toEqual([host.id, null]);
  expect(await act(guest, { type: 'seat', take: false })).toBe('NOT_PLAYER');
  expect(await act(host, { type: 'stop' })).toBeNull();
  expect((await view(host)).activity).toBeNull();
});

test('draw and guess: the word stays with the drawer, guesses score and the turn moves on', async () => {
  resetRateLimits();
  // Everything that reaches non-drawers, to check the word never leaks before the reveal.
  const seenByOthers: string[] = [];
  const record = (payload: unknown) => seenByOthers.push(JSON.stringify(payload));
  for (const event of ['activity:state', 'activity:secret', 'activity:chat', 'activity:draw']) guest.socket.on(event, record);
  viewer.socket.onAny((event: string, payload: unknown) => {
    if (event.startsWith('activity:')) seenByOthers.push(`${event} ${JSON.stringify(payload)}`);
  });
  const viewerGameEvents: string[] = [];
  for (const event of ['activity:secret', 'activity:chat', 'activity:draw']) viewer.socket.on(event, () => viewerGameEvents.push(event));
  const guestSecrets: unknown[] = [];
  guest.socket.on('activity:secret', (p: unknown) => guestSecrets.push(p));

  expect(await start(host, { kind: 'draw', language: 'tr' })).toBeNull();
  let { activity } = await view(host);
  expect(activity).toMatchObject({ kind: 'draw', language: 'tr', phase: 'lobby', players: [host.id], scores: {}, round: 0, rounds: 3, drawer: null, word: null, phaseEndsAt: null });
  expect(await act(host, { type: 'begin' })).toBe('INVALID_MOVE');
  expect(await act(viewer, { type: 'seat', take: true })).toBe('NOT_IN_CHANNEL');
  expect(await act(guest, { type: 'seat', take: true })).toBeNull();

  const choices = nextEvent<{ choices: string[]; word: null }>(host.socket, 'activity:secret');
  expect(await act(guest, { type: 'begin' })).toBeNull();
  const secret = await choices;
  expect(secret.choices).toHaveLength(3);
  expect(new Set(secret.choices).size).toBe(3);
  expect(secret.word).toBeNull();
  ({ activity } = await view(host));
  expect(activity).toMatchObject({ phase: 'choosing', round: 1, drawer: host.id, scores: { [host.id]: 0, [guest.id]: 0 } });
  expect((await view(host)).secret).toEqual({ choices: secret.choices, word: null });
  expect((await view(guest)).secret).toBeUndefined();

  // Only the drawer chooses; an early advance changes nothing.
  expect(await act(guest, { type: 'choose', index: 0 })).toBe('NOT_PLAYER');
  expect(await act(guest, { type: 'advance' })).toBeNull();
  expect((await view(guest)).activity.phase).toBe('choosing');
  const word = secret.choices[1];
  const chosen = nextEvent<{ choices: null; word: string }>(host.socket, 'activity:secret');
  expect(await act(host, { type: 'choose', index: 1 })).toBeNull();
  expect(await chosen).toMatchObject({ choices: null, word });
  ({ activity } = await view(guest));
  expect(activity).toMatchObject({ phase: 'drawing', word: null, guessed: [], hint: word.replace(/\S/g, '_') });
  expect((await view(guest)).secret).toBeUndefined();
  expect((await view(host)).secret).toEqual({ choices: null, word });

  // The canvas: only the drawer draws, the others get each op, and a late reader gets the strokes.
  expect(await draw(guest, { op: 'stroke', stroke })).toBe('NOT_PLAYER');
  expect(await draw(viewer, { op: 'stroke', stroke })).toBe('NOT_IN_CHANNEL');
  const relayed = nextEvent<{ op: string; stroke: unknown }>(guest.socket, 'activity:draw');
  expect(await draw(host, { op: 'stroke', stroke })).toBeNull();
  expect(await relayed).toEqual({ channelId: voiceId, op: 'stroke', stroke });
  expect(await draw(host, { op: 'stroke', stroke: { ...stroke, color: '#0090ff' } })).toBeNull();
  expect(await draw(host, { op: 'undo' })).toBeNull();
  expect(await draw(host, { op: 'stroke', stroke: { ...stroke, size: 36 } })).toBeNull();
  expect((await view(guest)).strokes).toEqual([stroke, { ...stroke, size: 36 }]);
  expect((await view(viewer)).strokes).toBeUndefined();

  // An early advance reveals no letter; past half the turn one letter shows.
  expect(await act(guest, { type: 'advance' })).toBeNull();
  expect((await view(guest)).activity.hint).toBe(word.replace(/\S/g, '_'));
  const deadlineSetAt = Date.now();
  setDeadline(30_000);
  expect(await act(guest, { type: 'advance' })).toBeNull();
  const hint: string = (await view(guest)).activity.hint;
  const shown = [...hint].flatMap((ch, i) => (ch === '_' || ch === ' ' ? [] : [i]));
  expect(shown).toHaveLength(word.replace(/\s/g, '').length >= 4 ? 1 : 0);
  for (const i of shown) expect(hint[i]).toBe(word[i]);

  // Wrong guesses reach the game chat; one containing the word never does.
  expect(await act(host, { type: 'guess', text: 'kendi kelimem' })).toBe('NOT_PLAYER');
  expect(await act(viewer, { type: 'guess', text: 'bilmem' })).toBe('NOT_IN_CHANNEL');
  const chat = nextEvent<{ userId: string; text?: string; correct?: true }>(host.socket, 'activity:chat');
  expect(await act(guest, { type: 'guess', text: `${word} mi` })).toBeNull();
  expect(await act(guest, { type: 'guess', text: 'bambaşka bir şey' })).toBeNull();
  expect(await chat).toEqual({ channelId: voiceId, userId: guest.id, text: 'bambaşka bir şey' });

  // No accents, other case: still right. The only guesser guessing ends the turn at once.
  const folded = word.normalize('NFD').replace(/\p{M}/gu, '').replace(/ı/g, 'i').toUpperCase();
  const correct = nextEvent<{ userId: string; correct?: true }>(host.socket, 'activity:chat');
  expect(await act(guest, { type: 'guess', text: `  ${folded}  ` })).toBeNull();
  expect(await correct).toEqual({ channelId: voiceId, userId: guest.id, correct: true });
  ({ activity } = await view(viewer));
  expect(activity).toMatchObject({ phase: 'reveal', word, guessed: [guest.id] });
  const remaining = (30_000 - (Date.now() - deadlineSetAt)) / 1000;
  expect(activity.scores[guest.id]).toBeGreaterThanOrEqual(50 + Math.round((250 * remaining) / 80));
  expect(activity.scores[guest.id]).toBeLessThanOrEqual(50 + Math.round((250 * 30) / 80));
  expect(activity.scores[host.id]).toBe(25);
  expect(await act(guest, { type: 'guess', text: 'tekrar' })).toBe('INVALID_MOVE');

  // Before the reveal, nothing a non-drawer received or read named the word.
  const revealedAt = seenByOthers.findIndex((line) => line.includes('"phase":"reveal"'));
  expect(revealedAt).toBeGreaterThan(-1);
  for (const line of seenByOthers.slice(0, revealedAt)) expect(line).not.toContain(`"${word}"`);
  expect(guestSecrets).toEqual([]);

  // The reveal waits for its deadline; then the guest draws on a clean canvas.
  expect(await act(host, { type: 'advance' })).toBeNull();
  expect((await view(host)).activity.phase).toBe('reveal');
  setDeadline(-1000);
  const guestChoices = nextEvent<{ choices: string[] }>(guest.socket, 'activity:secret');
  expect(await act(host, { type: 'advance' })).toBeNull();
  const next = await guestChoices;
  expect(next.choices).toHaveLength(3);
  ({ activity } = await view(host));
  expect(activity).toMatchObject({ phase: 'choosing', round: 1, drawer: guest.id, guessed: [], word: null, hint: '' });
  expect((await view(host)).strokes).toEqual([]);
  expect((await view(host)).secret).toBeUndefined();

  // Choosing past its deadline picks one of the words.
  setDeadline(-1000);
  const picked = nextEvent<{ word: string }>(guest.socket, 'activity:secret');
  expect(await act(host, { type: 'advance' })).toBeNull();
  expect(next.choices).toContain((await picked).word);
  expect((await view(guest)).activity.phase).toBe('drawing');
  expect(await draw(guest, { op: 'stroke', stroke })).toBeNull();
  expect(redisKeyExists(`strokes:${voiceId}`)).toBe(true);

  // The drawer leaving the game ends the turn.
  expect(await act(guest, { type: 'seat', take: false })).toBeNull();
  ({ activity } = await view(host));
  expect(activity).toMatchObject({ phase: 'reveal', players: [host.id] });
  expect(await act(guest, { type: 'seat', take: true })).toBeNull();
  expect((await view(host)).activity.players).toEqual([host.id, guest.id]);

  // Viewers outside the room never got the canvas, the chat or a secret.
  expect(viewerGameEvents).toEqual([]);

  expect(await draw(guest, { op: 'clear' })).toBe('INVALID_MOVE');
  expect(await act(host, { type: 'stop' })).toBeNull();
  expect(redisKeyExists(`strokes:${voiceId}`)).toBe(false);
  expect(redisCli('HEXISTS', `room:${voiceId}`, 'drawSecret')).toBe('0');
});
