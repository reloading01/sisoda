import {
  AVATAR_MAX_BYTES,
  BANNER_MAX_BYTES,
  PROFILE_LINKS_MAX,
  profileLinkSchema,
  SERVER_ICON_TYPES,
  updateProfileSchema,
  type MeResponse,
  type ProfileLink,
  type ProfileTheme,
  type ServerProfilesResponse,
  type UpdateProfileInput,
  type UserStatus,
} from '@sisoda/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useId, useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiError, queryClient, useAuthStatus, useCurrentUser } from '../api';
import { formatDateTime } from '../format';
import { issueMessage } from '../i18n';
import {
  disablePush,
  enablePush,
  notificationsSupported,
  setMessageSoundEnabled,
  setNotificationsEnabled,
  useMessageSound,
  useNotificationSetting,
  usePushKey,
  usePushState,
} from '../notifications';
import { activeCustomStatus, presenceOf, setMe, useUpdateProfile } from '../profile';
import { useServers } from '../servers';
import { Avatar, Field, FormError, ghostButton, groupCard, issuesToFields, PresenceDot, SaveBar, secondaryButton, SelectField, ServerIcon, Switch, tabListKeyDown, TextareaField, type FieldErrors } from '../ui';
import { CloseIcon, ImageIcon } from '../icons';
import { isDesktop } from '../desktop';
import { ColorPicker } from '../components/roles';
import { NicknameDialog, ServerProfileDialog } from '../components/dialogs';
import { Section } from './settings';
import { ProfileAbout, ProfileBanner, ProfileHeader, ProfileLinks, profileThemeStyle } from '../components/userCard';
import { DndScheduleSettings, PreferenceSwitch } from './security';
import { cropField, useImageCrop, type Crop } from '../components/imageCrop';
import { BirthdayFields, type BirthdayValue } from './rituals';

const statuses: UserStatus[] = ['ONLINE', 'IDLE', 'DND', 'INVISIBLE'];

export const customDurations = [
  { key: '30m', minutes: 30 },
  { key: '1h', minutes: 60 },
  { key: '4h', minutes: 4 * 60 },
  { key: '1d', minutes: 24 * 60 },
  { key: 'forever', minutes: null },
] as const;

// Avatars accept the same image types as server icons; the API re-encodes both.
const avatarTypes: readonly string[] = SERVER_ICON_TYPES;

function AvatarForm() {
  const { t } = useTranslation();
  const me = useCurrentUser();
  const [fileError, setFileError] = useState<string | null>(null);
  const [crop, cropDialog] = useImageCrop('circle');
  const uploadAvatar = useMutation({
    mutationFn: ({ file, area }: { file: File; area: Crop }) => {
      const body = new FormData();
      body.append('crop', cropField(area));
      body.append('avatar', file);
      return api<MeResponse>('/api/users/me/avatar', { method: 'PUT', body });
    },
    onSuccess: ({ user }) => setMe(user),
  });
  const removeAvatar = useMutation({
    mutationFn: () => api<MeResponse>('/api/users/me/avatar', { method: 'DELETE' }),
    onSuccess: ({ user }) => setMe(user),
  });
  const busy = uploadAvatar.isPending || removeAvatar.isPending;

  async function pick(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    uploadAvatar.reset();
    removeAvatar.reset();
    if (!avatarTypes.includes(file.type)) return setFileError(t('profile.avatarType'));
    if (file.size > AVATAR_MAX_BYTES) return setFileError(t('profile.avatarSize', { mb: AVATAR_MAX_BYTES / 1024 / 1024 }));
    setFileError(null);
    const area = await crop(file);
    if (area) uploadAvatar.mutate({ file, area });
  }

  return (
    <div className="flex flex-col gap-2">
      {cropDialog}
      <p className="text-sm font-medium text-muted">{t('profile.avatar')}</p>
      <div className="flex items-center gap-4">
        <Avatar user={me} size="lg" presence={presenceOf(me.status)} ring="base" />
        <div className="flex flex-wrap items-center gap-2">
          <label
            className={`${secondaryButton} cursor-pointer has-focus-visible:outline-2 has-focus-visible:outline-focus ${
              busy ? 'pointer-events-none opacity-60' : ''
            }`}
          >
            {uploadAvatar.isPending ? t('common.loading') : t('profile.uploadAvatar')}
            <input
              type="file"
              accept={avatarTypes.join(',')}
              className="sr-only"
              disabled={busy}
              onChange={(e) => void pick(e)}
              aria-label={t('profile.uploadAvatar')}
            />
          </label>
          {me.avatarUrl && (
            <button type="button" className={ghostButton} disabled={busy} onClick={() => removeAvatar.mutate()}>
              {t('profile.removeAvatar')}
            </button>
          )}
        </div>
      </div>
      <FormError message={fileError ?? uploadAvatar.error?.message ?? removeAvatar.error?.message} />
    </div>
  );
}

// Profile and server banners: same accepted types as avatars, re-encoded to 960x384 by the API.
export function BannerForm<T>({
  label,
  hint,
  path,
  bannerUrl,
  color,
  onSaved,
}: {
  label: string;
  hint: string;
  path: string;
  bannerUrl: string | null;
  color: string | null;
  onSaved: (data: T) => void;
}) {
  const { t } = useTranslation('profiles');
  const { t: tc } = useTranslation();
  const [fileError, setFileError] = useState<string | null>(null);
  const [crop, cropDialog] = useImageCrop('banner');
  const upload = useMutation({
    mutationFn: ({ file, area }: { file: File; area: Crop }) => {
      const body = new FormData();
      body.append('crop', cropField(area));
      body.append('banner', file);
      return api<T>(path, { method: 'PUT', body });
    },
    onSuccess: onSaved,
  });
  const remove = useMutation({
    mutationFn: () => api<T>(path, { method: 'DELETE' }),
    onSuccess: onSaved,
  });
  const busy = upload.isPending || remove.isPending;

  async function pick(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    upload.reset();
    remove.reset();
    if (!avatarTypes.includes(file.type)) return setFileError(t('bannerType'));
    if (file.size > BANNER_MAX_BYTES) return setFileError(t('bannerSize', { mb: BANNER_MAX_BYTES / 1024 / 1024 }));
    setFileError(null);
    const area = await crop(file);
    if (area) upload.mutate({ file, area });
  }

  return (
    <div className="flex flex-col gap-2">
      {cropDialog}
      <p className="text-sm font-medium text-muted">{label}</p>
      {bannerUrl || color ? (
        <div className="w-full max-w-sm overflow-hidden rounded-lg border border-border">
          <ProfileBanner bannerUrl={bannerUrl} color={color} />
        </div>
      ) : (
        <div className="flex h-16 w-full max-w-sm items-center justify-center gap-2 rounded-lg border border-dashed border-field-border text-sm text-faint">
          <ImageIcon />
          {t('noBanner')}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <label
          className={`${secondaryButton} cursor-pointer has-focus-visible:outline-2 has-focus-visible:outline-focus ${
            busy ? 'pointer-events-none opacity-60' : ''
          }`}
        >
          {upload.isPending ? tc('common.loading') : t('uploadBanner')}
          <input
            type="file"
            accept={avatarTypes.join(',')}
            className="sr-only"
            disabled={busy}
            onChange={(e) => void pick(e)}
            aria-label={t('uploadBanner')}
          />
        </label>
        {bannerUrl && (
          <button type="button" className={ghostButton} disabled={busy} onClick={() => remove.mutate()}>
            {t('removeBanner')}
          </button>
        )}
      </div>
      <p className="text-xs text-faint">{hint}</p>
      <FormError message={fileError ?? upload.error?.message ?? remove.error?.message} />
    </div>
  );
}

function ProfileGroup({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-5 border-t border-border pt-6 first:border-t-0 first:pt-0">
      <div className="flex flex-col gap-1">
        <h3 id={id} className="text-base font-semibold">
          {title}
        </h3>
        {hint && <p className="text-xs text-faint">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

type LinkErrors = Partial<Record<'label' | 'url', string>>[];

// Saved right away: it isn't part of the profile form's fields.
function ServerTagPicker() {
  const { t } = useTranslation('serverAdmin');
  const me = useCurrentUser();
  const tagged = (useServers().data ?? []).filter((s) => s.tag);
  const save = useMutation({
    mutationFn: (serverId: string | null) => api<MeResponse>('/api/users/me/tag', { method: 'PUT', body: { serverId } }),
    onSuccess: ({ user }) => setMe(user),
  });
  return (
    <div className="flex flex-col gap-1.5">
      <SelectField
        label={t('tag.pick')}
        value={me.tagServerId && tagged.some((s) => s.id === me.tagServerId) ? me.tagServerId : ''}
        disabled={save.isPending || tagged.length === 0}
        onChange={(e) => save.mutate(e.target.value || null)}
      >
        <option value="">{t('tag.none')}</option>
        {tagged.map((s) => (
          <option key={s.id} value={s.id}>
            {s.tag} · {s.name}
          </option>
        ))}
      </SelectField>
      <p className="text-xs text-faint">{tagged.length === 0 ? t('tag.noneAvailable') : t('tag.pickHint')}</p>
      <FormError message={save.error?.message} />
    </div>
  );
}

function MainProfile() {
  const { t } = useTranslation();
  const { t: tp } = useTranslation('profiles');
  const me = useCurrentUser();
  const update = useUpdateProfile();
  const current = activeCustomStatus(me.customStatus);
  const [username, setUsername] = useState(me.username);
  const [displayName, setDisplayName] = useState(me.displayName ?? '');
  const [pronouns, setPronouns] = useState(me.pronouns ?? '');
  const [about, setAbout] = useState(me.about ?? '');
  const [bannerColor, setBannerColor] = useState(me.bannerColor);
  const [theme, setTheme] = useState<ProfileTheme | null>(me.theme);
  const [links, setLinks] = useState<ProfileLink[]>(me.links);
  const [status, setStatus] = useState<UserStatus>(me.status);
  const [customText, setCustomText] = useState(current?.text ?? '');
  const [duration, setDuration] = useState('4');
  const [customDirty, setCustomDirty] = useState(false);
  const savedBirthday = { day: me.birthday?.day ?? 0, month: me.birthday?.month ?? 0, visible: me.birthdayVisible };
  const [birthday, setBirthday] = useState<BirthdayValue>(savedBirthday);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [linkErrors, setLinkErrors] = useState<LinkErrors>([]);
  const [generalError, setGeneralError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const previewUsername = username.trim().toLowerCase() || me.username;
  const previewLinks = links.flatMap((link) => {
    const parsed = profileLinkSchema.safeParse(link);
    return parsed.success ? [parsed.data] : [];
  });

  // A theme is a pair: picking one color starts it with both the same, clearing either removes it.
  const pickTheme = (part: keyof ProfileTheme) => (color: string | null) => {
    setSaved(false);
    setTheme(color === null ? null : { primary: color, accent: color, ...theme, [part]: color });
  };
  const editLink = (index: number, patch: Partial<ProfileLink>) =>
    setLinks((list) => list.map((link, i) => (i === index ? { ...link, ...patch } : link)));

  function changes() {
    const trimmedAbout = about.trim() || null;
    const input: UpdateProfileInput = {};
    if (username.trim().toLowerCase() !== me.username) input.username = username;
    if ((displayName.trim() || null) !== me.displayName) input.displayName = displayName;
    if ((pronouns.trim() || null) !== me.pronouns) input.pronouns = pronouns;
    if (trimmedAbout !== me.about) input.about = trimmedAbout;
    if (bannerColor !== me.bannerColor) input.bannerColor = bannerColor;
    if (theme?.primary !== me.theme?.primary || theme?.accent !== me.theme?.accent) input.theme = theme;
    if (JSON.stringify(links) !== JSON.stringify(me.links)) input.links = links;
    if (status !== me.status) input.status = status;
    const pickedBirthday = birthday.day > 0 && birthday.month > 0 ? { day: birthday.day, month: birthday.month } : null;
    if (pickedBirthday?.day !== me.birthday?.day || pickedBirthday?.month !== me.birthday?.month) input.birthday = pickedBirthday;
    if ((!!pickedBirthday && birthday.visible) !== me.birthdayVisible) input.birthdayVisible = !!pickedBirthday && birthday.visible;
    if (customDirty) {
      input.customStatus = customText.trim()
        ? { text: customText, expiresInMinutes: customDurations[Number(duration)]?.minutes ?? null }
        : null;
    }
    return input;
  }
  const dirty = Object.keys(changes()).length > 0;

  function reset() {
    setUsername(me.username);
    setDisplayName(me.displayName ?? '');
    setPronouns(me.pronouns ?? '');
    setAbout(me.about ?? '');
    setBannerColor(me.bannerColor);
    setTheme(me.theme);
    setLinks(me.links);
    setStatus(me.status);
    setCustomText(current?.text ?? '');
    setCustomDirty(false);
    setBirthday(savedBirthday);
    setFieldErrors({});
    setLinkErrors([]);
    setGeneralError(null);
  }

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSaved(false);
    setGeneralError(null);
    const parsed = updateProfileSchema.safeParse(changes());
    if (!parsed.success) {
      const fields = issuesToFields(parsed.error.issues);
      const rows: LinkErrors = [];
      for (const issue of parsed.error.issues) {
        const [field, index, part] = issue.path;
        if (field === 'links' && typeof index === 'number' && (part === 'label' || part === 'url')) {
          (rows[index] ??= {})[part] ??= issueMessage(issue.message);
        }
      }
      // A problem in a single link row is shown on that row only.
      if (rows.length > 0) delete fields.links;
      setFieldErrors(fields);
      setLinkErrors(rows);
      setGeneralError(fields[''] ?? null);
      return;
    }
    setFieldErrors({});
    setLinkErrors([]);
    update.mutate(parsed.data, {
      onSuccess: ({ user }) => {
        setSaved(true);
        setCustomDirty(false);
        setLinks(user.links);
      },
      onError: (err) => {
        if (err instanceof ApiError && err.fields) setFieldErrors(err.fields);
        else setGeneralError(err.message);
      },
    });
  }

  return (
    <div className="grid gap-8 @2xl:grid-cols-[minmax(0,1fr)_18rem]">
      <form noValidate onSubmit={submit} className="flex min-w-0 flex-col gap-6">
        <ProfileGroup title={tp('settings.identity')} hint={tp('settings.identityHint')}>
          <Field
            label={tp('displayName')}
            name="displayName"
            autoComplete="nickname"
            maxLength={32}
            placeholder={previewUsername}
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            error={fieldErrors.displayName}
          />
          <Field
            label={t('auth.username')}
            name="username"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            error={fieldErrors.username}
          />
          <Field
            label={tp('pronouns')}
            name="pronouns"
            maxLength={40}
            value={pronouns}
            onChange={(e) => setPronouns(e.target.value)}
            error={fieldErrors.pronouns}
          />
          <TextareaField
            label={t('profile.about')}
            hint={t('profile.aboutHint')}
            name="about"
            rows={6}
            maxLength={1000}
            value={about}
            onChange={(e) => setAbout(e.target.value)}
            error={fieldErrors.about}
          />
        </ProfileGroup>

        <ProfileGroup title={tp('settings.presence')}>
          <fieldset className="flex flex-col gap-1.5">
            <legend className="pb-1.5 text-sm font-medium text-muted">{t('profile.status')}</legend>
            <div className="grid grid-cols-2 gap-2">
              {statuses.map((option) => (
                <label
                  key={option}
                  className="flex h-10 min-w-0 cursor-pointer items-center gap-2.5 rounded-md border border-border bg-surface px-3 text-sm text-muted hover:bg-hover hover:text-text has-checked:border-accent has-checked:text-text has-focus-visible:outline-2 has-focus-visible:outline-focus"
                >
                  <PresenceDot presence={presenceOf(option)} />
                  <span className="min-w-0 flex-1 truncate">{t(`status.${option}`)}</span>
                  <input
                    type="radio"
                    name="status"
                    value={option}
                    checked={status === option}
                    onChange={() => setStatus(option)}
                    className="shrink-0 accent-accent"
                  />
                </label>
              ))}
            </div>
            <p className="text-xs text-faint">{t('profile.statusHint')}</p>
          </fieldset>
          <div className="flex flex-col gap-3">
            <div className="flex items-end gap-2">
              <div className="min-w-0 flex-1">
                <Field
                  label={t('profile.customStatus')}
                  maxLength={128}
                  value={customText}
                  onChange={(e) => {
                    setCustomText(e.target.value);
                    setCustomDirty(true);
                  }}
                  error={fieldErrors.customStatus}
                />
              </div>
              <button
                type="button"
                className={`${secondaryButton} h-9`}
                disabled={!customText}
                onClick={() => {
                  setCustomText('');
                  setCustomDirty(true);
                }}
              >
                {t('profile.clear')}
              </button>
            </div>
            <SelectField
              label={t('profile.duration')}
              value={duration}
              onChange={(e) => {
                setDuration(e.target.value);
                setCustomDirty(true);
              }}
            >
              {customDurations.map((d, i) => (
                <option key={d.key} value={i}>
                  {t(`durations.${d.key}`)}
                </option>
              ))}
            </SelectField>
            {current?.expiresAt && !customDirty && (
              <p className="text-xs text-faint">{t('profile.customStatusUntil', { date: formatDateTime(current.expiresAt) })}</p>
            )}
          </div>
        </ProfileGroup>

        <ProfileGroup title={tp('settings.appearance')}>
          <AvatarForm />
          <BannerForm<MeResponse>
            label={tp('banner')}
            hint={tp('bannerHint')}
            path="/api/users/me/banner"
            bannerUrl={me.bannerUrl}
            color={bannerColor ?? theme?.primary ?? null}
            onSaved={({ user }) => setMe(user)}
          />
          <div className="flex flex-col gap-1">
            <ColorPicker
              label={tp('bannerColor')}
              value={bannerColor}
              disabled={false}
              onChange={(color) => {
                setSaved(false);
                setBannerColor(color);
              }}
            />
            <p className="text-xs text-faint">{tp('bannerColorHint')}</p>
            {fieldErrors.bannerColor && <p className="text-sm text-danger">{fieldErrors.bannerColor}</p>}
          </div>
          <div className="flex flex-col gap-3">
            <ColorPicker label={tp('themePrimary')} value={theme?.primary ?? null} disabled={false} onChange={pickTheme('primary')} />
            <ColorPicker label={tp('themeAccent')} value={theme?.accent ?? null} disabled={false} onChange={pickTheme('accent')} />
            <p className="text-xs text-faint">{tp('themeHint')}</p>
            {fieldErrors.theme && <p className="text-sm text-danger">{fieldErrors.theme}</p>}
          </div>
        </ProfileGroup>

        <ProfileGroup title={t('birthday.label', { ns: 'rituals' })}>
          <BirthdayFields
            value={birthday}
            onChange={(next) => {
              setSaved(false);
              setBirthday(next);
            }}
          />
          {fieldErrors.birthday && <p className="text-sm text-danger">{fieldErrors.birthday}</p>}
        </ProfileGroup>

        <ProfileGroup title={tp('links')}>
          <p className="-mt-3 text-xs text-faint">{tp('linksHint', { count: PROFILE_LINKS_MAX })}</p>
          {links.length > 0 && (
            <ul className="flex flex-col gap-3">
              {links.map((link, i) => (
                <li key={i} className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2 sm:grid-cols-[10rem_minmax(0,1fr)_auto]">
                  <div className="max-sm:col-span-2">
                    <Field
                      label={tp('linkLabel', { n: i + 1 })}
                      maxLength={32}
                      value={link.label}
                      onChange={(e) => editLink(i, { label: e.target.value })}
                      error={linkErrors[i]?.label}
                    />
                  </div>
                  <Field
                    label={tp('linkUrl', { n: i + 1 })}
                    type="url"
                    inputMode="url"
                    autoCapitalize="none"
                    spellCheck={false}
                    placeholder="https://"
                    maxLength={512}
                    value={link.url}
                    onChange={(e) => editLink(i, { url: e.target.value })}
                    error={linkErrors[i]?.url}
                  />
                  <button
                    type="button"
                    className={`${ghostButton} mt-6.5`}
                    aria-label={tp('removeLink', { n: i + 1 })}
                    title={tp('removeLink', { n: i + 1 })}
                    onClick={() => {
                      setLinks((list) => list.filter((_, j) => j !== i));
                      setLinkErrors([]);
                    }}
                  >
                    <CloseIcon />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {fieldErrors.links && <p className="text-sm text-danger">{fieldErrors.links}</p>}
          {links.length < PROFILE_LINKS_MAX && (
            <button
              type="button"
              className={`${secondaryButton} self-start`}
              onClick={() => setLinks((list) => [...list, { label: '', url: '' }])}
            >
              {tp('addLink')}
            </button>
          )}
        </ProfileGroup>

        <SaveBar dirty={dirty} saved={saved} pending={update.isPending} error={generalError} onReset={reset} />
      </form>
      <div className="flex flex-col gap-2 self-start @2xl:sticky @2xl:top-0">
        <p className="text-xs font-semibold text-faint">{t('profile.preview')}</p>
        <div
          className="flex flex-col overflow-hidden rounded-xl border border-border bg-surface"
          style={profileThemeStyle(theme)}
        >
          <ProfileHeader
            user={{ username: previewUsername, avatarUrl: me.avatarUrl }}
            name={displayName.trim() || previewUsername}
            pronouns={pronouns.trim()}
            presence={presenceOf(status)}
            bannerUrl={me.bannerUrl}
            bannerColor={bannerColor ?? theme?.primary ?? null}
            customStatus={customText.trim() ? { text: customText.trim(), expiresAt: null } : null}
          />
          <div className="px-3 pt-3 pb-3">
            <div className={`${groupCard} [&>*]:px-3 [&>*]:py-2.5`}>
              {about.trim() && <ProfileAbout about={about.trim()} />}
              <ProfileLinks links={previewLinks} />
              <p className="text-xs text-muted">{t('profileCard.memberSince', { date: formatDateTime(me.createdAt) })}</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

const serverProfilesKey = ['server-profiles'];

function ServerProfiles() {
  const { t } = useTranslation('profiles');
  const servers = useServers().data ?? [];
  const profiles = useQuery({ queryKey: serverProfilesKey, queryFn: async () => (await api<ServerProfilesResponse>('/api/users/me/server-profiles')).profiles });
  const me = useCurrentUser();
  const [dialog, setDialog] = useState<{ kind: 'nickname' | 'profile'; serverId: string } | null>(null);
  const close = () => {
    setDialog(null);
    void queryClient.invalidateQueries({ queryKey: serverProfilesKey });
  };
  const nickname = dialog?.kind === 'nickname' ? profiles.data?.find((p) => p.serverId === dialog.serverId)?.nickname : undefined;
  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <ProfileGroup title={t('servers.title')} hint={t('servers.hint')}>
        {servers.length === 0 ? (
          <p className="text-sm text-faint">{t('servers.none')}</p>
        ) : (
          <ul aria-label={t('servers.title')} className="rounded-lg border border-border bg-surface px-4">
            {servers.map((server) => {
              const profile = profiles.data?.find((p) => p.serverId === server.id);
              return (
                <li key={server.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border py-3 first:border-t-0">
                  <ServerIcon server={server} small />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{server.name}</p>
                    <p className="truncate text-xs text-faint">{profile?.nickname ? t('servers.nickname', { name: profile.nickname }) : t('servers.noNickname')}</p>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      className={secondaryButton}
                      disabled={!profile?.canChangeNickname}
                      title={profile && !profile.canChangeNickname ? t('servers.nicknameLocked') : undefined}
                      aria-label={t('servers.editNickname', { server: server.name })}
                      onClick={() => setDialog({ kind: 'nickname', serverId: server.id })}
                    >
                      {t('servers.nicknameButton')}
                    </button>
                    <button type="button" className={secondaryButton} aria-label={t('servers.editProfile', { server: server.name })} onClick={() => setDialog({ kind: 'profile', serverId: server.id })}>
                      {t('servers.profileButton')}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        <FormError message={profiles.error?.message} />
      </ProfileGroup>
      <ProfileGroup title={t('servers.tagTitle')}>
        <ServerTagPicker />
      </ProfileGroup>
      {dialog?.kind === 'nickname' && <NicknameDialog serverId={dialog.serverId} userId={me.id} current={nickname ?? null} own onClose={close} />}
      {dialog?.kind === 'profile' && <ServerProfileDialog serverId={dialog.serverId} onClose={close} />}
    </div>
  );
}

const profileTabs = ['main', 'servers'] as const;

export function ProfileSettings() {
  const { t } = useTranslation();
  const { t: tp } = useTranslation('profiles');
  const [tab, setTab] = useState<(typeof profileTabs)[number]>('main');
  return (
    <Section title={t('settings.nav.profile')}>
      <div
        role="tablist"
        aria-label={t('settings.nav.profile')}
        onKeyDown={(e) => tabListKeyDown(e, profileTabs, tab, setTab, (key) => `profile-tab-${key}`)}
        className="-mt-2 flex gap-1 border-b border-border pb-3"
      >
        {profileTabs.map((key) => (
          <button
            key={key}
            type="button"
            role="tab"
            id={`profile-tab-${key}`}
            aria-selected={tab === key}
            aria-controls="profile-panel"
            tabIndex={tab === key ? 0 : -1}
            onClick={() => setTab(key)}
            className={`flex h-8 items-center rounded-md px-3 text-sm whitespace-nowrap ${tab === key ? 'bg-hover font-medium text-text' : 'text-muted hover:bg-hover hover:text-text'}`}
          >
            {tp(`settings.tabs.${key}`)}
          </button>
        ))}
      </div>
      <div id="profile-panel" role="tabpanel" aria-labelledby={`profile-tab-${tab}`}>
        {tab === 'main' ? <MainProfile /> : <ServerProfiles />}
      </div>
    </Section>
  );
}

function PushSwitch() {
  const { t } = useTranslation();
  const me = useCurrentUser();
  const { data: publicKey } = usePushKey();
  const { data: state } = usePushState(me.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The desktop app keeps running in the tray and notifies by itself; Electron has no push service.
  if (!publicKey || !state || isDesktop) return null;

  return (
    <div className="flex flex-col gap-1.5">
      <Switch
        label={t('notifications.push')}
        description={t('notifications.pushHint')}
        checked={state === 'on'}
        disabled={busy || (state !== 'on' && state !== 'off')}
        onChange={(e) => {
          setError(null);
          setBusy(true);
          (e.target.checked ? enablePush(me.id, publicKey) : disablePush())
            .catch((err: unknown) => {
              console.error('Changing push notifications failed', err);
              setError(err instanceof ApiError ? err.message : t('notifications.pushFailed'));
            })
            .finally(() => setBusy(false));
        }}
      />
      {state === 'install' && <p className="text-sm text-muted">{t('notifications.pushInstall')}</p>}
      {state === 'unsupported' && <p className="text-sm text-muted">{t('notifications.pushUnsupported')}</p>}
      <FormError message={error} />
    </div>
  );
}

export function NotificationSettings() {
  const { t } = useTranslation();
  const { t: tRead } = useTranslation('reading');
  const { t: tn } = useTranslation('security');
  const me = useCurrentUser();
  const setting = useNotificationSetting();
  const sound = useMessageSound();
  const emailEnabled = useAuthStatus().data?.emailEnabled;
  const [error, setError] = useState<string | null>(null);
  const unavailable = setting === 'unsupported' || setting === 'denied';
  const goOnline = useUpdateProfile();

  return (
    <Section title={t('settings.nav.notifications')} description={t('notifications.description')}>
      {me.status === 'DND' && (
        <div className="flex max-w-md flex-wrap items-center gap-3 rounded-lg border border-border bg-raised p-3">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium">{t('notifications.dndOn')}</p>
            <p className="text-sm text-muted">{t('notifications.dndOnHint')}</p>
          </div>
          <button type="button" className={secondaryButton} disabled={goOnline.isPending} onClick={() => goOnline.mutate({ status: 'ONLINE' }, { onError: (err) => setError(err.message) })}>
            {t('notifications.goOnline')}
          </button>
        </div>
      )}
      <Section sub title={tn('notify.device')}>
        <div className="flex max-w-md flex-col gap-4">
          <Switch
            label={t('notifications.toggle')}
            description={t('notifications.toggleHint')}
            checked={setting === 'on'}
            disabled={unavailable}
            onChange={(e) => {
              setError(null);
              setNotificationsEnabled(e.target.checked).catch((err: unknown) => {
                console.error('Notification permission request failed', err);
                setError(t('notifications.requestFailed'));
              });
            }}
          />
          <PushSwitch />
          <Switch
            label={t('notifications.sound')}
            description={t('notifications.soundHint')}
            checked={sound}
            onChange={(e) => setMessageSoundEnabled(e.target.checked)}
          />
          <PreferenceSwitch field="notificationPreview" label={t('notifications.preview')} description={t('notifications.previewHint')} />
        </div>
        {setting === 'denied' && <p className="max-w-md text-sm text-warning">{t('notifications.denied')}</p>}
        {!notificationsSupported() && <p className="max-w-md text-sm text-muted">{t('notifications.unsupported')}</p>}
        <FormError message={error} />
      </Section>
      <Section sub title={tn('notify.mentions')} description={tn('notify.mentionsHint')}>
        <div className="flex max-w-md flex-col gap-4">
          <PreferenceSwitch field="suppressEveryone" label={tn('notify.suppressEveryone')} description={tn('notify.suppressEveryoneHint')} />
          <PreferenceSwitch field="suppressRoles" label={tn('notify.suppressRoles')} description={tn('notify.suppressRolesHint')} />
        </div>
      </Section>
      <Section sub title={tn('notify.social')}>
        <div className="flex max-w-md flex-col gap-4">
          <PreferenceSwitch field="notifyFriendOnline" label={tRead('notify.friendOnline')} description={tRead('notify.friendOnlineHint')} />
          <PreferenceSwitch field="highlightDigest" label={tRead('notify.highlightDigest')} description={tRead('notify.highlightDigestHint')} />
        </div>
      </Section>
      {emailEnabled && (
        <Section sub title={tn('notify.email')}>
          <div className="flex max-w-md flex-col gap-4">
            <PreferenceSwitch field="emailEventReminders" label={tn('notify.emailEvents')} description={tn('notify.emailEventsHint')} />
          </div>
        </Section>
      )}
      <DndScheduleSettings />
    </Section>
  );
}
