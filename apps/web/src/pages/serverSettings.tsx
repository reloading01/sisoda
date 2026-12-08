import {
  isTextChannelType,
  auditActions,
  displayNameOf,
  EMOJI_MAX_BYTES,
  emojiNameSchema,
  EMOJIS_PER_SERVER,
  hasPermission,
  Permission,
  SERVER_DESCRIPTION_MAX,
  SERVER_ICON_MAX_BYTES,
  SERVER_ICON_TYPES,
  transferOwnershipSchema,
  updateServerSchema,
  type AuditLogEntry,
  type AuditLogResponse,
  type BansResponse,
  type Invite,
  type InvitesResponse,
  type ServerDetail,
  type ServerEmoji,
  type ServerResponse,
} from '@sisoda/shared';
import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query';
import { Fragment, useEffect, useMemo, useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, NavLink, Outlet, useNavigate, useSearchParams } from 'react-router';
import { api, ApiError, queryClient, useCurrentUser } from '../api';
import {
  byRoleRank,
  canAny,
  canManageIntegrations,
  displayName,
  forgetServer,
  inviteLink,
  memberColors,
  serverKeys,
  settingsSections,
  upsertServer,
  useHierarchy,
  useMembers,
  useServerEmojis,
  type Member,
} from '../servers';
import { Avatar, ConfirmDialog, dangerButton, dangerOutlineButton, dangerGhostButton, Dialog, DialogActions, Field, FormError, ghostButton, groupCard, issuesToFields, Menu, primaryButton, SaveBar, secondaryButton, SelectField, Switch, optionCard, ServerIcon, TextareaField, useCopy, type FieldErrors, EmptyState } from '../ui';
import { PlugIcon, ArchiveIcon, BanIcon, ChatIcon, CloseIcon, CrownIcon, FlagIcon, LinkIcon, ListIcon, LockIcon, MoreIcon, PlusIcon, ShieldIcon, SlidersIcon, SmileIcon, UploadIcon, UsersIcon, ChevronIcon, GearIcon, HashIcon, SpeakerIcon } from '../icons';
import { TrashIcon } from '../voice/icons';
import { InviteDialog } from '../components/dialogs';
import { CompassIcon, VanitySettings } from './discovery';
import { TemplateIcon } from './templates';
import { formatDateTime, formatRemaining } from '../format';
import { MemberActions, ReportsList, useMemberRoleToggle } from '../components/moderation';
import { BannerForm } from './profile';
import { RoleDot, RoleSettings } from '../components/roles';
import { StickerIcon } from './stickers';
import { SoundboardIcon } from '../voice/soundboard';
import { Gate, navItemClass, Section, settingRow, SettingsFrame, switchRow, useSettingsServer } from './settings';
import { ChecklistIcon } from './onboarding';
import { CakeIcon } from './rituals';
import { ChartIcon } from './insights';
import { PruneButton } from './safety';
import { issueMessage } from '../i18n';
import { hidesInvites, useStreamerMode } from '../streamer';
import { cropField, useImageCrop, type Crop } from '../components/imageCrop';

const settingsNav = [
  { path: '', label: 'serverSettings.general', group: 'server', icon: <SlidersIcon /> },
  { path: 'roles', label: 'serverSettings.roles', group: 'server', icon: <ShieldIcon /> },
  { path: 'emojis', label: 'serverSettings.emojis', group: 'server', icon: <SmileIcon /> },
  { path: 'template', label: 'serverSettings.template', group: 'server', icon: <TemplateIcon /> },
  { path: 'discord-import', label: 'serverSettings.discordImport', group: 'server', icon: <UploadIcon /> },
  { path: 'discovery', label: 'serverSettings.discovery', group: 'server', icon: <CompassIcon /> },
  { path: 'stickers', label: 'serverSettings.stickers', group: 'server', icon: <StickerIcon /> },
  { path: 'soundboard', label: 'serverSettings.soundboard', group: 'server', icon: <SoundboardIcon /> },
  { path: 'onboarding', label: 'serverSettings.onboarding', group: 'server', icon: <ChecklistIcon /> },
  { path: 'rituals', label: 'serverSettings.rituals', group: 'server', icon: <CakeIcon /> },
  { path: 'insights', label: 'serverSettings.insights', group: 'server', icon: <ChartIcon /> },
  { path: 'members', label: 'serverSettings.members', group: 'people', icon: <UsersIcon /> },
  { path: 'invites', label: 'serverSettings.invites', group: 'people', icon: <LinkIcon /> },
  { path: 'bans', label: 'serverSettings.bans', group: 'people', icon: <BanIcon /> },
  { path: 'audit-log', label: 'serverSettings.audit', group: 'moderation', icon: <ListIcon /> },
  { path: 'reports', label: 'serverSettings.reports', group: 'moderation', icon: <FlagIcon /> },
  { path: 'automod', label: 'serverSettings.automod', group: 'moderation', icon: <ShieldIcon /> },
  { path: 'safety', label: 'serverSettings.safety', group: 'moderation', icon: <LockIcon /> },
  { path: 'appeals', label: 'serverSettings.appeals', group: 'moderation', icon: <ChatIcon /> },
] as const;

const navGroups = ['server', 'people', 'moderation'] as const;

export function ServerSettingsLayout() {
  const { t } = useTranslation();
  const me = useCurrentUser();
  const { serverId, server } = useSettingsServer();
  const title = t('serverSettings.title');
  const closeTo = `/app/servers/${serverId}`;

  if (server.isError) {
    if (server.error instanceof ApiError && [400, 404].includes(server.error.status)) {
      return <Navigate to="/app" replace state={{ notice: t('notices.serverGone') }} />;
    }
    return (
      <SettingsFrame title={title} closeTo={closeTo}>
        <div className="flex flex-col items-center gap-3 py-12">
          <FormError message={server.error.message} />
          <button type="button" className={secondaryButton} onClick={() => server.refetch()}>
            {t('actions.retry')}
          </button>
        </div>
      </SettingsFrame>
    );
  }
  if (!server.data) {
    return (
      <SettingsFrame title={title} closeTo={closeTo}>
        <div aria-busy="true" />
      </SettingsFrame>
    );
  }
  const permissions = server.data.permissions;
  const isOwner = server.data.ownerId === me.id;
  const visible = settingsNav.filter((item) =>
    canAny(permissions, settingsSections.find((s) => s.path === item.path)?.bit ?? 0n),
  );
  const integrations = canManageIntegrations(server.data);
  if (visible.length === 0 && !isOwner && !integrations) return <Navigate to={closeTo} replace />;
  const groups = navGroups
    .map((group) => ({
      label: t(`serverSettings.groups.${group}`),
      items: [
        ...visible
          .filter((item) => item.group === group)
          .map((item) => ({
            to: `/app/servers/${serverId}/settings${item.path ? `/${item.path}` : ''}`,
            end: !item.path,
            label: t(item.label),
            icon: item.icon,
          })),
        ...(group === 'server' && integrations
          ? [{ to: `/app/servers/${serverId}/settings/integrations`, end: false, label: t('nav.integrations', { ns: 'integrations' }), icon: <PlugIcon /> }]
          : []),
      ],
    }))
    .filter((group) => group.items.length > 0);

  return (
    <SettingsFrame
      title={title}
      closeTo={closeTo}
      header={
        <div className="flex items-center gap-3 px-2.5">
          <ServerIcon server={server.data} />
          <div className="min-w-0">
            <p className="truncate font-semibold">{server.data.name}</p>
            {/* Below md the nav screen already shows the title above the header. */}
            <p className="hidden truncate text-xs text-muted md:block">{title}</p>
          </div>
        </div>
      }
      groups={groups}
      footer={
        isOwner && (
          <>
            <NavLink to={`/app/servers/${serverId}/settings/export`} className={navItemClass}>
              <ArchiveIcon />
              {t('archive.nav', { ns: 'serverAdmin' })}
            </NavLink>
            <NavLink to={`/app/servers/${serverId}/settings/ownership`} className={navItemClass}>
              <CrownIcon />
              {t('serverSettings.ownership')}
            </NavLink>
          </>
        )
      }
    >
      <Outlet />
    </SettingsFrame>
  );
}

// Empty text fields mean "none" for the nullable settings.
const formValues = (server: ServerDetail) => ({
  name: server.name,
  description: server.description ?? '',
  rulesText: server.rulesText ?? '',
  systemChannelId: server.systemChannelId ?? '',
  joinMessages: server.joinMessages,
  defaultNotificationLevel: server.defaultNotificationLevel,
  tag: server.tag ?? '',
});
type FormValues = ReturnType<typeof formValues>;
const toBody = (values: FormValues, keys: (keyof FormValues)[]) =>
  Object.fromEntries(keys.map((key) => [key, (key === 'systemChannelId' || key === 'tag') && values[key] === '' ? null : values[key]]));

function DetailsForm({ server, children }: { server: ServerDetail; children: ReactNode }) {
  const { t } = useTranslation();
  const { t: tAdmin } = useTranslation('serverAdmin');
  const initial = formValues(server);
  const [values, setValues] = useState(initial);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [saved, setSaved] = useState(false);
  const changed = (Object.keys(values) as (keyof typeof values)[]).filter((key) => values[key] !== initial[key]);
  const textChannels = server.channels.filter((c) => isTextChannelType(c.type));
  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) => api<ServerResponse>(`/api/servers/${server.id}`, { method: 'PATCH', body }),
    onSuccess: ({ server: updated }) => {
      upsertServer(updated);
      setSaved(true);
      return queryClient.invalidateQueries({ queryKey: serverKeys.detail(server.id) });
    },
    onError: (err) => setErrors(err instanceof ApiError ? (err.fields ?? {}) : {}),
  });

  function edit<K extends keyof FormValues>(key: K, value: FormValues[K]) {
    setSaved(false);
    setValues((current) => ({ ...current, [key]: value }));
  }

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    save.reset();
    setSaved(false);
    const parsed = updateServerSchema.safeParse(toBody(values, changed));
    setErrors(parsed.success ? {} : issuesToFields(parsed.error.issues));
    if (!parsed.success) return;
    save.mutate(parsed.data, {
      onSuccess: () =>
        setValues((current) => ({
          ...current,
          name: parsed.data.name ?? current.name,
          description: parsed.data.description === undefined ? current.description : (parsed.data.description ?? ''),
          rulesText: parsed.data.rulesText === undefined ? current.rulesText : (parsed.data.rulesText ?? ''),
        })),
    });
  }

  return (
    <form noValidate onSubmit={submit} className="flex flex-col gap-8">
      <Section title={t('serverSettings.general')}>
        {children}
        <div className="flex max-w-md flex-col gap-3">
          <Field
            label={t('dialogs.serverName')}
            autoComplete="off"
            maxLength={100}
            value={values.name}
            onChange={(e) => edit('name', e.target.value)}
            error={errors.name}
          />
          <TextareaField
            label={t('serverSettings.description')}
            hint={t('serverSettings.descriptionHint', { max: SERVER_DESCRIPTION_MAX })}
            rows={3}
            maxLength={SERVER_DESCRIPTION_MAX}
            value={values.description}
            onChange={(e) => edit('description', e.target.value)}
            error={errors.description}
          />
        </div>
      </Section>
      <Section title={t('serverSettings.welcome')}>
        <TextareaField
          label={t('serverSettings.rules')}
          hint={t('serverSettings.rulesHint')}
          rows={8}
          maxLength={4000}
          value={values.rulesText}
          onChange={(e) => edit('rulesText', e.target.value)}
          error={errors.rulesText}
        />
      </Section>
      <Section title={tAdmin('system.title')} description={tAdmin('system.intro')}>
        <div className="flex max-w-md flex-col gap-4">
          <SelectField
            label={tAdmin('system.channel')}
            value={values.systemChannelId}
            onChange={(e) => edit('systemChannelId', e.target.value)}
          >
            <option value="">{tAdmin('system.noChannel')}</option>
            {textChannels.map((c) => (
              <option key={c.id} value={c.id}>
                #{c.name}
              </option>
            ))}
          </SelectField>
          <div className={groupCard}>
            <div className={switchRow}>
              <Switch
                label={tAdmin('system.joinMessages')}
                description={tAdmin('system.joinMessagesHint')}
                checked={values.joinMessages}
                disabled={!values.systemChannelId}
                onChange={(e) => edit('joinMessages', e.target.checked)}
              />
            </div>
          </div>
          <FormError message={errors.systemChannelId} />
        </div>
      </Section>
      <Section title={tAdmin('defaultNotifications.title')} description={tAdmin('defaultNotifications.intro')}>
        <fieldset className="flex max-w-md flex-col gap-2">
          <legend className="sr-only">{tAdmin('defaultNotifications.title')}</legend>
          {(['ALL', 'MENTIONS'] as const).map((level) => (
            <label key={level} className={optionCard}>
              <input
                type="radio"
                name="default-notifications"
                className="accent-accent"
                checked={values.defaultNotificationLevel === level}
                onChange={() => edit('defaultNotificationLevel', level)}
              />
              {tAdmin(`defaultNotifications.levels.${level}`)}
            </label>
          ))}
        </fieldset>
      </Section>
      <Section title={tAdmin('tag.title')} description={tAdmin('tag.intro')}>
        <div className="flex max-w-md items-end gap-3">
          <div className="w-32">
            <Field
              label={tAdmin('tag.label')}
              autoComplete="off"
              maxLength={4}
              value={values.tag}
              onChange={(e) => edit('tag', e.target.value)}
              error={errors.tag}
            />
          </div>
          {values.tag && (
            <span className="mb-2.5 inline-flex h-4 items-center rounded-sm bg-raised px-1 font-mono text-[10px] font-semibold tracking-wide text-muted">
              {values.tag}
            </span>
          )}
        </div>
        <p className="text-xs text-faint">{tAdmin('tag.hint')}</p>
      </Section>
      <SaveBar
        dirty={changed.length > 0}
        saved={saved}
        pending={save.isPending}
        error={save.error && Object.keys(errors).length === 0 ? save.error.message : null}
        onReset={() => {
          setErrors({});
          setValues(initial);
        }}
      />
    </form>
  );
}

function IconForm({ server }: { server: ServerDetail }) {
  const { t } = useTranslation();
  const [fileError, setFileError] = useState<string | null>(null);
  const [crop, cropDialog] = useImageCrop('square');
  const upload = useMutation({
    mutationFn: ({ file, area }: { file: File; area: Crop }) => {
      const body = new FormData();
      body.append('crop', cropField(area));
      body.append('icon', file);
      return api<ServerResponse>(`/api/servers/${server.id}/icon`, { method: 'PUT', body });
    },
    onSuccess: ({ server: updated }) => upsertServer(updated),
  });
  const remove = useMutation({
    mutationFn: () => api<ServerResponse>(`/api/servers/${server.id}/icon`, { method: 'DELETE' }),
    onSuccess: ({ server: updated }) => upsertServer(updated),
  });

  async function pick(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    upload.reset();
    remove.reset();
    if (!(SERVER_ICON_TYPES as readonly string[]).includes(file.type)) return setFileError(t('serverSettings.iconType'));
    if (file.size > SERVER_ICON_MAX_BYTES) return setFileError(t('serverSettings.iconSize', { mb: SERVER_ICON_MAX_BYTES / 1024 / 1024 }));
    setFileError(null);
    const area = await crop(file);
    if (area) upload.mutate({ file, area });
  }

  const busy = upload.isPending || remove.isPending;

  return (
    <div className="flex flex-col gap-2">
      {cropDialog}
      <p className="text-sm font-medium text-muted">{t('serverSettings.icon')}</p>
      <div className="flex items-center gap-4">
        <span className="text-muted">
          <ServerIcon server={server} large />
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <label
            className={`${secondaryButton} cursor-pointer has-focus-visible:outline-2 has-focus-visible:outline-focus ${
              busy ? 'pointer-events-none opacity-60' : ''
            }`}
          >
            {upload.isPending ? t('common.loading') : t('serverSettings.uploadIcon')}
            <input
              type="file"
              accept={SERVER_ICON_TYPES.join(',')}
              className="sr-only"
              disabled={busy}
              onChange={(e) => void pick(e)}
              aria-label={t('serverSettings.uploadIcon')}
            />
          </label>
          {server.iconUrl && (
            <button type="button" className={ghostButton} disabled={busy} onClick={() => remove.mutate()}>
              {t('serverSettings.removeIcon')}
            </button>
          )}
        </div>
      </div>
      <p className="text-xs text-faint">{t('serverSettings.iconHint')}</p>
      <FormError message={fileError ?? upload.error?.message ?? remove.error?.message} />
    </div>
  );
}

function DeleteServerDialog({ server, onClose }: { server: ServerDetail; onClose: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [typed, setTyped] = useState('');
  const remove = useMutation({
    mutationFn: () => api<void>(`/api/servers/${server.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      navigate('/app', { replace: true, state: { notice: t('notices.serverDeletedNamed', { name: server.name }) } });
      forgetServer(server.id);
    },
  });

  return (
    <Dialog onClose={onClose} title={t('serverSettings.deleteServer')}>
      <form
        noValidate
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (typed.trim() === server.name) remove.mutate();
        }}
      >
        <p className="text-muted">
          {t('serverSettings.deleteServerConfirm')}{' '}
          <span className="font-semibold text-text">{server.name}</span>
        </p>
        <Field
          label={t('dialogs.serverName')}
          autoComplete="off"
          autoFocus
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
        />
        <FormError message={remove.error?.message} />
        <DialogActions>
          <button type="button" className={secondaryButton} onClick={onClose}>
            {t('actions.cancel')}
          </button>
          <button
            type="submit"
            className={dangerButton}
            disabled={typed.trim() !== server.name || remove.isPending}
          >
            {t('serverSettings.deleteServer')}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

export function ServerGeneralSettings() {
  return <Gate path="">{(server) => <GeneralSettings server={server} />}</Gate>;
}

function GeneralSettings({ server: data }: { server: ServerDetail }) {
  const { t } = useTranslation();
  const { t: tp } = useTranslation('profiles');
  const me = useCurrentUser();
  const [deleting, setDeleting] = useState(false);

  return (
    <div className="flex flex-col gap-8">
      <DetailsForm server={data}>
        <IconForm server={data} />
        <BannerForm<ServerResponse>
          label={tp('serverBanner')}
          hint={tp('serverBannerHint')}
          path={`/api/servers/${data.id}/banner`}
          bannerUrl={data.bannerUrl}
          color={null}
          onSaved={({ server }) => upsertServer(server)}
        />
      </DetailsForm>
      {data.ownerId === me.id && (
        <section className={`rounded-lg bg-raised ${settingRow}`}>
          <div className="min-w-0 flex-1">
            <h2 className="font-medium text-danger">{t('serverSettings.deleteServer')}</h2>
            <p className="text-xs text-faint">{t('serverSettings.deleteServerHint')}</p>
          </div>
          <button type="button" className={`${dangerOutlineButton} self-start sm:self-center`} onClick={() => setDeleting(true)}>
            {t('serverSettings.deleteServer')}
          </button>
        </section>
      )}
      {deleting && <DeleteServerDialog server={data} onClose={() => setDeleting(false)} />}
    </div>
  );
}

function inviteStatus(invite: Invite, now: number) {
  if (invite.expiresAt && Date.parse(invite.expiresAt) <= now) return 'expired';
  if (invite.maxUses !== null && invite.uses >= invite.maxUses) return 'usedUp';
  return 'active';
}

export function ServerInviteSettings() {
  return <Gate path="invites">{(server) => <InviteSettings serverId={server.id} />}</Gate>;
}

function InviteSettings({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<Invite | null>(null);
  const clipboard = useCopy();
  const hideCodes = hidesInvites(useStreamerMode());
  const invites = useQuery({
    queryKey: serverKeys.invites(serverId),
    queryFn: async () => (await api<InvitesResponse>(`/api/servers/${serverId}/invites`)).invites,
  });
  const remove = useMutation({
    mutationFn: (inviteId: string) => api<void>(`/api/servers/${serverId}/invites/${inviteId}`, { method: 'DELETE' }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: serverKeys.invites(serverId) });
      setDeleting(null);
    },
  });
  const now = Date.now();

  return (
    <Section title={t('serverSettings.invites')} description={t('serverSettings.invitesHint')}>
      <div>
        <button type="button" className={primaryButton} onClick={() => setCreating(true)}>
          {t('serverSettings.createInvite')}
        </button>
      </div>
      <FormError message={clipboard.error} />
      {invites.isPending && <p className="text-sm text-muted">{t('common.loading')}</p>}
      {invites.isError && (
        <div className="flex items-center gap-3">
          <FormError message={invites.error.message} />
          <button type="button" className={secondaryButton} onClick={() => invites.refetch()}>
            {t('actions.retry')}
          </button>
        </div>
      )}
      {invites.data?.length === 0 && <p className="text-sm text-muted">{t('serverSettings.noInvites')}</p>}
      {invites.data && invites.data.length > 0 && (
        <div className="overflow-x-auto rounded-md border border-border">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-xs text-faint">
              <tr>
                <th className="h-8 px-3 font-medium">{t('invites.code')}</th>
                <th className="hidden px-3 font-medium sm:table-cell">{t('invites.createdBy')}</th>
                <th className="hidden px-3 font-medium sm:table-cell">{t('invites.uses')}</th>
                <th className="hidden px-3 font-medium sm:table-cell">{t('invites.expires')}</th>
                <th className="hidden px-3 font-medium sm:table-cell">{t('invites.status')}</th>
                <th className="px-3">
                  <span className="sr-only">{t('invites.actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {invites.data.map((invite) => {
                const status = inviteStatus(invite, now);
                const active = status === 'active';
                const uses = `${invite.uses} / ${invite.maxUses ?? t('invites.unlimitedLower')}`;
                const expires = invite.expiresAt ? formatDateTime(invite.expiresAt) : t('durations.forever');
                const statusCell = `whitespace-nowrap ${active ? 'text-success' : 'text-faint'}`;
                const copy = () => clipboard.copy(invite.id, inviteLink(invite.code));
                const startDelete = () => {
                  remove.reset();
                  setDeleting(invite);
                };
                return (
                  <tr key={invite.id} className="border-t border-border">
                    <td className="h-10 px-3 py-2 sm:py-0">
                      <span className={`font-mono ${active ? '' : 'text-faint line-through'}`}>{hideCodes ? '••••••' : invite.code}</span>
                      {invite.channel && (
                        <span className="ml-2 text-xs text-muted">
                          {isTextChannelType(invite.channel.type) ? `#${invite.channel.name}` : invite.channel.name}
                        </span>
                      )}
                      <span className={`ml-2 text-xs sm:hidden ${statusCell}`}>{t(`invites.statuses.${status}`)}</span>
                      <span className="block text-xs text-faint sm:hidden">
                        {uses} · {expires} · {displayNameOf(invite.createdBy)}
                      </span>
                    </td>
                    <td className="hidden px-3 whitespace-nowrap text-muted sm:table-cell">{displayNameOf(invite.createdBy)}</td>
                    <td className="hidden px-3 whitespace-nowrap text-muted sm:table-cell">{uses}</td>
                    <td className="hidden px-3 whitespace-nowrap text-muted sm:table-cell">{expires}</td>
                    <td className={`hidden px-3 sm:table-cell ${statusCell}`}>{t(`invites.statuses.${status}`)}</td>
                    <td className="px-2 text-right whitespace-nowrap">
                      <span className="hidden sm:inline">
                        {active && (
                          <button type="button" className={ghostButton} onClick={copy}>
                            {clipboard.copied === invite.id ? t('actions.copied') : t('invites.copyLink')}
                          </button>
                        )}
                        <button type="button" className={dangerGhostButton} onClick={startDelete}>
                          {t('actions.delete')}
                        </button>
                      </span>
                      <Menu
                        label={t('invites.actions')}
                        className="sm:hidden"
                        buttonClassName={`${ghostButton} pointer-coarse:size-9`}
                        items={[
                          ...(active ? [{ label: t('invites.copyLink'), icon: <LinkIcon />, onSelect: copy }] : []),
                          { label: t('actions.delete'), icon: <TrashIcon />, danger: true, separatorBefore: true, onSelect: startDelete },
                        ]}
                      >
                        <MoreIcon />
                      </Menu>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <VanitySettings serverId={serverId} />
      {creating && <InviteDialog serverId={serverId} onClose={() => setCreating(false)} />}
      {deleting && (
        <ConfirmDialog
          title={t('serverSettings.deleteInvite')}
          message={t('serverSettings.deleteInviteMessage', { code: deleting.code })}
          confirmLabel={t('actions.delete')}
          pending={remove.isPending}
          error={remove.error?.message}
          onConfirm={() => remove.mutate(deleting.id)}
          onClose={() => setDeleting(null)}
        />
      )}
    </Section>
  );
}

export function ServerRoleSettings() {
  return <Gate path="roles">{(server) => <RoleSettings server={server} />}</Gate>;
}

const chipRemove =
  'flex size-4 items-center justify-center rounded-sm text-faint hover:text-text pointer-coarse:size-6 [&_svg]:size-3';

function MemberRoles({ server, member, editable }: { server: ServerDetail; member: Member; editable: (roleId: string) => boolean }) {
  const { t } = useTranslation();
  const toggle = useMemberRoleToggle(server.id, member);
  const roles = server.roles.filter((r) => !r.isDefault).sort(byRoleRank);
  const held = roles.filter((r) => member.roleIds.includes(r.id));
  const addable = roles.filter((r) => !member.roleIds.includes(r.id) && editable(r.id) && !r.botId);
  return (
    <div className="flex flex-wrap items-center gap-1">
      {held.map((role) => (
        <span key={role.id} className="flex h-6 items-center gap-1.5 rounded-md border border-border bg-surface px-1.5 text-xs pointer-coarse:h-8">
          <RoleDot color={role.color} />
          {role.name}
          {editable(role.id) && !role.botId && (
            <button
              type="button"
              aria-label={t('memberSettings.removeRole', { role: role.name })}
              title={t('memberSettings.removeRole', { role: role.name })}
              disabled={toggle.isPending}
              onClick={() => toggle.mutate({ roleId: role.id, add: false })}
              className={chipRemove}
            >
              <CloseIcon />
            </button>
          )}
        </span>
      ))}
      {addable.length > 0 && (
        <Menu
          label={t('memberSettings.addRoleTo', { name: displayName(member) })}
          items={addable.map((role) => ({
            label: role.name,
            icon: <RoleDot color={role.color} />,
            onSelect: () => toggle.mutate({ roleId: role.id, add: true }),
          }))}
          buttonClassName="flex h-6 items-center gap-1 rounded-md border border-dashed border-border px-1.5 text-xs text-muted hover:text-text pointer-coarse:h-8 [&_svg]:size-3"
        >
          <PlusIcon />
          {t('memberSettings.addRole')}
        </Menu>
      )}
      <FormError message={toggle.error?.message} />
    </div>
  );
}

function MemberSettings({ server }: { server: ServerDetail }) {
  const { t, i18n } = useTranslation();
  const me = useCurrentUser();
  const members = useMembers(server.id);
  const hierarchy = useHierarchy(server, me.id);
  const [query, setQuery] = useState('');
  const colors = memberColors(members.data, server.roles);
  const canManageRoles = hasPermission(server.permissions, Permission.MANAGE_ROLES);
  const needle = query.trim().toLocaleLowerCase('tr-TR');
  const list = [...(members.data ?? [])]
    .filter((m) => m.user.username.includes(needle) || displayName(m).toLocaleLowerCase('tr-TR').includes(needle))
    .sort((a, b) => displayName(a).localeCompare(displayName(b), i18n.language));
  const now = Date.now();

  return (
    <Section title={t('serverSettings.members')}>
      <div className="flex flex-wrap items-end gap-3">
        <div className="max-w-sm flex-1">
          <Field label={t('memberSettings.search')} type="search" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <PruneButton server={server} />
      </div>
      {members.isPending && <p className="text-sm text-muted">{t('common.loading')}</p>}
      <FormError message={members.error?.message} />
      {members.data && list.length === 0 && <p className="text-sm text-muted">{t('memberSettings.empty')}</p>}
      <ul className="flex flex-col">
        {list.map((member) => {
          const self = member.user.id === me.id;
          const roleEditable = (roleId: string) => {
            const role = server.roles.find((r) => r.id === roleId);
            return canManageRoles && !!role && hierarchy.outranksRole(role) && (self || hierarchy.outranksMember(member));
          };
          const timedOut = member.timeoutUntil && Date.parse(member.timeoutUntil) > now ? member.timeoutUntil : null;
          return (
            <li key={member.user.id} className="flex items-start gap-3 border-b border-border py-2.5 last:border-b-0">
              <Avatar user={member.user} />
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="truncate font-medium" style={{ color: colors.get(member.user.id) }}>
                    {displayName(member)}
                  </span>
                  {displayName(member) !== member.user.username && <span className="truncate text-xs text-muted">{member.user.username}</span>}
                  {member.user.id === server.ownerId && <span className="text-xs text-muted">{t('roles.owner')}</span>}
                </div>
                <MemberRoles server={server} member={member} editable={roleEditable} />
                <p className="flex flex-wrap gap-x-3 text-xs text-faint">
                  <span>{t('memberSettings.joined', { date: formatDateTime(member.joinedAt) })}</span>
                  {member.joinedVia && (
                    <span>
                      {member.joinedVia.code === null
                        ? t('memberJoinedViaDiscovery', { ns: 'discovery' })
                        : member.joinedVia.inviter
                          ? t('memberSettings.joinedVia', { code: member.joinedVia.code, inviter: displayNameOf(member.joinedVia.inviter) })
                          : t('memberSettings.joinedViaCode', { code: member.joinedVia.code })}
                    </span>
                  )}
                  {timedOut && <span className="text-warning">{t('memberSettings.timedOut', { date: formatDateTime(timedOut) })}</span>}
                </p>
              </div>
              <MemberActions serverId={server.id} member={member} />
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

export function ServerMemberSettings() {
  return <Gate path="members">{(server) => <MemberSettings server={server} />}</Gate>;
}

function BanSettings({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const bans = useQuery({
    queryKey: serverKeys.bans(serverId),
    queryFn: async () => (await api<BansResponse>(`/api/servers/${serverId}/bans`)).bans,
  });
  const unban = useMutation({
    mutationFn: (userId: string) => api<void>(`/api/servers/${serverId}/bans/${userId}`, { method: 'DELETE' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: serverKeys.bans(serverId) }),
  });

  return (
    <Section title={t('serverSettings.bans')} description={t('bans.description')}>
      {bans.isPending && <p className="text-sm text-muted">{t('common.loading')}</p>}
      {bans.isError && (
        <div className="flex items-center gap-3">
          <FormError message={bans.error.message} />
          <button type="button" className={secondaryButton} onClick={() => bans.refetch()}>
            {t('actions.retry')}
          </button>
        </div>
      )}
      {bans.data?.length === 0 && <EmptyState icon={<BanIcon />} title={t('bans.empty')} description={t('bans.emptyHint')} />}
      <FormError message={unban.error?.message} />
      <ul className="flex flex-col">
        {bans.data?.map((ban) => (
          <li key={ban.user.id} className="flex items-start gap-3 border-b border-border py-2.5 last:border-b-0">
            <Avatar user={ban.user} />
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{displayNameOf(ban.user)}</p>
              <p className="text-sm break-words text-muted">{ban.reason ?? t('bans.noReason')}</p>
              <p className="text-xs text-faint">
                {ban.bannedBy
                  ? t('bans.bannedBy', { name: displayNameOf(ban.bannedBy), date: formatDateTime(ban.createdAt) })
                  : formatDateTime(ban.createdAt)}
              </p>
            </div>
            <button
              type="button"
              className={secondaryButton}
              disabled={unban.isPending && unban.variables === ban.user.id}
              onClick={() => unban.mutate(ban.user.id)}
            >
              {t('bans.unban')}
            </button>
          </li>
        ))}
      </ul>
    </Section>
  );
}

export function ServerBanSettings() {
  return <Gate path="bans">{(server) => <BanSettings serverId={server.id} />}</Gate>;
}

type AuditKey = `audit.actions.${
  | AuditLogEntry['action']
  | 'ROLE_REORDER'
  | 'MEMBER_TIMEOUT_LIFT'
  | 'MEMBER_VOICE_UNMUTE'
  | 'MEMBER_VOICE_UNDEAFEN'
  | 'AUTOMOD_FLAG'
  | 'DISCOVERY_RELIST'
  | 'VANITY_REMOVE'}`;

// Details are free-form per action; these are the keys the API writes that are worth showing.
function useAuditText(server: ServerDetail, members: Member[] | undefined) {
  const { t } = useTranslation();
  const names = new Map<string, string>([
    ...(members ?? []).map((m) => [m.user.id, m.user.username] as const),
    ...server.roles.map((r) => [r.id, r.name] as const),
    ...server.channels.map((c) => [c.id, c.name] as const),
    ...server.categories.map((c) => [c.id, c.name] as const),
  ]);
  const someone = t('audit.someone');
  return (entry: AuditLogEntry) => {
    const details = entry.details ?? {};
    const text = (value: unknown) => (typeof value === 'string' ? value : undefined);
    const nameOf = (id: unknown) => (typeof id === 'string' ? names.get(id) : undefined);
    const before = (details.before ?? {}) as Record<string, unknown>;
    const after = (details.after ?? {}) as Record<string, unknown>;
    let action: string = entry.action;
    if (action === 'ROLE_UPDATE' && details.order) action = 'ROLE_REORDER';
    if (action === 'MEMBER_TIMEOUT' && details.minutes == null) action = 'MEMBER_TIMEOUT_LIFT';
    if (action === 'MEMBER_VOICE_MUTE' && details.muted === false) action = 'MEMBER_VOICE_UNMUTE';
    if (action === 'MEMBER_VOICE_DEAFEN' && details.deafened === false) action = 'MEMBER_VOICE_UNDEAFEN';
    if (action === 'AUTOMOD_BLOCK' && details.blocked === false) action = 'AUTOMOD_FLAG';
    if (action === 'DISCOVERY_DELIST' && details.delisted === false) action = 'DISCOVERY_RELIST';
    if (action === 'VANITY_UPDATE' && details.code === null) action = 'VANITY_REMOVE';
    if (action === 'CHANNEL_UPDATE' && typeof after.archived === 'boolean') action = after.archived ? 'CHANNEL_ARCHIVE' : 'CHANNEL_UNARCHIVE';
    const target =
      (action === 'MESSAGE_DELETE' ? nameOf(details.authorId) : undefined) ??
      text(after.name) ??
      text(details.name) ??
      text(details.username) ??
      text(details.code) ??
      nameOf(entry.targetId);
    const line = t(`audit.actions.${action}` as AuditKey, {
      actor: entry.actor ? displayNameOf(entry.actor) : (text(details.webhookName) ?? t('dm.deletedUser')),
      target: target ?? someone,
      role: text(details.roleName) ?? nameOf(details.roleId) ?? someone,
      channel: nameOf(details.to) ?? text(details.channelName) ?? someone,
      count: typeof details.count === 'number' ? details.count : 0,
    });
    const oldName = text(before.name);
    const content = text(details.content);
    const extras = [
      oldName && oldName !== text(after.name) && t('audit.renamed', { name: oldName }),
      typeof details.minutes === 'number' && t('audit.duration', { duration: formatRemaining(details.minutes * 60_000) }),
      text(details.reason) && t('audit.reason', { reason: text(details.reason) }),
      content && t('audit.message', { content: content.length > 120 ? `${content.slice(0, 120)}…` : content }),
      entry.action === 'AUTOMOD_BLOCK' && ['KEYWORD', 'LINK'].includes(text(details.ruleType) ?? '') && text(details.match) && t('audit.match', { match: text(details.match) }),
    ].filter((extra): extra is string => !!extra);
    return { line, extras };
  };
}

// One icon per kind of change, matched on the action's prefix.
const auditIcons: [RegExp, () => ReactNode][] = [
  [/^(MEMBER_BAN|MEMBER_UNBAN|BAN_APPEAL|MEMBER_KICK|MEMBER_PRUNE|MEMBER_TIMEOUT)/, () => <BanIcon />],
  [/^(MEMBER_VOICE|VOICE_|STAGE_)/, () => <SpeakerIcon />],
  [/^MEMBER_/, () => <UsersIcon />],
  [/^(ROLE_|AUTOMOD|SAFETY|.*OVERWRITE)/, () => <ShieldIcon />],
  [/^(CHANNEL_|CATEGORY_)/, () => <HashIcon />],
  [/^MESSAGE_/, () => <ChatIcon />],
  [/^(INVITE_|VANITY_)/, () => <LinkIcon />],
  [/^(EMOJI_|STICKER_|SOUND_)/, () => <SmileIcon />],
  [/^(WEBHOOK_|BOT_|DISCORD_)/, () => <PlugIcon />],
  [/^REPORT_/, () => <FlagIcon />],
];
const auditIcon = (action: string) => (auditIcons.find(([pattern]) => pattern.test(action))?.[1] ?? (() => <GearIcon />))();

const auditValue = (value: unknown) => {
  if (value === null || value === undefined || value === '') return '—';
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > 80 ? `${text.slice(0, 80)}…` : text;
};

// Fields an entry's details record as before and after, for the row's expandable diff.
function auditChanges(entry: AuditLogEntry) {
  const before = (entry.details?.before ?? null) as Record<string, unknown> | null;
  const after = (entry.details?.after ?? null) as Record<string, unknown> | null;
  if (!before || !after) return [];
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]))
    .map((key) => ({ key, before: auditValue(before[key]), after: auditValue(after[key]) }));
}

function AuditLog({ server }: { server: ServerDetail }) {
  const { t, i18n } = useTranslation();
  const members = useMembers(server.id).data;
  const describe = useAuditText(server, members);
  const [actorId, setActorId] = useState('');
  const [searchParams] = useSearchParams();
  const [action, setAction] = useState(() => {
    const linked = searchParams.get('action');
    return auditActions.find((a) => a === linked) ?? '';
  });
  const audit = useInfiniteQuery({
    queryKey: [...serverKeys.audit(server.id), actorId, action],
    queryFn: ({ pageParam }) => {
      const query = new URLSearchParams({ ...(pageParam && { before: pageParam }), ...(actorId && { actorId }), ...(action && { action }) });
      return api<AuditLogResponse>(`/api/servers/${server.id}/audit-log?${query}`);
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => (page.hasMore ? page.entries.at(-1)?.id : undefined),
  });
  const entries = audit.data?.pages.flatMap((page) => page.entries) ?? [];

  return (
    <Section title={t('serverSettings.audit')} description={t('audit.description')}>
      <div className="grid gap-3 sm:grid-cols-2">
        <SelectField label={t('audit.filterActor')} value={actorId} onChange={(e) => setActorId(e.target.value)}>
          <option value="">{t('audit.anyone')}</option>
          {[...(members ?? [])]
            .sort((x, y) => x.user.username.localeCompare(y.user.username, i18n.language))
            .map((m) => (
              <option key={m.user.id} value={m.user.id}>
                {m.user.username}
              </option>
            ))}
        </SelectField>
        <SelectField label={t('audit.filterAction')} value={action} onChange={(e) => setAction(e.target.value)}>
          <option value="">{t('audit.anyAction')}</option>
          {auditActions.map((a) => (
            <option key={a} value={a}>
              {t(`audit.actionNames.${a}`)}
            </option>
          ))}
        </SelectField>
      </div>
      {audit.isPending && <p className="text-sm text-muted">{t('common.loading')}</p>}
      {audit.isError && (
        <div className="flex items-center gap-3">
          <FormError message={audit.error.message} />
          <button type="button" className={secondaryButton} onClick={() => audit.refetch()}>
            {t('actions.retry')}
          </button>
        </div>
      )}
      {audit.data && entries.length === 0 && <p className="text-sm text-muted">{t(actorId || action ? 'audit.noMatch' : 'audit.empty')}</p>}
      <ol className="flex flex-col">
        {entries.map((entry) => {
          const { line, extras } = describe(entry);
          const changes = auditChanges(entry);
          const row = (
            <>
              <span aria-hidden className="relative flex size-8 shrink-0 items-center justify-center rounded-full bg-hover text-muted">
                {auditIcon(entry.action)}
                {entry.actor && (
                  <span className="absolute -right-1 -bottom-1 rounded-full ring-2 ring-canvas">
                    <Avatar user={entry.actor} size="sm" />
                  </span>
                )}
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm break-words">{line}</p>
                {extras.length > 0 && <p className="text-xs break-words text-muted">{extras.join(' · ')}</p>}
              </div>
              <time dateTime={entry.createdAt} className="shrink-0 text-xs text-faint">
                {formatDateTime(entry.createdAt)}
              </time>
            </>
          );
          return (
            <li key={entry.id} className="border-b border-border last:border-b-0">
              {changes.length > 0 ? (
                <details className="group">
                  <summary className="flex cursor-pointer list-none items-start gap-3 rounded-md py-2 hover:bg-hover [&::-webkit-details-marker]:hidden">
                    {row}
                    <span aria-hidden className="mt-1 shrink-0 text-faint transition-transform group-open:rotate-180">
                      <ChevronIcon open />
                    </span>
                  </summary>
                  <dl className="mb-2 ml-11 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-md bg-surface px-3 py-2 text-xs">
                    {changes.map((change) => (
                      <Fragment key={change.key}>
                        <dt className="font-mono text-faint">{change.key}</dt>
                        <dd className="min-w-0 break-words">
                          <span className="text-danger line-through decoration-danger/60">{change.before}</span>
                          <span className="px-1.5 text-faint">→</span>
                          <span className="text-success">{change.after}</span>
                        </dd>
                      </Fragment>
                    ))}
                  </dl>
                </details>
              ) : (
                <div className="flex items-start gap-3 py-2">{row}</div>
              )}
            </li>
          );
        })}
      </ol>
      {audit.hasNextPage && (
        <div>
          <button type="button" className={secondaryButton} disabled={audit.isFetchingNextPage} onClick={() => audit.fetchNextPage()}>
            {audit.isFetchingNextPage ? t('common.loading') : t('audit.loadMore')}
          </button>
        </div>
      )}
    </Section>
  );
}

export function ServerAuditLog() {
  return <Gate path="audit-log">{(server) => <AuditLog server={server} />}</Gate>;
}

export function ServerReportSettings() {
  const { t } = useTranslation();
  return (
    <Gate path="reports">
      {(server) => (
        <Section title={t('serverSettings.reports')} description={t('reports.description')}>
          <ReportsList serverId={server.id} />
        </Section>
      )}
    </Gate>
  );
}

function OwnershipSettings({ server }: { server: ServerDetail }) {
  const { t, i18n } = useTranslation();
  const me = useCurrentUser();
  const navigate = useNavigate();
  const members = useMembers(server.id).data;
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, setPending] = useState<{ userId: string; password: string } | null>(null);
  const candidates = (members ?? [])
    .filter((m) => m.user.id !== me.id)
    .sort((a, b) => a.user.username.localeCompare(b.user.username, i18n.language));
  const transfer = useMutation({
    mutationFn: (body: { userId: string; password: string }) =>
      api<void>(`/api/servers/${server.id}/owner`, { method: 'PUT', body }),
    onSuccess: async (_data, { userId }) => {
      await queryClient.invalidateQueries({ queryKey: serverKeys.detail(server.id) });
      const name = candidates.find((m) => m.user.id === userId)?.user.username ?? '';
      navigate(`/app/servers/${server.id}`, { replace: true, state: { notice: t('notices.ownershipTransferred', { name }) } });
    },
  });

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    transfer.reset();
    const parsed = transferOwnershipSchema.safeParse(Object.fromEntries(new FormData(e.currentTarget)));
    setErrors(parsed.success ? {} : issuesToFields(parsed.error.issues));
    if (parsed.success) setPending(parsed.data);
  }

  const target = pending && candidates.find((m) => m.user.id === pending.userId);
  const serverErrors = transfer.error instanceof ApiError ? transfer.error.fields : undefined;

  return (
    <Section title={t('serverSettings.ownership')} description={t('ownership.description')}>
      {members && candidates.length === 0 ? (
        <p className="text-sm text-muted">{t('ownership.noMembers')}</p>
      ) : (
        <form noValidate onSubmit={submit} className="flex max-w-md flex-col gap-3">
          <SelectField label={t('ownership.newOwner')} name="userId" defaultValue="">
            <option value="" disabled>
              {t('ownership.choose')}
            </option>
            {candidates.map((m) => (
              <option key={m.user.id} value={m.user.id}>
                {m.user.username}
              </option>
            ))}
          </SelectField>
          <FormError message={errors.userId ? t('ownership.choose') : null} />
          <Field
            label={t('ownership.password')}
            name="password"
            type="password"
            autoComplete="current-password"
            error={errors.password ?? serverErrors?.password}
          />
          <FormError message={transfer.error && !serverErrors?.password ? transfer.error.message : null} />
          <div>
            <button type="submit" className={dangerOutlineButton}>
              {t('ownership.submit')}
            </button>
          </div>
        </form>
      )}
      {pending && target && (
        <ConfirmDialog
          title={t('ownership.submit')}
          message={t('ownership.confirm', { name: target.user.username })}
          confirmLabel={t('ownership.submit')}
          pending={transfer.isPending}
          error={null}
          onConfirm={() => {
            transfer.mutate(pending);
            setPending(null);
          }}
          onClose={() => setPending(null)}
        />
      )}
    </Section>
  );
}

export function ServerOwnershipSettings() {
  const { serverId, server } = useSettingsServer();
  const me = useCurrentUser();
  if (!server.data) return null;
  if (server.data.ownerId !== me.id) return <Navigate to={`/app/servers/${serverId}/settings`} replace />;
  return <OwnershipSettings server={server.data} />;
}

const emojiTypes = ['image/png', 'image/gif', 'image/webp', 'image/jpeg'];
const emojiNameFrom = (filename: string) =>
  filename
    .replace(/\.[^.]+$/, '')
    .replace(/[^a-zA-Z0-9_]+/g, '_')
    .slice(0, 32);

function setEmojis(serverId: string, update: (emojis: ServerEmoji[]) => ServerEmoji[]) {
  queryClient.setQueryData<ServerEmoji[]>(serverKeys.emojis(serverId), (emojis) => emojis && update(emojis));
}

function RenameEmojiDialog({ serverId, emoji, onClose }: { serverId: string; emoji: ServerEmoji; onClose: () => void }) {
  const { t } = useTranslation();
  const [error, setError] = useState<string | undefined>();
  const rename = useMutation({
    mutationFn: (name: string) =>
      api<{ emoji: ServerEmoji }>(`/api/servers/${serverId}/emojis/${emoji.id}`, { method: 'PATCH', body: { name } }),
    onSuccess: ({ emoji: saved }) => {
      setEmojis(serverId, (emojis) => emojis.map((e) => (e.id === saved.id ? saved : e)));
      onClose();
    },
    onError: (err) => setError(err instanceof ApiError ? err.fields?.name : undefined),
  });
  return (
    <Dialog onClose={onClose} title={t('emojiSettings.renameTitle')}>
      <form
        noValidate
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          rename.reset();
          const parsed = emojiNameSchema.safeParse(String(new FormData(e.currentTarget).get('name') ?? '').trim());
          setError(parsed.success ? undefined : issueMessage(parsed.error.issues[0]?.message));
          if (parsed.success) rename.mutate(parsed.data);
        }}
      >
        <Field label={t('emojiSettings.name')} name="name" autoComplete="off" autoFocus maxLength={32} defaultValue={emoji.name} error={error} />
        <FormError message={rename.error && !error ? rename.error.message : null} />
        <DialogActions>
          <button type="button" className={secondaryButton} onClick={onClose}>
            {t('actions.cancel')}
          </button>
          <button type="submit" className={primaryButton} disabled={rename.isPending}>
            {t('actions.save')}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

function EmojiSettings({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const emojis = useServerEmojis(serverId);
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState('');
  const [errors, setErrors] = useState<{ file?: string; name?: string }>({});
  const [renaming, setRenaming] = useState<ServerEmoji | null>(null);
  const [deleting, setDeleting] = useState<ServerEmoji | null>(null);
  const kb = EMOJI_MAX_BYTES / 1024;
  const preview = useMemo(() => file && URL.createObjectURL(file), [file]);
  useEffect(() => () => {
    if (preview) URL.revokeObjectURL(preview);
  }, [preview]);
  const upload = useMutation({
    mutationFn: ({ image, emojiName }: { image: File; emojiName: string }) => {
      const body = new FormData();
      body.append('name', emojiName);
      body.append('emoji', image);
      return api<{ emoji: ServerEmoji }>(`/api/servers/${serverId}/emojis`, { method: 'POST', body });
    },
    onSuccess: ({ emoji }) => {
      setEmojis(serverId, (list) => (list.some((e) => e.id === emoji.id) ? list : [...list, emoji]));
      setFile(null);
      setName('');
    },
    onError: (err) => setErrors({ name: err instanceof ApiError ? err.fields?.name : undefined }),
  });
  const remove = useMutation({
    mutationFn: (emoji: ServerEmoji) => api<void>(`/api/servers/${serverId}/emojis/${emoji.id}`, { method: 'DELETE' }),
    onSuccess: (_data, emoji) => {
      setEmojis(serverId, (list) => list.filter((e) => e.id !== emoji.id));
      setDeleting(null);
    },
  });

  function pick(e: ChangeEvent<HTMLInputElement>) {
    const picked = e.target.files?.[0];
    e.target.value = '';
    if (!picked) return;
    upload.reset();
    const problem = !emojiTypes.includes(picked.type)
      ? t('emojiSettings.fileType')
      : picked.size > EMOJI_MAX_BYTES
        ? t('emojiSettings.fileTooLarge', { kb })
        : null;
    if (problem) {
      setFile(null);
      setErrors({ file: problem });
      return;
    }
    setErrors({});
    setFile(picked);
    if (!name) setName(emojiNameFrom(picked.name));
  }

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    upload.reset();
    const parsed = emojiNameSchema.safeParse(name.trim());
    const next = {
      file: file ? undefined : t('emojiSettings.fileRequired'),
      name: parsed.success ? undefined : issueMessage(parsed.error.issues[0]?.message),
    };
    setErrors(next);
    if (file && parsed.success) upload.mutate({ image: file, emojiName: parsed.data });
  }

  const count = emojis.data?.length ?? 0;
  return (
    <Section title={t('serverSettings.emojis')} description={t('emojiSettings.description')}>
      <form noValidate onSubmit={submit} className="flex max-w-lg flex-col gap-2">
        <div className="flex items-end gap-2">
          <label
            title={t('emojiSettings.upload')}
            className="flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-md border border-dashed border-field-border bg-field text-faint hover:border-muted hover:text-text has-focus-visible:outline-2 has-focus-visible:outline-focus"
          >
            {preview ? <img src={preview} alt="" className="size-7 object-contain" /> : <UploadIcon />}
            <input type="file" accept={emojiTypes.join(',')} className="sr-only" aria-label={t('emojiSettings.upload')} onChange={pick} />
          </label>
          <div className="min-w-0 flex-1">
            <Field
              label={t('emojiSettings.name')}
              autoComplete="off"
              maxLength={32}
              value={name}
              onChange={(e) => setName(e.target.value)}
              aria-invalid={errors.name ? true : undefined}
            />
          </div>
          <button type="submit" className={primaryButton} disabled={upload.isPending || count >= EMOJIS_PER_SERVER}>
            {t('emojiSettings.add')}
          </button>
        </div>
        <FormError message={errors.file ?? errors.name ?? (upload.error ? upload.error.message : null)} />
        <p className="text-xs text-faint">{t('emojiSettings.fileHint', { kb, max: EMOJIS_PER_SERVER })}</p>
      </form>
      {emojis.isPending && <p className="text-sm text-muted">{t('common.loading')}</p>}
      <FormError message={emojis.error?.message ?? remove.error?.message} />
      {emojis.data?.length === 0 && <EmptyState icon={<SmileIcon />} title={t('emojiSettings.empty')} description={t('emojiSettings.emptyHint')} />}
      {count > 0 && <h3 className="-mb-3 text-xs font-semibold text-faint">{t('emojiSettings.count', { count, max: EMOJIS_PER_SERVER })}</h3>}
      <ul className="flex flex-col">
        {[...(emojis.data ?? [])]
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((emoji) => (
            <li key={emoji.id} className="flex items-center gap-3 border-b border-border py-2 last:border-b-0">
              <img src={emoji.url} alt="" loading="lazy" className="size-8 object-contain" />
              <span className="min-w-0 flex-1 truncate font-mono text-sm">:{emoji.name}:</span>
              <button type="button" className={ghostButton} onClick={() => setRenaming(emoji)}>
                {t('emojiSettings.rename')}
              </button>
              <button
                type="button"
                className={dangerGhostButton}
                onClick={() => {
                  remove.reset();
                  setDeleting(emoji);
                }}
              >
                {t('actions.delete')}
              </button>
            </li>
          ))}
      </ul>
      {renaming && <RenameEmojiDialog serverId={serverId} emoji={renaming} onClose={() => setRenaming(null)} />}
      {deleting && (
        <ConfirmDialog
          title={t('emojiSettings.delete')}
          message={t('emojiSettings.deleteMessage', { name: deleting.name })}
          confirmLabel={t('actions.delete')}
          pending={remove.isPending}
          error={remove.error?.message}
          onConfirm={() => remove.mutate(deleting)}
          onClose={() => setDeleting(null)}
        />
      )}
    </Section>
  );
}

export function ServerEmojiSettings() {
  return <Gate path="emojis">{(server) => <EmojiSettings serverId={server.id} />}</Gate>;
}
