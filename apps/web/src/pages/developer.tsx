import {
  ALL_PERMISSIONS,
  AVATAR_MAX_BYTES,
  BOTS_PER_USER,
  createBotSchema,
  isSubcommandOption,
  Permission,
  SERVER_ICON_TYPES,
  oauthScopes,
  privilegedIntents,
  updateBotSchema,
  type BotClientSecretResponse,
  type BotCommand,
  type BotCommandsResponse,
  type BotInfo,
  type BotResponse,
  type BotSecretResponse,
  type BotServersResponse,
  type BotsResponse,
  type CommandValueOption,
  type OAuthScope,
  type PrivilegedIntent,
} from '@sisoda/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, NavLink, Outlet, useLocation, useMatch, useNavigate, useOutletContext, useParams } from 'react-router';
import { api, ApiError, queryClient, useMe } from '../api';
import { formatDateTime } from '../format';
import { issueMessage } from '../i18n';
import { Avatar, ConfirmDialog, dangerOutlineButton, Dialog, DialogActions, Field, FormError, issuesToFields, Menu, primaryButton, SaveBar, secondaryButton, SelectField, ServerIcon, Switch, TextareaField, useCopy } from '../ui';
import { ArrowUpRightIcon, ChatIcon, ChevronIcon, LinkIcon, LockIcon, PlugIcon, SlidersIcon, UserIcon, UsersIcon } from '../icons';
import { permissionGroups } from '../components/roles';
import { navItemClass } from './settings';
import { cropField, useImageCrop, type Crop } from '../components/imageCrop';

const botsKey = ['bots'];
const avatarTypes: readonly string[] = SERVER_ICON_TYPES;
const docsLink = 'text-sm text-muted underline underline-offset-2 hover:text-text';

// Shows a secret (bot token, webhook URL) the API returns only once.
export function SecretDialog({
  title,
  label,
  warning,
  secret,
  onClose,
}: {
  title: string;
  label: string;
  warning: string;
  secret: string;
  onClose: () => void;
}) {
  const { t } = useTranslation(['integrations', 'common']);
  const clipboard = useCopy();
  return (
    <Dialog onClose={onClose} title={title} wide>
      <p role="note" className="rounded-md border border-warning px-3 py-2 text-sm">
        {warning}
      </p>
      <div className="flex items-end gap-2">
        <div className="min-w-0 flex-1">
          <Field label={label} readOnly value={secret} className="font-mono text-sm" onFocus={(e) => e.currentTarget.select()} />
        </div>
        <button type="button" className={secondaryButton} onClick={() => clipboard.copy('secret', secret)}>
          {clipboard.copied ? t('common:actions.copied') : t('secret.copy')}
        </button>
      </div>
      <FormError message={clipboard.error} />
      <DialogActions>
        <button type="button" className={primaryButton} onClick={onClose}>
          {t('secret.done')}
        </button>
      </DialogActions>
    </Dialog>
  );
}

function TokenDialog({ token, onClose }: { token: string; onClose: () => void }) {
  const { t } = useTranslation('developers');
  return <SecretDialog title={t('bot.tokenTitle')} label={t('bot.tokenLabel')} warning={t('bot.tokenWarning')} secret={token} onClose={onClose} />;
}

export function useBots() {
  return useQuery({ queryKey: botsKey, queryFn: async () => (await api<BotsResponse>('/api/bots')).bots });
}

function setBot(bot: BotInfo) {
  queryClient.setQueryData<BotInfo[]>(botsKey, (bots) => bots?.map((b) => (b.user.id === bot.user.id ? bot : b)));
}

const topLink = ({ isActive }: { isActive: boolean }) =>
  `flex items-center border-b-2 text-sm whitespace-nowrap ${isActive ? 'border-accent font-medium text-text' : 'border-transparent text-muted hover:text-text'}`;

// The portal and its docs share this frame; the docs are public, so it needs no signed-in user.
export function DeveloperFrame({ sidebar, children }: { sidebar?: ReactNode; children: ReactNode }) {
  const { t } = useTranslation(['developers', 'common']);
  const me = useMe().data;
  return (
    <div className="flex h-full flex-col bg-canvas">
      <header className="flex h-14 shrink-0 items-stretch gap-5 border-b border-border bg-surface px-4 desktop:h-22 desktop:pt-8 md:gap-8 md:px-6">
        <Link to="/developers/applications" className="flex items-center gap-2.5 text-text">
          <span className="sis-logo sis-logo-mark block size-7" />
          <span className="hidden font-semibold sm:inline">{t('portal.title')}</span>
        </Link>
        <nav aria-label={t('portal.title')} className="flex items-stretch gap-5">
          <NavLink to="/developers/applications" className={topLink}>
            {t('portal.applications')}
          </NavLink>
          <NavLink to="/developers/docs" className={topLink}>
            {t('portal.docs')}
          </NavLink>
        </nav>
        <div className="ml-auto flex items-center gap-5">
          <Link to="/developers/policy" className="hidden text-sm text-muted hover:text-text md:block">
            {t('portal.policy')}
          </Link>
          {me ? (
            <span title={me.username}>
              <Avatar user={me} />
            </span>
          ) : (
            me === null && (
              <Link to="/login" className={secondaryButton}>
                {t('common:auth.login')}
              </Link>
            )
          )}
        </div>
      </header>
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        {sidebar && (
          <aside className="shrink-0 border-b border-border bg-surface md:w-64 md:overflow-y-auto md:border-r md:border-b-0">{sidebar}</aside>
        )}
        <main className="min-h-0 min-w-0 flex-1 overflow-y-auto">{children}</main>
      </div>
    </div>
  );
}

const sections = [
  { to: '', key: 'general', icon: <SlidersIcon /> },
  { to: 'bot', key: 'bot', icon: <UserIcon /> },
  { to: 'commands', key: 'commands', icon: <ChatIcon /> },
  { to: 'oauth2', key: 'oauth2', icon: <LockIcon /> },
  { to: 'install', key: 'install', icon: <LinkIcon /> },
  { to: 'servers', key: 'servers', icon: <UsersIcon /> },
] as const;

// On phones the section menu becomes a scrolling row; the fade shows it scrolls.
function ApplicationSidebar({ botId }: { botId: string }) {
  const { t } = useTranslation('developers');
  const navigate = useNavigate();
  const bots = useBots().data ?? [];
  const bot = bots.find((b) => b.user.id === botId);
  return (
    <div className="flex flex-col gap-2 pt-3 md:gap-4 md:p-3">
      <Menu
        label={t('apps.switch')}
        className="px-3 md:px-0"
        buttonClassName="flex w-full items-center gap-2.5 rounded-md border border-border bg-canvas px-2.5 py-2 text-left hover:bg-hover"
        items={[
          ...bots.map((b) => ({
            label: b.user.username,
            checked: b.user.id === botId,
            onSelect: () => navigate(`/developers/applications/${b.user.id}`),
          })),
          { label: t('portal.allApps'), separatorBefore: true, onSelect: () => navigate('/developers/applications') },
        ]}
      >
        {bot && <Avatar user={bot.user} />}
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm font-medium">{bot?.user.username}</span>
          <span className="text-xs text-faint">{bot && (bot.public ? t('general.publicShort') : t('general.privateShort'))}</span>
        </span>
        <span className="text-faint">
          <ChevronIcon open />
        </span>
      </Menu>
      <nav
        aria-label={t('apps.sections')}
        className="flex gap-1 overflow-x-auto pr-12 pb-2 pl-3 [mask-image:linear-gradient(to_right,#000_calc(100%-3rem),transparent)] md:flex-col md:gap-0.5 md:p-0 md:[mask-image:none]"
      >
        {sections.map((section) => (
          <NavLink key={section.key} to={`/developers/applications/${botId}${section.to && `/${section.to}`}`} end className={navItemClass}>
            {section.icon}
            {t(`tabs.${section.key}`)}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}

export function DeveloperPortal() {
  const botId = useMatch('/developers/applications/:botId/*')?.params.botId;
  return (
    <DeveloperFrame sidebar={botId && <ApplicationSidebar botId={botId} />}>
      <Outlet />
    </DeveloperFrame>
  );
}

// Settings read as rows: what it is on the left, the controls on the right; stacked on phones.
function Panel({ title, description, children }: { title?: string; description?: string; children: ReactNode }) {
  return (
    <section className="grid gap-4 border-t border-border py-8 first:border-t-0 first:pt-0 md:grid-cols-[13rem_minmax(0,1fr)] md:gap-10">
      <div className="flex flex-col gap-1">
        {title && <h2 className="font-semibold">{title}</h2>}
        {description && <p className="text-sm text-muted">{description}</p>}
      </div>
      <div className="flex min-w-0 flex-col gap-4">{children}</div>
    </section>
  );
}

function CreateApplicationDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (bot: BotInfo, token: string) => void }) {
  const { t } = useTranslation(['developers', 'common']);
  const [error, setError] = useState<string | undefined>();
  const create = useMutation({
    mutationFn: (username: string) => api<BotSecretResponse>('/api/bots', { method: 'POST', body: { username } }),
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: botsKey });
      onCreated(result.bot, result.token);
    },
    onError: (err) => setError(err instanceof ApiError ? err.fields?.username : undefined),
  });

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    create.reset();
    const parsed = createBotSchema.safeParse({ username: new FormData(e.currentTarget).get('username') });
    setError(parsed.success ? undefined : issuesToFields(parsed.error.issues).username);
    if (parsed.success) create.mutate(parsed.data.username);
  }

  return (
    <Dialog onClose={onClose} title={t('apps.create')}>
      <form noValidate onSubmit={submit} className="flex flex-col gap-3">
        <Field label={t('apps.name')} name="username" autoComplete="off" autoFocus maxLength={32} error={error} />
        <p className="text-xs text-faint">{t('apps.nameHint')}</p>
        <FormError message={create.error && !error ? create.error.message : null} />
        <DialogActions>
          <button type="button" className={secondaryButton} onClick={onClose}>
            {t('common:actions.cancel')}
          </button>
          <button type="submit" className={primaryButton} disabled={create.isPending}>
            {t('common:actions.create')}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

const guides = ['auth', 'commands', 'oauth'] as const;

export function ApplicationList() {
  const { t } = useTranslation(['developers', 'common']);
  const navigate = useNavigate();
  const bots = useBots();
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<{ bot: BotInfo; token: string } | null>(null);
  const full = (bots.data?.length ?? 0) >= BOTS_PER_USER;
  const createButton = (
    <button type="button" className={primaryButton} disabled={full} onClick={() => setCreating(true)}>
      {t('apps.create')}
    </button>
  );

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-8 px-4 py-8 md:px-10 md:py-12">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex max-w-2xl flex-col gap-1.5">
          <h1 className="text-2xl font-semibold">{t('apps.title')}</h1>
          <p className="text-sm text-muted">{t('apps.description', { count: BOTS_PER_USER })}</p>
        </div>
        {bots.data && bots.data.length > 0 && (
          <div className="flex items-center gap-4">
            <span className="text-sm text-faint">{t('apps.count', { count: bots.data.length, max: BOTS_PER_USER })}</span>
            {createButton}
          </div>
        )}
      </div>
      {bots.isPending && <p className="text-sm text-muted">{t('common:common.loading')}</p>}
      {bots.isError && (
        <div className="flex items-center gap-3">
          <FormError message={bots.error.message} />
          <button type="button" className={secondaryButton} onClick={() => bots.refetch()}>
            {t('common:actions.retry')}
          </button>
        </div>
      )}
      {bots.data?.length === 0 && (
        <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-field-border px-6 py-14 text-center">
          <span className="flex size-12 items-center justify-center rounded-full bg-hover text-muted">
            <PlugIcon />
          </span>
          <p className="font-semibold">{t('apps.empty')}</p>
          <p className="max-w-md text-sm text-muted">{t('apps.emptyHint')}</p>
          <div className="pt-2">{createButton}</div>
        </div>
      )}
      {bots.data && bots.data.length > 0 && (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))] gap-4">
          {bots.data.map((bot) => (
            <li key={bot.user.id}>
              <Link
                to={bot.user.id}
                className="flex h-full flex-col rounded-lg border border-border bg-surface p-4 transition-colors hover:border-field-border hover:bg-raised"
              >
                <Avatar user={bot.user} size="lg" />
                <span className="mt-4 truncate font-semibold">{bot.user.username}</span>
                <span className="mt-1 line-clamp-2 min-h-8 text-xs text-muted">{bot.about ?? t('apps.noAbout')}</span>
                <span className="mt-4 flex items-center gap-1.5 text-xs text-faint">
                  <span aria-hidden className={`size-1.5 rounded-full ${bot.public ? 'bg-success' : 'bg-faint'}`} />
                  {bot.public ? t('general.publicShort') : t('general.privateShort')}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <section className="flex flex-col gap-3">
        <h2 className="text-xs font-semibold text-faint">{t('guides.title')}</h2>
        <ul className="grid divide-y divide-border rounded-lg border border-border sm:grid-cols-3 sm:divide-x sm:divide-y-0">
          {guides.map((key) => (
            <li key={key}>
              <Link to={`/developers/docs#${t(`docsAnchors.${key}`)}`} className="group flex h-full items-start gap-3 px-4 py-4 hover:bg-surface">
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="font-medium">{t(`guides.${key}.title`)}</span>
                  <span className="text-sm text-muted">{t(`guides.${key}.text`)}</span>
                </span>
                <span className="text-faint group-hover:text-accent">
                  <ArrowUpRightIcon />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
      {creating && (
        <CreateApplicationDialog
          onClose={() => setCreating(false)}
          onCreated={(bot, token) => {
            setCreating(false);
            setCreated({ bot, token });
          }}
        />
      )}
      {created && (
        <TokenDialog
          token={created.token}
          onClose={() => {
            setCreated(null);
            navigate(created.bot.user.id);
          }}
        />
      )}
    </div>
  );
}

const useApplication = () => useOutletContext<BotInfo>();

export function ApplicationLayout() {
  const { t } = useTranslation(['developers', 'common']);
  const { botId = '' } = useParams();
  const segment = useLocation().pathname.split('/')[4] ?? '';
  const section = sections.find((s) => s.to === segment) ?? sections[0];
  const bots = useBots();
  const bot = bots.data?.find((b) => b.user.id === botId);

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-8 px-4 py-8 md:px-10 md:py-12">
      {bots.isPending && <p className="text-sm text-muted">{t('common:common.loading')}</p>}
      <FormError message={bots.error?.message} />
      {bots.data && !bot && <p className="text-sm text-muted">{t('apps.notFound')}</p>}
      {bot && (
        <>
          <div className="flex flex-col gap-1.5 border-b border-border pb-8">
            <h1 className="text-2xl font-semibold">{t(`tabs.${section.key}`)}</h1>
            <p className="max-w-2xl text-sm text-muted">{t(`intro.${section.key}`)}</p>
          </div>
          <Outlet context={bot} />
        </>
      )}
    </div>
  );
}

function InteractionsSection({ bot }: { bot: BotInfo }) {
  const { t } = useTranslation(['developers', 'common']);
  const clipboard = useCopy();
  const [url, setUrl] = useState(bot.interactions?.url ?? '');
  const [error, setError] = useState<string | undefined>();
  const [saved, setSaved] = useState(false);
  const save = useMutation({
    mutationFn: (interactionsUrl: string | null) =>
      api<BotResponse>(`/api/bots/${bot.user.id}`, { method: 'PATCH', body: { interactionsUrl } }),
    onSuccess: ({ bot: updated }) => {
      setBot(updated);
      setUrl(updated.interactions?.url ?? '');
      setSaved(true);
    },
    onError: (err) => setError(err instanceof ApiError ? err.fields?.interactionsUrl : undefined),
  });
  if (!bot.interactions) return null;
  const { publicKey } = bot.interactions;

  function submit(value: string | null) {
    setSaved(false);
    save.reset();
    const parsed = updateBotSchema.shape.interactionsUrl.safeParse(value);
    setError(parsed.success ? undefined : issueMessage(parsed.error.issues[0]?.message));
    if (parsed.success) save.mutate(value);
  }

  return (
    <Panel title={t('interactions.title')} description={t('interactions.description')}>
      <form
        noValidate
        className="flex max-w-xl flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          submit(url.trim() || null);
        }}
      >
        <Field
          label={t('interactions.url')}
          type="url"
          inputMode="url"
          autoComplete="off"
          placeholder="https://"
          value={url}
          error={error}
          onChange={(e) => setUrl(e.target.value)}
        />
        <p className="text-xs text-faint">{t('interactions.urlHint')}</p>
        <FormError message={save.error && !error ? save.error.message : null} />
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button type="submit" className={primaryButton} disabled={save.isPending}>
            {t('common:actions.save')}
          </button>
          {bot.interactions.url && (
            <button type="button" className={secondaryButton} disabled={save.isPending} onClick={() => submit(null)}>
              {t('interactions.remove')}
            </button>
          )}
          {saved && (
            <p role="status" className="text-sm text-success">
              {t('common:actions.saved')}
            </p>
          )}
        </div>
      </form>
      <div className="flex max-w-xl flex-col gap-2">
        <div className="flex items-end gap-2">
          <div className="min-w-0 flex-1">
            <Field label={t('interactions.publicKey')} readOnly value={publicKey} className="font-mono text-sm" onFocus={(e) => e.currentTarget.select()} />
          </div>
          <button type="button" className={secondaryButton} onClick={() => clipboard.copy('key', publicKey)}>
            {clipboard.copied ? t('common:actions.copied') : t('general.copy')}
          </button>
        </div>
        <p className="text-xs text-faint">{t('interactions.publicKeyHint')}</p>
        <FormError message={clipboard.error} />
      </div>
    </Panel>
  );
}

export function ApplicationGeneral() {
  const { t } = useTranslation(['developers', 'common']);
  const bot = useApplication();
  const navigate = useNavigate();
  const clipboard = useCopy();
  const [fileError, setFileError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const initial = {
    username: bot.user.username,
    about: bot.about ?? '',
    public: bot.public,
    termsUrl: bot.termsUrl ?? '',
    privacyUrl: bot.privacyUrl ?? '',
  };
  const [values, setValues] = useState(initial);
  const dirty = (Object.keys(initial) as (keyof typeof initial)[]).some((key) => values[key] !== initial[key]);
  const edit = <K extends keyof typeof values>(key: K, value: (typeof values)[K]) => {
    setSaved(false);
    setValues((current) => ({ ...current, [key]: value }));
  };
  const update = useMutation({
    mutationFn: (body: { username?: string; about?: string; public?: boolean; termsUrl?: string | null; privacyUrl?: string | null }) =>
      api<BotResponse>(`/api/bots/${bot.user.id}`, { method: 'PATCH', body }),
    onSuccess: ({ bot: updated }) => {
      setBot(updated);
      setValues({
        username: updated.user.username,
        about: updated.about ?? '',
        public: updated.public,
        termsUrl: updated.termsUrl ?? '',
        privacyUrl: updated.privacyUrl ?? '',
      });
      setSaved(true);
    },
    onError: (err) => setFieldErrors(err instanceof ApiError ? (err.fields ?? {}) : {}),
  });
  const [crop, cropDialog] = useImageCrop('circle');
  const avatar = useMutation({
    mutationFn: (picked: { file: File; area: Crop } | null) => {
      if (!picked) return api<BotResponse>(`/api/bots/${bot.user.id}/avatar`, { method: 'DELETE' });
      const body = new FormData();
      body.append('crop', cropField(picked.area));
      body.append('avatar', picked.file);
      return api<BotResponse>(`/api/bots/${bot.user.id}/avatar`, { method: 'PUT', body });
    },
    onSuccess: ({ bot: updated }) => setBot(updated),
  });
  const remove = useMutation({
    mutationFn: () => api<void>(`/api/bots/${bot.user.id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: botsKey });
      navigate('/developers/applications', { replace: true });
    },
  });

  async function pick(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    avatar.reset();
    if (!avatarTypes.includes(file.type)) return setFileError(t('common:profile.avatarType'));
    if (file.size > AVATAR_MAX_BYTES) return setFileError(t('common:profile.avatarSize', { mb: AVATAR_MAX_BYTES / 1024 / 1024 }));
    setFileError(null);
    const area = await crop(file);
    if (area) avatar.mutate({ file, area });
  }

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSaved(false);
    const parsed = createBotSchema.safeParse({ username: values.username });
    setFieldErrors(parsed.success ? {} : issuesToFields(parsed.error.issues));
    if (!parsed.success) return;
    update.mutate({
      ...(parsed.data.username !== initial.username && { username: parsed.data.username }),
      ...(values.about !== initial.about && { about: values.about }),
      ...(values.public !== initial.public && { public: values.public }),
      ...(values.termsUrl !== initial.termsUrl && { termsUrl: values.termsUrl.trim() || null }),
      ...(values.privacyUrl !== initial.privacyUrl && { privacyUrl: values.privacyUrl.trim() || null }),
    });
  }

  return (
    <div className="flex flex-col">
      {cropDialog}
      <form noValidate onSubmit={submit} className="flex flex-col">
        <Panel title={t('general.profile')} description={t('general.description')}>
          <div className="flex flex-wrap items-center gap-4">
            <Avatar user={bot.user} size="lg" />
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap gap-2">
                <label className={`${secondaryButton} cursor-pointer has-focus-visible:outline-2 has-focus-visible:outline-focus`}>
                  {avatar.isPending ? t('common:common.loading') : t('general.uploadAvatar')}
                  <input type="file" accept={avatarTypes.join(',')} className="sr-only" disabled={avatar.isPending} onChange={(e) => void pick(e)} />
                </label>
                {bot.user.avatarUrl && (
                  <button type="button" className={secondaryButton} disabled={avatar.isPending} onClick={() => avatar.mutate(null)}>
                    {t('general.removeAvatar')}
                  </button>
                )}
              </div>
              <FormError message={fileError ?? avatar.error?.message} />
            </div>
          </div>
          <Field
            label={t('apps.name')}
            name="username"
            autoComplete="off"
            maxLength={32}
            value={values.username}
            onChange={(e) => edit('username', e.target.value)}
            error={fieldErrors.username}
          />
          <TextareaField
            label={t('general.about')}
            hint={t('general.aboutHint')}
            name="about"
            maxLength={190}
            value={values.about}
            onChange={(e) => edit('about', e.target.value)}
            error={fieldErrors.about}
          />
        </Panel>
        <Panel title={t('general.visibility')}>
          <Switch
            label={t('general.public')}
            description={t('general.publicHint')}
            checked={values.public}
            onChange={(e) => edit('public', e.target.checked)}
          />
        </Panel>
        <Panel title={t('general.legal')} description={t('general.legalHint')}>
          <Field
            label={t('general.termsUrl')}
            name="termsUrl"
            type="url"
            placeholder="https://"
            value={values.termsUrl}
            onChange={(e) => edit('termsUrl', e.target.value)}
            error={fieldErrors.termsUrl}
          />
          <Field
            label={t('general.privacyUrl')}
            name="privacyUrl"
            type="url"
            placeholder="https://"
            value={values.privacyUrl}
            onChange={(e) => edit('privacyUrl', e.target.value)}
            error={fieldErrors.privacyUrl}
          />
        </Panel>
        <SaveBar
          dirty={dirty}
          saved={saved}
          pending={update.isPending}
          error={update.error && Object.keys(fieldErrors).length === 0 ? update.error.message : null}
          onReset={() => {
            setFieldErrors({});
            setValues(initial);
          }}
        />
      </form>
      <Panel title={t('general.identity')} description={t('general.created', { date: formatDateTime(bot.createdAt) })}>
        <div className="flex items-end gap-2">
          <div className="min-w-0 flex-1">
            <Field label={t('general.appId')} readOnly value={bot.user.id} className="font-mono text-sm" onFocus={(e) => e.currentTarget.select()} />
          </div>
          <button type="button" className={secondaryButton} onClick={() => clipboard.copy('id', bot.user.id)}>
            {clipboard.copied ? t('common:actions.copied') : t('general.copy')}
          </button>
        </div>
        <FormError message={clipboard.error} />
      </Panel>
      <InteractionsSection bot={bot} />
      <Panel title={t('general.deleteTitle')} description={t('general.deleteHint')}>
        <div>
          <button type="button" className={dangerOutlineButton} onClick={() => setDeleting(true)}>
            {t('general.delete')}
          </button>
        </div>
      </Panel>
      {deleting && (
        <ConfirmDialog
          title={t('general.deleteTitle')}
          message={t('general.deleteMessage', { name: bot.user.username })}
          confirmLabel={t('common:actions.delete')}
          pending={remove.isPending}
          error={remove.error?.message}
          onConfirm={() => remove.mutate()}
          onClose={() => setDeleting(false)}
        />
      )}
    </div>
  );
}

export function ApplicationBot() {
  const bot = useApplication();
  return (
    <div className="flex flex-col">
      <BotTokenSection bot={bot} />
      <IntentsSection key={bot.privilegedIntents.join()} bot={bot} />
    </div>
  );
}

function BotTokenSection({ bot }: { bot: BotInfo }) {
  const { t } = useTranslation(['developers', 'common']);
  const [confirming, setConfirming] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const renew = useMutation({
    mutationFn: () => api<BotSecretResponse>(`/api/bots/${bot.user.id}/token`, { method: 'POST' }),
    onSuccess: (result) => {
      setConfirming(false);
      setToken(result.token);
    },
  });

  return (
    <Panel title={t('bot.title')} description={t('bot.description')}>
      <pre className="overflow-x-auto rounded-md border border-border bg-sunken p-3 font-mono text-sm">{t('bot.headerExample')}</pre>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          className={secondaryButton}
          onClick={() => {
            renew.reset();
            setConfirming(true);
          }}
        >
          {t('bot.renew')}
        </button>
        <Link to={`/developers/docs#${t('docsAnchors.auth')}`} className={docsLink}>
          {t('bot.docs')}
        </Link>
      </div>
      {confirming && (
        <ConfirmDialog
          title={t('bot.renewTitle')}
          message={t('bot.renewMessage', { name: bot.user.username })}
          confirmLabel={t('bot.renew')}
          pending={renew.isPending}
          error={renew.error?.message}
          onConfirm={() => renew.mutate()}
          onClose={() => setConfirming(false)}
        />
      )}
      {token && <TokenDialog token={token} onClose={() => setToken(null)} />}
    </Panel>
  );
}

function IntentsSection({ bot }: { bot: BotInfo }) {
  const { t } = useTranslation(['developers', 'common']);
  const [values, setValues] = useState<PrivilegedIntent[]>(bot.privilegedIntents);
  const [saved, setSaved] = useState(false);
  const dirty = privilegedIntents.some((name) => values.includes(name) !== bot.privilegedIntents.includes(name));
  const update = useMutation({
    mutationFn: (list: PrivilegedIntent[]) => api<BotResponse>(`/api/bots/${bot.user.id}`, { method: 'PATCH', body: { privilegedIntents: list } }),
    onSuccess: ({ bot: updated }) => {
      setBot(updated);
      setSaved(true);
    },
  });
  return (
    <Panel title={t('intents.title')} description={t('intents.description')}>
      <form
        noValidate
        className="flex max-w-xl flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          update.mutate(values);
        }}
      >
        {privilegedIntents.map((name) => (
          <Switch
            key={name}
            label={t(`intents.${name}.label`)}
            description={t(`intents.${name}.hint`)}
            checked={values.includes(name)}
            onChange={(e) => {
              setSaved(false);
              setValues((current) => (e.target.checked ? [...current, name] : current.filter((n) => n !== name)));
            }}
          />
        ))}
        <SaveBar
          dirty={dirty}
          saved={saved}
          pending={update.isPending}
          error={update.error?.message ?? null}
          onReset={() => setValues(bot.privilegedIntents)}
        />
      </form>
    </Panel>
  );
}

const installScopes = new Set<OAuthScope>(['bot', 'applications.commands']);

export function ApplicationOAuth() {
  const { t } = useTranslation(['developers', 'common']);
  const bot = useApplication();
  const clipboard = useCopy();
  const uris = bot.oauth?.redirectUris ?? [];
  const [draft, setDraft] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [scopes, setScopes] = useState<OAuthScope[]>(['identify']);
  const [redirect, setRedirect] = useState(uris[0] ?? '');
  const saveUris = useMutation({
    mutationFn: (list: string[]) => api<BotResponse>(`/api/bots/${bot.user.id}`, { method: 'PATCH', body: { redirectUris: list } }),
    onSuccess: ({ bot: updated }) => {
      setBot(updated);
      setDraft('');
    },
    onError: (err) => setFieldError(err instanceof ApiError ? (Object.values(err.fields ?? {})[0] ?? err.message) : err.message),
  });
  const renew = useMutation({
    mutationFn: () => api<BotClientSecretResponse>(`/api/bots/${bot.user.id}/client-secret`, { method: 'POST' }),
    onSuccess: (result) => {
      setConfirming(false);
      setSecret(result.clientSecret);
      setBot({ ...bot, oauth: { redirectUris: uris, hasClientSecret: true } });
    },
  });
  const params = new URLSearchParams({ client_id: bot.user.id, scope: scopes.join(' ') });
  if (scopes.some((s) => !installScopes.has(s))) {
    params.set('response_type', 'code');
    if (redirect) params.set('redirect_uri', redirect);
  }
  const url = `${window.location.origin}/oauth2/authorize?${params.toString()}`;
  const hasSecret = !!bot.oauth?.hasClientSecret;

  return (
    <div className="flex flex-col">
      <Panel title={t('oauth.title')} description={t('oauth.description')}>
        <div className="flex max-w-xl items-end gap-2">
          <div className="min-w-0 flex-1">
            <Field label={t('oauth.clientId')} readOnly value={bot.user.id} className="font-mono text-sm" onFocus={(e) => e.currentTarget.select()} />
          </div>
          <button type="button" className={secondaryButton} onClick={() => clipboard.copy('id', bot.user.id)}>
            {clipboard.copied === 'id' ? t('common:actions.copied') : t('general.copy')}
          </button>
        </div>
        <div className="flex flex-col gap-2">
          <p className="text-sm text-muted">{hasSecret ? t('oauth.secretSet') : t('oauth.secretNone')}</p>
          <div>
            <button
              type="button"
              className={secondaryButton}
              onClick={() => {
                renew.reset();
                if (hasSecret) setConfirming(true);
                else renew.mutate();
              }}
            >
              {hasSecret ? t('oauth.resetSecret') : t('oauth.createSecret')}
            </button>
          </div>
          <FormError message={confirming ? null : renew.error?.message} />
        </div>
      </Panel>
      <Panel title={t('oauth.redirects')} description={t('oauth.redirectsHint')}>
        {uris.length > 0 && (
          <ul className="flex max-w-xl flex-col border-t border-border">
            {uris.map((uri) => (
              <li key={uri} className="flex items-center gap-2 border-b border-border py-2">
                <span className="min-w-0 flex-1 truncate font-mono text-sm">{uri}</span>
                <button
                  type="button"
                  className={secondaryButton}
                  disabled={saveUris.isPending}
                  onClick={() => saveUris.mutate(uris.filter((u) => u !== uri))}
                >
                  {t('common:actions.delete')}
                </button>
              </li>
            ))}
          </ul>
        )}
        <form
          noValidate
          className="flex max-w-xl items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setFieldError(null);
            if (draft.trim()) saveUris.mutate([...uris, draft.trim()]);
          }}
        >
          <div className="min-w-0 flex-1">
            <Field
              label={t('oauth.addRedirect')}
              type="url"
              placeholder="https://"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              error={fieldError ?? undefined}
            />
          </div>
          <button type="submit" className={primaryButton} disabled={saveUris.isPending || !draft.trim()}>
            {t('oauth.add')}
          </button>
        </form>
      </Panel>
      <Panel title={t('oauth.generator')} description={t('oauth.generatorHint')}>
        <fieldset className="grid max-w-xl gap-3 sm:grid-cols-2">
          <legend className="pb-2 text-xs font-semibold text-faint">{t('oauth.scopes')}</legend>
          {oauthScopes.map((scope) => (
            <Switch
              key={scope}
              label={scope}
              description={t(`oauth.scope.${scope}`)}
              checked={scopes.includes(scope)}
              onChange={(e) => setScopes((current) => (e.target.checked ? [...current, scope] : current.filter((s) => s !== scope)))}
            />
          ))}
        </fieldset>
        {params.has('response_type') && (
          <div className="max-w-xl">
            <SelectField label={t('oauth.redirect')} value={redirect} onChange={(e) => setRedirect(e.target.value)}>
              <option value="">{t('oauth.pickRedirect')}</option>
              {uris.map((uri) => (
                <option key={uri} value={uri}>
                  {uri}
                </option>
              ))}
            </SelectField>
          </div>
        )}
        <div className="flex max-w-xl items-end gap-2">
          <div className="min-w-0 flex-1">
            <Field label={t('oauth.url')} readOnly value={url} className="font-mono text-sm" onFocus={(e) => e.currentTarget.select()} />
          </div>
          <button type="button" className={secondaryButton} disabled={scopes.length === 0} onClick={() => clipboard.copy('url', url)}>
            {clipboard.copied === 'url' ? t('common:actions.copied') : t('general.copy')}
          </button>
        </div>
        <FormError message={clipboard.error} />
        <Link to={`/developers/docs#${t('docsAnchors.oauth')}`} className={`${docsLink} w-fit`}>
          {t('oauth.docs')}
        </Link>
      </Panel>
      {confirming && (
        <ConfirmDialog
          title={t('oauth.resetTitle')}
          message={t('oauth.resetMessage')}
          confirmLabel={t('oauth.resetSecret')}
          pending={renew.isPending}
          error={renew.error?.message}
          onConfirm={() => renew.mutate()}
          onClose={() => setConfirming(false)}
        />
      )}
      {secret && (
        <SecretDialog
          title={t('oauth.secretTitle')}
          label={t('oauth.secretLabel')}
          warning={t('oauth.secretWarning')}
          secret={secret}
          onClose={() => setSecret(null)}
        />
      )}
    </div>
  );
}

function OptionList({ options }: { options: CommandValueOption[] }) {
  const { t } = useTranslation('developers');
  if (options.length === 0) return null;
  return (
    <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
      {options.map((option) => {
        const { minValue: min, maxValue: max, minLength, maxLength } = option;
        const details = [
          min !== undefined && max !== undefined && t('commandList.between', { min, max }),
          min !== undefined && max === undefined && t('commandList.atLeast', { min }),
          max !== undefined && min === undefined && t('commandList.atMost', { max }),
          minLength !== undefined && maxLength !== undefined && t('commandList.lengthBetween', { min: minLength, max: maxLength }),
          minLength !== undefined && maxLength === undefined && t('commandList.minLength', { count: minLength }),
          maxLength !== undefined && minLength === undefined && t('commandList.maxLength', { count: maxLength }),
          option.choices && t('commandList.choices', { list: option.choices.map((c) => c.name).join(', ') }),
        ].filter(Boolean);
        return (
          <li key={option.name} className="flex min-w-0 flex-col gap-0.5 px-3 py-2 text-sm">
            <span className="flex flex-wrap items-baseline gap-x-2">
              <span className="font-mono">{option.name}</span>
              <span className="text-xs text-muted">{t(`optionTypes.${option.type}`)}</span>
              {option.required && <span className="text-xs text-muted">{t('commandList.required')}</span>}
              {option.autocomplete && <span className="text-xs text-muted">{t('commandList.autocomplete')}</span>}
            </span>
            <span className="text-muted">{option.description}</span>
            {details.length > 0 && <span className="text-xs break-words text-faint">{details.join(' · ')}</span>}
          </li>
        );
      })}
    </ul>
  );
}

function CommandHeading({ path, description }: { path: string; description: string }) {
  return (
    <p className="flex min-w-0 flex-wrap items-baseline gap-x-2">
      <span className="font-mono font-medium break-all">/{path}</span>
      <span className="text-sm text-muted">{description}</span>
    </p>
  );
}

const permissionNames = permissionGroups.flatMap((group) => group.names);

function CommandEntry({ command }: { command: BotCommand }) {
  const { t } = useTranslation(['developers', 'common']);
  const required = command.defaultMemberPermissions === null ? 0n : BigInt(command.defaultMemberPermissions);
  const permissions = permissionNames.filter((name) => (required & Permission[name]) !== 0n).map((name) => t(`common:permissions.${name}.label`));
  const nested = 'flex flex-col gap-3 border-l border-border pl-3';
  return (
    <li className="flex flex-col gap-2 border-b border-border py-3">
      {command.type === 'chatInput' ? (
        <CommandHeading path={command.name} description={command.description} />
      ) : (
        <p className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <span className="font-medium break-all">{command.name}</span>
          <span className="text-xs text-faint">{t(`commandList.type.${command.type}`)}</span>
        </p>
      )}
      {command.serverId && <p className="text-xs text-faint">{t('commandList.serverOnly')}</p>}
      {permissions.length > 0 && <p className="text-xs text-faint">{t('commandList.permissions', { list: permissions.join(', ') })}</p>}
      {command.options.some(isSubcommandOption) ? (
        <ul className={nested}>
          {command.options.map((option) =>
            option.type === 'subcommand' ? (
              <li key={option.name} className="flex flex-col gap-2">
                <CommandHeading path={`${command.name} ${option.name}`} description={option.description} />
                <OptionList options={option.options} />
              </li>
            ) : option.type === 'subcommandGroup' ? (
              <li key={option.name} className="flex flex-col gap-2">
                <p className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                  <span className="font-mono font-medium break-all">{`/${command.name} ${option.name}`}</span>
                  <span className="text-xs text-faint">{t('commandList.group')}</span>
                  <span className="text-sm text-muted">{option.description}</span>
                </p>
                <ul className={nested}>
                  {option.options.map((sub) => (
                    <li key={sub.name} className="flex flex-col gap-2">
                      <CommandHeading path={`${command.name} ${option.name} ${sub.name}`} description={sub.description} />
                      <OptionList options={sub.options} />
                    </li>
                  ))}
                </ul>
              </li>
            ) : null,
          )}
        </ul>
      ) : (
        <OptionList options={command.options.filter((o): o is CommandValueOption => !isSubcommandOption(o))} />
      )}
    </li>
  );
}

export function ApplicationCommands() {
  const { t } = useTranslation(['developers', 'common']);
  const bot = useApplication();
  const commands = useQuery({
    queryKey: ['bots', bot.user.id, 'commands'],
    queryFn: async () => (await api<BotCommandsResponse>(`/api/bots/${bot.user.id}/commands`)).commands,
  });

  return (
    <Panel title={t('commandList.title')} description={t('commandList.description')}>
      <Link to={`/developers/docs#${t('docsAnchors.commands')}`} className={`${docsLink} w-fit`}>
        {t('commandList.docs')}
      </Link>
      {commands.isPending && <p className="text-sm text-muted">{t('common:common.loading')}</p>}
      <FormError message={commands.error?.message} />
      {commands.data?.length === 0 && <p className="text-sm text-muted">{t('commandList.empty')}</p>}
      <ul className="flex flex-col border-t border-border">
        {commands.data?.map((command) => <CommandEntry key={command.id} command={command} />)}
      </ul>
    </Panel>
  );
}

const installPath = (botId: string, permissions: bigint) => `/oauth2/authorize?client_id=${botId}&permissions=${permissions}`;

export function ApplicationInstall() {
  const { t } = useTranslation(['developers', 'common']);
  const bot = useApplication();
  const clipboard = useCopy();
  const [permissions, setPermissions] = useState(Permission.VIEW_CHANNEL | Permission.SEND_MESSAGES);
  const path = installPath(bot.user.id, permissions);
  const url = window.location.origin + path;
  const toggle = (bit: bigint, on: boolean) => setPermissions((current) => (on ? current | bit : current & ~bit & ALL_PERMISSIONS));

  return (
    <Panel title={t('install.title')} description={bot.public ? t('install.description') : t('install.privateNote')}>
      <div className="flex flex-col gap-2">
        <div className="flex items-end gap-2">
          <div className="min-w-0 flex-1">
            <Field label={t('install.link')} readOnly value={url} className="font-mono text-sm" onFocus={(e) => e.currentTarget.select()} />
          </div>
          <button type="button" className={secondaryButton} onClick={() => clipboard.copy('url', url)}>
            {clipboard.copied ? t('common:actions.copied') : t('general.copy')}
          </button>
        </div>
        <FormError message={clipboard.error} />
        <Link to={path} className={`${docsLink} w-fit`}>
          {t('install.open')}
        </Link>
      </div>
      <div className="flex flex-col gap-4">
        <h3 className="text-sm font-semibold text-faint">{t('install.permissions')}</h3>
        <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
          {permissionGroups.map((group) => (
            <fieldset key={group.key} className="flex flex-col gap-3">
              <legend className="pb-1 text-xs font-semibold text-faint">{t(`common:permissions.groups.${group.key}`)}</legend>
              {group.names.map((name) => (
                <Switch
                  key={name}
                  label={t(`common:permissions.${name}.label`)}
                  checked={(permissions & Permission[name]) !== 0n}
                  onChange={(e) => toggle(Permission[name], e.target.checked)}
                />
              ))}
            </fieldset>
          ))}
        </div>
      </div>
    </Panel>
  );
}

export function ApplicationServers() {
  const { t } = useTranslation(['developers', 'common']);
  const bot = useApplication();
  const serversKey = ['bots', bot.user.id, 'servers'];
  const servers = useQuery({
    queryKey: serversKey,
    queryFn: async () => (await api<BotServersResponse>(`/api/bots/${bot.user.id}/servers`)).servers,
  });
  const add = useMutation({
    mutationFn: (serverId: string) => api<void>(`/api/servers/${serverId}/bots`, { method: 'POST', body: { botId: bot.user.id } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: serversKey }),
  });

  return (
    <Panel description={t('servers.description')}>
      {servers.isPending && <p className="text-sm text-muted">{t('common:common.loading')}</p>}
      <FormError message={servers.error?.message ?? add.error?.message} />
      {servers.data?.length === 0 && <p className="text-sm text-muted">{t('servers.empty')}</p>}
      <ul className="flex flex-col border-t border-border">
        {servers.data?.map(({ server, added }) => (
          <li key={server.id} className="flex items-center gap-3 border-b border-border py-2">
            <span className="text-muted">
              <ServerIcon server={server} />
            </span>
            <span className="min-w-0 flex-1 truncate font-medium">{server.name}</span>
            {added ? (
              <span className="text-sm text-faint">{t('servers.added')}</span>
            ) : (
              <button
                type="button"
                className={secondaryButton}
                disabled={add.isPending && add.variables === server.id}
                onClick={() => add.mutate(server.id)}
              >
                {t('servers.add')}
              </button>
            )}
          </li>
        ))}
      </ul>
    </Panel>
  );
}
