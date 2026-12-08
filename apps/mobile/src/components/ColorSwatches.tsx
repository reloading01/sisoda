import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, View } from 'react-native';
import { makeStyles, useColors } from '../theme';
import { Icon } from './ui';

// The web's presets (apps/web/src/components/roles.tsx).
const presetColors = ['#4a86c5', '#36939b', '#3a9372', '#a0802a', '#c4584b', '#b0699f', '#7f72c9', '#7d8894'];

function Swatch({ color, selected, label, onPress }: { color: string | null; selected: boolean; label: string; onPress: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ checked: selected }}
      hitSlop={4}
      onPress={onPress}
      style={[styles.ring, selected && { borderColor: colors.text }]}
    >
      <View style={[styles.swatch, color ? { backgroundColor: color } : styles.none]}>
        {color === null && <Icon name="slash" size={16} color={colors.faint} />}
        {selected && color && <Icon name="check" size={16} color={colors.white} />}
      </View>
    </Pressable>
  );
}

// "No color" (unless allowNone is off) and the preset colors; a value outside the presets shows as an extra selected swatch.
export function ColorSwatches({
  value,
  onChange,
  allowNone = true,
}: {
  value: string | null;
  onChange: (color: string | null) => void;
  allowNone?: boolean;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const choices = value && !presetColors.includes(value) ? [...presetColors, value] : presetColors;
  return (
    <View accessibilityRole="radiogroup" style={styles.row}>
      {allowNone && <Swatch color={null} selected={value === null} label={t('voiceExtras.colors.none')} onPress={() => onChange(null)} />}
      {choices.map((color) => (
        <Swatch key={color} color={color} selected={value === color} label={t('voiceExtras.colors.preset', { color })} onPress={() => onChange(color)} />
      ))}
    </View>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  ring: { borderRadius: 22, borderWidth: 2, borderColor: 'transparent', padding: 2 },
  swatch: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  none: { borderWidth: 1, borderColor: colors.fieldBorder },
}));
