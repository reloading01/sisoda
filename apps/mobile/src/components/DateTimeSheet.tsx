import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, StyleSheet, Text, View, type ScrollViewInstance } from 'react-native';
import { dateTimeLabel } from '../events';
import i18next, { upper } from '../i18n';
import { font, fonts, makeStyles, radius, space, useColors } from '../theme';
import { Button, IconButton, Sheet, SheetHeader } from './ui';

const pickableDays = 120;
const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());
const weekdayFormat = () => new Intl.DateTimeFormat(i18next.language, { weekday: 'short' });
const monthFormat = () => new Intl.DateTimeFormat(i18next.language, { month: 'long', year: 'numeric' });
const pad = (n: number) => String(n).padStart(2, '0');
const chipWidth = 52;

// Days as a strip of chips, the time as two steppers; no native picker dependency.
export function DateTimeSheet({
  visible,
  title,
  value,
  onClose,
  onPick,
}: {
  visible: boolean;
  title: string;
  value: Date;
  onClose: () => void;
  onPick: (date: Date) => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const [draft, setDraft] = useState(value);
  const strip = useRef<ScrollViewInstance>(null);
  const first = startOfDay(new Date(Math.min(Date.now(), value.getTime())));
  const days = Array.from({ length: pickableDays }, (_, i) => new Date(first.getFullYear(), first.getMonth(), first.getDate() + i));
  const selectedIndex = days.findIndex((d) => d.toDateString() === draft.toDateString());

  const setDay = (day: Date) => setDraft(new Date(day.getFullYear(), day.getMonth(), day.getDate(), draft.getHours(), draft.getMinutes()));
  const stepHour = (by: number) => {
    const next = new Date(draft);
    next.setHours((draft.getHours() + by + 24) % 24);
    setDraft(next);
  };
  const stepMinute = (by: 1 | -1) => {
    const minutes = draft.getMinutes();
    const target = by > 0 ? Math.floor(minutes / 5) * 5 + 5 : Math.ceil(minutes / 5) * 5 - 5;
    const next = new Date(draft);
    next.setMinutes((target + 60) % 60);
    setDraft(next);
  };

  return (
    <Sheet visible={visible} onClose={onClose}>
      <SheetHeader title={title} subtitle={dateTimeLabel(draft.toISOString())} />
      <Text style={styles.month}>{upper(monthFormat().format(draft))}</Text>
      <ScrollView
        ref={strip}
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.days}
        onLayout={() => strip.current?.scrollTo({ x: Math.max(0, selectedIndex - 2) * (chipWidth + space.sm), animated: false })}
      >
        {days.map((day, i) => {
          const selected = i === selectedIndex;
          return (
            <Pressable
              key={day.toDateString()}
              accessibilityRole="radio"
              accessibilityState={{ checked: selected }}
              accessibilityLabel={day.toLocaleDateString(i18next.language, { weekday: 'long', day: 'numeric', month: 'long' })}
              onPress={() => setDay(day)}
              style={[styles.dayChip, selected && styles.dayChipOn]}
            >
              <Text style={[styles.dayName, selected && { color: colors.accentFg }]}>{upper(weekdayFormat().format(day))}</Text>
              <Text style={[styles.dayNumber, selected && { color: colors.accentFg }]}>{day.getDate()}</Text>
            </Pressable>
          );
        })}
      </ScrollView>
      <View style={styles.time}>
        <Stepper label={t('explore.events.hour')} value={pad(draft.getHours())} onStep={stepHour} />
        <Text style={styles.colon}>:</Text>
        <Stepper label={t('explore.events.minute')} value={pad(draft.getMinutes())} onStep={stepMinute} />
      </View>
      <View style={styles.sheetActions}>
        <Button title={t('explore.events.done')} onPress={() => onPick(draft)} />
      </View>
    </Sheet>
  );
}

function Stepper({ label, value, onStep }: { label: string; value: string; onStep: (by: 1 | -1) => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{ text: value }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(e) => onStep(e.nativeEvent.actionName === 'increment' ? 1 : -1)}
      style={styles.stepper}
    >
      <IconButton icon="chevronUp" label={t('explore.events.stepUp', { label })} color={colors.text} onPress={() => onStep(1)} />
      <Text style={styles.stepperValue}>{value}</Text>
      <IconButton icon="chevronDown" label={t('explore.events.stepDown', { label })} color={colors.text} onPress={() => onStep(-1)} />
      <Text style={styles.stepperLabel}>{upper(label)}</Text>
    </View>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  month: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5, paddingHorizontal: space.lg, paddingTop: space.sm },
  days: { gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.sm },
  dayChip: { width: chipWidth, height: 64, borderRadius: radius.lg, backgroundColor: colors.base, alignItems: 'center', justifyContent: 'center', gap: 2 },
  dayChipOn: { backgroundColor: colors.accent },
  dayName: { color: colors.muted, fontSize: 11, fontFamily: fonts.bold, letterSpacing: 0.4 },
  dayNumber: { color: colors.text, fontSize: font.lg, fontFamily: fonts.bold },
  time: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.lg, paddingVertical: space.sm },
  colon: { color: colors.muted, fontSize: 32, fontFamily: fonts.semibold, paddingBottom: space.lg },
  stepper: { alignItems: 'center', minWidth: 88, backgroundColor: colors.base, borderRadius: radius.xl, paddingVertical: space.xs },
  stepperValue: { color: colors.text, fontSize: 32, fontFamily: fonts.semibold, fontVariant: ['tabular-nums'] },
  stepperLabel: { color: colors.faint, fontSize: 11, fontFamily: fonts.bold, letterSpacing: 0.4, paddingBottom: space.xs },
  sheetActions: { paddingHorizontal: space.lg, paddingTop: space.sm },
}));
