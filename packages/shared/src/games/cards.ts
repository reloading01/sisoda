// A card is its suit letter and rank: 'S' spades, 'H' hearts, 'D' diamonds, 'C' clubs; ranks A, 2..10, J, Q, K.
export type Suit = 'S' | 'H' | 'D' | 'C';
export const SUITS: Suit[] = ['S', 'H', 'D', 'C'];
export const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'] as const;
export type Rank = (typeof RANKS)[number];

export const suitOf = (card: string) => card.charAt(0) as Suit;
export const rankOf = (card: string) => card.slice(1) as Rank;

export const fullDeck = () => SUITS.flatMap((suit) => RANKS.map((rank) => `${suit}${rank}`));

// Fisher-Yates with the given source of [0, 1) numbers.
export function shuffled<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}
