import { displayNameOf, englishMessage, type MessageReminder, type PublicUser, type ScheduledMessage } from '@sisoda/shared';
import i18next from 'i18next';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { useCurrentUser } from '../api';
import { formatDateTime, toLocalInput } from '../format';
import { currentLanguage } from '../i18n';
import { notificationsEnabled, showNotification } from '../notifications';
import { cancelScheduled, editScheduled, presetTime, reminderPresets, useScheduledMessages, type ReminderPreset } from '../reminders';
import { socket } from '../socket';
import { Dialog, DialogActions, Field, FormError, ghostButton, primaryButton, secondaryButton, type MenuItem } from '../ui';
import { BellIcon, ClockIcon, UserIcon } from '../icons';
import { NoticeToast } from './events';

export const messagePath = (location: { serverId: string | null; channelId: string; threadParentId: string | null }) =>
  !location.serverId
    ? `/app/dm/${location.channelId}`
    : location.threadParentId
      ? `/app/servers/${location.serverId}/${location.threadParentId}/threads/${location.channelId}`
      : `/app/servers/${location.serverId}/${location.channelId}`;

// API reasons are Turkish; English clients show the known translation.
const reasonText = (reason: string) => (currentLanguage() === 'en' ? (englishMessage(reason) ?? reason) : reason);

// The "Hatırlat" submenu of a message: presets, then a custom time.
export function reminderMenuItems(onPreset: (at: Date) => void, onCustom: () => void): MenuItem[] {
  return [
    ...reminderPresets.map((preset: ReminderPreset) => ({
      label: i18next.t(`reading:reminders.presets.${preset}`),
      onSelect: () => onPreset(presetTime(preset)),
    })),
    { label: i18next.t('reading:reminders.custom'), separatorBefore: true, onSelect: onCustom },
  ];
}

// Picks a time: the reminder's custom time, or when a scheduled message goes out.
export function TimeDialog({
  title,
  submitLabel,
  initial,
  content,
  onSubmit,
  onClose,
}: {
  title: string;
  submitLabel: string;
  initial: Date;
  // Editing a scheduled message also edits its text.
  content?: string;
  onSubmit: (at: Date, content: string | undefined) => Promise<unknown>;
  onClose: () => void;
}) {
  const { t } = useTranslation(['reading', 'common']);
  const [value, setValue] = useState(() => toLocalInput(initial));
  const [text, setText] = useState(content);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const at = new Date(value);
    if (!value || Number.isNaN(at.getTime())) return setError(t('reminders.invalidTime'));
    if (at.getTime() <= Date.now()) return setError(t('reminders.pastTime'));
    if (text !== undefined && !text.trim()) return setError(t('scheduled.emptyText'));
    setPending(true);
    setError(null);
    try {
      await onSubmit(at, text);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPending(false);
    }
  }

  return (
    <Dialog title={title} onClose={onClose}>
      <form noValidate onSubmit={(e) => void submit(e)} className="flex flex-col gap-3">
        <div role="group" aria-label={t('reminders.quick')} className="flex flex-wrap gap-1.5">
          {reminderPresets.map((preset) => (
            <button
              key={preset}
              type="button"
              className="h-8 rounded-md border border-border px-2.5 text-sm text-muted hover:bg-hover hover:text-text"
              onClick={() => setValue(toLocalInput(presetTime(preset)))}
            >
              {t(`reminders.presets.${preset}`)}
            </button>
          ))}
        </div>
        <Field label={t('reminders.when')} type="datetime-local" value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
        {text !== undefined && (
          <label className="flex flex-col gap-1.5">
            <span className="text-sm font-medium text-muted">{t('scheduled.text')}</span>
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              maxLength={4000}
              className="min-h-20 w-full resize-y rounded-md border border-field-border bg-field px-3 py-2 text-base text-text hover:border-muted"
            />
          </label>
        )}
        <FormError message={error} />
        <DialogActions>
          <button type="button" className={secondaryButton} onClick={onClose}>
            {t('common:actions.cancel')}
          </button>
          <button type="submit" className={primaryButton} disabled={pending}>
            {submitLabel}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

type Notice =
  | { kind: 'set'; id: string; reminder: MessageReminder }
  | { kind: 'reminder'; id: string; reminder: MessageReminder }
  | { kind: 'scheduled'; id: string; scheduled: ScheduledMessage }
  | { kind: 'online'; id: string; user: PublicUser };

const shownNotices = 3;
const SET_NOTICE_MS = 4000;

const setListeners = new Set<(reminder: MessageReminder) => void>();
// Confirms a reminder that was just set, in the notice stack.
export function noticeReminderSet(reminder: MessageReminder) {
  for (const listener of setListeners) listener(reminder);
}

// In-app notices (and a system notification while the tab is hidden) for a reminder going off, a
// scheduled message that couldn't be sent and a friend coming online.
export function MessageNotices() {
  const { t } = useTranslation(['reading', 'common']);
  const me = useCurrentUser();
  const navigate = useNavigate();
  const [notices, setNotices] = useState<Notice[]>([]);
  const dnd = useRef(false);
  dnd.current = me.status === 'DND';

  useEffect(() => {
    const add = (notice: Notice, title: string, body: string, path: string) => {
      setNotices((current) => [notice, ...current.filter((n) => n.id !== notice.id)].slice(0, shownNotices));
      if (!dnd.current && notificationsEnabled() && document.hidden) {
        showNotification(title, body, notice.id, () => navigate(path));
      }
    };
    const onReminder = ({ reminder }: { reminder: MessageReminder }) =>
      add(
        { kind: 'reminder', id: `reminder:${reminder.id}`, reminder },
        i18next.t('reading:reminders.due'),
        reminder.message.content.slice(0, 140) || reminder.channelName,
        `${messagePath(reminder)}?message=${reminder.message.id}`,
      );
    const onFailed = ({ scheduled }: { scheduled: ScheduledMessage }) =>
      add(
        { kind: 'scheduled', id: `scheduled:${scheduled.id}`, scheduled },
        i18next.t('reading:scheduled.failedTitle'),
        reasonText(scheduled.failureReason ?? ''),
        messagePath(scheduled),
      );
    const onOnline = ({ user }: { user: PublicUser }) =>
      add(
        { kind: 'online', id: `online:${user.id}`, user },
        displayNameOf(user),
        i18next.t('reading:friendOnline.body', { name: displayNameOf(user) }),
        '/app/friends',
      );
    const onSet = (reminder: MessageReminder) => {
      const id = `set:${reminder.id}`;
      setNotices((current) => [{ kind: 'set' as const, id, reminder }, ...current.filter((n) => n.id !== id)].slice(0, shownNotices));
      setTimeout(() => setNotices((current) => current.filter((n) => n.id !== id)), SET_NOTICE_MS);
    };
    setListeners.add(onSet);
    socket.on('reminder:due', onReminder);
    socket.on('scheduled:failed', onFailed);
    socket.on('friend:online', onOnline);
    return () => {
      setListeners.delete(onSet);
      socket.off('reminder:due', onReminder);
      socket.off('scheduled:failed', onFailed);
      socket.off('friend:online', onOnline);
    };
  }, [navigate]);

  const dismiss = (id: string) => setNotices((current) => current.filter((n) => n.id !== id));
  const link = 'w-fit text-sm text-text underline underline-offset-2 hover:text-accent';

  return notices.map((notice) => (
    <NoticeToast key={notice.id} icon={notice.kind === 'online' ? <UserIcon /> : notice.kind === 'scheduled' ? <ClockIcon /> : <BellIcon />} onClose={() => dismiss(notice.id)}>
      {notice.kind === 'set' && <p>{t('reminders.setAt', { time: formatDateTime(notice.reminder.remindAt) })}</p>}
      {notice.kind === 'reminder' && (
        <>
          <p className="font-semibold">{t('reminders.due')}</p>
          <p className="line-clamp-2 break-words text-muted">{notice.reminder.message.content || notice.reminder.channelName}</p>
          <Link
            to={messagePath(notice.reminder)}
            state={{ jumpTo: notice.reminder.message.id }}
            onClick={() => dismiss(notice.id)}
            className={link}
          >
            {t('reminders.open')}
          </Link>
        </>
      )}
      {notice.kind === 'scheduled' && (
        <>
          <p className="font-semibold">{t('scheduled.failedTitle')}</p>
          <p className="break-words text-muted">{reasonText(notice.scheduled.failureReason ?? '')}</p>
          <p className="text-xs text-faint">{formatDateTime(notice.scheduled.sendAt)}</p>
        </>
      )}
      {notice.kind === 'online' && (
        <Link to="/app/friends" onClick={() => dismiss(notice.id)} className="break-words hover:underline">
          {t('friendOnline.body', { name: displayNameOf(notice.user) })}
        </Link>
      )}
    </NoticeToast>
  ));
}

// A scheduled message in the inbox or the channel's list: where and when it goes, or why it couldn't be sent.
export function ScheduledEntry({
  item,
  onOpen,
  onEdit,
  onCancel,
}: {
  item: ScheduledMessage;
  onOpen?: () => void;
  onEdit: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation('reading');
  const smallAction = `${ghostButton} h-6 px-1.5 text-xs`;
  const place = item.serverId ? `${item.serverName ?? ''} · ${item.threadParentId ? item.channelName : `#${item.channelName}`}` : item.channelName;
  const body = (
    <>
      {onOpen && <span className="block truncate text-xs font-medium text-muted">{place}</span>}
      <span className="block text-xs">
        {item.failedAt ? (
          <span className="text-danger">{t('scheduled.failed', { reason: reasonText(item.failureReason ?? '') })}</span>
        ) : (
          <span className="text-faint">{t('scheduled.sendAt', { time: formatDateTime(item.sendAt) })}</span>
        )}
      </span>
      <span className="line-clamp-3 text-sm break-words whitespace-pre-wrap">{item.content.slice(0, 300)}</span>
    </>
  );
  return (
    <li className="flex rounded-lg transition-colors duration-(--sis-duration-fast) hover:bg-hover">
      {onOpen ? (
        <button type="button" onClick={onOpen} className="min-w-0 flex-1 px-2.5 py-2.5 text-left">
          {body}
        </button>
      ) : (
        <div className="min-w-0 flex-1 px-2.5 py-2.5">{body}</div>
      )}
      <div className="flex shrink-0 flex-col items-end gap-1 py-2 pr-2">
        <button type="button" className={smallAction} onClick={onEdit}>
          {t('scheduled.edit')}
        </button>
        <button type="button" className={smallAction} onClick={onCancel}>
          {t('scheduled.cancel')}
        </button>
      </div>
    </li>
  );
}

// The composer's "N zamanlanmış mesaj" list for one channel.
export function ScheduledDialog({ channelId, onClose }: { channelId: string; onClose: () => void }) {
  const { t } = useTranslation('reading');
  const items = useScheduledMessages().data?.filter((s) => s.channelId === channelId) ?? [];
  const [editing, setEditing] = useState<ScheduledMessage | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (items.length === 0 && !editing) onClose();
  }, [items.length, editing, onClose]);
  if (editing) {
    return (
      <TimeDialog
        title={t('scheduled.editTitle')}
        submitLabel={t('scheduled.save')}
        initial={new Date(Math.max(Date.parse(editing.sendAt), Date.now() + 60_000))}
        content={editing.content}
        onSubmit={(at, content) => editScheduled(editing.id, { sendAt: at, ...(content !== undefined && { content }) })}
        onClose={() => setEditing(null)}
      />
    );
  }
  return (
    <Dialog title={t('scheduled.listTitle')} onClose={onClose}>
      <FormError message={error} />
      <ul className="-mx-3.5 flex max-h-[60dvh] flex-col gap-0.5 overflow-y-auto">
        {items.map((item) => (
          <ScheduledEntry
            key={item.id}
            item={item}
            onEdit={() => setEditing(item)}
            onCancel={() => cancelScheduled(item.id).catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)))}
          />
        ))}
      </ul>
    </Dialog>
  );
}
