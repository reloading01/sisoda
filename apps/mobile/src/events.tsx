import type { eventSchema, EventRsvpStatus, ServerEventView } from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { z } from 'zod';
import { api, fileForm, queryClient, upload } from './api';
import { Icon, IconButton } from './components/ui';
import { formatTime, sameDay } from './format';
import i18next from './i18n';
import { socket } from './socket';
import { font, fonts, makeStyles, radius, space, useColors } from './theme';
import { cropField, type Crop } from './components/ImageCrop';

// Same key as the web client.
const eventsKey = (serverId: string) => ['events', serverId];
export const eventUsersKey = (serverId: string, eventId: string) => ['eventUsers', serverId, eventId];
const byStart = (a: ServerEventView, b: ServerEventView) => Date.parse(a.startsAt) - Date.parse(b.startsAt);
export const endOf = (event: ServerEventView) => Date.parse(event.endsAt ?? event.startsAt);

export function useEvents(serverId: string) {
  return useQuery({
    queryKey: eventsKey(serverId),
    queryFn: async () => (await api<{ events: ServerEventView[] }>(`/api/servers/${serverId}/events`)).events,
  });
}

// The API sends each member a view of their own, so the viewer's answer and waitlist place are theirs.
function upsertEvent(event: ServerEventView) {
  queryClient.setQueryData<ServerEventView[]>(eventsKey(event.serverId), (events) =>
    events && [...events.filter((e) => e.id !== event.id), event].sort(byStart),
  );
  void queryClient.invalidateQueries({ queryKey: eventUsersKey(event.serverId, event.id) });
}

socket.on('event:upserted', ({ event }) => upsertEvent(event));
socket.on('event:promoted', ({ event }) => upsertEvent(event));
socket.on('connect', () => void queryClient.invalidateQueries({ queryKey: ['events'] }));

// status null clears the answer; slotId is only taken with a GOING spot.
export async function answerEvent(event: ServerEventView, status: EventRsvpStatus | null, slotId?: string | null) {
  const path = `/api/servers/${event.serverId}/events/${event.id}/rsvp`;
  const { event: saved } = await api<{ event: ServerEventView }>(
    path,
    status ? { method: 'PUT', body: { status, ...(slotId !== undefined && { slotId }) } } : { method: 'DELETE' },
  );
  upsertEvent(saved);
}

export async function saveEvent(serverId: string, eventId: string | null, body: z.output<typeof eventSchema>) {
  const { event } = await api<{ event: ServerEventView }>(`/api/servers/${serverId}/events${eventId ? `/${eventId}` : ''}`, {
    method: eventId ? 'PATCH' : 'POST',
    body,
  });
  upsertEvent(event);
  return event;
}

// cover: a picked image to upload, 'remove', or null to keep the current one.
export async function saveEventCover(event: ServerEventView, cover: { uri: string; name: string; type: string; crop: Crop } | 'remove') {
  const path = `/api/servers/${event.serverId}/events/${event.id}/cover`;
  const { event: saved } =
    cover === 'remove'
      ? await api<{ event: ServerEventView }>(path, { method: 'DELETE' })
      : await upload<{ event: ServerEventView }>(path, coverForm(cover), 'PUT');
  upsertEvent(saved);
}

function coverForm({ crop, ...file }: { uri: string; name: string; type: string; crop: Crop }) {
  const form = fileForm('cover', file);
  form.append('crop', cropField(crop));
  return form;
}

export async function cancelEvent(event: ServerEventView) {
  await api<void>(`/api/servers/${event.serverId}/events/${event.id}`, { method: 'DELETE' });
  upsertEvent({ ...event, cancelled: true });
}

const dateFormat = () => new Intl.DateTimeFormat(i18next.language, { weekday: 'short', day: 'numeric', month: 'short' });

export const dateTimeLabel = (iso: string) => `${dateFormat().format(new Date(iso))} · ${formatTime(iso)}`;

export function eventTime(event: ServerEventView) {
  const start = dateTimeLabel(event.startsAt);
  if (!event.endsAt) return start;
  const end = sameDay(event.startsAt, event.endsAt) ? formatTime(event.endsAt) : dateTimeLabel(event.endsAt);
  return i18next.t('explore.events.timeRange', { start, end });
}

const shownReminders = 3;

// The API sends 'event:reminder' to members who are going, shortly before the start, and
// 'event:promoted' to someone who just got a spot off the waitlist.
export function EventReminders() {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const [reminders, setReminders] = useState<{ event: ServerEventView; kind: 'reminder' | 'promoted' }[]>([]);

  useEffect(() => {
    const listen = (kind: 'reminder' | 'promoted') => ({ event }: { event: ServerEventView }) =>
      setReminders((current) => [{ event, kind }, ...current.filter((r) => r.event.id !== event.id)].slice(0, shownReminders));
    const onReminder = listen('reminder');
    const onPromoted = listen('promoted');
    socket.on('event:reminder', onReminder);
    socket.on('event:promoted', onPromoted);
    return () => {
      socket.off('event:reminder', onReminder);
      socket.off('event:promoted', onPromoted);
    };
  }, []);

  const dismiss = (id: string) => setReminders((current) => current.filter((r) => r.event.id !== id));
  if (reminders.length === 0) return null;
  return (
    <View pointerEvents="box-none" style={[styles.reminders, { bottom: insets.bottom + space.md }]}>
      {reminders.map(({ event, kind }) => (
        <View key={event.id} accessibilityRole="alert" style={styles.reminder}>
          <Pressable
            accessibilityRole="button"
            accessibilityHint={t('explore.events.open')}
            onPress={() => {
              dismiss(event.id);
              router.push({ pathname: '/events', params: { serverId: event.serverId, eventId: event.id } });
            }}
            style={({ pressed }) => [styles.reminderBody, pressed && { backgroundColor: colors.hover }]}
          >
            <Icon name="calendar" size={20} color={colors.accent} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text numberOfLines={2} style={styles.reminderTitle}>
                {t(`explore.events.${kind}`, { title: event.title })}
              </Text>
              <Text style={styles.reminderMeta}>
                {kind === 'reminder' ? formatTime(event.startsAt) : dateTimeLabel(event.startsAt)} · {t('explore.events.open')}
              </Text>
            </View>
          </Pressable>
          <IconButton icon="close" size={18} label={t('actions.close')} onPress={() => dismiss(event.id)} />
        </View>
      ))}
    </View>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  reminders: { position: 'absolute', left: space.md, right: space.md, gap: space.sm },
  reminder: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.raised,
    borderRadius: radius.xl,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.fieldBorder,
    paddingRight: space.xs,
    overflow: 'hidden',
  },
  reminderBody: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.md, minHeight: 56 },
  reminderTitle: { color: colors.text, fontSize: font.sm, fontFamily: fonts.semibold },
  reminderMeta: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.regular, marginTop: 2 },
}));
