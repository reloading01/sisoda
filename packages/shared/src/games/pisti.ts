import type { PistiActivity } from '../voice.js';
import { fullDeck, rankOf, shuffled } from './cards.js';

// What only the API knows: the deck, both hands, the whole pile (the first three cards lie face
// down) and the cards each player took.
export interface PistiHidden {
  deck: string[];
  hands: [string[], string[]];
  pile: string[];
  taken: [string[], string[]];
  lastTaker: 0 | 1 | null;
}

export interface PistiTally {
  cards: number;
  pisti: number;
  // Aces, jacks, the two of clubs and the ten of diamonds.
  special: number;
  most: number;
  total: number;
}

export const PISTI_HAND = 4;
const other = (seat: 0 | 1) => (seat === 0 ? 1 : 0) as 0 | 1;

function cardPoints(card: string) {
  if (card === 'C2') return 2;
  if (card === 'D10') return 3;
  return rankOf(card) === 'A' || rankOf(card) === 'J' ? 1 : 0;
}

export function pistiTally(taken: [string[], string[]], pisti: [number, number]): [PistiTally, PistiTally] {
  return ([0, 1] as const).map((seat) => {
    const cards = taken[seat].length;
    const special = taken[seat].reduce((sum, card) => sum + cardPoints(card), 0);
    const most = cards > taken[other(seat)].length ? 3 : 0;
    return { cards, pisti: pisti[seat], special, most, total: pisti[seat] + special + most };
  }) as [PistiTally, PistiTally];
}

type RoundState = Omit<PistiActivity, 'kind' | 'channelId' | 'startedBy' | 'players' | 'score' | 'round'>;

// A new hand: the dealer gives four cards each and four to the table, the top one face up; the
// other player leads. Dealers alternate by round.
export function pistiDeal(round: number, random: () => number): { state: RoundState; hidden: PistiHidden } {
  const deck = shuffled(fullDeck(), random);
  const dealer: 0 | 1 = round % 2 === 1 ? 1 : 0;
  const hands: [string[], string[]] = [deck.splice(0, PISTI_HAND), deck.splice(0, PISTI_HAND)];
  const pile = deck.splice(0, 4);
  return {
    state: {
      dealer,
      turn: other(dealer),
      pile: pile.slice(-1),
      faceDown: 3,
      deck: deck.length,
      hands: [PISTI_HAND, PISTI_HAND],
      taken: [0, 0],
      pisti: [0, 0],
      lastTake: null,
      result: null,
      winner: null,
    },
    hidden: { deck, hands, pile, taken: [[], []], lastTaker: null },
  };
}

// Plays `card` from the hand of the seat on turn; null when it isn't in that hand or the hand is over.
export function pistiPlay(activity: PistiActivity, hidden: PistiHidden, card: string): { activity: PistiActivity; hidden: PistiHidden } | null {
  if (activity.winner !== null) return null;
  const seat = activity.turn;
  const hand = hidden.hands[seat];
  if (!hand.includes(card)) return null;
  const hands: [string[], string[]] = [...hidden.hands];
  hands[seat] = hand.filter((c) => c !== card);
  const top = hidden.pile.at(-1);
  const takes = top !== undefined && (rankOf(card) === rankOf(top) || rankOf(card) === 'J');
  let pile = [...hidden.pile, card];
  const taken: [string[], string[]] = [...hidden.taken];
  const pisti: [number, number] = [...activity.pisti];
  let lastTaker = hidden.lastTaker;
  let lastTake: PistiActivity['lastTake'] = null;
  if (takes) {
    // A pişti: the only card on the table matched by rank; two jacks are worth double.
    const points = hidden.pile.length === 1 && rankOf(card) === rankOf(top) ? (rankOf(card) === 'J' ? 20 : 10) : 0;
    pisti[seat] += points;
    taken[seat] = [...taken[seat], ...pile];
    lastTake = { seat, cards: pile.length, pisti: points };
    lastTaker = seat;
    pile = [];
  }
  let deck = hidden.deck;
  if (hands[0].length === 0 && hands[1].length === 0 && deck.length > 0) {
    deck = [...deck];
    hands[0] = deck.splice(0, PISTI_HAND);
    hands[1] = deck.splice(0, PISTI_HAND);
  }
  let result: PistiActivity['result'] = null;
  let winner: PistiActivity['winner'] = null;
  let score = activity.score;
  if (hands[0].length === 0 && hands[1].length === 0) {
    // The table goes to whoever took last.
    if (lastTaker !== null && pile.length > 0) taken[lastTaker] = [...taken[lastTaker], ...pile];
    pile = [];
    result = pistiTally(taken, pisti);
    winner = result[0].total === result[1].total ? 'draw' : result[0].total > result[1].total ? 0 : 1;
    score = [activity.score[0] + result[0].total, activity.score[1] + result[1].total];
  }
  const cleared = takes || result !== null;
  return {
    activity: {
      ...activity,
      turn: other(seat),
      pile: cleared ? [] : [...activity.pile, card],
      faceDown: cleared ? 0 : activity.faceDown,
      deck: deck.length,
      hands: [hands[0].length, hands[1].length],
      taken: [taken[0].length, taken[1].length],
      pisti,
      lastTake,
      result,
      winner,
      score,
    },
    hidden: { deck, hands, pile, taken, lastTaker },
  };
}
