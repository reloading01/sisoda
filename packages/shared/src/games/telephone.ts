import type { DrawStroke, TelephoneActivity, TelephoneEntry } from '../voice.js';

// Çizip devam ettirme: everyone writes a prompt, then the chains go round, each player drawing the
// text they get or guessing the drawing they get, until every chain has an entry from everyone.
export const TELEPHONE_PLAYERS_MIN = 3;
export const TELEPHONE_PLAYERS_MAX = 10;
export const TELEPHONE_TEXT_MAX = 80;
export const TELEPHONE_STROKES_MAX = 300;
export const TELEPHONE_POINTS_MAX = 16_000;
export const TELEPHONE_SECONDS = { write: 45, draw: 90, guess: 45 } as const;

export interface TelephoneHidden {
  // One chain per player, started by the player at the same index.
  chains: TelephoneEntry[][];
}

// The chain a player works on at a step: everyone moves one chain along each step.
export const telephoneChain = (players: number, index: number, step: number) => (((index - step) % players) + players) % players;
const modeOf = (step: number): 'write' | 'draw' | 'guess' => (step === 0 ? 'write' : step % 2 === 1 ? 'draw' : 'guess');

// What the player sees to work from: nothing for the first prompt, then the last entry of their chain.
export function telephonePrompt(a: TelephoneActivity, hidden: TelephoneHidden, userId: string): TelephoneEntry | null {
  const index = a.players.indexOf(userId);
  if (index === -1 || a.step === 0 || (a.phase !== 'draw' && a.phase !== 'guess')) return null;
  return hidden.chains[telephoneChain(a.players.length, index, a.step)]?.[a.step - 1] ?? null;
}

const deadline = (step: number, now: number) => new Date(now + TELEPHONE_SECONDS[modeOf(step)] * 1000).toISOString();

export function telephoneBegin(a: TelephoneActivity, now: number): { activity: TelephoneActivity; hidden: TelephoneHidden } | null {
  if ((a.phase !== 'lobby' && a.phase !== 'over') || a.players.length < TELEPHONE_PLAYERS_MIN) return null;
  return {
    activity: { ...a, phase: 'write', step: 0, phaseEndsAt: deadline(0, now), done: [], reveal: null, shown: null },
    hidden: { chains: a.players.map(() => []) },
  };
}

// Moves to the next step once everyone handed in or the time is up; missing entries stay empty.
export function telephoneAdvance(a: TelephoneActivity, hidden: TelephoneHidden, now: number): { activity: TelephoneActivity; hidden: TelephoneHidden } | null {
  if (a.phase !== 'write' && a.phase !== 'draw' && a.phase !== 'guess') return null;
  const everyone = a.players.every((id) => a.done.includes(id));
  if (!everyone && (!a.phaseEndsAt || Date.parse(a.phaseEndsAt) > now)) return null;
  const n = a.players.length;
  const chains = hidden.chains.map((chain) => [...chain]);
  a.players.forEach((id, index) => {
    const chain = chains[telephoneChain(n, index, a.step)]!;
    chain[a.step] ??= { by: id, text: a.phase === 'draw' ? null : '', strokes: a.phase === 'draw' ? [] : null };
  });
  const step = a.step + 1;
  if (step === n) {
    return { activity: { ...a, phase: 'reveal', step, phaseEndsAt: null, done: [], reveal: { chain: 0, entry: 0 }, shown: chains[0]![0]! }, hidden: { chains } };
  }
  return { activity: { ...a, phase: modeOf(step), step, phaseEndsAt: deadline(step, now), done: [] }, hidden: { chains } };
}

export type TelephoneMove = { do: 'write'; text: string } | { do: 'draw'; strokes: DrawStroke[] } | { do: 'next' };

export function telephoneMove(a: TelephoneActivity, hidden: TelephoneHidden, userId: string, move: TelephoneMove, now: number): { activity: TelephoneActivity; hidden: TelephoneHidden } | null {
  const index = a.players.indexOf(userId);
  if (index === -1) return null;
  if (move.do === 'next') {
    if (a.phase !== 'reveal' || !a.reveal) return null;
    const n = a.players.length;
    let { chain, entry } = a.reveal;
    entry++;
    if (entry === n) {
      chain++;
      entry = 0;
    }
    if (chain === n) return { activity: { ...a, phase: 'over', reveal: null, shown: null }, hidden };
    return { activity: { ...a, reveal: { chain, entry }, shown: hidden.chains[chain]![entry]! }, hidden };
  }
  const drawing = a.phase === 'draw';
  if ((a.phase !== 'write' && a.phase !== 'guess' && !drawing) || drawing !== (move.do === 'draw') || a.done.includes(userId)) return null;
  if (move.do === 'draw' && move.strokes.reduce((sum, s) => sum + s.points.length, 0) > TELEPHONE_POINTS_MAX) return null;
  const chains = hidden.chains.map((c) => [...c]);
  chains[telephoneChain(a.players.length, index, a.step)]![a.step] =
    move.do === 'draw' ? { by: userId, text: null, strokes: move.strokes } : { by: userId, text: move.text, strokes: null };
  const next = { activity: { ...a, done: [...a.done, userId] }, hidden: { chains } };
  return telephoneAdvance(next.activity, next.hidden, now) ?? next;
}
