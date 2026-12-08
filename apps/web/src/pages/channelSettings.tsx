import {
  canArchiveChannelType,
  hasVoiceRoom,
  isTextChannelType,
  hasPermission,
  normalizeTextChannelName,
  Permission,
  updateCategorySchema,
  updateChannelSchema,
  type Category,
  type Channel,
  type ChannelResponse,
  type ServerDetail,
  isForumType,
} from '@sisoda/shared';
import { useMutation } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, Outlet, useLocation, useNavigate, useOutletContext, useParams } from 'react-router';
import { api } from '../api';
import { formatRemaining } from '../format';
import { useServer } from '../servers';
import { ConfirmDialog, Field, groupCard, SaveBar, SelectField, Switch, type FieldErrors, issuesToFields, useFormDirty } from '../ui';
import { ChannelTypeIcon, ForumIcon, LinkIcon, MegaphoneIcon, ShieldIcon, SlidersIcon } from '../icons';
import { PermissionSettings } from '../components/channelPermissions';
import { WebhookSettings } from './webhooks';
import { ForumSettingsSection } from '../components/forums';
import { ChannelFollowSettings, FollowerCount } from '../components/announcements';
import { formValues, refreshServer, serverFieldErrors, UserLimitField, userLimitOf } from '../components/dialogs';
import { dangerNavItemClass, Section, SettingsFrame, switchRow, type SettingsNavGroup } from './settings';

type Kind = 'channel' | 'category';

// The layout only renders its outlet once the channel or category exists, so these are never missing.
const useChannelScope = () => useOutletContext<{ server: ServerDetail; channel: Channel; category: Category | null }>();
const useCategoryScope = () => useOutletContext<{ server: ServerDetail; category: Category }>();

// Channel and category settings share one frame; the route's kind decides which ids it reads.
export function ScopeSettingsLayout({ kind }: { kind: Kind }) {
  const { t } = useTranslation();
  const { serverId = '', channelId, categoryId } = useParams();
  const server = useServer(serverId);
  const [deleting, setDeleting] = useState(false);

  const title = t(kind === 'channel' ? 'channelSettings.channelTitle' : 'channelSettings.categoryTitle');
  const serverPath = `/app/servers/${serverId}`;
  if (server.isError) return <Navigate to={serverPath} replace />;
  if (!server.data) {
    return (
      <SettingsFrame title={title} closeTo={serverPath}>
        <div aria-busy="true" />
      </SettingsFrame>
    );
  }

  const data = server.data;
  const channel = kind === 'channel' ? data.channels.find((c) => c.id === channelId) : undefined;
  const category =
    kind === 'channel'
      ? (data.categories.find((c) => c.id === channel?.categoryId) ?? null)
      : (data.categories.find((c) => c.id === categoryId) ?? null);
  const allowed =
    kind === 'channel'
      ? !!channel && hasPermission(channel.permissions, Permission.MANAGE_CHANNELS)
      : !!category && hasPermission(data.permissions, Permission.MANAGE_CHANNELS);
  if (!allowed) return <Navigate to={serverPath} replace />;

  const base = kind === 'channel' ? `${serverPath}/channels/${channelId}/settings` : `${serverPath}/categories/${categoryId}/settings`;
  const closeTo = channel && !hasVoiceRoom(channel.type) ? `${serverPath}/${channel.id}` : serverPath;
  const groups: SettingsNavGroup[] = [
    {
      label: t(kind === 'channel' ? 'channelSettings.channelGroup' : 'channelSettings.categoryGroup'),
      items: [
        { to: base, end: true, label: t('channelSettings.general'), icon: <SlidersIcon /> },
        ...(hasPermission(data.permissions, Permission.MANAGE_ROLES)
          ? [{ to: `${base}/permissions`, label: t('channelSettings.permissions'), icon: <ShieldIcon /> }]
          : []),
        ...(isForumType(channel?.type) ? [{ to: `${base}/forum`, label: t('settings.nav', { ns: 'forums' }), icon: <ForumIcon /> }] : []),
        ...(channel?.type === 'TEXT' && hasPermission(channel.permissions, Permission.MANAGE_WEBHOOKS)
          ? [
              { to: `${base}/webhooks`, label: t('nav.webhooks', { ns: 'integrations' }), icon: <LinkIcon /> },
              { to: `${base}/follows`, label: t('settings.nav', { ns: 'announcements' }), icon: <MegaphoneIcon /> },
            ]
          : []),
      ],
    },
  ];
  const name = channel?.name ?? category?.name ?? '';

  return (
    <SettingsFrame
      title={title}
      closeTo={closeTo}
      header={
        <div className="flex items-center gap-2 px-2.5">
          {channel && (
            <span className="shrink-0 text-faint">
              <ChannelTypeIcon type={channel.type} />
            </span>
          )}
          <div className="min-w-0">
            <p className="truncate font-semibold">{name}</p>
            <p className="truncate text-xs text-muted">{channel ? (category?.name ?? t('channels.uncategorized')) : data.name}</p>
          </div>
        </div>
      }
      groups={groups}
      footer={
        <button
          type="button"
          className={dangerNavItemClass}
          onClick={() => setDeleting(true)}
        >
          {t(channel ? 'channels.deleteChannel' : 'channels.deleteCategory')}
        </button>
      }
    >
      <Outlet context={{ server: data, channel, category }} />
      {deleting && (channel || category) && (
        <DeleteScopeDialog
          serverId={serverId}
          scope={channel ? { channel } : { category: category as Category }}
          onClose={() => setDeleting(false)}
        />
      )}
    </SettingsFrame>
  );
}

// Leaves the deleted channel's or category's pages for the server; elsewhere the list just updates.
export function DeleteScopeDialog({
  serverId,
  scope,
  onClose,
}: {
  serverId: string;
  scope: { channel: Channel } | { category: Category };
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const id = 'channel' in scope ? scope.channel.id : scope.category.id;
  const remove = useMutation({
    mutationFn: () =>
      api<void>(`/api/servers/${serverId}/${'channel' in scope ? 'channels' : 'categories'}/${id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      if (pathname.includes(id)) navigate(`/app/servers/${serverId}`, { replace: true });
      onClose();
      await refreshServer(serverId);
    },
  });
  return (
    <ConfirmDialog
      title={t('channel' in scope ? 'channels.deleteChannel' : 'channels.deleteCategory')}
      message={
        'channel' in scope
          ? t('channels.deleteChannelMessage', { name: `${isTextChannelType(scope.channel.type) ? '#' : ''}${scope.channel.name}` })
          : t('channels.deleteCategoryMessage', { name: scope.category.name })
      }
      confirmLabel={t('actions.delete')}
      pending={remove.isPending}
      error={remove.error?.message}
      onConfirm={() => remove.mutate()}
      onClose={onClose}
    />
  );
}

function PermissionsGate({ server, children }: { server: ServerDetail; children: ReactNode }) {
  if (!hasPermission(server.permissions, Permission.MANAGE_ROLES)) return <Navigate to=".." relative="path" replace />;
  return children;
}

export function ChannelPermissionSettings() {
  const { server, channel, category } = useChannelScope();
  return (
    <PermissionsGate server={server}>
      <PermissionSettings key={channel.id} server={server} scope={{ kind: 'channel', id: channel.id, category }} />
    </PermissionsGate>
  );
}

export function ChannelWebhookSettings() {
  const { server, channel } = useChannelScope();
  if (channel.type !== 'TEXT' || !hasPermission(channel.permissions, Permission.MANAGE_WEBHOOKS)) {
    return <Navigate to=".." relative="path" replace />;
  }
  return <WebhookSettings key={channel.id} server={server} channel={channel} />;
}

export function ChannelForumSettings() {
  const { channel } = useChannelScope();
  if (!isForumType(channel.type)) return <Navigate to=".." relative="path" replace />;
  return <ForumSettingsSection key={channel.id} channel={channel} />;
}

export function ChannelFollowSettingsRoute() {
  const { channel } = useChannelScope();
  if (channel.type !== 'TEXT' || !hasPermission(channel.permissions, Permission.MANAGE_WEBHOOKS)) {
    return <Navigate to=".." relative="path" replace />;
  }
  return <ChannelFollowSettings key={channel.id} channel={channel} />;
}

export function CategoryPermissionSettings() {
  const { server, category } = useCategoryScope();
  return (
    <PermissionsGate server={server}>
      <PermissionSettings key={category.id} server={server} scope={{ kind: 'category', id: category.id }} />
    </PermissionsGate>
  );
}

const slowModeOptions = [0, 5, 10, 30, 60, 300, 900, 3600, 21600] as const;

export function ChannelGeneralSettings() {
  const { server, channel } = useChannelScope();
  const { t } = useTranslation();
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [saved, setSaved] = useState(false);
  const form = useFormDirty();
  const isText = !hasVoiceRoom(channel.type);
  const save = useMutation({
    mutationFn: (input: {
      name?: string | undefined;
      topic?: string | null | undefined;
      userLimit?: number | undefined;
      slowModeSeconds?: number | undefined;
      nsfw?: boolean | undefined;
      archived?: boolean | undefined;
    }) => api<ChannelResponse>(`/api/servers/${server.id}/channels/${channel.id}`, { method: 'PATCH', body: input }),
    onSuccess: async () => {
      await refreshServer(server.id);
      form.commit();
      setSaved(true);
    },
  });
  const saveErrors = save.error ? serverFieldErrors(save.error, ['name', 'topic', 'userLimit', 'slowModeSeconds']) : null;

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    save.reset();
    setSaved(false);
    const values = formValues(e.currentTarget);
    const slowModeSeconds = Number(values.slowModeSeconds);
    const parsed = updateChannelSchema.safeParse({
      ...(isText
        ? { name: values.name, ...(channel.type === 'TEXT' && { topic: values.topic }), slowModeSeconds, nsfw: values.nsfw === 'on' }
        : { name: values.name, userLimit: userLimitOf(values.userLimit), slowModeSeconds }),
      ...(canArchiveChannelType(channel.type) && { archived: values.archived === 'on' }),
    });
    const fields = parsed.success ? {} : issuesToFields(parsed.error.issues);
    if (parsed.success && isText && !normalizeTextChannelName(values.name ?? '')) fields.name = t('dialogs.channelNameEmpty');
    setFieldErrors(fields);
    if (parsed.success && !fields.name) save.mutate(parsed.data);
  }

  return (
    <Section title={t('channelSettings.general')}>
      <form key={channel.id} noValidate onSubmit={submit} {...form.bind} className="flex max-w-md flex-col gap-4">
        <Field
          label={t('dialogs.channelName')}
          name="name"
          autoComplete="off"
          maxLength={100}
          defaultValue={channel.name}
          error={fieldErrors.name ?? saveErrors?.fields.name}
        />
        {!isText && (
          <UserLimitField
            defaultValue={channel.userLimit}
            stage={channel.type === 'STAGE'}
            error={fieldErrors.userLimit ?? saveErrors?.fields.userLimit}
          />
        )}
        {channel.type === 'TEXT' && (
          <Field
            label={t('dialogs.topic')}
            name="topic"
            autoComplete="off"
            maxLength={1024}
            defaultValue={channel.topic ?? ''}
            error={fieldErrors.topic ?? saveErrors?.fields.topic}
          />
        )}
        <div className="flex flex-col gap-1">
          <SelectField
            label={t('dialogs.slowMode')}
            name="slowModeSeconds"
            defaultValue={String(channel.slowModeSeconds)}
            aria-describedby={`${channel.id}-slow-hint`}
          >
            {!(slowModeOptions as readonly number[]).includes(channel.slowModeSeconds) && (
              <option value={channel.slowModeSeconds}>{formatRemaining(channel.slowModeSeconds * 1000)}</option>
            )}
            {slowModeOptions.map((seconds) => (
              <option key={seconds} value={seconds}>
                {t(`dialogs.slowModes.${seconds}`)}
              </option>
            ))}
          </SelectField>
          <p id={`${channel.id}-slow-hint`} className="text-xs text-faint">
            {t('dialogs.slowModeHint')}
          </p>
        </div>
        {(isText || canArchiveChannelType(channel.type)) && (
          <div className={groupCard}>
            {isText && (
              <div className={switchRow}>
                <Switch
                  name="nsfw"
                  label={t('ageGate.channelSetting', { ns: 'serverAdmin' })}
                  description={t('ageGate.channelSettingHint', { ns: 'serverAdmin' })}
                  defaultChecked={channel.nsfw}
                />
              </div>
            )}
            {canArchiveChannelType(channel.type) && (
              <div className={switchRow}>
                <Switch
                  name="archived"
                  label={t('archive.channelToggle', { ns: 'serverAdmin' })}
                  description={t('archive.channelToggleHint', { ns: 'serverAdmin' })}
                  defaultChecked={channel.archived}
                />
              </div>
            )}
          </div>
        )}
        <SaveBar
          dirty={form.dirty}
          saved={saved}
          pending={save.isPending}
          error={saveErrors?.message}
          onReset={() => {
            save.reset();
            setFieldErrors({});
            form.reset();
          }}
        />
      </form>
      {channel.type === 'ANNOUNCEMENT' && <FollowerCount channel={channel} />}
    </Section>
  );
}

export function CategoryGeneralSettings() {
  const { server, category } = useCategoryScope();
  const { t } = useTranslation();
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [saved, setSaved] = useState(false);
  const form = useFormDirty();
  const save = useMutation({
    mutationFn: (name: string) =>
      api<unknown>(`/api/servers/${server.id}/categories/${category.id}`, { method: 'PATCH', body: { name } }),
    onSuccess: async () => {
      await refreshServer(server.id);
      form.commit();
      setSaved(true);
    },
  });
  const saveErrors = save.error ? serverFieldErrors(save.error, ['name']) : null;

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    save.reset();
    setSaved(false);
    const parsed = updateCategorySchema.safeParse(formValues(e.currentTarget));
    setFieldErrors(parsed.success ? {} : issuesToFields(parsed.error.issues));
    if (parsed.success) save.mutate(parsed.data.name);
  }

  return (
    <Section title={t('channelSettings.general')}>
      <form key={category.id} noValidate onSubmit={submit} {...form.bind} className="flex max-w-md flex-col gap-4">
        <Field
          label={t('dialogs.categoryName')}
          name="name"
          autoComplete="off"
          maxLength={100}
          defaultValue={category.name}
          error={fieldErrors.name ?? saveErrors?.fields.name}
        />
        <SaveBar
          dirty={form.dirty}
          saved={saved}
          pending={save.isPending}
          error={saveErrors?.message}
          onReset={() => {
            save.reset();
            setFieldErrors({});
            form.reset();
          }}
        />
      </form>
    </Section>
  );
}
