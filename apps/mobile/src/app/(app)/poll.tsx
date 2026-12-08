import { createPollSchema } from '@sisoda/shared';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { createPoll } from '../../community';
import { dateTimeLabel } from '../../events';
import { DateTimeSheet } from '../../components/DateTimeSheet';
import { ScreenHeader } from '../../components/ScreenHeader';
import { Button, ErrorText, Field, Icon, IconButton, ToggleRow } from '../../components/ui';
import { issuesByField, requestErrors, type FieldErrors } from '../../forms';
import { upper } from '../../i18n';
import { font, fonts, makeStyles, radius, space, useColors } from '../../theme';

const durations = [1, 4, 24, 72, 168, null] as const;
const modes = ['options', 'times'] as const;

// A day after the previous time (or tomorrow), at 20:00 for the first.
function nextSlot(after?: Date) {
  const start = after ? new Date(after) : new Date();
  start.setDate(start.getDate() + 1);
  if (!after) start.setHours(20, 0, 0, 0);
  return start;
}

export default function NewPoll() {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const { channelId } = useLocalSearchParams<{ channelId: string }>();
  const [mode, setMode] = useState<(typeof modes)[number]>('options');
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState(['', '']);
  const [slots, setSlots] = useState(() => {
    const first = nextSlot();
    return [first, nextSlot(first)];
  });
  const [picking, setPicking] = useState<number | null>(null);
  const [multiple, setMultiple] = useState(false);
  const [duration, setDuration] = useState<number | null>(24);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);

  const times = mode === 'times';
  const create = async () => {
    const parsed = createPollSchema.safeParse(
      times
        ? { question: question.trim() || t('poll.timesQuestion'), slots: slots.map((s) => s.toISOString()), multiple: true, durationHours: duration }
        : { question, options: options.filter((o) => o.trim()), multiple, durationHours: duration },
    );
    if (!parsed.success) return setErrors(issuesByField(parsed.error));
    if (times && slots.some((s) => s.getTime() <= Date.now())) return setErrors({ slots: t('poll.slotPast') });
    setBusy(true);
    setErrors({});
    try {
      await createPoll(channelId, parsed.data);
      router.back();
    } catch (err) {
      setErrors(requestErrors(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <ScreenHeader title={t('poll.create')} close />
      <KeyboardAwareScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" bottomOffset={space.xl} contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + space.xl }]}>
        <View style={styles.chips} accessibilityRole="radiogroup" accessibilityLabel={t('poll.kind')}>
          {modes.map((value) => (
            <Pressable
              key={value}
              accessibilityRole="radio"
              accessibilityState={{ checked: mode === value }}
              onPress={() => {
                setMode(value);
                setErrors({});
              }}
              style={[styles.chip, mode === value && styles.chipOn]}
            >
              <Text style={[styles.chipText, mode === value && styles.chipTextOn]}>{t(`poll.modes.${value}`)}</Text>
            </Pressable>
          ))}
        </View>
        <Field
          label={t('poll.question')}
          value={question}
          onChangeText={setQuestion}
          maxLength={300}
          autoFocus
          placeholder={times ? t('poll.timesQuestion') : undefined}
          error={errors.question}
        />
        {times ? (
          <View style={{ gap: space.sm }}>
            <Text style={styles.label}>{upper(t('poll.times'))}</Text>
            {slots.map((slot, i) => (
              <View key={i} style={styles.optionRow}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${t('poll.slot', { n: i + 1 })}, ${dateTimeLabel(slot.toISOString())}`}
                  onPress={() => setPicking(i)}
                  style={({ pressed }) => [styles.input, styles.slot, pressed && { backgroundColor: colors.hover }]}
                >
                  <Icon name="clock" size={18} color={colors.muted} />
                  <Text style={[styles.slotText, slot.getTime() <= Date.now() && { color: colors.danger }]}>{dateTimeLabel(slot.toISOString())}</Text>
                </Pressable>
                {slots.length > 2 && (
                  <IconButton icon="close" size={18} label={t('poll.removeSlot', { n: i + 1 })} onPress={() => setSlots((list) => list.filter((_, j) => j !== i))} />
                )}
              </View>
            ))}
            {errors.slots && <ErrorText>{errors.slots}</ErrorText>}
            {slots.length < 10 && (
              <Pressable accessibilityRole="button" onPress={() => setSlots((list) => [...list, nextSlot(list.at(-1))])} style={styles.add}>
                <Icon name="plus" size={18} color={colors.accent} />
                <Text style={styles.addText}>{t('poll.addSlot')}</Text>
              </Pressable>
            )}
          </View>
        ) : (
          <>
          <View style={{ gap: space.sm }}>
            <Text style={styles.label}>{upper(t('poll.options'))}</Text>
            {options.map((option, i) => (
              <View key={i} style={styles.optionRow}>
                <TextInput
                  value={option}
                  onChangeText={(value) => setOptions((list) => list.map((o, j) => (j === i ? value : o)))}
                  placeholder={t('poll.option', { n: i + 1 })}
                  placeholderTextColor={colors.faint}
                  selectionColor={colors.accent}
                  cursorColor={colors.accent}
                  maxLength={100}
                  accessibilityLabel={t('poll.option', { n: i + 1 })}
                  style={styles.input}
                />
                {options.length > 2 && (
                  <IconButton icon="close" size={18} label={t('poll.removeOption')} onPress={() => setOptions((list) => list.filter((_, j) => j !== i))} />
                )}
              </View>
            ))}
            {errors.options && <ErrorText>{errors.options}</ErrorText>}
            {options.length < 10 && (
              <Pressable accessibilityRole="button" onPress={() => setOptions((list) => [...list, ''])} style={styles.add}>
                <Icon name="plus" size={18} color={colors.accent} />
                <Text style={styles.addText}>{t('poll.addOption')}</Text>
              </Pressable>
            )}
          </View>
          <View style={styles.group}>
            <ToggleRow label={t('poll.multiple')} value={multiple} onChange={setMultiple} />
          </View>
          </>
        )}
        <View style={{ gap: space.sm }}>
          <Text style={styles.label}>{upper(t('poll.duration'))}</Text>
          <View style={styles.chips}>
            {durations.map((hours) => (
              <Pressable
                key={String(hours)}
                accessibilityRole="radio"
                accessibilityState={{ checked: duration === hours }}
                onPress={() => setDuration(hours)}
                style={[styles.chip, duration === hours && styles.chipOn]}
              >
                <Text style={[styles.chipText, duration === hours && styles.chipTextOn]}>{t(`poll.durations.${hours ?? 'none'}`)}</Text>
              </Pressable>
            ))}
          </View>
        </View>
        {errors[''] && <ErrorText>{errors['']}</ErrorText>}
        <Button title={t('poll.post')} busy={busy} onPress={() => void create()} />
      </KeyboardAwareScrollView>
      <DateTimeSheet
        key={picking ?? 'closed'}
        visible={picking !== null}
        title={t('poll.slot', { n: (picking ?? 0) + 1 })}
        value={slots[picking ?? 0] ?? nextSlot()}
        onClose={() => setPicking(null)}
        onPick={(date) => {
          setSlots((list) => list.map((s, j) => (j === picking ? date : s)));
          setErrors({});
          setPicking(null);
        }}
      />
    </View>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.base },
  content: { padding: space.lg, gap: space.lg },
  label: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5 },
  optionRow: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  input: {
    flex: 1,
    minHeight: 46,
    backgroundColor: colors.field,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radius.xl,
    paddingHorizontal: space.md,
    color: colors.text,
    fontSize: font.base,
    fontFamily: fonts.regular,
  },
  slot: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  slotText: { flex: 1, color: colors.text, fontSize: font.base, fontFamily: fonts.regular },
  add: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 40, alignSelf: 'flex-start' },
  addText: { color: colors.accent, fontSize: font.sm, fontFamily: fonts.semibold },
  group: { backgroundColor: colors.raised, borderRadius: radius.card, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: { paddingHorizontal: space.md, minHeight: 34, borderRadius: 17, justifyContent: 'center', backgroundColor: colors.raised },
  chipOn: { backgroundColor: colors.accent },
  chipText: { color: colors.text, fontSize: font.sm, fontFamily: fonts.medium },
  chipTextOn: { color: colors.accentFg, fontFamily: fonts.semibold },
}));
