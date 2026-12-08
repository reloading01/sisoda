import {
  displayNameOf,
  EVENT_CAPACITY_MAX,
  EVENT_SLOTS_MAX,
  eventRecurrences,
  eventRsvpStatuses,
  eventSchema,
  hasPermission,
  Permission,
  type CalendarFeedSecret,
  type CalendarFeedStatus,
  type EventRsvpStatus,
  type PublicUser,
  type ServerEventView,
} from '@sisoda/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import i18next from 'i18next';
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, NavLink, useNavigate } from 'react-router';
import { api, ApiError, queryClient, useCurrentUser } from '../api';
import { formatDay, formatFullDateTime, formatTime, toLocalInput, useNow, weekStart } from '../format';
import { notificationsEnabled, showNotification } from '../notifications';
import { memberNames, useDisplayName, useMembers, useServer } from '../servers';
import { onReconnect, socket } from '../socket';
import { Avatar, ConfirmDialog, Dialog, DialogActions, ErrorDialog, Field, FormError, ghostButton, inputClass, issuesToFields, Menu, primaryButton, secondaryButton, SelectField, tabListKeyDown, TextareaField, useContextMenu, useCopy, type FieldErrors, type MenuItem, optionCard } from '../ui';
import { ChevronLeftIcon, CloseIcon, IdIcon, LinkIcon, MoreIcon, PencilIcon, PlusIcon, SpeakerIcon } from '../icons';
import { SidePanelPage } from '../pages/server';
import { CroppedPreview, cropField, useImageCrop, type Crop } from './imageCrop';

const eventsKey = (serverId: string) => ['events', serverId];
const byStart = (a: ServerEventView, b: ServerEventView) => Date.parse(a.startsAt) - Date.parse(b.startsAt);
const endOf = (event: ServerEventView) => Date.parse(event.endsAt ?? event.startsAt);

function useEvents(serverId: string) {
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
}

socket.on('event:upserted', ({ event }) => upsertEvent(event));
socket.on('event:promoted', ({ event }) => upsertEvent(event));
onReconnect(() => void queryClient.invalidateQueries({ queryKey: ['events'] }));

export const eventsPath = (serverId: string) => `/app/servers/${serverId}/events`;

function CalendarIcon() {
  return (
    <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M16 3v4" />
      <path d="M8 3v4" />
      <path d="M3 10h18" />
    </svg>
  );
}

export function EventsButton({ serverId }: { serverId: string }) {
  const { t } = useTranslation('community');
  const events = useEvents(serverId).data;
  const now = useNow(false);
  const upcoming = events?.filter((e) => !e.cancelled && endOf(e) > now).length ?? 0;
  return (
    <NavLink
      to={eventsPath(serverId)}
      className={({ isActive }) =>
        `flex h-8 items-center gap-1.5 rounded-md px-2 pointer-coarse:h-10 ${
          isActive ? 'bg-accent-soft font-medium text-text' : 'text-muted hover:bg-hover hover:text-text'
        }`
      }
    >
      <span className="shrink-0 text-faint">
        <CalendarIcon />
      </span>
      <span className="min-w-0 flex-1 truncate">{t('events.title')}</span>
      {upcoming > 0 && (
        <span className="flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-raised px-1 text-[10px] font-semibold text-muted">
          <span aria-hidden>{upcoming}</span>
          <span className="sr-only">{t('events.upcomingCount', { count: upcoming })}</span>
        </span>
      )}
    </NavLink>
  );
}

function sameDay(a: Date, b: Date) {
  return a.toDateString() === b.toDateString();
}

function eventTime(event: ServerEventView) {
  const start = formatFullDateTime(event.startsAt);
  if (!event.endsAt) return start;
  const end = sameDay(new Date(event.startsAt), new Date(event.endsAt))
    ? formatTime(event.endsAt)
    : formatFullDateTime(event.endsAt);
  return i18next.t('community:events.timeRange', { start, end });
}

type EventDialogState =
  | { kind: 'create' }
  | { kind: 'edit'; event: ServerEventView }
  | { kind: 'cancel'; event: ServerEventView }
  | { kind: 'feed' };

const eventViews = ['list', 'calendar'] as const;
type EventsView = (typeof eventViews)[number];

export function EventsPage({ serverId }: { serverId: string }) {
  const { t } = useTranslation(['community', 'common']);
  const server = useServer(serverId).data;
  const events = useEvents(serverId);
  const now = useNow(false);
  const [dialog, setDialog] = useState<EventDialogState | null>(null);
  const [view, setView] = useState<EventsView>('list');
  const tabsId = useId();
  const cancel = useMutation({
    mutationFn: (eventId: string) => api<void>(`/api/servers/${serverId}/events/${eventId}`, { method: 'DELETE' }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: eventsKey(serverId) });
      setDialog(null);
    },
  });
  if (!server) return null;

  const canManage = hasPermission(server.permissions, Permission.MANAGE_EVENTS);
  const upcoming = events.data?.filter((e) => endOf(e) > now) ?? [];
  const past = (events.data?.filter((e) => endOf(e) <= now) ?? []).reverse();
  const close = () => setDialog(null);
  const rowProps = {
    serverId,
    canManage,
    onEdit: (event: ServerEventView) => setDialog({ kind: 'edit', event }),
    onCancel: (event: ServerEventView) => {
      cancel.reset();
      setDialog({ kind: 'cancel', event });
    },
  };

  return (
    <SidePanelPage
      title={<h1 className="min-w-0 truncate font-semibold">{t('events.title')}</h1>}
      actions={
        <div className="mr-1 flex gap-2">
          <button
            type="button"
            className={`${secondaryButton} gap-1.5 max-sm:px-2.5`}
            title={t('events.addToCalendar')}
            onClick={() => setDialog({ kind: 'feed' })}
          >
            <CalendarIcon />
            <span className="max-sm:sr-only">{t('events.addToCalendar')}</span>
          </button>
          {canManage && (
            <button
              type="button"
              className={`${secondaryButton} gap-1.5 max-sm:px-2.5`}
              title={t('events.create')}
              onClick={() => setDialog({ kind: 'create' })}
            >
              <PlusIcon />
              <span className="max-sm:sr-only">{t('events.create')}</span>
            </button>
          )}
        </div>
      }
    >
      <div role="tablist" aria-label={t('events.views')} className="flex shrink-0 gap-1 border-b border-border px-4 pt-1">
        {eventViews.map((value) => (
          <button
            key={value}
            id={`${tabsId}-${value}`}
            type="button"
            role="tab"
            aria-selected={view === value}
            tabIndex={view === value ? 0 : -1}
            onClick={() => setView(value)}
            onKeyDown={(e) => tabListKeyDown(e, eventViews, view, setView, (v) => `${tabsId}-${v}`)}
            className={`-mb-px border-b-2 px-2 py-1.5 text-sm ${view === value ? 'border-accent text-text' : 'border-transparent text-muted hover:text-text'}`}
          >
            {t(`events.view.${value}`)}
          </button>
        ))}
      </div>
      <div role="tabpanel" aria-labelledby={`${tabsId}-${view}`} className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {events.isPending && <p className="text-muted">{t('common:common.loading')}</p>}
        {events.isError && (
          <div className="flex flex-col items-start gap-3">
            <FormError message={events.error.message} />
            <button type="button" className={secondaryButton} onClick={() => events.refetch()}>
              {t('common:actions.retry')}
            </button>
          </div>
        )}
        {events.data && view === 'list' && (
          <div className="mx-auto flex max-w-3xl flex-col gap-6">
            <EventSection
              title={t('events.upcoming')}
              empty={canManage ? t('events.emptyManage') : t('events.empty')}
              events={upcoming}
              {...rowProps}
            />
            {past.length > 0 && <EventSection title={t('events.past')} events={past} {...rowProps} />}
          </div>
        )}
        {events.data && view === 'calendar' && <EventCalendar events={events.data} {...rowProps} />}
      </div>
      {dialog?.kind === 'feed' && <CalendarFeedDialog serverId={serverId} onClose={close} />}
      {(dialog?.kind === 'create' || dialog?.kind === 'edit') && (
        <EventDialog serverId={serverId} event={dialog.kind === 'edit' ? dialog.event : null} onClose={close} />
      )}
      {dialog?.kind === 'cancel' && (
        <ConfirmDialog
          title={t('events.cancelTitle')}
          message={t('events.cancelMessage', { title: dialog.event.title })}
          confirmLabel={t('events.cancelConfirm')}
          pending={cancel.isPending}
          error={cancel.error?.message}
          onConfirm={() => cancel.mutate(dialog.event.id)}
          onClose={close}
        />
      )}
    </SidePanelPage>
  );
}

function EventSection({
  title,
  empty,
  events,
  ...rowProps
}: {
  title: string;
  empty?: string;
  events: ServerEventView[];
  serverId: string;
  canManage: boolean;
  onEdit: (event: ServerEventView) => void;
  onCancel: (event: ServerEventView) => void;
}) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-xs font-semibold text-faint uppercase">{title}</h2>
      {events.length === 0 && empty && <p className="text-muted">{empty}</p>}
      <ul className="flex flex-col divide-y divide-border border-y border-border">
        {events.map((event) => (
          <EventRow key={event.id} event={event} {...rowProps} />
        ))}
      </ul>
    </section>
  );
}

const dayFormat = () => new Intl.DateTimeFormat(i18next.language, { day: 'numeric' });
const monthFormat = () => new Intl.DateTimeFormat(i18next.language, { month: 'short' });
const monthTitleFormat = () => new Intl.DateTimeFormat(i18next.language, { month: 'long', year: 'numeric' });
const weekdayFormat = () => new Intl.DateTimeFormat(i18next.language, { weekday: 'short' });

const dayKey = (date: Date) => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
const addDays = (date: Date, days: number) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);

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

function EventCalendar({
  events,
  ...rowProps
}: {
  events: ServerEventView[];
  serverId: string;
  canManage: boolean;
  onEdit: (event: ServerEventView) => void;
  onCancel: (event: ServerEventView) => void;
}) {
  const { t } = useTranslation('community');
  const today = new Date();
  const [month, setMonth] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1));
  const [selected, setSelected] = useState(() => new Date(today.getFullYear(), today.getMonth(), today.getDate()));
  const first = weekStart();
  const gridStart = addDays(month, -((month.getDay() - first + 7) % 7));
  const daysInMonth = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const weeks = Math.ceil(((month.getDay() - first + 7) % 7 + daysInMonth) / 7);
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

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4">
      <div className="flex items-center gap-2">
        <h2 className="min-w-0 flex-1 truncate font-semibold capitalize" aria-live="polite">
          {monthTitleFormat().format(month)}
        </h2>
        <button
          type="button"
          className={secondaryButton}
          onClick={() => {
            setMonth(new Date(today.getFullYear(), today.getMonth(), 1));
            setSelected(new Date(today.getFullYear(), today.getMonth(), today.getDate()));
          }}
        >
          {t('events.calendar.today')}
        </button>
        <button type="button" aria-label={t('events.calendar.previous')} title={t('events.calendar.previous')} className={`${secondaryButton} px-2!`} onClick={() => moveMonth(-1)}>
          <ChevronLeftIcon />
        </button>
        <button type="button" aria-label={t('events.calendar.next')} title={t('events.calendar.next')} className={`${secondaryButton} px-2!`} onClick={() => moveMonth(1)}>
          <span className="rotate-180">
            <ChevronLeftIcon />
          </span>
        </button>
      </div>
      <div className="grid grid-cols-7 border-t border-l border-border text-sm">
        {days.slice(0, 7).map((day) => (
          <div key={`head-${day.getDay()}`} aria-hidden className="border-r border-b border-border px-1 py-1 text-center text-xs font-semibold text-faint uppercase">
            {weekdayFormat().format(day)}
          </div>
        ))}
        {days.map((day) => {
          const dayEvents = byDay.get(dayKey(day)) ?? [];
          const inMonth = day.getMonth() === month.getMonth();
          const isToday = dayKey(day) === dayKey(today);
          const isSelected = dayKey(day) === dayKey(selected);
          return (
            <button
              key={dayKey(day)}
              type="button"
              aria-pressed={isSelected}
              aria-label={`${formatDay(day)}${dayEvents.length ? `, ${t('events.calendar.count', { count: dayEvents.length })}` : ''}`}
              onClick={() => {
                setSelected(day);
                if (!inMonth) setMonth(new Date(day.getFullYear(), day.getMonth(), 1));
              }}
              className={`flex min-h-12 flex-col items-stretch gap-0.5 border-r border-b border-border p-1 text-left sm:min-h-20 ${
                isSelected ? 'bg-raised' : 'hover:bg-hover'
              } ${inMonth ? '' : 'text-faint'}`}
            >
              <span className={`text-xs tabular-nums ${isToday ? 'font-semibold text-accent' : ''}`}>{day.getDate()}</span>
              {dayEvents.length > 0 && (
                <>
                  <span aria-hidden className="flex gap-0.5 sm:hidden">
                    {dayEvents.slice(0, 3).map((event, i) => (
                      <span key={`${event.id}-${i}`} className={`size-1.5 rounded-full ${event.cancelled ? 'bg-faint' : 'bg-accent'}`} />
                    ))}
                  </span>
                  <span aria-hidden className="hidden flex-col gap-0.5 sm:flex">
                    {dayEvents.slice(0, 2).map((event, i) => (
                      <span
                        key={`${event.id}-${i}`}
                        className={`truncate rounded-sm px-1 text-xs ${event.cancelled ? 'text-faint line-through' : 'bg-accent-soft text-text'}`}
                      >
                        {event.title}
                      </span>
                    ))}
                    {dayEvents.length > 2 && <span className="px-1 text-xs text-muted">+{dayEvents.length - 2}</span>}
                  </span>
                </>
              )}
            </button>
          );
        })}
      </div>
      <section className="flex flex-col gap-2">
        <h2 className="text-xs font-semibold text-faint uppercase">{formatDay(selected)}</h2>
        {selectedEvents.length === 0 && <p className="text-muted">{t('events.calendar.empty')}</p>}
        <ul className="flex flex-col divide-y divide-border border-y border-border empty:hidden">
          {selectedEvents.map((event) => (
            <EventRow key={event.id} event={event} {...rowProps} />
          ))}
        </ul>
      </section>
    </div>
  );
}

function CalendarFeedDialog({ serverId, onClose }: { serverId: string; onClose: () => void }) {
  const { t } = useTranslation(['community', 'common']);
  const clipboard = useCopy();
  const status = useQuery({
    queryKey: ['calendarFeed', serverId],
    queryFn: () => api<CalendarFeedStatus>(`/api/servers/${serverId}/calendar-feed`),
  });
  const create = useMutation({
    mutationFn: () => api<CalendarFeedSecret>(`/api/servers/${serverId}/calendar-feed`, { method: 'POST' }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['calendarFeed', serverId] }),
  });
  const remove = useMutation({
    mutationFn: () => api<void>(`/api/servers/${serverId}/calendar-feed`, { method: 'DELETE' }),
    onSuccess: () => {
      create.reset();
      return queryClient.invalidateQueries({ queryKey: ['calendarFeed', serverId] });
    },
  });
  const url = create.data?.url;
  const hasFeed = !!status.data?.feed;

  return (
    <Dialog onClose={onClose} title={t('events.feed.title')} wide>
      <p className="text-sm">{t('events.feed.intro')}</p>
      <p role="note" className="rounded-md border border-warning px-3 py-2 text-sm">
        {t('events.feed.private')}
      </p>
      {status.isPending && <p className="text-sm text-muted">{t('common:common.loading')}</p>}
      <FormError message={status.error?.message ?? create.error?.message ?? remove.error?.message ?? clipboard.error} />
      {url ? (
        <div className="flex flex-col gap-2">
          <div className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <Field label={t('events.feed.url')} readOnly value={url} className="font-mono text-sm" onFocus={(e) => e.currentTarget.select()} />
            </div>
            <button type="button" className={secondaryButton} onClick={() => clipboard.copy('feed', url)}>
              {clipboard.copied ? t('common:actions.copied') : t('events.feed.copy')}
            </button>
          </div>
          <a href={url.replace(/^https?:/, 'webcal:')} className="w-fit text-sm text-text underline underline-offset-2 hover:text-accent">
            {t('events.feed.appleOpen')}
          </a>
        </div>
      ) : (
        status.data && (
          <div className="flex flex-col items-start gap-2">
            {hasFeed && <p className="text-sm text-muted">{t('events.feed.exists')}</p>}
            <div className="flex flex-wrap gap-2">
              <button type="button" className={primaryButton} disabled={create.isPending} onClick={() => create.mutate()}>
                {hasFeed ? t('events.feed.regenerate') : t('events.feed.create')}
              </button>
              {hasFeed && (
                <button type="button" className={secondaryButton} disabled={remove.isPending} onClick={() => remove.mutate()}>
                  {t('events.feed.remove')}
                </button>
              )}
            </div>
          </div>
        )
      )}
      <div className="flex flex-col gap-3 text-sm">
        <div>
          <h3 className="font-semibold">{t('events.feed.googleTitle')}</h3>
          <p className="text-muted">{t('events.feed.google')}</p>
        </div>
        <div>
          <h3 className="font-semibold">{t('events.feed.appleTitle')}</h3>
          <p className="text-muted">{t('events.feed.apple')}</p>
        </div>
        <p className="text-xs text-faint">{t('events.feed.refresh')}</p>
      </div>
      <DialogActions>
        <button type="button" className={secondaryButton} onClick={onClose}>
          {t('common:actions.close')}
        </button>
      </DialogActions>
    </Dialog>
  );
}

function EventRow({
  event,
  serverId,
  canManage,
  onEdit,
  onCancel,
}: {
  event: ServerEventView;
  serverId: string;
  canManage: boolean;
  onEdit: (event: ServerEventView) => void;
  onCancel: (event: ServerEventView) => void;
}) {
  const { t } = useTranslation(['community', 'common']);
  const { t: tAdmin } = useTranslation('serverAdmin');
  const me = useCurrentUser();
  const navigate = useNavigate();
  const server = useServer(serverId).data;
  const voiceChannel = event.channelId ? server?.channels.find((c) => c.id === event.channelId) : undefined;
  const ended = endOf(event) <= Date.now();
  const names = memberNames(useMembers(serverId).data);
  const nameOf = (user: PublicUser) => names.get(user.id) ?? displayNameOf(user);
  const rsvp = useMutation({
    mutationFn: (body: { status: EventRsvpStatus | null; slotId?: string | null }) =>
      api<{ event: ServerEventView }>(
        `/api/servers/${serverId}/events/${event.id}/rsvp`,
        body.status ? { method: 'PUT', body } : { method: 'DELETE' },
      ),
    onSuccess: ({ event: saved }) => upsertEvent(saved),
  });
  const answer = (status: EventRsvpStatus) => rsvp.mutate({ status: event.myRsvp === status ? null : status });
  const open = !event.cancelled && !ended;
  const full = event.capacity !== null && event.rsvpCount >= event.capacity;
  const canEdit = canManage || event.createdBy?.id === me.id;
  const start = new Date(event.startsAt);
  const menuItems: MenuItem[] = [
    ...(event.cancelled ? [] : [{ label: t('events.edit'), icon: <PencilIcon />, onSelect: () => onEdit(event) }]),
    { label: t('events.cancel'), icon: <CloseIcon />, danger: true, onSelect: () => onCancel(event) },
  ];
  const clipboard = useCopy();
  const contextMenu = useContextMenu(t('events.menu'), () => [
    ...(open
      ? eventRsvpStatuses.map((status) => ({ label: t(`events.rsvp.${status}`), checked: event.myRsvp === status, onSelect: () => answer(status) }))
      : []),
    ...(voiceChannel ? [{ label: t('events.openChannel'), icon: <SpeakerIcon />, onSelect: () => navigate(`/app/servers/${serverId}/${voiceChannel.id}`) }] : []),
    {
      label: t('common:contextMenu.copyLink'),
      icon: <LinkIcon />,
      separatorBefore: true,
      onSelect: () => void clipboard.copy('link', `${window.location.origin}/app/servers/${serverId}/events`),
    },
    ...(canEdit ? menuItems.map((item, i) => (i === 0 ? { ...item, separatorBefore: true } : item)) : []),
    { label: t('events.copyId'), icon: <IdIcon />, separatorBefore: true, onSelect: () => void clipboard.copy('id', event.id) },
  ]);

  return (
    <li {...contextMenu.handlers}>
      {contextMenu.menu}
      {clipboard.error && <ErrorDialog message={clipboard.error} onClose={clipboard.reset} />}
      {event.coverUrl && (
        <img src={event.coverUrl} alt="" className={`mt-3 aspect-[5/2] w-full rounded-md border border-border object-cover ${event.cancelled || ended ? 'opacity-60' : ''}`} />
      )}
      <article aria-labelledby={`event-${event.id}`} className={`flex gap-3 py-3 ${event.cancelled || ended ? 'text-muted' : ''}`}>
        <div aria-hidden className="flex w-11 shrink-0 flex-col items-center self-start rounded-md border border-border bg-surface py-1">
          <span className="text-xs text-faint uppercase">{monthFormat().format(start)}</span>
          <span className="text-lg font-semibold">{dayFormat().format(start)}</span>
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <h3 id={`event-${event.id}`} className="font-semibold break-words text-text">
                {event.title}
                {event.cancelled && (
                  <span className="ml-2 rounded-sm border border-border px-1 text-xs font-medium text-muted">
                    {t('events.cancelled')}
                  </span>
                )}
              </h3>
              <p className="text-sm">
                <time dateTime={event.startsAt}>{eventTime(event)}</time>
                {event.recurrence !== 'NONE' && <span className="text-muted"> · {tAdmin(`events.recurrences.${event.recurrence}`)}</span>}
              </p>
            </div>
            {canEdit && (
              <Menu
                label={t('events.options', { title: event.title })}
                items={menuItems}
                buttonClassName="flex size-8 shrink-0 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-text aria-expanded:bg-hover aria-expanded:text-text pointer-coarse:size-10"
              >
                <MoreIcon />
              </Menu>
            )}
          </div>
          {voiceChannel ? (
            <Link
              to={`/app/servers/${serverId}/${voiceChannel.id}`}
              className="flex w-fit items-center gap-1 text-sm text-muted hover:text-text hover:underline"
            >
              <SpeakerIcon />
              {voiceChannel.name}
            </Link>
          ) : (
            event.location && <p className="text-sm break-words text-muted">{event.location}</p>
          )}
          {event.description && <p className="text-sm break-words whitespace-pre-wrap text-text">{event.description}</p>}
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
            {open && (
              <div role="group" aria-label={t('events.rsvp.label')} className="flex rounded-md border border-border p-0.5">
                {eventRsvpStatuses.map((status) => (
                  <button
                    key={status}
                    type="button"
                    aria-pressed={event.myRsvp === status}
                    disabled={rsvp.isPending}
                    title={status === 'GOING' && full && !event.myRsvp ? t('events.fullHint') : undefined}
                    onClick={() => answer(status)}
                    className={`h-8 rounded-sm px-3 text-sm font-medium disabled:cursor-not-allowed pointer-coarse:h-10 ${
                      event.myRsvp === status ? 'bg-accent-soft text-text' : 'text-muted hover:bg-hover hover:text-text'
                    }`}
                  >
                    {t(`events.rsvp.${status}`)}
                  </button>
                ))}
              </div>
            )}
            <span className="text-muted">
              {event.capacity === null
                ? t('events.rsvpCount', { count: event.rsvpCount })
                : t('events.capacity', { count: event.rsvpCount, capacity: event.capacity })}
              {full && ` · ${t('events.full')}`}
              {event.rsvpCounts.MAYBE > 0 && ` · ${t('events.maybeCount', { count: event.rsvpCounts.MAYBE })}`}
            </span>
            {event.waitlistPosition !== null ? (
              <span className="font-medium text-text">{t('events.waitlistPosition', { position: event.waitlistPosition })}</span>
            ) : (
              event.waitlistCount > 0 && <span className="text-muted">{t('events.waitlistCount', { count: event.waitlistCount })}</span>
            )}
            {event.createdBy && (
              <span className="ml-auto flex min-w-0 items-center gap-1.5 text-xs text-faint">
                <Avatar user={event.createdBy} size="sm" />
                <CreatorName serverId={serverId} user={event.createdBy} />
              </span>
            )}
          </div>
          {(event.goingUsers.length > 0 || event.maybeUsers.length > 0) && (
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              <Attendees label={t('events.goingList')} users={event.goingUsers} total={event.rsvpCount} nameOf={nameOf} />
              <Attendees label={t('events.maybeList')} users={event.maybeUsers} total={event.rsvpCounts.MAYBE} nameOf={nameOf} />
            </div>
          )}
          {event.slots.length > 0 && (
            <ul aria-label={t('events.slots')} className="flex flex-col gap-1 border-l-2 border-border pl-2">
              {event.slots.map((slot) => {
                const mine = event.mySlotId === slot.id;
                const taken = slot.users.length >= slot.capacity;
                return (
                  <li key={slot.id} className="flex min-h-8 items-center gap-2 text-sm">
                    <span className="shrink-0 font-medium text-text">{slot.name}</span>
                    <span className="shrink-0 text-muted tabular-nums">
                      {slot.users.length}/{slot.capacity}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-muted">{slot.users.map(nameOf).join(', ')}</span>
                    {open && event.going && (
                      <button
                        type="button"
                        className={`${ghostButton} shrink-0 pointer-coarse:h-10`}
                        aria-pressed={mine}
                        aria-label={t(mine ? 'events.slotLeave' : 'events.slotTake', { name: slot.name })}
                        disabled={rsvp.isPending || (!mine && taken)}
                        onClick={() => rsvp.mutate({ status: 'GOING', slotId: mine ? null : slot.id })}
                      >
                        {mine ? t('events.slotLeaveShort') : taken ? t('events.full') : t('events.slotTakeShort')}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          <FormError message={rsvp.error?.message} />
        </div>
      </article>
    </li>
  );
}

function Attendees({ label, users, total, nameOf }: { label: string; users: PublicUser[]; total: number; nameOf: (user: PublicUser) => string }) {
  const { t } = useTranslation('community');
  const shown = users.slice(0, 8);
  if (shown.length === 0) return null;
  return (
    <div className="flex items-center gap-1.5">
      <span className="text-xs text-faint">{label}</span>
      <ul aria-label={label} className="flex -space-x-1">
        {shown.map((user) => (
          <li key={user.id} title={nameOf(user)} className="rounded-full ring-2 ring-canvas">
            <Avatar user={user} size="sm" />
            <span className="sr-only">{nameOf(user)}</span>
          </li>
        ))}
      </ul>
      {total > shown.length && <span className="text-xs text-muted">{t('events.more', { count: total - shown.length })}</span>}
    </div>
  );
}

function CreatorName({ serverId, user }: { serverId: string; user: PublicUser }) {
  const { t } = useTranslation('community');
  return <span className="truncate">{t('events.createdBy', { name: useDisplayName(serverId, user) })}</span>;
}

// datetime-local works in local time without a zone.
function fromLocalInput(value: string) {
  const date = new Date(value);
  return value && !Number.isNaN(date.getTime()) ? date.toISOString() : null;
}

function EventDialog({ serverId, event, onClose }: { serverId: string; event: ServerEventView | null; onClose: () => void }) {
  const { t } = useTranslation(['community', 'common']);
  const server = useServer(serverId).data;
  const voiceChannels = server?.channels.filter((c) => c.type === 'VOICE' || c.type === 'STAGE') ?? [];
  // Where it happens comes first: one of the server's voice channels, or a place written out.
  const [where, setWhere] = useState<'voice' | 'elsewhere'>(
    event ? (event.channelId ? 'voice' : 'elsewhere') : voiceChannels.length > 0 ? 'voice' : 'elsewhere',
  );
  const [pickedChannelId, setPickedChannelId] = useState(event?.channelId ?? voiceChannels[0]?.id ?? '');
  const channelId = where === 'voice' ? pickedChannelId : '';
  const [errors, setErrors] = useState<FieldErrors>({});
  const { t: tAdmin } = useTranslation('serverAdmin');
  // A new cover file, 'remove', or null to keep the current one; sent once the event itself is saved.
  const [cover, setCover] = useState<{ file: File; area: Crop } | 'remove' | null>(null);
  const [crop, cropDialog] = useImageCrop('banner');
  const [coverPreview, setCoverPreview] = useState(event?.coverUrl ?? null);
  const [slots, setSlots] = useState(() => (event?.slots ?? []).map((s) => ({ key: s.id, id: s.id as string | undefined, name: s.name, capacity: String(s.capacity) })));
  const save = useMutation({
    mutationFn: async (body: object) => {
      let { event: saved } = await api<{ event: ServerEventView }>(`/api/servers/${serverId}/events${event ? `/${event.id}` : ''}`, {
        method: event ? 'PATCH' : 'POST',
        body,
      });
      const coverPath = `/api/servers/${serverId}/events/${saved.id}/cover`;
      if (cover && cover !== 'remove') {
        const form = new FormData();
        form.append('crop', cropField(cover.area));
        form.append('cover', cover.file);
        ({ event: saved } = await api<{ event: ServerEventView }>(coverPath, { method: 'PUT', body: form }));
      } else if (cover === 'remove') {
        ({ event: saved } = await api<{ event: ServerEventView }>(coverPath, { method: 'DELETE' }));
      }
      return saved;
    },
    onSuccess: (saved) => {
      upsertEvent(saved);
      onClose();
    },
  });
  const serverFields = save.error instanceof ApiError ? (save.error.fields ?? {}) : {};
  const fieldError = (name: string) => errors[name] ?? serverFields[name];
  const formLevelError = errors[''] ?? (Object.keys(serverFields).length > 0 ? null : save.error?.message);

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    save.reset();
    const form = new FormData(e.currentTarget);
    const text = (name: string) => String(form.get(name) ?? '').trim();
    const startsAt = fromLocalInput(text('startsAt'));
    if (!startsAt) {
      setErrors({ startsAt: t('events.startRequired') });
      return;
    }
    const capacity = text('capacity');
    const parsed = eventSchema.safeParse({
      capacity: capacity ? Number(capacity) : null,
      slots: slots.map((s) => ({ ...(s.id && { id: s.id }), name: s.name.trim(), capacity: Number(s.capacity) })),
      title: text('title'),
      description: text('description') || null,
      startsAt,
      endsAt: fromLocalInput(text('endsAt')),
      channelId: channelId || null,
      location: channelId ? null : text('location') || null,
      recurrence: text('recurrence') || 'NONE',
    });
    setErrors(parsed.success ? {} : issuesToFields(parsed.error.issues));
    if (parsed.success) save.mutate(parsed.data);
  }

  return (
    <Dialog onClose={onClose} title={event ? t('events.editTitle') : t('events.create')} wide>
      <form noValidate onSubmit={submit} className="flex flex-col gap-3">
        <Field
          label={t('events.name')}
          name="title"
          autoComplete="off"
          autoFocus
          maxLength={100}
          defaultValue={event?.title}
          error={fieldError('title')}
        />
        <TextareaField
          label={t('events.description')}
          name="description"
          maxLength={1000}
          defaultValue={event?.description ?? ''}
          error={fieldError('description')}
        />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field
            label={t('events.startsAt')}
            name="startsAt"
            type="datetime-local"
            defaultValue={event ? toLocalInput(event.startsAt) : ''}
            error={fieldError('startsAt')}
          />
          <Field
            label={t('events.endsAt')}
            name="endsAt"
            type="datetime-local"
            defaultValue={event?.endsAt ? toLocalInput(event.endsAt) : ''}
            error={fieldError('endsAt')}
          />
        </div>
        <fieldset className="flex flex-col gap-2">
          <legend className="pb-1 text-sm font-medium text-muted">{t('events.where')}</legend>
          <div className="grid grid-cols-2 gap-2">
            {(['voice', 'elsewhere'] as const).map((option) => (
              <label key={option} className={`${optionCard} ${option === 'voice' && voiceChannels.length === 0 ? 'opacity-50' : ''}`}>
                <input
                  type="radio"
                  name="where"
                  className="accent-accent"
                  checked={where === option}
                  disabled={option === 'voice' && voiceChannels.length === 0}
                  onChange={() => setWhere(option)}
                />
                {t(option === 'voice' ? 'events.whereVoice' : 'events.whereElsewhere')}
              </label>
            ))}
          </div>
          {where === 'voice' ? (
            <SelectField label={t('events.voiceChannel')} value={pickedChannelId} onChange={(e) => setPickedChannelId(e.target.value)}>
              {voiceChannels.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </SelectField>
          ) : (
            <Field
              label={t('events.location')}
              name="location"
              autoComplete="off"
              maxLength={100}
              placeholder={t('events.locationPlaceholder')}
              defaultValue={event?.location ?? ''}
              error={fieldError('location')}
            />
          )}
        </fieldset>
        <SelectField label={tAdmin('events.recurrence')} name="recurrence" defaultValue={event?.recurrence ?? 'NONE'}>
          {eventRecurrences.map((r) => (
            <option key={r} value={r}>
              {tAdmin(`events.recurrences.${r}`)}
            </option>
          ))}
        </SelectField>
        <Field
          label={t('events.capacityField')}
          hint={t('events.capacityHint')}
          name="capacity"
          type="number"
          inputMode="numeric"
          min={1}
          max={EVENT_CAPACITY_MAX}
          defaultValue={event?.capacity ?? ''}
          error={fieldError('capacity')}
        />
        <fieldset className="flex flex-col gap-1.5">
          <legend className="text-sm font-medium text-muted">{t('events.slots')}</legend>
          <p className="text-xs text-faint">{t('events.slotsHint')}</p>
          {slots.map((slot, index) => (
            <div key={slot.key} className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <input
                  aria-label={t('events.slotName', { number: index + 1 })}
                  className={inputClass}
                  maxLength={50}
                  value={slot.name}
                  aria-invalid={fieldError('slots') && !slot.name.trim() ? true : undefined}
                  onChange={(e) => setSlots(slots.map((s) => (s.key === slot.key ? { ...s, name: e.target.value } : s)))}
                />
              </div>
              <input
                aria-label={t('events.slotCount', { number: index + 1 })}
                className={`${inputClass} w-20!`}
                type="number"
                inputMode="numeric"
                min={1}
                max={EVENT_CAPACITY_MAX}
                value={slot.capacity}
                onChange={(e) => setSlots(slots.map((s) => (s.key === slot.key ? { ...s, capacity: e.target.value } : s)))}
              />
              <button
                type="button"
                aria-label={t('events.slotRemove', { number: index + 1 })}
                title={t('events.slotRemove', { number: index + 1 })}
                className="flex size-9 shrink-0 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-text"
                onClick={() => setSlots(slots.filter((s) => s.key !== slot.key))}
              >
                <CloseIcon />
              </button>
            </div>
          ))}
          {fieldError('slots') && <p className="text-sm text-danger">{fieldError('slots')}</p>}
          {slots.length < EVENT_SLOTS_MAX && (
            <button
              type="button"
              className={`${ghostButton} w-fit gap-1`}
              onClick={() => setSlots([...slots, { key: crypto.randomUUID(), id: undefined, name: '', capacity: '1' }])}
            >
              <PlusIcon />
              {t('events.slotAdd')}
            </button>
          )}
        </fieldset>
        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-medium text-muted">{tAdmin('events.cover')}</span>
          {cropDialog}
          {coverPreview &&
            (cover && cover !== 'remove' ? (
              <CroppedPreview src={coverPreview} crop={cover.area} className="aspect-[5/2] w-full rounded-md border border-border" />
            ) : (
              <img src={coverPreview} alt="" className="aspect-[5/2] w-full rounded-md border border-border object-cover" />
            ))}
          <div className="flex flex-wrap gap-2">
            <label className={`${secondaryButton} cursor-pointer has-focus-visible:outline-2 has-focus-visible:outline-focus`}>
              {tAdmin('events.coverPick')}
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                className="sr-only"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file) return;
                  void crop(file).then((area) => {
                    if (!area) return;
                    setCover({ file, area });
                    setCoverPreview(URL.createObjectURL(file));
                  });
                }}
              />
            </label>
            {coverPreview && (
              <button
                type="button"
                className={secondaryButton}
                onClick={() => {
                  setCover(event?.coverUrl ? 'remove' : null);
                  setCoverPreview(null);
                }}
              >
                {tAdmin('events.coverRemove')}
              </button>
            )}
          </div>
        </div>
        <FormError message={formLevelError} />
        <DialogActions>
          <button type="button" className={secondaryButton} onClick={onClose}>
            {t('common:actions.cancel')}
          </button>
          <button type="submit" className={primaryButton} disabled={save.isPending}>
            {event ? t('common:actions.save') : t('events.submit')}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

const shownReminders = 3;

export function EventReminders() {
  const { t } = useTranslation(['community', 'common']);
  const me = useCurrentUser();
  const navigate = useNavigate();
  const [reminders, setReminders] = useState<{ event: ServerEventView; kind: 'reminder' | 'promoted' }[]>([]);
  const dnd = useRef(false);
  dnd.current = me.status === 'DND';

  useEffect(() => {
    const listen = (kind: 'reminder' | 'promoted') => ({ event }: { event: ServerEventView }) => {
      setReminders((current) => [{ event, kind }, ...current.filter((r) => r.event.id !== event.id)].slice(0, shownReminders));
      if (!dnd.current && notificationsEnabled()) {
        const body = i18next.t(`community:events.${kind}`, { title: event.title });
        showNotification(i18next.t('common:common.appName'), body, `event:${event.id}`, () =>
          navigate(eventsPath(event.serverId)),
        );
      }
    };
    const onReminder = listen('reminder');
    const onPromoted = listen('promoted');
    socket.on('event:reminder', onReminder);
    socket.on('event:promoted', onPromoted);
    return () => {
      socket.off('event:reminder', onReminder);
      socket.off('event:promoted', onPromoted);
    };
  }, [navigate]);

  const dismiss = (id: string) => setReminders((current) => current.filter((r) => r.event.id !== id));

  return (
    <>
      {reminders.map(({ event, kind }) => (
        <NoticeToast key={event.id} icon={<CalendarIcon />} onClose={() => dismiss(event.id)}>
          <p className="break-words">{t(`events.${kind}`, { title: event.title })}</p>
          <p className="text-xs text-muted">{kind === 'reminder' ? formatTime(event.startsAt) : formatFullDateTime(event.startsAt)}</p>
          <Link
            to={eventsPath(event.serverId)}
            onClick={() => dismiss(event.id)}
            className="w-fit text-sm text-text underline underline-offset-2 hover:text-accent"
          >
            {t('events.open')}
          </Link>
        </NoticeToast>
      ))}
    </>
  );
}

// Bottom-right stack of in-app notices: event reminders here, message reminders and the like elsewhere.
export function NoticeStack({ children }: { children: ReactNode }) {
  return (
    <div className="pointer-events-none fixed inset-x-2 bottom-2 z-40 flex flex-col gap-2 sm:inset-x-auto sm:right-4 sm:bottom-4 sm:w-80 [&>*]:pointer-events-auto">
      {children}
    </div>
  );
}

export function NoticeToast({ icon, onClose, children }: { icon: ReactNode; onClose: () => void; children: ReactNode }) {
  const { t } = useTranslation('common');
  return (
    <div role="status" className="flex items-start gap-2 rounded-lg border border-border bg-raised p-3 text-sm">
      <span className="mt-0.5 shrink-0 text-accent">{icon}</span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">{children}</div>
      <button
        type="button"
        aria-label={t('actions.close')}
        onClick={onClose}
        className="flex size-7 shrink-0 items-center justify-center rounded-sm text-muted hover:bg-hover hover:text-text pointer-coarse:size-10"
      >
        <CloseIcon />
      </button>
    </div>
  );
}
