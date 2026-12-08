import { EVENT_CAPACITY_MAX, EVENT_SLOTS_MAX, eventRecurrences, eventSchema, type EventRecurrence, type ServerEventView } from '@sisoda/shared';
import { router, useLocalSearchParams } from 'expo-router';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Image, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { absoluteUrl } from '../../config';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ScreenHeader } from '../../components/ScreenHeader';
import { Option, Section, SettingsScreen, useSettingsStyles } from '../../components/SettingsList';
import { DateTimeSheet } from '../../components/DateTimeSheet';
import { Button, EmptyState, ErrorText, Field, Icon, IconButton, ListSkeleton } from '../../components/ui';
import { dateTimeLabel, saveEvent, saveEventCover, useEvents } from '../../events';
import { issuesByField, requestErrors, type FieldErrors } from '../../forms';
import { upper } from '../../i18n';
import { useServer } from '../../servers';
import { font, fonts, makeStyles, radius, space, useColors } from '../../theme';
import { CroppedPreview, pickAndCrop, type Crop } from '../../components/ImageCrop';

const hourMs = 60 * 60 * 1000;

// The next full hour, at least an hour away: the API only takes starts in the future.
function defaultStart() {
  const date = new Date(Date.now() + hourMs);
  date.setMinutes(0, 0, 0);
  return date;
}

export default function EventEdit() {
  const settingsStyles = useSettingsStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const { serverId, eventId } = useLocalSearchParams<{ serverId: string; eventId?: string }>();
  const events = useEvents(serverId);
  const title = eventId ? t('explore.events.editTitle') : t('explore.events.create');
  if (!eventId) return <EventForm serverId={serverId} event={null} title={title} />;
  const event = events.data?.find((e) => e.id === eventId);
  if (event) return <EventForm key={event.id} serverId={serverId} event={event} title={title} />;
  return (
    <View style={[settingsStyles.root, { paddingTop: insets.top }]}>
      <ScreenHeader title={title} close />
      {events.isPending ? <ListSkeleton rows={4} /> : <EmptyState title={t('explore.events.notFound')} />}
    </View>
  );
}

function EventForm({ serverId, event, title }: { serverId: string; event: ServerEventView | null; title: string }) {
  const colors = useColors();
  const styles = useStyles();
  const settingsStyles = useSettingsStyles();
  const { t } = useTranslation();
  const server = useServer(serverId).data;
  const voiceChannels = server?.channels.filter((c) => c.type === 'VOICE' || c.type === 'STAGE') ?? [];
  const [name, setName] = useState(event?.title ?? '');
  const [description, setDescription] = useState(event?.description ?? '');
  const [start, setStart] = useState(() => (event ? new Date(event.startsAt) : defaultStart()));
  const [end, setEnd] = useState<Date | null>(event?.endsAt ? new Date(event.endsAt) : null);
  const [where, setWhere] = useState<'voice' | 'place'>(event?.channelId ? 'voice' : 'place');
  const [channelId, setChannelId] = useState(event?.channelId ?? null);
  const [location, setLocation] = useState(event?.location ?? '');
  const [picking, setPicking] = useState<'start' | 'end' | null>(null);
  const [recurrence, setRecurrence] = useState<EventRecurrence>(event?.recurrence ?? 'NONE');
  const [cover, setCover] = useState<{ uri: string; name: string; type: string; crop: Crop } | 'remove' | null>(null);
  const coverUri = cover === 'remove' ? null : (cover?.uri ?? (event?.coverUrl ? absoluteUrl(event.coverUrl) : null));
  const [capacity, setCapacity] = useState(event?.capacity ? String(event.capacity) : '');
  const [slots, setSlots] = useState(() =>
    (event?.slots ?? []).map((s) => ({ key: s.id, id: s.id as string | undefined, name: s.name, capacity: String(s.capacity) })),
  );
  const nextKey = useRef(0);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const updateSlot = (key: string, change: Partial<{ name: string; capacity: string }>) =>
    setSlots((current) => current.map((s) => (s.key === key ? { ...s, ...change } : s)));

  const save = async () => {
    if (where === 'voice' && !channelId) return setErrors({ channelId: t('explore.events.pickChannel') });
    const parsed = eventSchema.safeParse({
      title: name,
      description: description.trim() || null,
      startsAt: start.toISOString(),
      endsAt: end?.toISOString() ?? null,
      channelId: where === 'voice' ? channelId : null,
      location: where === 'place' ? location.trim() || null : null,
      recurrence,
      capacity: capacity ? Number(capacity) : null,
      slots: slots.map((slot) => ({ ...(slot.id && { id: slot.id }), name: slot.name.trim(), capacity: Number(slot.capacity) })),
    });
    if (!parsed.success) return setErrors(issuesByField(parsed.error));
    setBusy(true);
    setErrors({});
    try {
      const saved = await saveEvent(serverId, event?.id ?? null, parsed.data);
      if (cover) await saveEventCover(saved, cover);
      router.back();
    } catch (err) {
      setErrors(requestErrors(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsScreen title={title} subtitle={server?.name} close>
      <Field label={t('explore.events.name')} value={name} onChangeText={setName} maxLength={100} autoFocus={!event} error={errors.title} />
      <Field
        label={t('explore.events.description')}
        value={description}
        onChangeText={setDescription}
        maxLength={1000}
        multiline
        style={styles.multiline}
        error={errors.description}
      />
      <View style={{ gap: space.sm }}>
        <Section title={t('explore.events.when')}>
          <DateRow label={t('explore.events.startsAt')} value={start} onPress={() => setPicking('start')} />
          {end ? (
            <DateRow label={t('explore.events.endsAt')} value={end} onPress={() => setPicking('end')} onClear={() => setEnd(null)} />
          ) : (
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                setEnd(new Date(start.getTime() + hourMs));
                setPicking('end');
              }}
              style={({ pressed }) => [settingsStyles.row, pressed && { backgroundColor: colors.hover }]}
            >
              <Icon name="plus" size={20} color={colors.accent} />
              <Text style={[settingsStyles.rowText, { color: colors.accent }]}>{t('explore.events.addEnd')}</Text>
            </Pressable>
          )}
        </Section>
        {errors.startsAt && <ErrorText>{errors.startsAt}</ErrorText>}
        {errors.endsAt && <ErrorText>{errors.endsAt}</ErrorText>}
      </View>
      <Section title={t('explore.events.where')} radio>
        <Option
          label={t('explore.events.voiceChannel')}
          hint={t('explore.events.voiceHint')}
          selected={where === 'voice'}
          leading={<Icon name="speaker" size={20} color={where === 'voice' ? colors.accent : colors.muted} />}
          onPress={() => setWhere('voice')}
        />
        <Option
          label={t('explore.events.place')}
          hint={t('explore.events.placeHint')}
          selected={where === 'place'}
          leading={<Icon name="mapPin" size={20} color={where === 'place' ? colors.accent : colors.muted} />}
          onPress={() => setWhere('place')}
        />
      </Section>
      {where === 'voice' ? (
        <View style={{ gap: space.sm }}>
          {voiceChannels.length === 0 ? (
            <Text style={settingsStyles.sectionHint}>{t('explore.events.noVoiceChannels')}</Text>
          ) : (
            <Section title={t('explore.events.voiceChannel')} radio>
              {voiceChannels.map((channel) => (
                <Option
                  key={channel.id}
                  label={channel.name}
                  selected={channelId === channel.id}
                  leading={<Icon name={channel.type === 'STAGE' ? 'stage' : 'speaker'} size={18} color={colors.faint} />}
                  onPress={() => setChannelId(channel.id)}
                />
              ))}
            </Section>
          )}
          {errors.channelId && <ErrorText>{errors.channelId}</ErrorText>}
        </View>
      ) : (
        <Field
          label={t('explore.events.location')}
          value={location}
          onChangeText={setLocation}
          maxLength={100}
          placeholder={t('explore.events.locationPlaceholder')}
          error={errors.location}
        />
      )}
      <Section title={t('serverAdmin.events.recurrence')} radio>
        {eventRecurrences.map((r) => (
          <Option key={r} label={t(`serverAdmin.events.recurrences.${r}`)} selected={recurrence === r} onPress={() => setRecurrence(r)} />
        ))}
      </Section>
      <View style={{ gap: space.sm }}>
        <Field
          label={t('explore.events.capacityField')}
          value={capacity}
          onChangeText={(text) => setCapacity(text.replace(/\D/g, ''))}
          keyboardType="number-pad"
          maxLength={String(EVENT_CAPACITY_MAX).length}
          placeholder={t('explore.events.capacityPlaceholder')}
          error={errors.capacity}
        />
        <Text style={settingsStyles.sectionHint}>{t('explore.events.capacityHint')}</Text>
      </View>
      <View style={{ gap: space.sm }}>
        <Text style={styles.coverLabel}>{upper(t('explore.events.slots'))}</Text>
        {slots.length > 0 && (
          <View style={settingsStyles.group}>
            {slots.map((slot, index) => (
              <View key={slot.key} style={[styles.slot, index > 0 && styles.slotDivider]}>
                <TextInput
                  accessibilityLabel={t('explore.events.slotName', { number: index + 1 })}
                  value={slot.name}
                  onChangeText={(name) => updateSlot(slot.key, { name })}
                  maxLength={50}
                  placeholder={t('explore.events.slotNamePlaceholder')}
                  placeholderTextColor={colors.faint}
                  selectionColor={colors.accent}
                  cursorColor={colors.accent}
                  style={[styles.slotInput, { flex: 1 }]}
                />
                <TextInput
                  accessibilityLabel={t('explore.events.slotCount', { number: index + 1 })}
                  value={slot.capacity}
                  onChangeText={(text) => updateSlot(slot.key, { capacity: text.replace(/\D/g, '') })}
                  keyboardType="number-pad"
                  maxLength={String(EVENT_CAPACITY_MAX).length}
                  selectionColor={colors.accent}
                  cursorColor={colors.accent}
                  style={[styles.slotInput, styles.slotCount]}
                />
                <IconButton
                  icon="close"
                  size={18}
                  label={t('explore.events.slotRemove', { number: index + 1 })}
                  onPress={() => setSlots((current) => current.filter((s) => s.key !== slot.key))}
                />
              </View>
            ))}
          </View>
        )}
        {slots.length < EVENT_SLOTS_MAX && (
          <Pressable
            accessibilityRole="button"
            onPress={() => setSlots((current) => [...current, { key: `new-${nextKey.current++}`, id: undefined, name: '', capacity: '1' }])}
            style={({ pressed }) => [settingsStyles.group, settingsStyles.row, pressed && { backgroundColor: colors.hover }]}
          >
            <Icon name="plus" size={20} color={colors.accent} />
            <Text style={[settingsStyles.rowText, { color: colors.accent }]}>{t('explore.events.slotAdd')}</Text>
          </Pressable>
        )}
        {errors.slots ? (
          <ErrorText>{errors.slots}</ErrorText>
        ) : (
          <Text style={settingsStyles.sectionHint}>{t('explore.events.slotsHint')}</Text>
        )}
      </View>
      <View style={{ gap: space.sm }}>
        <Text style={styles.coverLabel}>{upper(t('serverAdmin.events.cover'))}</Text>
        {cover && cover !== 'remove' ? (
          <CroppedPreview uri={cover.uri} crop={cover.crop} style={styles.cover} />
        ) : (
          coverUri && <Image source={{ uri: coverUri }} style={styles.cover} />
        )}
        <View style={{ flexDirection: 'row', gap: space.sm }}>
          <Button
            title={t('serverAdmin.events.coverPick')}
            variant="secondary"
            onPress={() =>
              void pickAndCrop('banner').then((picked) => {
                if (picked) setCover({ uri: picked.asset.uri, name: picked.asset.fileName ?? 'cover.jpg', type: picked.asset.mimeType ?? 'image/jpeg', crop: picked.crop });
              })
            }
          />
          {coverUri && (
            <Button title={t('serverAdmin.events.coverRemove')} variant="secondary" onPress={() => setCover(event?.coverUrl ? 'remove' : null)} />
          )}
        </View>
      </View>
      {errors[''] && <ErrorText>{errors['']}</ErrorText>}
      <Button title={event ? t('actions.save') : t('explore.events.submit')} busy={busy} onPress={() => void save()} />
      <DateTimeSheet
        key={picking ?? 'closed'}
        visible={picking !== null}
        title={picking === 'end' ? t('explore.events.endsAt') : t('explore.events.startsAt')}
        value={(picking === 'end' ? end : null) ?? start}
        onClose={() => setPicking(null)}
        onPick={(date) => {
          if (picking === 'end') setEnd(date);
          else setStart(date);
          setPicking(null);
        }}
      />
    </SettingsScreen>
  );
}

function DateRow({ label, value, onPress, onClear }: { label: string; value: Date; onPress: () => void; onClear?: () => void }) {
  const colors = useColors();
  const settingsStyles = useSettingsStyles();
  const { t } = useTranslation();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label}, ${dateTimeLabel(value.toISOString())}`}
      onPress={onPress}
      style={({ pressed }) => [settingsStyles.row, pressed && { backgroundColor: colors.hover }]}
    >
      <Icon name="clock" size={20} color={colors.muted} />
      <Text style={settingsStyles.rowLabel}>{label}</Text>
      <Text numberOfLines={1} style={settingsStyles.rowValue}>
        {dateTimeLabel(value.toISOString())}
      </Text>
      {onClear ? (
        <IconButton icon="close" size={18} label={t('explore.events.removeEnd')} onPress={onClear} />
      ) : (
        <Icon name="chevronRight" size={16} color={colors.faint} />
      )}
    </Pressable>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  slot: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 56, paddingLeft: space.md, paddingRight: space.xs, paddingVertical: space.sm },
  slotDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  slotInput: {
    minHeight: 40,
    backgroundColor: colors.field,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radius.lg,
    paddingHorizontal: space.md,
    color: colors.text,
    fontSize: font.base,
    fontFamily: fonts.regular,
  },
  slotCount: { width: 64, textAlign: 'center' },
  coverLabel: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5, paddingHorizontal: space.xs },
  cover: { width: '100%', aspectRatio: 5 / 2, borderRadius: radius.lg, backgroundColor: colors.sunken },
  multiline: {
    minHeight: 96,
    textAlignVertical: 'top',
    paddingTop: space.md,
    backgroundColor: colors.field,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radius.lg,
    paddingHorizontal: space.md,
    color: colors.text,
    fontSize: font.base,
    fontFamily: fonts.regular,
  },
}));
