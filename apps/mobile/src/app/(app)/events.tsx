import {
  displayNameOf,
  eventRsvpStatuses,
  Permission,
  type CalendarFeedSecret,
  type CalendarFeedStatus,
  type EventRsvpStatus,
  type PublicUser,
  type ServerEventView,
} from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Image, Pressable, RefreshControl, ScrollView, SectionList, StyleSheet, Text, View } from 'react-native';
import { Alert } from '../../dialog';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api, errorText, queryClient, useCurrentUser } from '../../api';
import { absoluteUrl } from '../../config';
import { openVoiceChannel } from '../../components/Navigator';
import { ScreenHeader } from '../../components/ScreenHeader';
import {
  Avatar,
  Button,
  copyText,
  EmptyState,
  ErrorText,
  Icon,
  IconButton,
  ListSkeleton,
  openWeb,
  Sheet,
  SheetGroup,
  SheetHeader,
  SheetItem,
  SheetScroll,
  shareText,
  withHaptics,
} from '../../components/ui';
import { answerEvent, cancelEvent, endOf, eventTime, eventUsersKey, useEvents } from '../../events';
import { formatDay } from '../../format';
import i18next, { upper } from '../../i18n';
import { canAny, displayName, useMembers, useServer } from '../../servers';
import { openProfile } from '../../sheets';
import { font, fonts, makeStyles, radius, space, useColors } from '../../theme';

type Phase = 'live' | 'upcoming' | 'past';
type AttendeeTab = EventRsvpStatus | 'WAITLIST';
type Answer = (event: ServerEventView, status: EventRsvpStatus | null, slotId?: string | null) => void;

const phaseOf = (event: ServerEventView, now: number): Phase =>
  endOf(event) <= now ? 'past' : !event.cancelled && Date.parse(event.startsAt) <= now ? 'live' : 'upcoming';

// Sections move as events start and end while the screen stays open.
function useNow() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

const monthFormat = () => new Intl.DateTimeFormat(i18next.language, { month: 'short' });
const monthTitleFormat = () => new Intl.DateTimeFormat(i18next.language, { month: 'long', year: 'numeric' });
const weekdayFormat = () => new Intl.DateTimeFormat(i18next.language, { weekday: 'short' });

const isFull = (event: ServerEventView) => event.capacity !== null && event.rsvpCount >= event.capacity;

export default function Events() {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const { serverId, eventId } = useLocalSearchParams<{ serverId: string; eventId?: string }>();
  const me = useCurrentUser();
  const server = useServer(serverId).data;
  const events = useEvents(serverId);
  const members = useMembers(serverId).data;
  const now = useNow();
  const [view, setView] = useState<'list' | 'calendar'>('list');
  const [opened, setOpened] = useState<{ id: string; people: AttendeeTab | null } | null>(eventId ? { id: eventId, people: null } : null);
  const [feedOpen, setFeedOpen] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const canManage = !!server && canAny(server.permissions, Permission.MANAGE_EVENTS | Permission.ADMINISTRATOR);
  const list = events.data ?? [];
  const live = list.filter((e) => phaseOf(e, now) === 'live');
  const upcoming = list.filter((e) => phaseOf(e, now) === 'upcoming');
  const past = list.filter((e) => phaseOf(e, now) === 'past').reverse();
  const sections = [
    ...(live.length ? [{ key: 'live' as const, title: t('explore.events.live'), data: live }] : []),
    { key: 'upcoming' as const, title: t('explore.events.upcoming'), data: upcoming },
    ...(past.length ? [{ key: 'past' as const, title: t('explore.events.past'), data: past }] : []),
  ];
  const openedEvent = list.find((e) => e.id === opened?.id) ?? null;
  const create = () => router.push({ pathname: '/event-edit', params: { serverId } });

  // A reminder or link may name an event that is no longer listed (older than a week).
  const missing = !!eventId && !!events.data && !events.data.some((e) => e.id === eventId);

  const answer: Answer = (event, status, slotId) => {
    setPending(event.id);
    setError(null);
    answerEvent(event, status, slotId)
      .catch((err: unknown) => setError(errorText(err)))
      .finally(() => setPending(null));
  };

  const nameOf = (user: PublicUser) => {
    const member = members?.find((m) => m.user.id === user.id);
    return member ? displayName(member) : displayNameOf(user);
  };

  const renderEvent = (event: ServerEventView) => {
    const phase = phaseOf(event, now);
    const start = new Date(event.startsAt);
    const voiceChannel = event.channelId ? server?.channels.find((c) => c.id === event.channelId) : undefined;
    const dim = event.cancelled || phase === 'past';
    const canRsvp = !event.cancelled && phase !== 'past';
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${event.title}, ${eventTime(event)}`}
        onPress={() => setOpened({ id: event.id, people: null })}
        onLongPress={withHaptics(() => setOpened({ id: event.id, people: null }))}
        style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.hover }]}
      >
        <View style={styles.rowTop}>
          <View style={[styles.date, phase === 'live' && styles.dateLive]}>
            <Text style={[styles.month, phase === 'live' && { color: colors.accent }]}>{upper(monthFormat().format(start))}</Text>
            <Text style={[styles.day, dim && { color: colors.muted }]}>{start.getDate()}</Text>
          </View>
          <View style={styles.body}>
            {(phase === 'live' || event.cancelled) && (
              <View style={[styles.badge, phase === 'live' ? styles.badgeLive : styles.badgeCancelled]}>
                <Text style={[styles.badgeText, phase === 'live' && { color: colors.accentFg }]}>
                  {upper(event.cancelled ? t('explore.events.cancelled') : t('explore.events.liveNow'))}
                </Text>
              </View>
            )}
            {event.coverUrl && <Image source={{ uri: absoluteUrl(event.coverUrl) }} style={[styles.cover, dim && { opacity: 0.6 }]} />}
            <Text numberOfLines={2} style={[styles.title, dim && { color: colors.muted }]}>
              {event.title}
            </Text>
            <Text numberOfLines={1} style={styles.meta}>
              {eventTime(event)}
              {event.recurrence !== 'NONE' ? ` · ${t(`serverAdmin.events.recurrences.${event.recurrence}`)}` : ''}
            </Text>
            {(voiceChannel || event.location) && (
              <View style={styles.place}>
                <Icon name={voiceChannel ? (voiceChannel.type === 'STAGE' ? 'stage' : 'speaker') : 'mapPin'} size={14} color={colors.faint} />
                <Text numberOfLines={1} style={styles.meta}>
                  {voiceChannel ? voiceChannel.name : event.location}
                </Text>
              </View>
            )}
            <Attendance event={event} />
            <Attendees event={event} nameOf={nameOf} onOpen={(tab) => setOpened({ id: event.id, people: tab })} />
          </View>
        </View>
        {canRsvp && <RsvpButtons event={event} busy={pending === event.id} onAnswer={(status) => answer(event, status)} />}
      </Pressable>
    );
  };

  const refresh = (
    <RefreshControl refreshing={events.isRefetching} onRefresh={() => void events.refetch()} tintColor={colors.accent} colors={[colors.accent]} />
  );

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <ScreenHeader
        title={t('explore.events.title')}
        subtitle={server?.name}
        actions={
          <>
            <IconButton icon="link" label={t('explore.events.feed.title')} color={colors.text} onPress={() => setFeedOpen(true)} />
            {canManage && <IconButton icon="plus" label={t('explore.events.create')} color={colors.text} onPress={create} />}
          </>
        }
      />
      {events.data && (
        <View accessibilityRole="tablist" style={styles.views}>
          {(['list', 'calendar'] as const).map((key) => (
            <Pressable
              key={key}
              accessibilityRole="tab"
              accessibilityState={{ selected: view === key }}
              onPress={() => setView(key)}
              style={[styles.viewTab, view === key && styles.viewTabOn]}
            >
              <Text style={[styles.viewText, view === key && { color: colors.text }]}>{t(`explore.events.view.${key}`)}</Text>
            </Pressable>
          ))}
        </View>
      )}
      {(error || missing) && !openedEvent && (
        <View style={styles.error}>
          <ErrorText>{error ?? t('explore.events.notFound')}</ErrorText>
        </View>
      )}
      {events.isPending ? (
        <ListSkeleton rows={5} avatar />
      ) : events.isError ? (
        <EmptyState
          title={t('explore.events.loadFailed')}
          text={errorText(events.error)}
          action={<Button title={t('actions.retry')} variant="secondary" onPress={() => void events.refetch()} />}
        />
      ) : view === 'calendar' ? (
        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ padding: space.md, paddingBottom: insets.bottom + space.xl }} refreshControl={refresh}>
          <EventCalendar events={list} renderEvent={renderEvent} />
        </ScrollView>
      ) : list.length === 0 ? (
        <EmptyState
          title={t('explore.events.empty')}
          text={canManage ? t('explore.events.emptyManage') : t('explore.events.emptyHint')}
          action={canManage ? <Button title={t('explore.events.create')} onPress={create} /> : undefined}
        />
      ) : (
        <SectionList
          showsVerticalScrollIndicator={false}
          sections={sections}
          keyExtractor={(e) => e.id}
          stickySectionHeadersEnabled={false}
          contentContainerStyle={{ padding: space.md, paddingBottom: insets.bottom + space.xl }}
          refreshControl={refresh}
          renderSectionHeader={({ section }) => (
            <Text accessibilityRole="header" style={styles.section}>
              {upper(section.title)}
            </Text>
          )}
          renderSectionFooter={({ section }) =>
            section.key === 'upcoming' && section.data.length === 0 ? <Text style={styles.sectionEmpty}>{t('explore.events.empty')}</Text> : null
          }
          ItemSeparatorComponent={() => <View style={{ height: space.sm }} />}
          renderItem={({ item }) => renderEvent(item)}
        />
      )}
      <Sheet
        visible={openedEvent !== null}
        onClose={() => {
          setOpened(null);
          setError(null);
        }}
      >
        {openedEvent &&
          (opened?.people ? (
            <AttendeesPage
              event={openedEvent}
              initial={opened.people}
              nameOf={nameOf}
              onBack={() => setOpened({ id: openedEvent.id, people: null })}
              onClose={() => setOpened(null)}
            />
          ) : (
            <EventDetail
              event={openedEvent}
              phase={phaseOf(openedEvent, now)}
              creator={openedEvent.createdBy && nameOf(openedEvent.createdBy)}
              canEdit={canManage || openedEvent.createdBy?.id === me.id}
              busy={pending === openedEvent.id}
              error={error}
              nameOf={nameOf}
              onAnswer={answer}
              onPeople={(tab) => setOpened({ id: openedEvent.id, people: tab })}
              onClose={() => setOpened(null)}
            />
          ))}
      </Sheet>
      <Sheet visible={feedOpen} onClose={() => setFeedOpen(false)}>
        {feedOpen && <CalendarFeedSheet serverId={serverId} />}
      </Sheet>
    </View>
  );
}

// Tapping the answer you already gave takes it back.
function RsvpButtons({ event, busy, onAnswer }: { event: ServerEventView; busy: boolean; onAnswer: (status: EventRsvpStatus | null) => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={t('explore.events.rsvp.label')} style={[styles.segments, busy && { opacity: 0.6 }]}>
      {eventRsvpStatuses.map((status) => {
        const on = event.myRsvp === status;
        return (
          <Pressable
            key={status}
            accessibilityRole="radio"
            accessibilityState={{ checked: on, disabled: busy }}
            accessibilityHint={status === 'GOING' && !on && isFull(event) ? t('explore.events.fullHint') : undefined}
            disabled={busy}
            onPress={() => onAnswer(on ? null : status)}
            style={({ pressed }) => [styles.segment, on && styles.segmentOn, pressed && !on && { backgroundColor: colors.hover }]}
          >
            <Text numberOfLines={1} style={[styles.segmentText, on && { color: colors.text }]}>
              {t(`explore.events.rsvp.${status}`)}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

// "5/10 kişi · Dolu · 2 kişi belki", then the viewer's place on the waitlist or its length.
function Attendance({ event }: { event: ServerEventView }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const parts = [
    event.capacity === null
      ? t('explore.events.rsvpCount', { count: event.rsvpCount })
      : t('explore.events.capacity', { count: event.rsvpCount, capacity: event.capacity }),
    ...(isFull(event) ? [t('explore.events.full')] : []),
    ...(event.rsvpCounts.MAYBE > 0 ? [t('explore.events.maybeCount', { count: event.rsvpCounts.MAYBE })] : []),
    ...(event.waitlistPosition === null && event.waitlistCount > 0 ? [t('explore.events.waitlistCount', { count: event.waitlistCount })] : []),
  ];
  return (
    <View style={{ gap: 2, marginTop: space.xs }}>
      <Text style={styles.count}>{parts.join(' · ')}</Text>
      {event.waitlistPosition !== null && (
        <Text style={styles.waitlist}>{t('explore.events.waitlistPosition', { position: event.waitlistPosition })}</Text>
      )}
    </View>
  );
}

const shownAvatars = 6;

function AvatarStack({ users, ring }: { users: PublicUser[]; ring: string }) {
  return (
    <View style={{ flexDirection: 'row' }}>
      {users.slice(0, shownAvatars).map((user, i) => (
        <View key={user.id} style={{ marginLeft: i === 0 ? 0 : -6, borderRadius: 13, borderWidth: 2, borderColor: ring }}>
          <Avatar user={user} size={22} />
        </View>
      ))}
    </View>
  );
}

function Attendees({ event, nameOf, onOpen }: { event: ServerEventView; nameOf: (user: PublicUser) => string; onOpen: (tab: AttendeeTab) => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const groups = [
    { tab: 'GOING' as const, label: t('explore.events.goingList'), users: event.goingUsers, total: event.rsvpCount },
    { tab: 'MAYBE' as const, label: t('explore.events.maybeList'), users: event.maybeUsers, total: event.rsvpCounts.MAYBE },
  ].filter((g) => g.users.length > 0);
  if (groups.length === 0) return null;
  return (
    <View style={styles.attendees}>
      {groups.map((group) => (
        <Pressable
          key={group.tab}
          accessibilityRole="button"
          accessibilityLabel={`${group.label}: ${group.users.slice(0, shownAvatars).map(nameOf).join(', ')}`}
          onPress={() => onOpen(group.tab)}
          hitSlop={4}
          style={({ pressed }) => [styles.attendeeGroup, pressed && { backgroundColor: colors.hover }]}
        >
          <Text style={styles.attendeeLabel}>{group.label}</Text>
          <AvatarStack users={group.users} ring={colors.surface} />
          {group.total > shownAvatars && <Text style={styles.attendeeLabel}>{t('explore.events.more', { count: group.total - shownAvatars })}</Text>}
        </Pressable>
      ))}
    </View>
  );
}

function Slots({ event, open, busy, onAnswer }: { event: ServerEventView; open: boolean; busy: boolean; onAnswer: Answer }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <View style={{ gap: space.sm }}>
      <Text style={styles.detailLabel}>{upper(t('explore.events.slots'))}</Text>
      <View style={styles.slots}>
        {event.slots.map((slot, i) => {
          const mine = event.mySlotId === slot.id;
          const taken = slot.users.length >= slot.capacity;
          return (
            <View key={slot.id} style={[styles.slot, i > 0 && styles.slotDivider]}>
              <View style={{ flex: 1, minWidth: 0, gap: space.xs }}>
                <Text numberOfLines={1} style={styles.slotName}>
                  {slot.name}
                  <Text style={styles.slotCount}>
                    {'  '}
                    {slot.users.length}/{slot.capacity}
                  </Text>
                </Text>
                {slot.users.length > 0 && <AvatarStack users={slot.users} ring={colors.base} />}
              </View>
              {open && event.going && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t(mine ? 'explore.events.slotLeave' : 'explore.events.slotTake', { name: slot.name })}
                  accessibilityState={{ disabled: busy || (!mine && taken), selected: mine }}
                  disabled={busy || (!mine && taken)}
                  onPress={() => onAnswer(event, 'GOING', mine ? null : slot.id)}
                  style={({ pressed }) => [styles.slotButton, mine && styles.segmentOn, pressed && { opacity: 0.8 }, !mine && taken && { opacity: 0.5 }]}
                >
                  <Text style={[styles.slotButtonText, mine && { color: colors.text }]}>
                    {mine ? t('explore.events.slotLeaveShort') : taken ? t('explore.events.full') : t('explore.events.slotTakeShort')}
                  </Text>
                </Pressable>
              )}
            </View>
          );
        })}
      </View>
    </View>
  );
}

function EventDetail({
  event,
  phase,
  creator,
  canEdit,
  busy,
  error,
  nameOf,
  onAnswer,
  onPeople,
  onClose,
}: {
  event: ServerEventView;
  phase: Phase;
  creator: string | null;
  canEdit: boolean;
  busy: boolean;
  error: string | null;
  nameOf: (user: PublicUser) => string;
  onAnswer: Answer;
  onPeople: (tab: AttendeeTab) => void;
  onClose: () => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const server = useServer(event.serverId).data;
  const voiceChannel = event.channelId ? server?.channels.find((c) => c.id === event.channelId) : undefined;
  const canRsvp = !event.cancelled && phase !== 'past';
  const editable = canEdit && !event.cancelled;

  const confirmCancel = () =>
    Alert.alert(t('explore.events.cancelTitle'), t('explore.events.cancelMessage', { title: event.title }), [
      { text: t('actions.cancel'), style: 'cancel' },
      {
        text: t('explore.events.cancelConfirm'),
        style: 'destructive',
        onPress: () => {
          onClose();
          cancelEvent(event).catch((err: unknown) => Alert.alert(t('explore.events.cancelTitle'), errorText(err)));
        },
      },
    ]);

  return (
    <SheetScroll>
      <SheetHeader
        leading={<Icon name="calendar" size={22} color={phase === 'live' ? colors.accent : colors.muted} />}
        title={event.title}
        subtitle={eventTime(event)}
      />
      <View style={styles.detail}>
        {event.cancelled && <Text style={styles.detailNote}>{t('explore.events.cancelled')}</Text>}
        {phase === 'past' && !event.cancelled && <Text style={[styles.detailNote, { color: colors.muted }]}>{t('explore.events.ended')}</Text>}
        {(voiceChannel || event.location) && (
          <View style={styles.place}>
            <Icon name={voiceChannel ? (voiceChannel.type === 'STAGE' ? 'stage' : 'speaker') : 'mapPin'} size={16} color={colors.muted} />
            <Text style={styles.detailText}>{voiceChannel ? voiceChannel.name : event.location}</Text>
          </View>
        )}
        {event.description && <Text style={styles.detailText}>{event.description}</Text>}
        {canRsvp && <RsvpButtons event={event} busy={busy} onAnswer={(status) => onAnswer(event, status)} />}
        {canRsvp && isFull(event) && event.myRsvp !== 'GOING' && <Text style={styles.hint}>{t('explore.events.fullHint')}</Text>}
        {error && <ErrorText>{error}</ErrorText>}
        <Attendance event={event} />
        <Attendees event={event} nameOf={nameOf} onOpen={onPeople} />
        {event.slots.length > 0 && <Slots event={event} open={canRsvp} busy={busy} onAnswer={onAnswer} />}
        {event.createdBy && creator && (
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              onClose();
              openProfile(event.createdBy!.id, event.serverId);
            }}
            style={styles.creator}
          >
            <Avatar user={event.createdBy} size={24} ring={colors.surface} />
            <Text numberOfLines={1} style={styles.meta}>
              {t('explore.events.createdBy', { name: creator })}
            </Text>
          </Pressable>
        )}
      </View>
      <SheetGroup>
        <SheetItem icon="users" label={t('explore.events.people.title')} more onPress={() => onPeople('GOING')} />
        {voiceChannel && canRsvp && (
          <SheetItem
            icon="speaker"
            label={t('explore.events.joinChannel')}
            onPress={() => {
              onClose();
              openVoiceChannel(event.serverId, voiceChannel);
            }}
          />
        )}
        {editable && (
          <SheetItem
            icon="pencil"
            label={t('explore.events.edit')}
            onPress={() => {
              onClose();
              router.push({ pathname: '/event-edit', params: { serverId: event.serverId, eventId: event.id } });
            }}
          />
        )}
        <SheetItem
          icon="copy"
          label={t('explore.events.copyId')}
          onPress={() => {
            onClose();
            void copyText(event.id);
          }}
        />
      </SheetGroup>
      {editable && (
        <SheetGroup>
          <SheetItem icon="trash" danger label={t('explore.events.cancel')} onPress={confirmCancel} />
        </SheetGroup>
      )}
    </SheetScroll>
  );
}

const attendeeTabs: AttendeeTab[] = ['GOING', 'MAYBE', 'NOT_GOING', 'WAITLIST'];

function AttendeesPage({
  event,
  initial,
  nameOf,
  onBack,
  onClose,
}: {
  event: ServerEventView;
  initial: AttendeeTab;
  nameOf: (user: PublicUser) => string;
  onBack: () => void;
  onClose: () => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const [tab, setTab] = useState(initial);
  const counts: Record<AttendeeTab, number> = { ...event.rsvpCounts, GOING: event.rsvpCount, WAITLIST: event.waitlistCount };
  const users = useQuery({
    queryKey: [...eventUsersKey(event.serverId, event.id), tab],
    queryFn: async () =>
      (await api<{ users: PublicUser[] }>(`/api/servers/${event.serverId}/events/${event.id}/users?status=${tab}`)).users,
  });
  return (
    <>
      <SheetHeader title={t('explore.events.people.title')} subtitle={event.title} onBack={onBack} />
      <View accessibilityRole="tablist" style={styles.peopleTabs}>
        {attendeeTabs.map((key) => (
          <Pressable
            key={key}
            accessibilityRole="tab"
            accessibilityState={{ selected: tab === key }}
            onPress={() => setTab(key)}
            style={[styles.peopleTab, tab === key && styles.viewTabOn]}
          >
            <Text numberOfLines={1} style={[styles.viewText, tab === key && { color: colors.text }]}>
              {t(`explore.events.people.${key}`)}
            </Text>
            <Text style={styles.peopleCount}>{counts[key]}</Text>
          </Pressable>
        ))}
      </View>
      <SheetScroll>
        {users.isPending ? (
          <ListSkeleton rows={4} avatar />
        ) : users.isError ? (
          <View style={styles.detail}>
            <ErrorText>{errorText(users.error)}</ErrorText>
          </View>
        ) : users.data.length === 0 ? (
          <Text style={[styles.hint, styles.peopleEmpty]}>{t('explore.events.people.empty')}</Text>
        ) : (
          users.data.map((user, i) => (
            <Pressable
              key={user.id}
              accessibilityRole="button"
              onPress={() => {
                onClose();
                openProfile(user.id, event.serverId);
              }}
              style={({ pressed }) => [styles.person, pressed && { backgroundColor: colors.hover }]}
            >
              {tab === 'WAITLIST' && <Text style={styles.personPlace}>{i + 1}.</Text>}
              <Avatar user={user} size={32} ring={colors.surface} />
              <Text numberOfLines={1} style={styles.personName}>
                {nameOf(user)}
              </Text>
            </Pressable>
          ))
        )}
      </SheetScroll>
    </>
  );
}

const dayKey = (date: Date) => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
const addDays = (date: Date, days: number) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
// Both languages the app speaks (tr-TR, en-GB) start the week on Monday.
const mondayOffset = (date: Date) => (date.getDay() + 6) % 7;

// Start times of an event in [from, to): a recurring one repeats from its next occurrence on, as the API moves it.
function occurrences(event: ServerEventView, from: Date, to: Date) {
  const starts: Date[] = [];
  const next = new Date(event.startsAt);
  while (next < to) {
    if (next >= from) starts.push(new Date(next));
    if (event.recurrence === 'NONE' || event.cancelled) break;
    if (event.recurrence === 'DAILY') next.setUTCDate(next.getUTCDate() + 1);
    else if (event.recurrence === 'WEEKLY') next.setUTCDate(next.getUTCDate() + 7);
    else next.setUTCMonth(next.getUTCMonth() + 1);
  }
  return starts;
}

function EventCalendar({ events, renderEvent }: { events: ServerEventView[]; renderEvent: (event: ServerEventView) => ReactNode }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const today = new Date();
  const [month, setMonth] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1));
  const [selected, setSelected] = useState(() => new Date(today.getFullYear(), today.getMonth(), today.getDate()));
  const gridStart = addDays(month, -mondayOffset(month));
  const daysInMonth = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const weeks = Math.ceil((mondayOffset(month) + daysInMonth) / 7);
  const gridEnd = addDays(gridStart, weeks * 7);
  const byDay = new Map<string, ServerEventView[]>();
  for (const event of events) {
    for (const start of occurrences(event, gridStart, gridEnd)) {
      const key = dayKey(start);
      byDay.set(key, [...(byDay.get(key) ?? []), event]);
    }
  }
  const days = Array.from({ length: weeks * 7 }, (_, i) => addDays(gridStart, i));
  const selectedEvents = byDay.get(dayKey(selected)) ?? [];
  const moveMonth = (by: number) => setMonth(new Date(month.getFullYear(), month.getMonth() + by, 1));
  const isThisMonth = month.getFullYear() === today.getFullYear() && month.getMonth() === today.getMonth();

  return (
    <View style={{ gap: space.md }}>
      <View style={styles.calendarHead}>
        <Text accessibilityRole="header" accessibilityLiveRegion="polite" style={styles.calendarTitle}>
          {upper(monthTitleFormat().format(month))}
        </Text>
        {!isThisMonth && (
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              setMonth(new Date(today.getFullYear(), today.getMonth(), 1));
              setSelected(new Date(today.getFullYear(), today.getMonth(), today.getDate()));
            }}
            style={({ pressed }) => [styles.todayButton, pressed && { backgroundColor: colors.hover }]}
          >
            <Text style={styles.slotButtonText}>{t('explore.events.calendar.today')}</Text>
          </Pressable>
        )}
        <IconButton icon="chevronLeft" label={t('explore.events.calendar.previous')} color={colors.text} onPress={() => moveMonth(-1)} />
        <IconButton icon="chevronRight" label={t('explore.events.calendar.next')} color={colors.text} onPress={() => moveMonth(1)} />
      </View>
      <View style={styles.grid}>
        <View style={styles.week}>
          {days.slice(0, 7).map((day) => (
            <Text key={`head-${day.getDay()}`} style={styles.weekday} importantForAccessibility="no">
              {upper(weekdayFormat().format(day))}
            </Text>
          ))}
        </View>
        {Array.from({ length: weeks }, (_, w) => (
          <View key={w} style={styles.week}>
            {days.slice(w * 7, w * 7 + 7).map((day) => {
              const dayEvents = byDay.get(dayKey(day)) ?? [];
              const inMonth = day.getMonth() === month.getMonth();
              const isToday = dayKey(day) === dayKey(today);
              const isSelected = dayKey(day) === dayKey(selected);
              return (
                <Pressable
                  key={dayKey(day)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: isSelected }}
                  accessibilityLabel={`${formatDay(day.toISOString())}${dayEvents.length ? `, ${t('explore.events.calendar.count', { count: dayEvents.length })}` : ''}`}
                  onPress={() => {
                    setSelected(day);
                    if (!inMonth) setMonth(new Date(day.getFullYear(), day.getMonth(), 1));
                  }}
                  style={({ pressed }) => [styles.cell, isSelected ? styles.cellSelected : pressed && { backgroundColor: colors.hover }]}
                >
                  <Text
                    style={[
                      styles.cellDay,
                      !inMonth && { color: colors.faint },
                      isToday && { color: colors.accent, fontFamily: fonts.bold },
                    ]}
                  >
                    {day.getDate()}
                  </Text>
                  <View style={styles.dots}>
                    {dayEvents.slice(0, 3).map((event, i) => (
                      <View key={`${event.id}-${i}`} style={[styles.dot, { backgroundColor: event.cancelled ? colors.faint : colors.accent }]} />
                    ))}
                  </View>
                </Pressable>
              );
            })}
          </View>
        ))}
      </View>
      <Text accessibilityRole="header" style={styles.section}>
        {upper(formatDay(selected.toISOString()))}
      </Text>
      {selectedEvents.length === 0 ? (
        <Text style={styles.sectionEmpty}>{t('explore.events.calendar.empty')}</Text>
      ) : (
        <View style={{ gap: space.sm }}>
          {selectedEvents.map((event, i) => (
            <View key={`${event.id}-${i}`}>{renderEvent(event)}</View>
          ))}
        </View>
      )}
    </View>
  );
}

const feedKey = (serverId: string) => ['calendarFeed', serverId];

// Google Calendar's subscribe link; it wants the feed as webcal:// in cid.
const googleSubscribeUrl = (url: string) => `https://calendar.google.com/calendar/r?cid=${url.replace(/^https?:/, 'webcal:')}`;

// The secret URL only comes back from POST, which replaces the old one; GET only says whether one exists.
function CalendarFeedSheet({ serverId }: { serverId: string }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const status = useQuery({ queryKey: feedKey(serverId), queryFn: () => api<CalendarFeedStatus>(`/api/servers/${serverId}/calendar-feed`) });
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const created = useRef(false);

  const run = (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    action()
      .catch((err: unknown) => setError(errorText(err)))
      .finally(() => {
        setBusy(false);
        void queryClient.invalidateQueries({ queryKey: feedKey(serverId) });
      });
  };
  const create = () =>
    run(async () => {
      setUrl((await api<CalendarFeedSecret>(`/api/servers/${serverId}/calendar-feed`, { method: 'POST' })).url);
      setCopied(false);
    });

  // With no feed yet there is no old link to break, so the first one is made right away.
  useEffect(() => {
    if (status.data && !status.data.feed && !created.current) {
      created.current = true;
      create();
    }
  });

  const confirmRegenerate = () =>
    Alert.alert(t('explore.events.feed.regenerate'), t('explore.events.feed.regenerateMessage'), [
      { text: t('actions.cancel'), style: 'cancel' },
      { text: t('explore.events.feed.regenerateConfirm'), style: 'destructive', onPress: create },
    ]);
  const confirmRemove = () =>
    Alert.alert(t('explore.events.feed.remove'), t('explore.events.feed.removeMessage'), [
      { text: t('actions.cancel'), style: 'cancel' },
      {
        text: t('explore.events.feed.removeConfirm'),
        style: 'destructive',
        onPress: () =>
          run(async () => {
            await api<void>(`/api/servers/${serverId}/calendar-feed`, { method: 'DELETE' });
            created.current = true;
            setUrl(null);
          }),
      },
    ]);

  const hasFeed = !!url || !!status.data?.feed;
  return (
    <SheetScroll>
      <SheetHeader
        leading={<Icon name="calendar" size={22} color={colors.muted} />}
        title={t('explore.events.feed.title')}
        subtitle={t('explore.events.feed.intro')}
      />
      <View style={styles.detail}>
        {(status.error || error) && <ErrorText>{error ?? errorText(status.error)}</ErrorText>}
        {url ? (
          <View style={styles.feedBox}>
            <Text selectable numberOfLines={2} style={styles.feedUrl}>
              {url}
            </Text>
            <Text style={styles.hint}>{t('explore.events.feed.private')}</Text>
          </View>
        ) : status.isPending || busy ? (
          <ListSkeleton rows={2} />
        ) : (
          status.data?.feed && <Text style={styles.hint}>{t('explore.events.feed.exists')}</Text>
        )}
      </View>
      {url && (
        <SheetGroup>
          <SheetItem
            icon={copied ? 'check' : 'copy'}
            label={copied ? t('explore.events.feed.copied') : t('explore.events.feed.copy')}
            onPress={() => {
              void copyText(url);
              setCopied(true);
            }}
          />
          <SheetItem icon="share" label={t('explore.events.feed.share')} onPress={() => void shareText(url)} />
          <SheetItem icon="external" label={t('explore.events.feed.google')} onPress={() => void openWeb(googleSubscribeUrl(url))} />
        </SheetGroup>
      )}
      {hasFeed && !busy && (
        <SheetGroup>
          <SheetItem icon="refresh" label={t('explore.events.feed.regenerate')} onPress={confirmRegenerate} />
          <SheetItem icon="trash" danger label={t('explore.events.feed.remove')} onPress={confirmRemove} />
        </SheetGroup>
      )}
      {!hasFeed && status.data && !busy && (
        <View style={styles.detailAction}>
          <Button title={t('explore.events.feed.create')} onPress={create} />
        </View>
      )}
    </SheetScroll>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  cover: { width: '100%', aspectRatio: 5 / 2, borderRadius: radius.lg, backgroundColor: colors.sunken, marginBottom: space.xs },
  root: { flex: 1, backgroundColor: colors.base },
  error: { paddingHorizontal: space.lg, paddingTop: space.md },
  views: { flexDirection: 'row', gap: space.xs, paddingHorizontal: space.md, paddingTop: space.xs },
  viewTab: { minHeight: 36, paddingHorizontal: space.lg, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  viewTabOn: { backgroundColor: colors.raised },
  viewText: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.semibold },
  section: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5, paddingHorizontal: space.xs, paddingTop: space.md, paddingBottom: space.sm },
  sectionEmpty: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, paddingHorizontal: space.xs, paddingBottom: space.sm },
  row: { gap: space.md, backgroundColor: colors.surface, borderRadius: radius.xl, padding: space.md },
  rowTop: { flexDirection: 'row', gap: space.md },
  date: {
    width: 48,
    alignSelf: 'flex-start',
    alignItems: 'center',
    paddingVertical: space.xs,
    borderRadius: radius.lg,
    backgroundColor: colors.base,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  dateLive: { borderColor: colors.accent, borderWidth: 1 },
  month: { color: colors.faint, fontSize: 11, fontFamily: fonts.bold, letterSpacing: 0.4 },
  day: { color: colors.text, fontSize: font.xl, fontFamily: fonts.bold, lineHeight: 24 },
  body: { flex: 1, minWidth: 0, gap: 2 },
  badge: { alignSelf: 'flex-start', borderRadius: radius.sm, paddingHorizontal: space.xs + 2, paddingVertical: 1, marginBottom: 2 },
  badgeLive: { backgroundColor: colors.accent },
  badgeCancelled: { borderWidth: 1, borderColor: colors.fieldBorder },
  badgeText: { color: colors.muted, fontSize: 10, fontFamily: fonts.bold, letterSpacing: 0.4 },
  title: { color: colors.text, fontSize: font.base, fontFamily: fonts.semibold },
  meta: { flexShrink: 1, color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular },
  place: { flexDirection: 'row', alignItems: 'center', gap: space.xs, minWidth: 0 },
  count: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.medium },
  waitlist: { color: colors.text, fontSize: font.xs, fontFamily: fonts.semibold },
  hint: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular, lineHeight: 16 },
  segments: { flexDirection: 'row', borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, padding: 2 },
  segment: { flex: 1, minHeight: 40, alignItems: 'center', justifyContent: 'center', borderRadius: radius.md, paddingHorizontal: space.xs },
  segmentOn: { backgroundColor: colors.accentSoft },
  segmentText: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.semibold },
  attendees: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs, marginTop: space.xs, marginLeft: -space.xs },
  attendeeGroup: { flexDirection: 'row', alignItems: 'center', gap: space.xs, minHeight: 32, paddingHorizontal: space.xs, borderRadius: radius.md },
  attendeeLabel: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.medium },
  detailLabel: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5 },
  slots: { backgroundColor: colors.base, borderRadius: radius.xl, overflow: 'hidden' },
  slot: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 52, paddingHorizontal: space.md, paddingVertical: space.sm },
  slotDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  slotName: { color: colors.text, fontSize: font.base, fontFamily: fonts.medium },
  slotCount: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular },
  slotButton: { minHeight: 36, minWidth: 64, paddingHorizontal: space.md, borderRadius: 18, backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' },
  slotButtonText: { color: colors.text, fontSize: font.sm, fontFamily: fonts.semibold },
  detail: { paddingHorizontal: space.lg, paddingBottom: space.sm, gap: space.sm },
  detailNote: { color: colors.danger, fontSize: font.sm, fontFamily: fonts.semibold },
  detailText: { flexShrink: 1, color: colors.text, fontSize: font.base, fontFamily: fonts.regular, lineHeight: 21 },
  creator: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 36, alignSelf: 'flex-start' },
  detailAction: { paddingHorizontal: space.lg, paddingTop: space.xs },
  peopleTabs: { flexDirection: 'row', gap: 2, paddingHorizontal: space.md, paddingBottom: space.sm },
  peopleTab: { flex: 1, minHeight: 48, alignItems: 'center', justifyContent: 'center', borderRadius: radius.lg, paddingHorizontal: 2 },
  peopleCount: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.medium },
  peopleEmpty: { paddingHorizontal: space.lg, paddingVertical: space.md, fontSize: font.sm },
  person: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 48, paddingHorizontal: space.lg },
  personPlace: { width: 24, color: colors.faint, fontSize: font.sm, fontFamily: fonts.medium, textAlign: 'right' },
  personName: { flex: 1, color: colors.text, fontSize: font.base, fontFamily: fonts.medium },
  calendarHead: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  calendarTitle: { flex: 1, color: colors.text, fontSize: font.sm, fontFamily: fonts.bold, letterSpacing: 0.4, paddingHorizontal: space.xs },
  todayButton: { minHeight: 36, paddingHorizontal: space.md, borderRadius: 18, backgroundColor: colors.raised, justifyContent: 'center' },
  grid: { backgroundColor: colors.surface, borderRadius: radius.xl, padding: space.xs },
  week: { flexDirection: 'row' },
  weekday: { flex: 1, textAlign: 'center', color: colors.faint, fontSize: 11, fontFamily: fonts.bold, letterSpacing: 0.4, paddingVertical: space.sm },
  cell: { flex: 1, minHeight: 48, alignItems: 'center', justifyContent: 'center', gap: 3, borderRadius: radius.lg },
  cellSelected: { backgroundColor: colors.raised },
  cellDay: { color: colors.text, fontSize: font.sm, fontFamily: fonts.medium, fontVariant: ['tabular-nums'] },
  dots: { flexDirection: 'row', gap: 3, height: 5 },
  dot: { width: 5, height: 5, borderRadius: 2.5 },
  feedBox: { gap: space.xs, backgroundColor: colors.base, borderRadius: radius.lg, padding: space.md },
  feedUrl: { color: colors.text, fontSize: font.xs, fontFamily: fonts.mono },
}));
