import {
  CONNECT_FOUR_COLUMNS,
  CONNECT_FOUR_ROWS,
  DRAW_CHOOSE_SECONDS,
  DRAW_PLAYERS_MAX,
  DRAW_REVEAL_SECONDS,
  DRAW_ROUNDS,
  DRAW_STROKES_MAX,
  DRAW_TURN_SECONDS,
  Permission,
  type ActivityAction,
  type ActivityResponse,
  type ConnectFourActivity,
  type DrawActivity,
  type DrawOp,
  type DrawStroke,
  type ChessSeen,
  type GamePrivate,
  type OkeyHidden,
  type PistiHidden,
  type TelephoneActivity,
  type TelephoneHidden,
  type WordsHidden,
  type SeatedActivity,
  type VoiceActivity,
  activityStartSchema,
  chessAct,
  chessFlag,
  chessNewGame,
  damaAct,
  damaNewGame,
  isSeated,
  mayResetActivity,
  okeyDeal,
  okeyMove,
  OKEY_SEATS,
  okey101Deal,
  okey101Move,
  type Okey101Activity,
  pistiDeal,
  pistiPlay,
  tavlaMove,
  TELEPHONE_PLAYERS_MAX,
  telephoneAdvance,
  telephoneBegin,
  telephoneMove,
  telephonePrompt,
  wordsLobby,
  wordsMove,
  wordsStart,
  tavlaNewRound,
} from '@sisoda/shared';
import { randomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { z } from 'zod';
import { redis } from './db.ts';
import { DRAW_WORDS } from './drawWords.ts';
import { can, getAuthz, isTimedOut, permissionsIn } from './permissions.ts';
import { io, userRoom } from './realtime.ts';
import { isParticipant, participantIds, roomKey, strokesKey, voiceTarget, type VoiceTarget } from './voice.ts';

// The running activity is the `activity` field of the room hash, so it ends with the room. What no
// viewer may see sits in `drawSecret` beside it (the drawer's words, card games' deck and hands),
// and the draw canvas in the strokes list.
const FIELD = 'activity';
const SECRET = 'drawSecret';

// Only the drawer sees it. next: where the turn order resumes after the drawer left the game mid-turn.
interface DrawSecret {
  choices: string[] | null;
  word: string | null;
  next?: number;
}
type Secret = DrawSecret | PistiHidden | ChessSeen | OkeyHidden | WordsHidden | TelephoneHidden;

// Kelime Ligi's dictionary, read on first use (lowercase, one word per line).
let turkishWords: Set<string> | null = null;
const isTurkishWord = (word: string) => {
  turkishWords ??= new Set(readFileSync(new URL('../data/turkish-words.txt', import.meta.url), 'utf8').split('\n'));
  return turkishWords.has(word);
};

// The part of a game only this player sees: their cards or tiles, or the telephone entry to work from.
function privateOf(activity: VoiceActivity, secret: Secret, userId: string): GamePrivate | null {
  if (activity.kind === 'telephone') return { kind: 'telephone', prompt: telephonePrompt(activity, secret as TelephoneHidden, userId) };
  if (!isSeated(activity)) return null;
  const seat = (activity.players as (string | null)[]).indexOf(userId);
  if (seat === -1) return null;
  if (activity.kind === 'pisti') return { kind: 'pisti', hand: (secret as PistiHidden).hands[seat as 0 | 1] };
  if (activity.kind === 'okey' || activity.kind === 'okey101') return { kind: activity.kind, hand: (secret as OkeyHidden).hands[seat] ?? [] };
  if (activity.kind === 'words') return { kind: 'words', hand: (secret as WordsHidden).racks[seat] ?? [] };
  return null;
}

function emitPrivate(activity: VoiceActivity, secret: Secret | null) {
  if (!secret || !('players' in activity)) return;
  for (const userId of activity.players as (string | null)[]) {
    const view = userId && privateOf(activity, secret, userId);
    if (view) io.to(userRoom(userId)).emit('activity:private', { channelId: activity.channelId, private: view });
  }
}

export type ActivityError = 'NOT_IN_CHANNEL' | 'NOT_FOUND' | 'FORBIDDEN' | 'TIMED_OUT' | 'NOT_PLAYER' | 'INVALID_MOVE' | 'INVALID_WORD' | 'CONFLICT';

// Strokes go to participants only; the drawer's secret only to the drawer.
export async function activityView(channelId: string, userId: string): Promise<ActivityResponse> {
  const [raw, secretRaw] = await redis.hmget(roomKey(channelId), FIELD, SECRET);
  const activity = raw ? (JSON.parse(raw) as VoiceActivity) : null;
  const view: ActivityResponse = { activity, now: new Date().toISOString() };
  if (activity && secretRaw && activity.kind !== 'draw') {
    const own = privateOf(activity, JSON.parse(secretRaw) as Secret, userId);
    if (own) view.private = own;
  }
  if ((activity?.kind !== 'draw' && activity?.kind !== 'whiteboard') || !(await isParticipant(channelId, userId))) return view;
  view.strokes = (await redis.lrange(strokesKey(channelId), 0, -1)).map((stroke) => JSON.parse(stroke) as DrawStroke);
  if (secretRaw && activity.kind === 'draw' && activity.drawer === userId) {
    const { choices, word } = JSON.parse(secretRaw) as DrawSecret;
    view.secret = { choices, word };
  }
  return view;
}

function emitActivity(channelId: string, target: Pick<VoiceTarget, 'serverId' | 'rooms'>, activity: VoiceActivity | null) {
  if (target.serverId) io.to(target.rooms).emit('activity:state', { serverId: target.serverId, channelId, activity });
}

// The user rooms of the voice room's participants; an empty list must not reach io.to, which would broadcast.
async function participantRooms(channelId: string, except?: string) {
  return (await participantIds(channelId)).filter((id) => id !== except).map(userRoom);
}

export async function clearActivity(channelId: string, target: Pick<VoiceTarget, 'serverId' | 'rooms'>) {
  const removed = await redis.hdel(roomKey(channelId), FIELD, SECRET);
  await redis.del(strokesKey(channelId));
  if (removed > 0) emitActivity(channelId, target, null);
}

// Server voice channels only, for someone connected to it who may use activities.
async function activityRoom(channelId: string, userId: string) {
  const target = await voiceTarget(channelId);
  if (!target || target.type !== 'VOICE' || !target.serverId) return 'NOT_FOUND' as const;
  if (!(await isParticipant(channelId, userId))) return 'NOT_IN_CHANNEL' as const;
  const authz = await getAuthz(target.serverId);
  if (!authz) return 'NOT_FOUND' as const;
  if (isTimedOut(authz.members.get(userId))) return 'TIMED_OUT' as const;
  if (!can(permissionsIn(authz, userId, channelId), Permission.USE_ACTIVITIES)) return 'FORBIDDEN' as const;
  return target;
}

// Writes only if the activity is still what was read, so two moves at once can't both land.
// ARGV[3] is keep, set or del for the secret; ARGV[5] = '1' clears the canvas.
const REPLACE_ACTIVITY = `
  local current = redis.call('HGET', KEYS[1], 'activity')
  if (current or '') ~= ARGV[1] then return 0 end
  redis.call('HSET', KEYS[1], 'activity', ARGV[2])
  if ARGV[3] == 'set' then
    redis.call('HSET', KEYS[1], 'drawSecret', ARGV[4])
  elseif ARGV[3] == 'del' then
    redis.call('HDEL', KEYS[1], 'drawSecret')
  end
  if ARGV[5] == '1' then redis.call('DEL', KEYS[2]) end
  return 1`;

const EMPTY_BOARD = '-'.repeat(CONNECT_FOUR_COLUMNS * CONNECT_FOUR_ROWS);

export async function startActivity(input: z.infer<typeof activityStartSchema>, userId: string): Promise<ActivityError | null> {
  const target = await activityRoom(input.channelId, userId);
  if (typeof target === 'string') return target;
  const base = { channelId: input.channelId, startedBy: userId };
  let activity: VoiceActivity;
  let secret: Secret | null = null;
  switch (input.kind) {
    case 'watch':
      activity = { ...base, kind: 'watch', videoId: input.videoId, playing: true, position: 0, updatedAt: new Date().toISOString(), updatedBy: userId };
      break;
    case 'connect4':
      activity = { ...base, kind: 'connect4', players: [userId, null], board: EMPTY_BOARD, turn: 0, winner: null, winLine: null, lastMove: null, score: [0, 0], round: 1 };
      break;
    case 'draw':
      activity = {
        ...base,
        kind: 'draw',
        language: input.language,
        players: [userId],
        scores: {},
        round: 0,
        rounds: DRAW_ROUNDS,
        drawer: null,
        phase: 'lobby',
        phaseEndsAt: null,
        hint: '',
        guessed: [],
        word: null,
      };
      break;
    case 'tavla':
      activity = { ...base, kind: 'tavla', players: [userId, null], score: [0, 0], round: 1, ...tavlaNewRound(1) };
      break;
    case 'pisti': {
      const { state, hidden } = pistiDeal(1, Math.random);
      activity = { ...base, kind: 'pisti', players: [userId, null], score: [0, 0], round: 1, ...state };
      secret = hidden;
      break;
    }
    case 'whiteboard':
      activity = { ...base, kind: 'whiteboard' };
      break;
    case 'telephone':
      activity = { ...base, kind: 'telephone', players: [userId], phase: 'lobby', step: 0, phaseEndsAt: null, done: [], reveal: null, shown: null };
      secret = { chains: [] };
      break;
    case 'words':
      activity = { ...base, kind: 'words', players: [userId, null, null, null], score: [0, 0, 0, 0], round: 1, ...wordsLobby() };
      secret = { bag: [], racks: [] };
      break;
    case 'okey': {
      const { state, hidden } = okeyDeal(1, Math.random);
      activity = { ...base, kind: 'okey', players: [userId, null, null, null], score: [0, 0, 0, 0], round: 1, ...state };
      secret = hidden;
      break;
    }
    case 'okey101': {
      const { state, hidden } = okey101Deal(0, Math.random);
      activity = { ...base, kind: 'okey101', players: [userId, null, null, null], rounds: input.rounds, sheet: [], score: [0, 0, 0, 0], round: 1, ...state };
      secret = hidden;
      break;
    }
    case 'dama':
      activity = { ...base, kind: 'dama', players: [userId, null], score: [0, 0], round: 1, ...damaNewGame() };
      break;
    case 'chess': {
      const { state, seen } = chessNewGame(input.minutes);
      activity = { ...base, kind: 'chess', players: [userId, null], score: [0, 0], round: 1, minutes: input.minutes, ...state };
      secret = seen;
      break;
    }
  }
  const key = roomKey(input.channelId);
  const write = redis.multi().hset(key, FIELD, JSON.stringify(activity));
  (secret ? write.hset(key, SECRET, JSON.stringify(secret)) : write.hdel(key, SECRET)).del(strokesKey(input.channelId));
  await write.exec();
  emitActivity(input.channelId, target, activity);
  emitPrivate(activity, secret);
  return null;
}

const DISCS = ['R', 'Y'] as const;
const DIRECTIONS = [
  [0, 1],
  [1, 0],
  [1, 1],
  [1, -1],
] as const;

// The next hand, or a new game after the last one. The deal passes on after a finish; a void hand
// is dealt again by the same dealer.
function okey101Next(current: Okey101Activity): Step {
  const over = current.round >= current.rounds;
  const dealer = current.result?.reason === 'finish' ? (current.dealer + 1) % OKEY_SEATS : current.dealer;
  const { state, hidden } = okey101Deal(over ? 0 : dealer, Math.random);
  const fresh = over ? { round: 1, sheet: [], score: [0, 0, 0, 0] } : { round: current.round + 1 };
  return { activity: { ...current, ...fresh, ...state }, secret: hidden };
}

// Every cell of each line of four or more through the disc just dropped.
function winLineAt(board: string, cell: number) {
  const row = Math.floor(cell / CONNECT_FOUR_COLUMNS);
  const column = cell % CONNECT_FOUR_COLUMNS;
  const line = new Set<number>();
  for (const [dr, dc] of DIRECTIONS) {
    const run = [cell];
    for (const sign of [1, -1]) {
      for (let r = row + dr * sign, c = column + dc * sign; r >= 0 && r < CONNECT_FOUR_ROWS && c >= 0 && c < CONNECT_FOUR_COLUMNS; r += dr * sign, c += dc * sign) {
        if (board[r * CONNECT_FOUR_COLUMNS + c] !== board[cell]) break;
        run.push(r * CONNECT_FOUR_COLUMNS + c);
      }
    }
    if (run.length >= 4) for (const c of run) line.add(c);
  }
  return line.size > 0 ? [...line].sort((a, b) => a - b) : null;
}

// What an action changes: the next activity (none for a wrong guess), the drawer's secret
// (undefined keeps it, null deletes it), whether the canvas starts over, and a game chat line.
interface Step {
  activity?: VoiceActivity;
  secret?: Secret | null;
  clearCanvas?: boolean;
  chat?: { userId: string; text: string } | { userId: string; correct: true };
}

const secondsFromNow = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString();
const msLeft = (activity: DrawActivity) => (activity.phaseEndsAt ? Date.parse(activity.phaseEndsAt) - Date.now() : 0);
const randomOf = <T>(items: readonly T[]) => items[Math.floor(Math.random() * items.length)];

function pickWords(language: DrawActivity['language']) {
  const pool = [...DRAW_WORDS[language]];
  const picked: string[] = [];
  while (picked.length < 3) picked.push(...pool.splice(Math.floor(Math.random() * pool.length), 1));
  return picked;
}

// "Ağaç", "agac" and "AĞAÇ " are the same guess; dotless ı folds to i so English words typed in caps match too.
const foldGuess = (text: string) =>
  text.trim().replace(/\s+/g, ' ').toLocaleLowerCase('tr-TR').normalize('NFD').replace(/\p{M}/gu, '').replace(/ı/g, 'i');

// The next drawer from turn-order position `from`, skipping players who left the voice room;
// passing the end starts the next round and passing the last round ends the game.
async function nextTurn(activity: DrawActivity, from: number, round: number): Promise<Step> {
  for (let i = from, tries = 0; tries <= activity.players.length; i++, tries++) {
    if (i >= activity.players.length) {
      i = 0;
      round++;
    }
    if (round > activity.rounds) break;
    const drawer = activity.players[i];
    if (drawer && (await isParticipant(activity.channelId, drawer))) {
      return {
        activity: { ...activity, round, drawer, phase: 'choosing', phaseEndsAt: secondsFromNow(DRAW_CHOOSE_SECONDS), hint: '', guessed: [], word: null },
        secret: { choices: pickWords(activity.language), word: null },
        clearCanvas: true,
      };
    }
  }
  return { activity: { ...activity, phase: 'over', drawer: null, phaseEndsAt: null }, secret: null };
}

function startDrawing(activity: DrawActivity, word: string): Step {
  return {
    activity: { ...activity, phase: 'drawing', hint: word.replace(/\S/g, '_'), guessed: [], phaseEndsAt: secondsFromNow(DRAW_TURN_SECONDS) },
    secret: { choices: null, word },
    clearCanvas: true,
  };
}

const reveal = (activity: DrawActivity, word: string | null): Step => ({
  activity: { ...activity, phase: 'reveal', word, phaseEndsAt: secondsFromNow(DRAW_REVEAL_SECONDS) },
});

// One hidden letter at half the turn and one more at three quarters; never the last one.
function revealLetters(activity: DrawActivity, word: string, left: number): Step | null {
  const passed = 1 - left / (DRAW_TURN_SECONDS * 1000);
  const due = passed >= 0.75 ? 2 : passed >= 0.5 ? 1 : 0;
  const hint = activity.hint.split('');
  const hidden = () => hint.flatMap((ch, i) => (ch === '_' ? [i] : []));
  const letters = word.replace(/\s/g, '').length;
  if (letters < 4) return null;
  let revealed = letters - hidden().length;
  if (revealed >= due) return null;
  while (revealed < due && hidden().length > 1) {
    const i = randomOf(hidden());
    if (i === undefined) break;
    hint[i] = word.charAt(i);
    revealed++;
  }
  return { activity: { ...activity, hint: hint.join('') } };
}

async function everyoneGuessed(activity: DrawActivity) {
  for (const id of activity.players) {
    if (id === activity.drawer || activity.guessed.includes(id)) continue;
    if (await isParticipant(activity.channelId, id)) return false;
  }
  return true;
}

// Joining and leaving telephone only between games, as the chains follow the order of players.
function telephoneSeat(current: TelephoneActivity, take: boolean, userId: string): Step | ActivityError | null {
  const own = current.players.includes(userId);
  if (current.phase !== 'lobby' && current.phase !== 'over') return 'INVALID_MOVE';
  if (take) {
    if (own) return null;
    if (current.players.length >= TELEPHONE_PLAYERS_MAX) return 'CONFLICT';
    return { activity: { ...current, players: [...current.players, userId] } };
  }
  if (!own) return 'NOT_PLAYER';
  return { activity: { ...current, players: current.players.filter((id) => id !== userId) } };
}

async function drawSeat(current: DrawActivity, secret: DrawSecret | null, take: boolean, userId: string): Promise<Step | ActivityError | null> {
  const own = current.players.indexOf(userId);
  if (take) {
    if (own !== -1) return null;
    if (current.players.length >= DRAW_PLAYERS_MAX) return 'CONFLICT';
    return { activity: { ...current, players: [...current.players, userId], scores: { ...current.scores, [userId]: current.scores[userId] ?? 0 } } };
  }
  if (own === -1) return 'NOT_PLAYER';
  const left: DrawActivity = { ...current, players: current.players.filter((id) => id !== userId) };
  let next = secret?.next;
  if (current.drawer === userId) next = own;
  else if (next !== undefined && own < next) next--;
  const keptSecret = next === secret?.next ? undefined : { choices: secret?.choices ?? null, word: secret?.word ?? null, next };
  if (current.drawer === userId && (current.phase === 'choosing' || current.phase === 'drawing')) {
    return { ...reveal(left, secret?.word ?? null), secret: keptSecret };
  }
  return { activity: left, secret: keptSecret };
}

// The next state, or an error when the action doesn't apply to the current activity.
async function nextStep(
  current: VoiceActivity,
  stored: Secret | null,
  action: Exclude<ActivityAction, { type: 'stop' }>,
  userId: string,
): Promise<Step | ActivityError | null> {
  const secret = current.kind === 'draw' ? (stored as DrawSecret | null) : null;
  switch (action.type) {
    case 'watch':
      if (current.kind !== 'watch') return 'NOT_FOUND';
      return {
        activity: {
          ...current,
          videoId: action.videoId ?? current.videoId,
          playing: action.playing,
          position: action.position,
          updatedAt: new Date().toISOString(),
          updatedBy: userId,
        },
      };
    case 'seat': {
      if (current.kind === 'draw') return drawSeat(current, secret, action.take, userId);
      if (current.kind === 'telephone') return telephoneSeat(current, action.take, userId);
      if (!isSeated(current)) return 'NOT_FOUND';
      const players = [...current.players] as SeatedActivity['players'];
      const own = players.indexOf(userId);
      if (!action.take) {
        if (own === -1) return 'NOT_PLAYER';
        players[own] = null;
        return { activity: { ...current, players } as SeatedActivity };
      }
      if (own !== -1) return null;
      // A seat left by someone who is no longer in the channel counts as free.
      let free = -1;
      for (const [seat, id] of players.entries()) {
        if (free === -1 && (id === null || !(await isParticipant(current.channelId, id)))) free = seat;
      }
      if (free === -1) return 'CONFLICT';
      players[free] = userId;
      return { activity: { ...current, players } as SeatedActivity };
    }
    case 'drop': {
      if (current.kind !== 'connect4') return 'NOT_FOUND';
      if (current.players[current.turn] !== userId) return 'NOT_PLAYER';
      if (current.players.includes(null) || current.winner !== null) return 'INVALID_MOVE';
      let cell = -1;
      for (let row = CONNECT_FOUR_ROWS - 1; row >= 0 && cell === -1; row--) {
        if (current.board[row * CONNECT_FOUR_COLUMNS + action.column] === '-') cell = row * CONNECT_FOUR_COLUMNS + action.column;
      }
      if (cell === -1) return 'INVALID_MOVE';
      const board = current.board.slice(0, cell) + DISCS[current.turn] + current.board.slice(cell + 1);
      const winLine = winLineAt(board, cell);
      const winner = winLine ? current.turn : board.includes('-') ? null : 'draw';
      const score = current.score.map((n, seat) => (winLine && seat === current.turn ? n + 1 : n)) as ConnectFourActivity['score'];
      const turn = winner === null ? (current.turn === 0 ? 1 : 0) : current.turn;
      return { activity: { ...current, board, turn, winner, winLine, lastMove: cell, score } };
    }
    case 'reset': {
      if (isSeated(current) && !mayResetActivity(current, userId)) return 'NOT_PLAYER';
      if (current.kind === 'chess') {
        if (!current.result) return 'INVALID_MOVE';
        const { state, seen } = chessNewGame(current.minutes);
        return { activity: { ...current, round: current.round + 1, ...state }, secret: seen };
      }
      if (current.kind === 'okey') {
        if (!current.result) return 'INVALID_MOVE';
        const { state, hidden } = okeyDeal(current.round + 1, Math.random);
        return { activity: { ...current, round: current.round + 1, ...state }, secret: hidden };
      }
      if (current.kind === 'okey101') {
        if (!current.result) return 'INVALID_MOVE';
        return okey101Next(current);
      }
      if (current.kind === 'dama') return current.result ? { activity: { ...current, round: current.round + 1, ...damaNewGame() } } : 'INVALID_MOVE';
      if (current.kind !== 'connect4' && current.kind !== 'tavla' && current.kind !== 'pisti') return 'NOT_FOUND';
      if (current.winner === null) return 'INVALID_MOVE';
      const round = current.round + 1;
      if (current.kind === 'tavla') return { activity: { ...current, round, ...tavlaNewRound(round) } };
      if (current.kind === 'pisti') {
        const { state, hidden } = pistiDeal(round, Math.random);
        return { activity: { ...current, round, ...state }, secret: hidden };
      }
      return { activity: { ...current, board: EMPTY_BOARD, round, turn: round % 2 === 1 ? 0 : 1, winner: null, winLine: null, lastMove: null } };
    }
    case 'tavla': {
      if (current.kind !== 'tavla') return 'NOT_FOUND';
      if (current.players[current.turn] !== userId) return 'NOT_PLAYER';
      if (current.players.includes(null)) return 'INVALID_MOVE';
      const next = tavlaMove(current, action.move, () => randomInt(1, 7));
      return next ? { activity: next } : 'INVALID_MOVE';
    }
    case 'pisti': {
      if (current.kind !== 'pisti') return 'NOT_FOUND';
      if (current.players[current.turn] !== userId) return 'NOT_PLAYER';
      if (current.players.includes(null) || !stored) return 'INVALID_MOVE';
      const next = pistiPlay(current, stored as PistiHidden, action.card);
      return next ? { activity: next.activity, secret: next.hidden } : 'INVALID_MOVE';
    }
    case 'chess': {
      if (current.kind !== 'chess') return 'NOT_FOUND';
      const seat = current.players.indexOf(userId);
      if (seat === -1) return 'NOT_PLAYER';
      if (current.players.includes(null) || !stored) return 'INVALID_MOVE';
      const next = chessAct(current, stored as ChessSeen, seat as 0 | 1, action.move, Date.now());
      return next ? { activity: next.activity, secret: next.seen } : 'INVALID_MOVE';
    }
    case 'begin': {
      if (current.kind === 'telephone') {
        if (!current.players.includes(userId)) return 'NOT_PLAYER';
        const next = telephoneBegin(current, Date.now());
        return next ? { activity: next.activity, secret: next.hidden } : 'INVALID_MOVE';
      }
      if (current.kind === 'words') {
        if (!current.players.includes(userId)) return 'NOT_PLAYER';
        if (current.phase === 'playing') return 'INVALID_MOVE';
        const next = wordsStart({ ...current, round: current.phase === 'over' ? current.round + 1 : current.round }, Math.random);
        return next ? { activity: next.activity, secret: next.hidden } : 'INVALID_MOVE';
      }
      if (current.kind !== 'draw') return 'NOT_FOUND';
      if (!current.players.includes(userId)) return 'NOT_PLAYER';
      if ((current.phase !== 'lobby' && current.phase !== 'over') || current.players.length < 2) return 'INVALID_MOVE';
      return nextTurn({ ...current, scores: Object.fromEntries(current.players.map((id) => [id, 0])), hint: '', word: null }, 0, 1);
    }
    case 'choose': {
      if (current.kind !== 'draw') return 'NOT_FOUND';
      if (current.drawer !== userId) return 'NOT_PLAYER';
      if (current.phase !== 'choosing') return 'INVALID_MOVE';
      const word = secret?.choices?.[action.index];
      if (!word) throw new Error('draw choices missing while choosing');
      return startDrawing(current, word);
    }
    case 'guess': {
      if (current.kind !== 'draw') return 'NOT_FOUND';
      if (!current.players.includes(userId) || current.drawer === userId) return 'NOT_PLAYER';
      if (current.phase !== 'drawing' || !current.drawer || current.guessed.includes(userId)) return 'INVALID_MOVE';
      const word = secret?.word;
      if (!word) throw new Error('draw word missing while drawing');
      const guess = foldGuess(action.text);
      const answer = foldGuess(word);
      if (guess !== answer) return guess.includes(answer) ? null : { chat: { userId, text: action.text } };
      const scores = { ...current.scores };
      scores[userId] = (scores[userId] ?? 0) + 50 + Math.round((250 * Math.max(0, msLeft(current))) / (DRAW_TURN_SECONDS * 1000));
      scores[current.drawer] = (scores[current.drawer] ?? 0) + 25;
      const next: DrawActivity = { ...current, scores, guessed: [...current.guessed, userId] };
      const chat = { userId, correct: true as const };
      return (await everyoneGuessed(next)) ? { ...reveal(next, word), chat } : { activity: next, chat };
    }
    case 'telephone': {
      if (current.kind !== 'telephone') return 'NOT_FOUND';
      if (!current.players.includes(userId)) return 'NOT_PLAYER';
      const next = stored ? telephoneMove(current, stored as TelephoneHidden, userId, action.move, Date.now()) : null;
      return next ? { activity: next.activity, secret: next.hidden } : 'INVALID_MOVE';
    }
    case 'words': {
      if (current.kind !== 'words') return 'NOT_FOUND';
      if (current.players[current.turn] !== userId || !current.inGame[current.turn]) return 'NOT_PLAYER';
      if (!stored) return 'INVALID_MOVE';
      const next = wordsMove(current, stored as WordsHidden, action.move, isTurkishWord, Math.random);
      if (next === 'INVALID_MOVE') return next;
      if ('invalid' in next) return 'INVALID_WORD';
      return { activity: next.activity, secret: next.hidden };
    }
    case 'okey': {
      if (current.kind !== 'okey') return 'NOT_FOUND';
      if (current.players[current.turn] !== userId) return 'NOT_PLAYER';
      if (current.players.includes(null) || !stored) return 'INVALID_MOVE';
      const next = okeyMove(current, stored as OkeyHidden, action.move);
      return next ? { activity: next.activity, secret: next.hidden } : 'INVALID_MOVE';
    }
    case 'okey101': {
      if (current.kind !== 'okey101') return 'NOT_FOUND';
      if (current.players[current.turn] !== userId) return 'NOT_PLAYER';
      if (current.players.includes(null) || !stored) return 'INVALID_MOVE';
      const next = okey101Move(current, stored as OkeyHidden, action.move);
      return next ? { activity: next.activity, secret: next.hidden } : 'INVALID_MOVE';
    }
    case 'dama': {
      if (current.kind !== 'dama') return 'NOT_FOUND';
      const seat = current.players.indexOf(userId);
      if (seat === -1) return 'NOT_PLAYER';
      if (current.players.includes(null)) return 'INVALID_MOVE';
      const next = damaAct(current, seat as 0 | 1, action.move);
      return next ? { activity: next } : 'INVALID_MOVE';
    }
    case 'advance': {
      if (current.kind === 'telephone') {
        const next = stored ? telephoneAdvance(current, stored as TelephoneHidden, Date.now()) : null;
        return next ? { activity: next.activity, secret: next.hidden } : null;
      }
      if (current.kind === 'chess') {
        const flagged = chessFlag(current, Date.now());
        return flagged ? { activity: flagged } : null;
      }
      if (current.kind !== 'draw') return 'NOT_FOUND';
      const left = msLeft(current);
      switch (current.phase) {
        case 'choosing': {
          if (left > 0) return null;
          const word = randomOf(secret?.choices ?? []);
          if (!word) throw new Error('draw choices missing while choosing');
          return startDrawing(current, word);
        }
        case 'drawing': {
          const word = secret?.word;
          if (!word) throw new Error('draw word missing while drawing');
          return left > 0 ? revealLetters(current, word, left) : reveal(current, word);
        }
        case 'reveal': {
          if (left > 0) return null;
          const at = current.drawer ? current.players.indexOf(current.drawer) : -1;
          return nextTurn(current, at === -1 ? (secret?.next ?? 0) : at + 1, current.round);
        }
        default:
          return null;
      }
    }
  }
}

export async function actOnActivity(action: ActivityAction, userId: string): Promise<ActivityError | null> {
  const { channelId } = action;
  const target = await activityRoom(channelId, userId);
  if (typeof target === 'string') return target;
  if (action.type === 'stop') {
    await clearActivity(channelId, target);
    return null;
  }
  // A lost race is retried on the fresh state, so a right guess isn't dropped because another landed first.
  for (let attempt = 0; attempt < 3; attempt++) {
    const [raw, secretRaw] = await redis.hmget(roomKey(channelId), FIELD, SECRET);
    if (!raw) return 'NOT_FOUND';
    const stored = secretRaw ? (JSON.parse(secretRaw) as Secret) : null;
    const step = await nextStep(JSON.parse(raw) as VoiceActivity, stored, action, userId);
    if (step === null || typeof step === 'string') return step;
    const { activity, secret, clearCanvas, chat } = step;
    if (activity) {
      const mode = secret === undefined ? 'keep' : secret === null ? 'del' : 'set';
      const replaced = await redis.eval(
        REPLACE_ACTIVITY,
        2,
        roomKey(channelId),
        strokesKey(channelId),
        raw,
        JSON.stringify(activity),
        mode,
        secret ? JSON.stringify(secret) : '',
        clearCanvas ? '1' : '0',
      );
      if (replaced !== 1) continue;
      emitActivity(channelId, target, activity);
      if (clearCanvas) {
        const rooms = await participantRooms(channelId);
        if (rooms.length > 0) io.to(rooms).emit('activity:draw', { channelId, op: 'clear' });
      }
      emitPrivate(activity, secret === undefined ? stored : secret);
      if (secret && activity.kind === 'draw' && activity.drawer && (activity.phase === 'choosing' || activity.phase === 'drawing')) {
        const { choices, word } = secret as DrawSecret;
        io.to(userRoom(activity.drawer)).emit('activity:secret', { channelId, choices, word });
      }
    }
    if (chat) {
      const rooms = await participantRooms(channelId);
      if (rooms.length > 0) io.to(rooms).emit('activity:chat', { channelId, ...chat });
    }
    return null;
  }
  return 'CONFLICT';
}

// Checked inside Redis so a stroke can't land on the next turn's canvas. On the whiteboard anyone
// draws (ARGV[5] is the stroke with its author), undo takes back the sender's own last stroke and
// only the starter clears; success there is 'BOARD'.
const DRAW_ON_CANVAS = `
  local raw = redis.call('HGET', KEYS[1], 'activity')
  if not raw then return 'NOT_FOUND' end
  local activity = cjson.decode(raw)
  if activity.kind == 'whiteboard' then
    if ARGV[2] == 'stroke' then
      if redis.call('LLEN', KEYS[2]) >= tonumber(ARGV[4]) then return 'INVALID_MOVE' end
      redis.call('RPUSH', KEYS[2], ARGV[5])
    elseif ARGV[2] == 'undo' then
      local strokes = redis.call('LRANGE', KEYS[2], 0, -1)
      for i = #strokes, 1, -1 do
        if cjson.decode(strokes[i]).by == ARGV[1] then
          redis.call('LSET', KEYS[2], i - 1, '-')
          redis.call('LREM', KEYS[2], 1, '-')
          return 'BOARD'
        end
      end
      return 'INVALID_MOVE'
    else
      if activity.startedBy ~= ARGV[1] then return 'NOT_PLAYER' end
      redis.call('DEL', KEYS[2])
    end
    return 'BOARD'
  end
  if activity.kind ~= 'draw' then return 'NOT_FOUND' end
  if activity.drawer ~= ARGV[1] then return 'NOT_PLAYER' end
  if activity.phase ~= 'drawing' then return 'INVALID_MOVE' end
  if ARGV[2] == 'stroke' then
    if redis.call('LLEN', KEYS[2]) >= tonumber(ARGV[4]) then return 'INVALID_MOVE' end
    redis.call('RPUSH', KEYS[2], ARGV[3])
  elseif ARGV[2] == 'undo' then
    redis.call('RPOP', KEYS[2])
  else
    redis.call('DEL', KEYS[2])
  end
  return 'OK'`;

export async function drawOnCanvas(op: DrawOp, userId: string): Promise<ActivityError | null> {
  const target = await activityRoom(op.channelId, userId);
  if (typeof target === 'string') return target;
  const result = (await redis.eval(
    DRAW_ON_CANVAS,
    2,
    roomKey(op.channelId),
    strokesKey(op.channelId),
    userId,
    op.op,
    op.op === 'stroke' ? JSON.stringify(op.stroke) : '',
    DRAW_STROKES_MAX,
    op.op === 'stroke' ? JSON.stringify({ ...op.stroke, by: userId }) : '',
  )) as ActivityError | 'OK' | 'BOARD';
  if (result !== 'OK' && result !== 'BOARD') return result;
  const rooms = await participantRooms(op.channelId, userId);
  const board = result === 'BOARD';
  const relayed = board && op.op === 'stroke' ? { ...op, stroke: { ...op.stroke, by: userId } } : board && op.op === 'undo' ? { ...op, by: userId } : op;
  if (rooms.length > 0) io.to(rooms).emit('activity:draw', relayed);
  return null;
}
