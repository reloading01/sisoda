import { z } from 'zod';
import type { PublicUser } from './auth.js';
import { hasPermission, Permission } from './permissions.js';
import type { ChessEnd, ChessPosition } from './games/chess.js';
import type { DamaColor, DamaMove } from './games/dama.js';
import type { PistiTally } from './games/pisti.js';
import type { TavlaBoard, TavlaStep } from './games/tavla.js';

export interface VoiceParticipant {
  user: PublicUser;
  muted: boolean;
  deafened: boolean;
  // Set by a moderator; the participant can't undo it.
  serverMuted: boolean;
  serverDeafened: boolean;
  camera: boolean;
  screen: boolean;
  joinedAt: string;
  // The participant's "let others clip me" setting; clients leave them out of clips when false.
  allowClips: boolean;
}

export interface VoiceChannelState {
  channelId: string;
  participants: VoiceParticipant[];
  // Set by a member with SET_VOICE_CHANNEL_STATUS; cleared when the room empties.
  status: string | null;
  // When the room last went from empty to occupied; null while empty.
  activeSince: string | null;
}

export const VOICE_STATUS_MAX = 100;
// Control and invisible format characters would allow blank or look-alike text; an empty status clears it.
export const voiceStatusSchema = z.object({
  status: z
    .string()
    .transform((text) => text.replace(/[\p{Cc}\p{Cf}]/gu, '').trim())
    .pipe(z.string().max(VOICE_STATUS_MAX, { error: `Durum en fazla ${VOICE_STATUS_MAX} karakter olabilir.` }))
    .transform((text) => text || null)
    .nullable(),
});

// POST /api/voice/:channelId/token. Every client encrypts media end to end; a client that can't
// (an outdated app) is refused, since its media would be unreadable for everyone else in the room.
// e2ee: the client can encrypt; required only while the server has encryption on (VoiceTokenResponse.e2ee).
export const voiceTokenSchema = z.object({ e2ee: z.boolean().optional() });

// End-to-end encryption: one random room key per LiveKit room, held only by the participants.
// Each connection makes an X25519 key pair and sends its public key with e2ee:hello; a participant
// holding the room key answers with e2ee:key, the room key sealed with AES-256-GCM under
// HKDF-SHA256(X25519 shared secret, salt = channel id, info = E2EE_INFO). The API only relays.
export const E2EE_INFO = 'sisoda-e2ee-v1';
const base64 = (bytes: number) =>
  z
    .string()
    .length(Math.ceil(bytes / 3) * 4)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/);
// The oldest key wins when two were made at once: createdAt (ms), then keyId.
export const e2eeKeyIdSchema = z.string().regex(/^[0-9a-f]{16}$/);
export const e2eeHelloSchema = z.object({ channelId: z.uuid(), publicKey: base64(32) });
export const e2eeKeySchema = z.object({
  channelId: z.uuid(),
  to: z.uuid(),
  publicKey: base64(32),
  iv: base64(12),
  // 32 key bytes and the 16-byte GCM tag.
  sealed: base64(48),
  createdAt: z.int().positive(),
  keyId: e2eeKeyIdSchema,
});
export type E2eeKeyPayload = z.infer<typeof e2eeKeySchema>;
export type E2eeKeyMessage = Omit<E2eeKeyPayload, 'to'> & { from: string };

// Additional data of the sealed key: binds it to the room, both people and the key's identity.
export const e2eeAad = (m: { channelId: string; from: string; to: string; createdAt: number; keyId: string }) =>
  `${E2EE_INFO}|${m.channelId}|${m.from}|${m.to}|${m.createdAt}|${m.keyId}`;

// Ten digits from SHA-256 of the room key, shown to participants so they can compare it out of band:
// everyone with the same code has the same key, so nobody in between swapped it.
export function e2eeCode(digest: Uint8Array) {
  let value = 0;
  for (const byte of digest.subarray(0, 5)) value = value * 256 + byte;
  const digits = String(value % 10_000_000_000).padStart(10, '0');
  return `${digits.slice(0, 5)} ${digits.slice(5)}`;
}

// Activities in a server voice channel: one at a time, run by the API in Redis and shown to the
// channel's viewers. Anyone connected with USE_ACTIVITIES may start, control or stop it.
export const YOUTUBE_VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
export interface WatchActivity {
  kind: 'watch';
  channelId: string;
  startedBy: string;
  videoId: string;
  playing: boolean;
  // Seconds into the video at updatedAt; while playing, clients add the time since.
  position: number;
  updatedAt: string;
  updatedBy: string;
}

// Four in a row on a 7x6 board; seat 0 plays red ('R') and moves first in odd rounds.
export const CONNECT_FOUR_COLUMNS = 7;
export const CONNECT_FOUR_ROWS = 6;
export interface ConnectFourActivity {
  kind: 'connect4';
  channelId: string;
  startedBy: string;
  // Red, then yellow; null while the seat is free.
  players: [string | null, string | null];
  // 42 cells, row by row from the top: '-' empty, 'R' or 'Y'.
  board: string;
  turn: 0 | 1;
  winner: 0 | 1 | 'draw' | null;
  // The four (or more) winning cells, for highlighting.
  winLine: number[] | null;
  // The cell of the last disc, so clients animate only that drop.
  lastMove: number | null;
  // Rounds won by each seat since the game started.
  score: [number, number];
  round: number;
}

// Draw and guess: players take turns drawing a word the others guess in the game chat.
export const DRAW_PLAYERS_MAX = 12;
export const DRAW_CHOOSE_SECONDS = 15;
export const DRAW_TURN_SECONDS = 80;
export const DRAW_REVEAL_SECONDS = 6;
export const DRAW_ROUNDS = 3;
export const DRAW_GUESS_MAX_LENGTH = 60;
export interface DrawActivity {
  kind: 'draw';
  channelId: string;
  startedBy: string;
  language: 'tr' | 'en';
  // Turn order; joining is possible until the game ends.
  players: string[];
  scores: Record<string, number>;
  // 1-based; every player draws once per round.
  round: number;
  rounds: number;
  drawer: string | null;
  phase: 'lobby' | 'choosing' | 'drawing' | 'reveal' | 'over';
  // When the current phase ends; any participant may then send `advance`.
  phaseEndsAt: string | null;
  // The word with unrevealed letters as '_' (spaces kept), so everyone sees its shape.
  hint: string;
  // Who guessed the current word, in order.
  guessed: string[];
  // Shown to everyone only in reveal and over; the drawer gets it through activity:secret.
  word: string | null;
}
// Tavla: seat 0 plays white and starts odd rounds. dice: the roll of the player on turn (null
// until they roll); left: the dice not played yet.
export interface TavlaActivity {
  kind: 'tavla';
  channelId: string;
  startedBy: string;
  players: [string | null, string | null];
  board: TavlaBoard;
  turn: 0 | 1;
  dice: [number, number] | null;
  left: number[];
  // The steps played since the last roll, kept for the other player to see until they roll.
  moved: TavlaStep[];
  // A roll that had no legal move, so the turn passed.
  passed: { seat: 0 | 1; dice: [number, number] } | null;
  winner: 0 | 1 | null;
  // What the finished round was worth: 2 for a mars.
  points: number;
  score: [number, number];
  round: number;
}

// Pişti for two. Cards are suit letter and rank ('C2', 'D10', 'HJ'); hands stay with the API and
// each player gets their own through activity:private.
export interface PistiActivity {
  kind: 'pisti';
  channelId: string;
  startedBy: string;
  players: [string | null, string | null];
  dealer: 0 | 1;
  turn: 0 | 1;
  // The face-up cards on the table, bottom first; faceDown more lie under them from the deal.
  pile: string[];
  faceDown: number;
  deck: number;
  hands: [number, number];
  taken: [number, number];
  // Pişti points so far this hand.
  pisti: [number, number];
  lastTake: { seat: 0 | 1; cards: number; pisti: number } | null;
  // Once the hand is over.
  result: [PistiTally, PistiTally] | null;
  winner: 0 | 1 | 'draw' | null;
  // Points over all hands.
  score: [number, number];
  round: number;
}

export interface ChessResult {
  // null for a draw.
  winner: 0 | 1 | null;
  reason: ChessEnd | 'resign' | 'time' | 'agreement';
}
export const CHESS_MINUTES = [0, 3, 5, 10, 15] as const;
// Chess: seat 0 plays white in odd rounds. clock: milliseconds left per seat when the side to move
// started thinking at `since` (null until the first move); null for a game without clocks.
export interface ChessActivity {
  kind: 'chess';
  channelId: string;
  startedBy: string;
  players: [string | null, string | null];
  minutes: number;
  position: ChessPosition;
  // The game so far in algebraic notation.
  moves: string[];
  lastMove: { from: number; to: number } | null;
  result: ChessResult | null;
  // The seat offering a draw; the other accepts by offering too.
  drawOffer: 0 | 1 | null;
  clock: { ms: [number, number]; since: string | null } | null;
  // Wins count 1, draws a half to each.
  score: [number, number];
  round: number;
}

// Turkish draughts: seat 0 plays white in odd rounds and white moves first.
export interface DamaActivity {
  kind: 'dama';
  channelId: string;
  startedBy: string;
  players: [string | null, string | null];
  board: string;
  turn: DamaColor;
  lastMove: DamaMove | null;
  // blocked: the loser has no piece or no move left; material: a lone king against a lone piece.
  result: { winner: 0 | 1 | null; reason: 'blocked' | 'material' | 'quiet' | 'resign' | 'agreement' } | null;
  drawOffer: 0 | 1 | null;
  // Moves in a row without a capture or a man moving.
  quiet: number;
  score: [number, number];
  round: number;
}

// Okey for four; play waits until all four seats are taken. Tiles are like 'r13a' (see okey.ts);
// each player gets their own rack through activity:private.
export interface OkeyActivity {
  kind: 'okey';
  channelId: string;
  startedBy: string;
  players: (string | null)[];
  dealer: number;
  turn: number;
  // Draw from the pile or take the previous seat's last discard, then discard (or finish).
  phase: 'draw' | 'discard';
  indicator: string;
  // Each seat's discards, oldest first; the next seat may take the last one.
  discards: string[][];
  pile: number;
  hands: number[];
  // winner null: the pile ran out. tiles: the winner's finished rack, shown to everyone.
  result: { winner: number | null; points: number; pairs: boolean; okeyDiscard: boolean; tiles: string[] } | null;
  score: number[];
  round: number;
}

export const OKEY101_ROUNDS = [3, 5, 7, 9, 11] as const;
// A set, run or pair on the 101 table; runs keep their tiles from low to high, so an okey's place
// in it is fixed.
export interface Okey101Meld {
  owner: number;
  kind: 'set' | 'run' | 'pair';
  tiles: string[];
}
// 101 Okey for four (see okey101.ts). Racks stay with the API and reach their owner through
// activity:private; opened melds lie on the table for everyone.
export interface Okey101Activity {
  kind: 'okey101';
  channelId: string;
  startedBy: string;
  players: (string | null)[];
  dealer: number;
  turn: number;
  // Draw from the pile or take the previous seat's last discard, then lay down and discard.
  phase: 'draw' | 'play';
  indicator: string;
  discards: string[][];
  pile: number;
  hands: number[];
  melds: Okey101Meld[];
  // How each seat opened this hand, and with how many points or pairs.
  opened: ('melds' | 'pairs' | null)[];
  openedWith: number[];
  // The discard taken this turn: it must go into a meld before the turn ends.
  taken: string | null;
  // Whether the seat on turn laid anything down this turn, and whether that was its opening.
  laid: boolean;
  justOpened: boolean;
  // 101 per okey discarded or per discard that fitted a meld on the table, this hand.
  penalties: number[];
  // reason pile: no tile left to draw; allPairs: all four opened with pairs. points: this hand's
  // score per seat (the winner's is negative); left: every rack at the end.
  result: {
    winner: number | null;
    reason: 'finish' | 'pile' | 'allPairs';
    okeyDiscard: boolean;
    direct: boolean;
    points: number[];
    left: string[][];
  } | null;
  rounds: number;
  // One row of points per finished hand; score is their sum, and the lowest total wins.
  sheet: number[][];
  score: number[];
  round: number;
}

// Kelime Ligi for 2 to 4: the seated players when `begin` is sent play until someone goes out
// or six turns in a row score nothing. board: 225 uppercase letters or '' (blanks lists the cells
// holding a blank tile); points: this game, score: games won.
export interface WordsActivity {
  kind: 'words';
  channelId: string;
  startedBy: string;
  players: (string | null)[];
  phase: 'lobby' | 'playing' | 'over';
  board: string[];
  blanks: number[];
  inGame: boolean[];
  turn: number;
  bag: number;
  racks: number[];
  points: number[];
  lastMove: { seat: number; kind: 'place' | 'pass' | 'swap'; words: string[]; points: number; cells: number[] } | null;
  scoreless: number;
  result: { winners: number[] } | null;
  score: number[];
  round: number;
}

// A shared whiteboard: everyone in the room draws on the canvas; only the starter clears it.
export interface WhiteboardActivity {
  kind: 'whiteboard';
  channelId: string;
  startedBy: string;
}

// One link of a telephone chain: a text (prompt or guess) or a drawing.
export interface TelephoneEntry {
  by: string;
  text: string | null;
  strokes: DrawStroke[] | null;
}
// Çizip devam ettirme. Chains stay with the API until the reveal, which shows them one entry at a
// time in `shown`; players get the entry they work from through activity:private.
export interface TelephoneActivity {
  kind: 'telephone';
  channelId: string;
  startedBy: string;
  // In order; joining and leaving only between games.
  players: string[];
  phase: 'lobby' | 'write' | 'draw' | 'guess' | 'reveal' | 'over';
  step: number;
  phaseEndsAt: string | null;
  // Who handed in this step.
  done: string[];
  reveal: { chain: number; entry: number } | null;
  shown: TelephoneEntry | null;
}

export type VoiceActivity =
  | WhiteboardActivity
  | TelephoneActivity
  | WatchActivity
  | ConnectFourActivity
  | DrawActivity
  | TavlaActivity
  | PistiActivity
  | ChessActivity
  | DamaActivity
  | OkeyActivity
  | Okey101Activity
  | WordsActivity;

// What only one player of a game may see, sent to them alone.
export type GamePrivate = { kind: 'pisti' | 'okey' | 'okey101' | 'words'; hand: string[] } | { kind: 'telephone'; prompt: TelephoneEntry | null };
// Games with a fixed number of seats: a seat left by someone who is no longer in the voice room
// may be taken by anyone, and the game goes on from that seat.
export type SeatedActivity =
  | ConnectFourActivity
  | TavlaActivity
  | PistiActivity
  | ChessActivity
  | DamaActivity
  | OkeyActivity
  | Okey101Activity
  | WordsActivity;
const seatedKinds: string[] = ['connect4', 'tavla', 'pisti', 'chess', 'dama', 'okey', 'okey101', 'words'] satisfies SeatedActivity['kind'][];
export const isSeated = (activity: VoiceActivity): activity is SeatedActivity => seatedKinds.includes(activity.kind);
// The next round is for the players, not the audience.
export const mayResetActivity = (activity: VoiceActivity, userId: string) => isSeated(activity) && activity.players.includes(userId);


// A stroke on the draw canvas; points are x,y pairs scaled to 0..1000 of the canvas.
export const DRAW_COLORS = ['#1c232b', '#ffffff', '#e5484d', '#f76b15', '#ffc53d', '#46a758', '#0090ff', '#8e4ec6', '#a18072'] as const;
export const DRAW_SIZES = [3, 8, 18, 36] as const;
export const DRAW_STROKES_MAX = 2000;
export const drawStrokeSchema = z.object({
  color: z.enum(DRAW_COLORS),
  size: z.union([z.literal(3), z.literal(8), z.literal(18), z.literal(36)]),
  points: z.array(z.int().min(0).max(1000)).min(2).max(400),
});
// by: who drew it, on the shared whiteboard; the API sets it.
export type DrawStroke = z.infer<typeof drawStrokeSchema> & { by?: string };
// Only the drawer, while drawing: add a stroke (sent in chunks while the pointer moves), undo the last one, or clear.
export const drawOpSchema = z.discriminatedUnion('op', [
  z.object({ channelId: z.uuid(), op: z.literal('stroke'), stroke: drawStrokeSchema }),
  z.object({ channelId: z.uuid(), op: z.literal('undo') }),
  z.object({ channelId: z.uuid(), op: z.literal('clear') }),
]);
export type DrawOp = z.infer<typeof drawOpSchema>;

// GET /api/voice/:channelId/activity. strokes: the draw canvas so far (participants only);
// secret: the asker's own word choices or word while they are the drawer.
export interface ActivityResponse {
  activity: VoiceActivity | null;
  now: string;
  strokes?: DrawStroke[];
  secret?: { choices: string[] | null; word: string | null };
  private?: GamePrivate;
}

export const activityStartSchema = z.discriminatedUnion('kind', [
  z.object({ channelId: z.uuid(), kind: z.literal('watch'), videoId: z.string().regex(YOUTUBE_VIDEO_ID) }),
  z.object({ channelId: z.uuid(), kind: z.literal('connect4') }),
  z.object({ channelId: z.uuid(), kind: z.literal('draw'), language: z.enum(['tr', 'en']) }),
  z.object({ channelId: z.uuid(), kind: z.literal('tavla') }),
  z.object({ channelId: z.uuid(), kind: z.literal('pisti') }),
  z.object({ channelId: z.uuid(), kind: z.literal('chess'), minutes: z.union(CHESS_MINUTES.map((m) => z.literal(m))) }),
  z.object({ channelId: z.uuid(), kind: z.literal('dama') }),
  z.object({ channelId: z.uuid(), kind: z.literal('okey') }),
  z.object({ channelId: z.uuid(), kind: z.literal('okey101'), rounds: z.union(OKEY101_ROUNDS.map((n) => z.literal(n))) }),
  z.object({ channelId: z.uuid(), kind: z.literal('words') }),
  z.object({ channelId: z.uuid(), kind: z.literal('telephone') }),
  z.object({ channelId: z.uuid(), kind: z.literal('whiteboard') }),
]);
export const telephoneMoveSchema = z.discriminatedUnion('do', [
  z.object({ do: z.literal('write'), text: z.string().trim().max(80) }),
  z.object({ do: z.literal('draw'), strokes: z.array(drawStrokeSchema).max(300) }),
  z.object({ do: z.literal('next') }),
]);
export const wordsLetterSchema = z.enum(['A', 'B', 'C', 'Ç', 'D', 'E', 'F', 'G', 'Ğ', 'H', 'I', 'İ', 'J', 'K', 'L', 'M', 'N', 'O', 'Ö', 'P', 'R', 'S', 'Ş', 'T', 'U', 'Ü', 'V', 'Y', 'Z']);
export const wordsMoveSchema = z.discriminatedUnion('do', [
  z.object({
    do: z.literal('place'),
    tiles: z.array(z.object({ index: z.int().min(0).max(224), letter: wordsLetterSchema, blank: z.boolean() })).min(1).max(7),
  }),
  z.object({ do: z.literal('swap'), tiles: z.array(z.union([wordsLetterSchema, z.literal('?')])).min(1).max(7) }),
  z.object({ do: z.literal('pass') }),
]);
const okeyTileSchema = z.string().regex(/^([rybk](1[0-3]|[1-9])|x)[ab]$/);
export const okeyMoveSchema = z.discriminatedUnion('do', [
  z.object({ do: z.literal('draw'), from: z.enum(['pile', 'discard']) }),
  z.object({ do: z.literal('discard'), tile: okeyTileSchema }),
  z.object({ do: z.literal('finish'), tile: okeyTileSchema }),
]);
const okey101TilesSchema = z.array(okeyTileSchema).min(2).max(13);
export const okey101MoveSchema = z.discriminatedUnion('do', [
  z.object({ do: z.literal('draw'), from: z.enum(['pile', 'discard']) }),
  // Put a taken discard back when it can't be used.
  z.object({ do: z.literal('return') }),
  z.object({ do: z.literal('open'), melds: z.array(okey101TilesSchema).min(1).max(11) }),
  z.object({ do: z.literal('meld'), tiles: okey101TilesSchema }),
  z.object({ do: z.literal('add'), meld: z.int().min(0).max(60), tile: okeyTileSchema }),
  z.object({ do: z.literal('discard'), tile: okeyTileSchema }),
]);
const chessSquareSchema = z.int().min(0).max(63);
export const damaMoveSchema = z.discriminatedUnion('do', [
  z.object({ do: z.literal('move'), path: z.array(chessSquareSchema).min(2).max(17) }),
  z.object({ do: z.literal('resign') }),
  z.object({ do: z.literal('draw') }),
]);
export const chessMoveSchema = z.discriminatedUnion('do', [
  z.object({ do: z.literal('move'), from: chessSquareSchema, to: chessSquareSchema, promotion: z.enum(['q', 'r', 'b', 'n']).optional() }),
  z.object({ do: z.literal('resign') }),
  z.object({ do: z.literal('draw') }),
]);
export const cardSchema = z.string().regex(/^[SHDC](A|[2-9]|10|J|Q|K)$/);
const tavlaPoint = z.int().min(0).max(23);
export const tavlaMoveSchema = z.discriminatedUnion('do', [
  z.object({ do: z.literal('roll') }),
  z.object({ do: z.literal('step'), from: z.union([tavlaPoint, z.literal('bar')]), to: z.union([tavlaPoint, z.literal('off')]), die: z.int().min(1).max(6) }),
]);
export const activityActionSchema = z.discriminatedUnion('type', [
  z.object({ channelId: z.uuid(), type: z.literal('stop') }),
  z.object({
    channelId: z.uuid(),
    type: z.literal('watch'),
    playing: z.boolean(),
    position: z.number().min(0).max(24 * 3600),
    videoId: z.string().regex(YOUTUBE_VIDEO_ID).optional(),
  }),
  // connect4: take or leave a seat; draw: join or leave the players.
  z.object({ channelId: z.uuid(), type: z.literal('seat'), take: z.boolean() }),
  // connect4
  z.object({ channelId: z.uuid(), type: z.literal('drop'), column: z.int().min(0).max(CONNECT_FOUR_COLUMNS - 1) }),
  // connect4: next round after a win or draw, keeping the score.
  z.object({ channelId: z.uuid(), type: z.literal('reset') }),
  // draw: start from the lobby with at least two players, or play again after it is over.
  z.object({ channelId: z.uuid(), type: z.literal('begin') }),
  // draw: the drawer picks one of the three words sent in activity:secret.
  z.object({ channelId: z.uuid(), type: z.literal('choose'), index: z.int().min(0).max(2) }),
  z.object({ channelId: z.uuid(), type: z.literal('guess'), text: z.string().trim().min(1).max(DRAW_GUESS_MAX_LENGTH) }),
  // draw: move on once phaseEndsAt has passed (or everyone guessed); the API checks the time.
  z.object({ channelId: z.uuid(), type: z.literal('advance') }),
  z.object({ channelId: z.uuid(), type: z.literal('tavla'), move: tavlaMoveSchema }),
  z.object({ channelId: z.uuid(), type: z.literal('pisti'), card: cardSchema }),
  z.object({ channelId: z.uuid(), type: z.literal('chess'), move: chessMoveSchema }),
  z.object({ channelId: z.uuid(), type: z.literal('dama'), move: damaMoveSchema }),
  z.object({ channelId: z.uuid(), type: z.literal('okey'), move: okeyMoveSchema }),
  z.object({ channelId: z.uuid(), type: z.literal('okey101'), move: okey101MoveSchema }),
  z.object({ channelId: z.uuid(), type: z.literal('words'), move: wordsMoveSchema }),
  z.object({ channelId: z.uuid(), type: z.literal('telephone'), move: telephoneMoveSchema }),
]);
export type ActivityAction = z.infer<typeof activityActionSchema>;

// A timed `advance` that arrived early (clock skew) or got lost is ignored by the API, so clients
// send it again every few seconds while the same deadline (`key`) stays.
export const ADVANCE_RESEND_MS = 3000;
export const advanceDue = (sent: { key: string; at: number } | null, key: string, now: number) =>
  sent?.key !== key || now - sent.at >= ADVANCE_RESEND_MS;

// Focus room: an optional shared pomodoro timer of one voice channel, kept in Redis.
export interface FocusTimer {
  channelId: string;
  phase: 'work' | 'break';
  // When the current phase ends; clients count down locally.
  endsAt: string;
  workMinutes: number;
  breakMinutes: number;
  // Completed work phases since the timer was started.
  round: number;
  startedBy: string;
}
export const focusStartSchema = z.object({
  channelId: z.uuid(),
  workMinutes: z.number().int().min(5).max(120),
  breakMinutes: z.number().int().min(1).max(60),
});

// Server channels with a LiveKit room: voice channels and stages.
export const hasVoiceRoom = (type: string) => type === 'VOICE' || type === 'STAGE';

// Stage channels: speakers publish, everyone else listens. Kept in Redis by the API; stage
// moderators run it: both voice moderation bits in that channel, so an overwrite can grant it per stage.
export const STAGE_MODERATOR = Permission.MUTE_MEMBERS | Permission.MOVE_MEMBERS;
export const isStageModerator = (perms: bigint | string) => hasPermission(perms, STAGE_MODERATOR);

export const STAGE_TOPIC_MAX = 120;
const stageTopicSchema = z
  .string()
  .trim()
  .min(1, { error: 'Sahne konusunu gir.' })
  .max(STAGE_TOPIC_MAX, { error: `Konu en fazla ${STAGE_TOPIC_MAX} karakter olabilir.` });
// notify: tell the channel's viewers (their notification settings apply; never a mention).
export const startStageSchema = z.object({ topic: stageTopicSchema, notify: z.boolean().default(false) });
export const updateStageSchema = z.object({ topic: stageTopicSchema });
export const stageHandSchema = z.object({ raised: z.boolean() });
export const stageInviteAnswerSchema = z.object({ accept: z.boolean() });

export interface StageLive {
  topic: string;
  startedAt: string;
  startedBy: string;
}

// Only people connected to the channel are listed; whoever is connected and not a speaker listens.
export interface StageState {
  channelId: string;
  // null while no stage is running.
  live: StageLive | null;
  speakerIds: string[];
  // Raised hands, oldest first.
  hands: { userId: string; raisedAt: string }[];
  // Listeners a moderator asked to speak who have not answered yet.
  invitedIds: string[];
}

export interface StageStatesResponse {
  stages: StageState[];
}

// The LiveKit room name is the channel id. Clients connect to `${origin}/livekit` (wss).
export interface VoiceTokenResponse {
  token: string;
  // Whether the room is end-to-end encrypted; every client in it must then encrypt.
  e2ee: boolean;
}

export interface VoiceStatesResponse {
  channels: VoiceChannelState[];
}

export const voiceSelfStateSchema = z.object({
  muted: z.boolean(),
  deafened: z.boolean(),
});
export type VoiceSelfState = z.infer<typeof voiceSelfStateSchema>;

export const startCallSchema = z.object({ video: z.boolean() });

export interface CallRinging {
  channelId: string;
  caller: PublicUser;
  video: boolean;
  // Ringing stops by itself at this time if nobody answers.
  expiresAt: string;
}

// answered: someone picked up (other tabs stop ringing); declined: the callee said no (1:1 DMs);
// cancelled: the caller hung up before an answer; missed: nobody answered in time.
export type CallEndReason = 'answered' | 'declined' | 'cancelled' | 'missed';

export interface CallStateResponse {
  ringing: CallRinging | null;
  participants: VoiceParticipant[];
}

// Automatic input sensitivity: follows the room's noise floor and opens the voice gate a margin above it.
// The floor drops to any quieter reading at once but climbs slowly, so the pauses between words keep it
// at the room's level while speech barely moves it.
const AUTO_MARGIN_DB = 15;
const AUTO_FLOOR_RISE_DB_PER_S = 0.5;
const AUTO_THRESHOLD_MIN_DB = -70;
const AUTO_THRESHOLD_MAX_DB = -25;

export function createAutoThreshold(initialFloorDb = -60) {
  let floor = initialFloorDb;
  let lastAt: number | null = null;
  return (db: number, nowMs: number) => {
    const seconds = lastAt === null ? 0 : Math.max(0, nowMs - lastAt) / 1000;
    lastAt = nowMs;
    floor = db < floor ? db : Math.min(db, floor + AUTO_FLOOR_RISE_DB_PER_S * seconds);
    return Math.min(AUTO_THRESHOLD_MAX_DB, Math.max(AUTO_THRESHOLD_MIN_DB, floor + AUTO_MARGIN_DB));
  };
}
