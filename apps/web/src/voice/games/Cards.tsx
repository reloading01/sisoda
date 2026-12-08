import { rankOf, suitOf } from '@sisoda/shared';
import { useTranslation } from 'react-i18next';

// Card faces are always light, so red suits use a fixed dark red that reads on them in both themes.
const suitGlyph = { S: '♠︎', H: '♥︎', D: '♦︎', C: '♣︎' } as const;
const red = (card: string) => suitOf(card) === 'H' || suitOf(card) === 'D';

const sizes = {
  sm: 'h-12 w-8.5 text-xs',
  md: 'h-16 w-11 text-sm @md:h-20 @md:w-14 @md:text-base',
} as const;

export function useCardName() {
  const { t } = useTranslation('voice');
  return (card: string) => t('cards.name', { rank: t(`cards.ranks.${rankOf(card)}`), suit: t(`cards.suits.${suitOf(card)}`) });
}

export function PlayingCard({ card, size = 'md', className = '' }: { card: string; size?: keyof typeof sizes; className?: string }) {
  const rank = rankOf(card);
  return (
    <span
      aria-hidden
      className={`relative flex shrink-0 flex-col justify-between rounded-md bg-[#f4f6f8] p-1 leading-none font-semibold ring-1 ring-[#8a95a2] ${
        red(card) ? 'text-[#ab4137]' : 'text-[#1c232b]'
      } ${sizes[size]} ${className}`}
    >
      <span className="flex flex-col items-start">
        <span>{rank}</span>
        <span>{suitGlyph[suitOf(card)]}</span>
      </span>
      <span className="self-center text-[1.6em]">{suitGlyph[suitOf(card)]}</span>
    </span>
  );
}

export function CardBack({ size = 'md', className = '' }: { size?: keyof typeof sizes; className?: string }) {
  return (
    <span aria-hidden className={`block shrink-0 rounded-md bg-[var(--sis-tint-0)] p-[3px] ring-1 ring-sunken/40 ${sizes[size]} ${className}`}>
      <span className="block size-full rounded-[4px] border border-white/25" />
    </span>
  );
}
