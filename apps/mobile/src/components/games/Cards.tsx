import { rankOf, suitOf } from '@sisoda/shared';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';
import { fonts } from '../../theme';
import { pieceColors } from './common';

// Card faces are light in every theme, so red suits use a dark red that reads on them; the web uses the same.
export const cardFace = '#f4f6f8';
export const redSuit = '#ab4137';
export const cardBack = '#4f6b8a';
const suitGlyph = { S: '♠︎', H: '♥︎', D: '♦︎', C: '♣︎' } as const;

export function useCardName() {
  const { t } = useTranslation();
  return (card: string) => t('voiceExtras.cards.name', { rank: t(`voiceExtras.cards.ranks.${rankOf(card)}`), suit: t(`voiceExtras.cards.suits.${suitOf(card)}`) });
}

export function PlayingCard({ card, width }: { card: string; width: number }) {
  const red = suitOf(card) === 'H' || suitOf(card) === 'D';
  const color = red ? redSuit : pieceColors.dark;
  const size = Math.round(width * 0.3);
  return (
    <View style={[styles.card, { width, height: width * 1.45, borderRadius: width * 0.12, padding: width * 0.08 }]}>
      <Text style={[styles.corner, { color, fontSize: size, lineHeight: size * 1.05 }]}>
        {rankOf(card)}
        {'\n'}
        {suitGlyph[suitOf(card)]}
      </Text>
      <Text style={[styles.middle, { color, fontSize: size * 1.6 }]}>{suitGlyph[suitOf(card)]}</Text>
    </View>
  );
}

export function CardBack({ width }: { width: number }) {
  return (
    <View style={[styles.back, { width, height: width * 1.45, borderRadius: width * 0.12, padding: width * 0.07 }]}>
      <View style={[styles.backInner, { borderRadius: width * 0.08 }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: cardFace, borderWidth: StyleSheet.hairlineWidth, borderColor: pieceColors.lightEdge, justifyContent: 'space-between' },
  corner: { fontFamily: fonts.bold },
  middle: { alignSelf: 'center', fontFamily: fonts.bold, marginBottom: '8%' },
  back: { backgroundColor: cardBack, borderWidth: StyleSheet.hairlineWidth, borderColor: pieceColors.darkEdge },
  backInner: { flex: 1, borderWidth: 1, borderColor: 'rgba(255, 255, 255, 0.25)' },
});
