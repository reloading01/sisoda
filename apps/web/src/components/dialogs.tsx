import {
  AVATAR_MAX_BYTES,
  SERVER_ICON_TYPES,
  hasVoiceRoom,
  isTextChannelType,
  createCategorySchema,
  createChannelSchema,
  createInviteSchema,
  displayNameOf,
  FEEDBACK_MAX_LENGTH,
  feedbackSchema,
  nicknameSchema,
  normalizeTextChannelName,
  notificationLevels,
  type Category,
  type Channel,
  type CreateInviteInput,
  type FeedbackInput,
  type ChannelResponse,
  type ChannelType,
  type InviteResponse,
  type InvitesResponse,
  type NotificationLevel,
  type NotificationSetting,
} from '@sisoda/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { api, ApiError, queryClient, useCurrentUser } from '../api';
import { formatDateTime } from '../format';
import { upsertNotificationSetting, useNotificationSettings } from '../notifications';
import { inviteLink, serverKeys, useMembers, useServer, useServers } from '../servers';
import { hidesInvites, useStreamerMode } from '../streamer';
import { useRelationships } from '../social';
import { useProfile } from '../profile';
import { Avatar, Dialog, DialogActions, Field, FormError, inputClass, issuesToFields, primaryButton, secondaryButton, SelectField, Switch, TextareaField, useCopy, type FieldErrors, type MenuItem, optionCard } from '../ui';
import { ChannelTypeIcon, BellIcon, SlidersIcon } from '../icons';
import { SearchIcon } from './search';
import { issueMessage } from '../i18n';
import { cropField, useImageCrop, type Crop } from './imageCrop';

export function formValues(form: HTMLFormElement) {
  return Object.fromEntries(new FormData(form)) as Record<string, string>;
}

// Field errors from the server land on the inputs; anything else becomes the dialog's error line.
export function serverFieldErrors(err: Error, known: string[]) {
  const fields = err instanceof ApiError ? err.fields : undefined;
  const onFields = fields && Object.keys(fields).some((key) => known.includes(key));
  return { fields: onFields ? fields : {}, message: onFields ? null : err.message };
}

export function refreshServer(serverId: string) {
  return queryClient.invalidateQueries({ queryKey: serverKeys.detail(serverId) });
}

export function inviteCodeFrom(input: string) {
  const value = input.trim();
  const code = /\/(?:invite|davet)\/([^/?#\s]+)/.exec(value)?.[1] ?? value;
  return /^[A-Za-z0-9_-]{1,64}$/.test(code) ? code : null;
}

const channelTypes: ChannelType[] = ['TEXT', 'ANNOUNCEMENT', 'VOICE', 'STAGE', 'FORUM', 'MEDIA', 'BOARD'];

// On a stage the limit counts speakers; listeners have their own, server-wide cap.
// 0 is no limit, shown as ∞ at the slider's start.
export function UserLimitField({ defaultValue, error, stage }: { defaultValue: number; error: string | undefined; stage: boolean }) {
  const { t } = useTranslation();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(defaultValue);
  const shown = value === 0 ? t('dialogs.unlimited') : String(value);
  // A form reset puts the slider back without an input event; the number beside it follows.
  useEffect(() => {
    const form = input.current?.form;
    const sync = () => setTimeout(() => setValue(Number(input.current?.value ?? defaultValue)));
    form?.addEventListener('reset', sync);
    return () => form?.removeEventListener('reset', sync);
  }, [defaultValue]);
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-baseline justify-between">
        <label htmlFor={id} className="text-sm font-medium text-muted">
          {stage ? t('dialogs.speakerLimit') : t('dialogs.userLimit')}
        </label>
        <span aria-hidden className="font-mono text-sm text-text">
          {value === 0 ? '∞' : value}
        </span>
      </div>
      <input
        ref={input}
        id={id}
        name="userLimit"
        type="range"
        min={0}
        max={99}
        step={1}
        defaultValue={defaultValue}
        aria-valuetext={shown}
        aria-describedby={`${id}-hint`}
        onChange={(e) => setValue(Number(e.target.value))}
      />
      <p id={`${id}-hint`} className="text-xs text-faint">
        {t('dialogs.userLimitHint')}
      </p>
      <FormError message={error} />
    </div>
  );
}

export const userLimitOf = (value: string | undefined) => (value?.trim() ? Number(value) : 0);

export function CreateChannelDialog({
  serverId,
  categories,
  defaultCategoryId,
  onClose,
}: {
  serverId: string;
  categories: Category[];
  defaultCategoryId: string | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [type, setType] = useState<ChannelType>('TEXT');
  const [name, setName] = useState('');
  const create = useMutation({
    mutationFn: (input: { name: string; type: ChannelType; categoryId: string | null; userLimit?: number | undefined }) =>
      api<ChannelResponse>(`/api/servers/${serverId}/channels`, { method: 'POST', body: input }),
    onSuccess: async ({ channel }) => {
      await refreshServer(serverId);
      onClose();
      if (!hasVoiceRoom(channel.type)) navigate(`/app/servers/${serverId}/${channel.id}`);
    },
  });
  const createErrors = create.error ? serverFieldErrors(create.error, ['name', 'userLimit']) : null;
  const normalized = normalizeTextChannelName(name);

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    create.reset();
    const values = formValues(e.currentTarget);
    const parsed = createChannelSchema.safeParse({
      name: values.name,
      type,
      categoryId: values.categoryId || null,
      userLimit: hasVoiceRoom(type) ? userLimitOf(values.userLimit) : undefined,
    });
    const fields = parsed.success ? {} : issuesToFields(parsed.error.issues);
    if (parsed.success && !hasVoiceRoom(type) && !normalized) fields.name = t('dialogs.channelNameEmpty');
    setFieldErrors(fields);
    if (parsed.success && !fields.name) create.mutate(parsed.data);
  }

  return (
    <Dialog onClose={onClose} title={t('channels.createChannel')}>
      <form noValidate onSubmit={submit} className="flex flex-col gap-3">
        <fieldset className="flex flex-col gap-1.5">
          <legend className="pb-1.5 text-sm font-medium text-muted">{t('dialogs.channelType')}</legend>
          <div className="flex flex-col gap-1.5">
            {channelTypes.map((option) => (
              <label key={option} className={`${optionCard} py-2.5`}>
                <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-surface text-muted">
                  <ChannelTypeIcon type={option} />
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="font-medium text-text">{t(`dialogs.channelTypes.${option}`)}</span>
                  <span className="text-xs text-faint">{t(`dialogs.channelTypeHints.${option}`)}</span>
                </span>
                <input
                  type="radio"
                  name="type"
                  value={option}
                  checked={type === option}
                  onChange={() => setType(option)}
                  className="accent-accent"
                />
              </label>
            ))}
          </div>
        </fieldset>
        <Field
          label={t('dialogs.channelName')}
          name="name"
          autoComplete="off"
          autoFocus
          maxLength={100}
          value={name}
          onChange={(e) => setName(e.target.value)}
          error={fieldErrors.name ?? createErrors?.fields.name}
        />
        {type === 'ANNOUNCEMENT' && <p className="-mt-1 text-sm text-muted">{t('dialogs.announcementHint', { ns: 'announcements' })}</p>}
        {!hasVoiceRoom(type) && name.trim() && (
          <p className="-mt-1 text-sm text-muted">
            {t('dialogs.channelNamePreview')} <span className="font-mono text-text">#{normalized}</span>
          </p>
        )}
        {type !== 'TEXT' && (
          <UserLimitField
            defaultValue={0}
            stage={type === 'STAGE'}
            error={fieldErrors.userLimit ?? createErrors?.fields.userLimit}
          />
        )}
        <SelectField label={t('dialogs.category')} name="categoryId" defaultValue={defaultCategoryId ?? ''}>
          <option value="">{t('channels.uncategorized')}</option>
          {categories.map((category) => (
            <option key={category.id} value={category.id}>
              {category.name}
            </option>
          ))}
        </SelectField>
        <FormError message={createErrors?.message} />
        <DialogActions>
          <button type="submit" className={primaryButton} disabled={create.isPending}>
            {t('actions.create')}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

export function CreateCategoryDialog({ serverId, onClose }: { serverId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const create = useMutation({
    mutationFn: (name: string) =>
      api<unknown>(`/api/servers/${serverId}/categories`, { method: 'POST', body: { name } }),
    onSuccess: async () => {
      await refreshServer(serverId);
      onClose();
    },
  });
  const createErrors = create.error ? serverFieldErrors(create.error, ['name']) : null;

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    create.reset();
    const parsed = createCategorySchema.safeParse(formValues(e.currentTarget));
    setFieldErrors(parsed.success ? {} : issuesToFields(parsed.error.issues));
    if (parsed.success) create.mutate(parsed.data.name);
  }

  return (
    <Dialog onClose={onClose} title={t('channels.createCategory')}>
      <form noValidate onSubmit={submit} className="flex flex-col gap-3">
        <Field
          label={t('dialogs.categoryName')}
          name="name"
          autoComplete="off"
          autoFocus
          maxLength={100}
          error={fieldErrors.name ?? createErrors?.fields.name}
        />
        <FormError message={createErrors?.message} />
        <DialogActions>
          <button type="submit" className={primaryButton} disabled={create.isPending}>
            {t('actions.create')}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

const inviteDurations = [
  { key: '30m', minutes: 30 },
  { key: '1h', minutes: 60 },
  { key: '6h', minutes: 6 * 60 },
  { key: '12h', minutes: 12 * 60 },
  { key: '1d', minutes: 24 * 60 },
  { key: '7d', minutes: 7 * 24 * 60 },
  { key: 'forever', minutes: null },
] as const;

const inviteMaxUses: (number | null)[] = [null, 1, 5, 10, 25, 50, 100];

// Friends get the link in their DM from the sender, through the API's own invite.
function InviteFriends({ serverId, channelId }: { serverId: string; channelId: string | undefined }) {
  const { t, i18n } = useTranslation(['reading', 'common']);
  const friends = useRelationships();
  const members = useMembers(serverId);
  const [query, setQuery] = useState('');
  const [sent, setSent] = useState<ReadonlySet<string>>(new Set());
  const send = useMutation({
    mutationFn: (userId: string) => api<void>(`/api/servers/${serverId}/invites/send`, { method: 'POST', body: { userId, channelId } }),
    onSuccess: (_, userId) => setSent((ids) => new Set(ids).add(userId)),
  });
  const memberIds = new Set(members.data?.map((m) => m.user.id));
  const q = query.trim().toLocaleLowerCase(i18n.language);
  const all = (friends.data ?? [])
    .filter((r) => r.type === 'FRIEND')
    .sort((a, b) => displayNameOf(a.user).localeCompare(displayNameOf(b.user), i18n.language));
  const matches = all.filter(
    (r) => !q || [r.user.username, displayNameOf(r.user)].some((n) => n.toLocaleLowerCase(i18n.language).includes(q)),
  );

  return (
    <section aria-label={t('invite.friends')} className="flex flex-col gap-2">
      {all.length > 0 && (
        <label className="relative flex items-center">
          <span aria-hidden className="pointer-events-none absolute left-3 text-faint">
            <SearchIcon />
          </span>
          <input
            type="search"
            autoFocus
            aria-label={t('invite.searchFriends')}
            placeholder={t('invite.searchFriends')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className={`${inputClass} pl-9`}
          />
        </label>
      )}
      <FormError message={friends.error?.message ?? send.error?.message} />
      {friends.data && matches.length === 0 && (
        <p className="py-3 text-sm text-muted">{all.length === 0 ? t('invite.noFriends') : t('invite.noMatch')}</p>
      )}
      <ul className="-mx-2 flex max-h-72 flex-col overflow-y-auto">
        {matches.map(({ user }) => {
          const inServer = !channelId && memberIds.has(user.id);
          const done = sent.has(user.id);
          return (
            <li key={user.id} aria-label={user.username} className="flex h-13 shrink-0 items-center gap-3 rounded-md px-2 transition-colors duration-(--sis-duration-fast) hover:bg-hover">
              <Avatar user={user} />
              <span className="flex min-w-0 flex-1 flex-col leading-tight">
                <span className="truncate font-medium">{displayNameOf(user)}</span>
                {displayNameOf(user) !== user.username && <span className="truncate text-xs text-muted">{user.username}</span>}
              </span>
              {inServer || done ? (
                <span className="px-3 text-sm text-muted">{inServer ? t('invite.member') : t('invite.sent')}</span>
              ) : (
                <button
                  type="button"
                  className={secondaryButton}
                  disabled={send.isPending && send.variables === user.id}
                  onClick={() => send.mutate(user.id)}
                >
                  {t('invite.send')}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

const defaultInviteDuration = inviteDurations.findIndex((d) => d.key === '7d');
const dayMs = 24 * 60 * 60 * 1000;

// With a channel, the link opens that text or voice channel after joining. A 7-day link is made
// as the dialog opens, like the friend list it sits under; its settings can be changed after.
export function InviteDialog({
  serverId,
  channel,
  onClose,
}: {
  serverId: string;
  channel?: Pick<Channel, 'id' | 'name' | 'type'> | undefined;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const server = useServer(serverId).data;
  const me = useCurrentUser();
  const clipboard = useCopy();
  const [editing, setEditing] = useState(false);
  const invites = useQuery({
    queryKey: serverKeys.invites(serverId),
    queryFn: async () => (await api<InvitesResponse>(`/api/servers/${serverId}/invites`)).invites,
  });
  // Reopening the dialog within a day hands out the same 7-day link instead of piling up new ones.
  const reusable = invites.data?.find(
    (i) =>
      i.createdBy.id === me.id &&
      (i.channel?.id ?? null) === (channel?.id ?? null) &&
      i.maxUses === null &&
      i.expiresAt !== null &&
      Date.parse(i.expiresAt) - Date.now() > 6 * dayMs,
  );
  const [settings, setSettings] = useState({ duration: defaultInviteDuration, maxUses: 0 });
  const create = useMutation({
    mutationFn: (input: CreateInviteInput) =>
      api<InviteResponse>(`/api/servers/${serverId}/invites`, { method: 'POST', body: input }),
    onSuccess: () => {
      setEditing(false);
      void queryClient.invalidateQueries({ queryKey: serverKeys.invites(serverId) });
    },
  });
  const code = create.data?.invite.code ?? reusable?.code;
  const link = code && inviteLink(code);
  const hidden = hidesInvites(useStreamerMode());
  const make = (choice: typeof settings) =>
    create.mutate(
      createInviteSchema.parse({
        channelId: channel?.id,
        maxUses: inviteMaxUses[choice.maxUses] ?? null,
        expiresInMinutes: inviteDurations[choice.duration]?.minutes ?? null,
      }),
    );
  // Once per dialog, after the invite list says whether there is a link to reuse; StrictMode's
  // second effect run finds the mutation already started.
  const started = useRef(false);
  useEffect(() => {
    if (started.current || invites.isPending) return;
    started.current = true;
    if (!reusable) make(settings);
  });

  const duration = inviteDurations[settings.duration]!;
  const channelName = channel && (isTextChannelType(channel.type) ? `#${channel.name}` : channel.name);

  return (
    <Dialog onClose={onClose} title={t('dialogs.inviteFriendsTo', { name: server?.name ?? '' })} wide>
      {channelName && <p className="-mt-3 text-sm text-muted">{t('dialogs.inviteLandsIn', { name: channelName })}</p>}
      <InviteFriends serverId={serverId} channelId={channel?.id} />
      <section aria-label={t('dialogs.inviteLink')} className="-mx-6 -mb-6 flex flex-col gap-2 border-t border-border bg-sunken/40 px-6 pt-4 pb-5">
        <h3 className="font-medium">{t('dialogs.orSendLink')}</h3>
        <div className="flex items-center gap-2 rounded-md border border-border bg-sunken p-1 pl-3">
          <input
            readOnly
            aria-label={t('dialogs.inviteLink')}
            value={hidden ? '' : (link ?? '')}
            placeholder={hidden ? t('streamer.hiddenInvite') : create.isPending || invites.isPending ? t('common.loading') : ''}
            onFocus={(e) => e.target.select()}
            className="sis-bare-input min-w-0 flex-1 bg-transparent font-mono text-sm"
          />
          <button type="button" className={primaryButton} disabled={!link} onClick={() => link && clipboard.copy('link', link)}>
            {clipboard.copied === 'link' ? t('actions.copied') : t('actions.copy')}
          </button>
        </div>
        <FormError message={create.error?.message ?? clipboard.error} />
        {!editing ? (
          <p className="text-xs text-muted">
            {duration.minutes === null ? t('dialogs.inviteNeverExpires') : t('dialogs.inviteExpiresIn', { duration: t(`durations.${duration.key}`) })}{' '}
            <button type="button" className="text-accent hover:underline" onClick={() => setEditing(true)}>
              {t('dialogs.editInviteLink')}
            </button>
          </p>
        ) : (
          <form
            noValidate
            className="mt-1 flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              make(settings);
            }}
          >
            <div className="grid grid-cols-2 gap-3">
              <SelectField
                label={t('invites.validity')}
                value={settings.duration}
                onChange={(e) => setSettings((s) => ({ ...s, duration: Number(e.target.value) }))}
              >
                {inviteDurations.map((d, i) => (
                  <option key={d.key} value={i}>
                    {t(`durations.${d.key}`)}
                  </option>
                ))}
              </SelectField>
              <SelectField
                label={t('invites.maxUses')}
                value={settings.maxUses}
                onChange={(e) => setSettings((s) => ({ ...s, maxUses: Number(e.target.value) }))}
              >
                {inviteMaxUses.map((n, i) => (
                  <option key={n ?? 'none'} value={i}>
                    {n ?? t('invites.unlimited')}
                  </option>
                ))}
              </SelectField>
            </div>
            <DialogActions>
              <button type="button" className={secondaryButton} onClick={() => setEditing(false)}>
                {t('actions.cancel')}
              </button>
              <button type="submit" className={primaryButton} disabled={create.isPending}>
                {t('dialogs.newInviteLink')}
              </button>
            </DialogActions>
          </form>
        )}
      </section>
    </Dialog>
  );
}

const muteOptions = ['off', '15', '60', '480', '1440', 'forever'] as const;
type MuteChoice = (typeof muteOptions)[number] | 'keep';

const isMutedNow = (setting: NotificationSetting | undefined) =>
  !!setting?.muted && (!setting.mutedUntil || Date.parse(setting.mutedUntil) > Date.now());

// Mute (with Discord's durations) and the notification level of one scope as context menu items:
// a server, category, channel, thread or DM. `inherits` scopes can fall back to their parent's level.
export function useNotificationMenu(scopeId: string, inherits: boolean) {
  const { t } = useTranslation();
  const current = useNotificationSettings().data?.find((s) => s.scopeId === scopeId);
  const serverDefault = useServers().data?.find((s) => s.id === scopeId)?.defaultNotificationLevel ?? 'MENTIONS';
  const muted = isMutedNow(current);
  const save = useMutation({
    mutationFn: (body: { level: NotificationLevel | null; muted: boolean; muteMinutes?: number | null }) =>
      api<{ setting: NotificationSetting }>(`/api/notification-settings/${scopeId}`, { method: 'PUT', body }),
    onSuccess: ({ setting }) => upsertNotificationSetting(setting),
  });
  const level = current?.level ?? null;
  const keepMute = () => {
    if (!muted) return { muted: false };
    const left = current?.mutedUntil ? Math.max(1, Math.ceil((Date.parse(current.mutedUntil) - Date.now()) / 60_000)) : null;
    return { muted: true, muteMinutes: left };
  };

  function muteItem(label: string, unmuteLabel: string): MenuItem {
    if (muted) {
      return {
        label: unmuteLabel,
        icon: <BellIcon />,
        onSelect: () => save.mutate({ level, muted: false }),
      };
    }
    return {
      label,
      icon: <BellIcon />,
      submenu: muteOptions
        .filter((option) => option !== 'off')
        .map((option) => ({
          label: t(`notificationSettings.muteFor.${option}`),
          onSelect: () => save.mutate({ level, muted: true, muteMinutes: option === 'forever' ? null : Number(option) }),
        })),
    };
  }

  function levelItem(): MenuItem {
    const levels: (NotificationLevel | null)[] = inherits ? [null, ...notificationLevels] : [...notificationLevels];
    const shown = level ?? (inherits ? null : serverDefault);
    return {
      label: t('contextMenu.notifications'),
      icon: <SlidersIcon />,
      submenu: levels.map((option) => ({
        label: t(`notificationSettings.levels.${option ?? 'inherit'}`),
        checked: shown === option,
        onSelect: () => save.mutate({ level: option, ...keepMute() }),
      })),
    };
  }

  return { muted, muteItem, levelItem, error: save.error?.message, reset: save.reset };
}

// Notification level and mute for a server or one of its channels (channels can inherit).
export function NotificationSettingsDialog({
  scopeId,
  title,
  inherits,
  onClose,
}: {
  scopeId: string;
  title: string;
  inherits: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { t: tRead } = useTranslation('reading');
  const current = useNotificationSettings().data?.find((s) => s.scopeId === scopeId);
  const serverDefault = useServers().data?.find((s) => s.id === scopeId)?.defaultNotificationLevel ?? 'MENTIONS';
  const mutedNow = isMutedNow(current);
  const [level, setLevel] = useState<NotificationLevel | null>(current?.level ?? (inherits ? null : serverDefault));
  const [mute, setMute] = useState<MuteChoice>(mutedNow ? 'keep' : 'off');
  // Servers (the scope that doesn't inherit) can suppress @everyone/@here and role mentions.
  const [suppressEveryone, setSuppressEveryone] = useState(current?.suppressEveryone ?? false);
  const [suppressRoles, setSuppressRoles] = useState(current?.suppressRoles ?? false);
  const levels: (NotificationLevel | null)[] = inherits ? [null, ...notificationLevels] : [...notificationLevels];
  const save = useMutation({
    mutationFn: (body: { level: NotificationLevel | null; muted: boolean; muteMinutes?: number | null }) =>
      api<{ setting: NotificationSetting }>(`/api/notification-settings/${scopeId}`, {
        method: 'PUT',
        body: inherits ? body : { ...body, suppressEveryone, suppressRoles },
      }),
    onSuccess: ({ setting }) => {
      upsertNotificationSetting(setting);
      onClose();
    },
  });

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (mute === 'off') return save.mutate({ level, muted: false });
    if (mute === 'forever') return save.mutate({ level, muted: true, muteMinutes: null });
    if (mute === 'keep') {
      const left = current?.mutedUntil ? Math.ceil((Date.parse(current.mutedUntil) - Date.now()) / 60_000) : null;
      return save.mutate({ level, muted: true, muteMinutes: left === null ? null : Math.max(1, left) });
    }
    save.mutate({ level, muted: true, muteMinutes: Number(mute) });
  }

  return (
    <Dialog onClose={onClose} title={title}>
      <form noValidate onSubmit={submit} className="flex flex-col gap-4">
        <fieldset className="flex flex-col gap-1.5">
          <legend className="pb-1.5 text-sm font-medium text-muted">{t('notificationSettings.level')}</legend>
          {levels.map((option) => (
            <label key={option ?? 'inherit'} className={optionCard}>
              <input type="radio" name="level" checked={level === option} onChange={() => setLevel(option)} className="accent-accent" />
              {t(`notificationSettings.levels.${option ?? 'inherit'}`)}
            </label>
          ))}
        </fieldset>
        <fieldset className="flex flex-col gap-1.5">
          <legend className="pb-1.5 text-sm font-medium text-muted">{t('notificationSettings.mute')}</legend>
          {mutedNow && current && (
            <label className={optionCard}>
              <input type="radio" name="mute" checked={mute === 'keep'} onChange={() => setMute('keep')} className="accent-accent" />
              {current.mutedUntil
                ? t('notificationSettings.mutedUntil', { date: formatDateTime(current.mutedUntil) })
                : t('notificationSettings.mutedForever')}
            </label>
          )}
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
            {muteOptions.map((option) => (
              <label key={option} className={optionCard}>
                <input type="radio" name="mute" checked={mute === option} onChange={() => setMute(option)} className="accent-accent" />
                {t(`notificationSettings.mutes.${option}`)}
              </label>
            ))}
          </div>
          <p className="text-xs text-faint">{t('notificationSettings.muteHint')}</p>
        </fieldset>
        {!inherits && (
          <Switch
            label={tRead('notify.suppressEveryone')}
            description={tRead('notify.suppressEveryoneHint')}
            checked={suppressEveryone}
            onChange={(e) => setSuppressEveryone(e.target.checked)}
          />
        )}
        {!inherits && (
          <Switch
            label={tRead('notify.suppressRoles')}
            description={tRead('notify.suppressRolesHint')}
            checked={suppressRoles}
            onChange={(e) => setSuppressRoles(e.target.checked)}
          />
        )}
        <FormError message={save.error?.message} />
        <DialogActions>
          <button type="button" className={secondaryButton} onClick={onClose}>
            {t('actions.cancel')}
          </button>
          <button type="submit" className={primaryButton} disabled={save.isPending}>
            {t('actions.save')}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

// Own nickname (members/me) or, for moderators, someone else's.
export function NicknameDialog({
  serverId,
  userId,
  current,
  own,
  onClose,
}: {
  serverId: string;
  userId: string;
  current: string | null;
  own: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [error, setError] = useState<string | undefined>();
  const save = useMutation({
    mutationFn: (nickname: string | null) =>
      api<unknown>(`/api/servers/${serverId}/members/${own ? 'me' : userId}/nickname`, { method: 'PATCH', body: { nickname } }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: serverKeys.members(serverId) });
      onClose();
    },
    onError: (err) => setError(err instanceof ApiError ? err.fields?.nickname : undefined),
  });

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    save.reset();
    const parsed = nicknameSchema.safeParse(formValues(e.currentTarget).nickname ?? '');
    setError(parsed.success ? undefined : issueMessage(parsed.error.issues[0]?.message));
    if (parsed.success) save.mutate(parsed.data);
  }

  return (
    <Dialog onClose={onClose} title={t(own ? 'nickname.changeOwn' : 'nickname.change')}>
      <form noValidate onSubmit={submit} className="flex flex-col gap-3">
        <Field label={t('nickname.field')} name="nickname" autoComplete="off" autoFocus maxLength={32} defaultValue={current ?? ''} error={error} />
        <p className="-mt-1 text-xs text-faint">{t('nickname.hint')}</p>
        <FormError message={save.error && !error ? save.error.message : null} />
        <DialogActions>
          <button type="button" className={secondaryButton} onClick={onClose}>
            {t('actions.cancel')}
          </button>
          <button type="submit" className={primaryButton} disabled={save.isPending}>
            {t('actions.save')}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

// The avatar and about text the user shows in one server instead of their own.
export function ServerProfileDialog({ serverId, onClose }: { serverId: string; onClose: () => void }) {
  const { t } = useTranslation('looks');
  const { t: tc } = useTranslation();
  const me = useCurrentUser();
  const member = useMembers(serverId).data?.find((m) => m.user.id === me.id);
  const profile = useProfile(me.id, serverId);
  const [fileError, setFileError] = useState<string | null>(null);
  const profileKey = ['profile', me.id, serverId];
  const [crop, cropDialog] = useImageCrop('circle');
  const avatar = useMutation({
    mutationFn: (picked: { file: File; area: Crop } | null) => {
      if (!picked) return api<void>(`/api/servers/${serverId}/members/me/avatar`, { method: 'DELETE' });
      const body = new FormData();
      body.append('crop', cropField(picked.area));
      body.append('avatar', picked.file);
      return api<void>(`/api/servers/${serverId}/members/me/avatar`, { method: 'PUT', body });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: serverKeys.members(serverId) }),
  });
  const about = useMutation({
    mutationFn: (text: string) => api<void>(`/api/servers/${serverId}/members/me/profile`, { method: 'PATCH', body: { about: text } }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: profileKey });
      onClose();
    },
  });
  const shown = member?.avatarUrl ? { ...me, avatarUrl: member.avatarUrl } : me;

  return (
    <Dialog title={t('serverProfile.title')} onClose={onClose}>
      {cropDialog}
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          about.mutate(String(new FormData(e.currentTarget).get('about') ?? ''));
        }}
      >
        <p className="text-sm text-muted">{t('serverProfile.description')}</p>
        <div className="flex items-center gap-4">
          <Avatar user={shown} size="lg" />
          <div className="flex flex-wrap items-center gap-2">
            <label className={`${secondaryButton} cursor-pointer has-focus-visible:outline-2 has-focus-visible:outline-focus ${avatar.isPending ? 'pointer-events-none opacity-60' : ''}`}>
              {avatar.isPending ? tc('common.loading') : t('serverProfile.changeAvatar')}
              <input
                type="file"
                accept={SERVER_ICON_TYPES.join(',')}
                className="sr-only"
                aria-label={t('serverProfile.changeAvatar')}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file) return;
                  if (file.size > AVATAR_MAX_BYTES) return setFileError(t('serverProfile.tooLarge'));
                  setFileError(null);
                  void crop(file).then((area) => area && avatar.mutate({ file, area }));
                }}
              />
            </label>
            {member?.avatarUrl && (
              <button type="button" className={secondaryButton} disabled={avatar.isPending} onClick={() => avatar.mutate(null)}>
                {t('serverProfile.removeAvatar')}
              </button>
            )}
          </div>
        </div>
        <FormError message={fileError ?? avatar.error?.message} />
        {profile.data && (
          <TextareaField
            label={t('serverProfile.about')}
            name="about"
            maxLength={1000}
            rows={4}
            defaultValue={profile.data.member?.about ?? ''}
            placeholder={t('serverProfile.aboutPlaceholder')}
          />
        )}
        <FormError message={about.error?.message ?? profile.error?.message} />
        <DialogActions>
          <button type="button" className={secondaryButton} onClick={onClose}>
            {tc('actions.cancel')}
          </button>
          <button type="submit" className={primaryButton} disabled={about.isPending || !profile.data}>
            {t('serverProfile.save')}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

// Goes to the instance admins with the page it was written on.
export function FeedbackDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const [message, setMessage] = useState('');
  const [error, setError] = useState<string | undefined>();
  const send = useMutation({
    mutationFn: (input: FeedbackInput) => api<void>('/api/feedback', { method: 'POST', body: input }),
    onError: (err) => setError(err instanceof ApiError ? err.fields?.message : undefined),
  });

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    send.reset();
    const parsed = feedbackSchema.safeParse({ message, page: location.pathname });
    setError(parsed.success ? undefined : issueMessage(parsed.error.issues[0]?.message));
    if (parsed.success) send.mutate(parsed.data);
  }

  if (send.isSuccess) {
    return (
      <Dialog onClose={onClose} title={t('feedback.title')}>
        <p className="text-muted">{t('feedback.thanks')}</p>
        <DialogActions>
          <button type="button" className={primaryButton} onClick={onClose} autoFocus>
            {t('actions.close')}
          </button>
        </DialogActions>
      </Dialog>
    );
  }

  return (
    <Dialog onClose={onClose} title={t('feedback.title')}>
      <form noValidate onSubmit={submit} className="flex flex-col gap-3">
        <p className="text-sm text-muted">{t('feedback.description')}</p>
        <TextareaField
          label={t('feedback.field')}
          rows={6}
          autoFocus
          maxLength={FEEDBACK_MAX_LENGTH}
          value={message}
          error={error}
          placeholder={t('feedback.placeholder')}
          onChange={(e) => setMessage(e.target.value)}
        />
        <FormError message={send.error && !error ? send.error.message : null} />
        <DialogActions>
          <button type="button" className={secondaryButton} onClick={onClose}>
            {t('actions.cancel')}
          </button>
          <button type="submit" className={primaryButton} disabled={send.isPending}>
            {t('feedback.send')}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
