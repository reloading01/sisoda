import {
  AVATAR_MAX_BYTES,
  DM_GROUP_MAX_MEMBERS,
  GROUP_DM_ICON_MAX_BYTES,
  type DmChannelResponse,
  hasVoiceRoom,
  isForumType,
  nicknameSchema,
  notificationLevels,
  Permission,
  type Category,
  type Channel,
  type ChannelResponse,
  type DmChannel,
  type NotificationLevel,
  type NotificationSetting,
  type ServerDetail,
  type ServerRailFolder,
  type ThreadSummary,
  type UnreadState,
  type UserProfile,
} from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { locale } from '../format';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Alert } from '../dialog';
import { api, errorText, fileForm, queryClient, upload, useCurrentUser } from '../api';
import i18next, { issueMessage, upper } from '../i18n';
import { webLink } from '../navigation';
import { openProfile } from '../sheets';
import { openInviteSheet } from './InviteSheet';
import {
  canAny,
  channelTypeIcons,
  leaveServer,
  saveNotificationSetting,
  saveRail,
  serverKeys,
  useMembers,
  useNotificationSettings,
  useServerRail,
  useServers,
} from '../servers';
import { deleteDm, dmName, hideDm, leaveGroupDm, otherRecipients, renameGroupDm, upsertDm, useRelationships } from '../social';
import { font, fonts, makeStyles, radius, space, useColors } from '../theme';
import { isUnread, markRead, useUnread } from '../unread';
import { startCall } from '../voice/calls';
import { isIn, useVoice } from '../voice/connection';
import { canWriteDm } from './CannotMessage';
import { canOpenSettings } from '../serverSettings';
import { isGreeterIn } from './Rituals';
import { Avatar, Button, copyText, ErrorText, Icon, type IconName, ServerIcon, Sheet, SheetGroup, SheetHeader, SheetItem, SheetScroll, ToggleRow, whenModalsClosed } from './ui';
import { setDmPinned, setFavorite, setThreadJoined, useFavorites, useJoinedThreads } from '../organize';
import { cropField, pickAndCrop } from './ImageCrop';


// Mute durations offered, in minutes; null mutes until turned back on.
const muteChoices = [15, 60, 480, 1440, null] as const;

const mutedNow = (setting: NotificationSetting | undefined) =>
  !!setting?.muted && (!setting.mutedUntil || Date.parse(setting.mutedUntil) > Date.now());

const timeText = (iso: string) => new Date(iso).toLocaleString(locale(), { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' });

// A category has no notification setting of its own, so it is muted through each of its channels.
function setMuted(settings: NotificationSetting[] | undefined, scopeIds: string[], muteMinutes: number | null | false) {
  return Promise.all(
    scopeIds.map((id) => {
      const level = settings?.find((s) => s.scopeId === id)?.level ?? null;
      return saveNotificationSetting(id, muteMinutes === false ? { level, muted: false } : { level, muted: true, muteMinutes });
    }),
  );
}

function MuteItem({ scopeIds, onPick, onDone }: { scopeIds: string[]; onPick: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  const settings = useNotificationSettings().data;
  const muted = scopeIds.map((id) => settings?.find((s) => s.scopeId === id));
  if (scopeIds.length === 0 || !muted.every(mutedNow)) return <SheetItem icon="bellOff" label={t('notify.mute')} more onPress={onPick} />;
  const until = muted.length === 1 ? muted[0]?.mutedUntil : null;
  return (
    <SheetItem
      icon="bell"
      label={t('notify.unmute')}
      hint={until ? t('notify.until', { time: timeText(until) }) : undefined}
      onPress={() => {
        onDone();
        setMuted(settings, scopeIds, false).catch((err: unknown) => Alert.alert(t('notify.unmute'), errorText(err)));
      }}
    />
  );
}

function MuteChoices({ scopeIds, onDone }: { scopeIds: string[]; onDone: () => void }) {
  const { t } = useTranslation();
  const settings = useNotificationSettings().data;
  return (
    <SheetGroup>
      {muteChoices.map((minutes) => (
        <SheetItem
          key={String(minutes)}
          label={t(`notify.for.${minutes ?? 'ever'}`)}
          onPress={() => {
            onDone();
            setMuted(settings, scopeIds, minutes).catch((err: unknown) => Alert.alert(t('notify.mute'), errorText(err)));
          }}
        />
      ))}
    </SheetGroup>
  );
}

// Shortcuts across the top of a conversation's details, like Discord's channel and DM details.
function QuickActions({ actions }: { actions: { icon: IconName; label: string; onPress: () => void }[] }) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <View style={styles.quick}>
      {actions.map((action) => (
        <Pressable
          key={action.label}
          accessibilityRole="button"
          onPress={action.onPress}
          style={({ pressed }) => [styles.quickItem, pressed && { opacity: 0.7 }]}
        >
          <View style={styles.quickIcon}>
            <Icon name={action.icon} size={22} color={colors.text} />
          </View>
          <Text numberOfLines={1} style={styles.quickText}>
            {action.label}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

const openPins = (channelId: string, serverId: string | null) => router.push({ pathname: '/pins', params: { channelId, serverId: serverId ?? '' } });

// `server`: the scope is a server, which can also suppress @everyone and @here.
function NotificationOptions({ scopeId, inherit, server, onDone }: { scopeId: string; inherit: boolean; server?: boolean; onDone: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const settings = useNotificationSettings().data;
  const setting = settings?.find((s) => s.scopeId === scopeId);
  const muted = mutedNow(setting);
  // A server without the member's own level uses the server's default level.
  const serverDefault = useServers().data?.find((s) => s.id === scopeId)?.defaultNotificationLevel ?? 'MENTIONS';
  const level = setting?.level ?? (inherit ? null : serverDefault);
  const [error, setError] = useState<string | null>(null);

  const save = (input: { level: NotificationLevel | null; muted: boolean; muteMinutes?: number | null }) =>
    saveNotificationSetting(scopeId, input).then(
      () => setError(null),
      (err: unknown) => setError(errorText(err)),
    );

  const levels: (NotificationLevel | null)[] = [...(inherit ? [null] : []), ...notificationLevels];
  const keepMute = muted
    ? { muteMinutes: setting?.mutedUntil ? Math.max(1, Math.ceil((Date.parse(setting.mutedUntil) - Date.now()) / 60_000)) : null }
    : {};
  return (
    <View style={styles.block}>
      <Text style={styles.label}>{upper(t('notify.level'))}</Text>
      <View style={styles.group} accessibilityRole="radiogroup">
        {levels.map((value) => (
          <Pressable
            key={String(value)}
            accessibilityRole="radio"
            accessibilityState={{ checked: level === value }}
            onPress={() => void save({ level: value, muted })}
            style={({ pressed }) => [styles.option, pressed && { backgroundColor: colors.hover }]}
          >
            <Text style={styles.optionText}>{t(`notify.levels.${value ?? 'inherit'}`)}</Text>
            <View style={[styles.radio, level === value && styles.radioOn]}>{level === value && <View style={styles.radioDot} />}</View>
          </Pressable>
        ))}
      </View>
      <Text style={styles.label}>{upper(t('notify.mute'))}</Text>
      {muted ? (
        <View style={styles.mutedRow}>
          <Icon name="bellOff" size={18} color={colors.warning} />
          <Text style={styles.mutedText}>
            {setting?.mutedUntil ? t('notify.mutedUntil', { time: timeText(setting.mutedUntil) }) : t('notify.mutedForever')}
          </Text>
          <Pressable accessibilityRole="button" onPress={() => void save({ level, muted: false })} hitSlop={8}>
            <Text style={styles.link}>{t('notify.unmute')}</Text>
          </Pressable>
        </View>
      ) : (
        <View style={styles.chips}>
          {muteChoices.map((minutes) => (
            <Pressable
              key={String(minutes)}
              accessibilityRole="button"
              onPress={() => void save({ level, muted: true, muteMinutes: minutes })}
              style={({ pressed }) => [styles.chip, pressed && { backgroundColor: colors.hover }]}
            >
              <Text style={styles.chipText}>{t(`notify.for.${minutes ?? 'ever'}`)}</Text>
            </Pressable>
          ))}
        </View>
      )}
      {server && (
        <ToggleRow
          label={t('organize.notify.suppressEveryone')}
          hint={t('organize.notify.suppressEveryoneHint')}
          value={!!setting?.suppressEveryone}
          onChange={(suppressEveryone) =>
            void saveNotificationSetting(scopeId, { level, muted, ...keepMute, suppressEveryone }).then(
              () => setError(null),
              (err: unknown) => setError(errorText(err)),
            )
          }
        />
      )}
      {server && (
        <ToggleRow
          label={t('organize.notify.suppressRoles')}
          hint={t('organize.notify.suppressRolesHint')}
          value={!!setting?.suppressRoles}
          onChange={(suppressRoles) =>
            void saveNotificationSetting(scopeId, { level, muted, ...keepMute, suppressRoles }).then(
              () => setError(null),
              (err: unknown) => setError(errorText(err)),
            )
          }
        />
      )}
      {error && <ErrorText>{error}</ErrorText>}
      <Button title={t('actions.close')} variant="secondary" onPress={onDone} />
    </View>
  );
}

// One text field and a button: names, nicknames, renames. `onSubmit` throws to show an error.
export function NameForm({
  label,
  hint,
  initial = '',
  placeholder,
  maxLength = 100,
  submit,
  onSubmit,
}: {
  label: string;
  hint?: string;
  initial?: string;
  placeholder?: string;
  maxLength?: number;
  submit: string;
  onSubmit: (value: string) => Promise<void>;
}) {
  const colors = useColors();
  const styles = useStyles();
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await onSubmit(value);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={styles.block}>
      {hint && <Text style={styles.hint}>{hint}</Text>}
      <TextInput
        value={value}
        onChangeText={setValue}
        placeholder={placeholder}
        placeholderTextColor={colors.faint}
        selectionColor={colors.accent}
        cursorColor={colors.accent}
        maxLength={maxLength}
        autoFocus
        returnKeyType="done"
        onSubmitEditing={() => void save()}
        accessibilityLabel={label}
        style={styles.input}
      />
      {error && <ErrorText>{error}</ErrorText>}
      <Button title={submit} busy={busy} onPress={() => void save()} />
    </View>
  );
}

const parsed = <T,>(result: { success: true; data: T } | { success: false; error: { issues: { message: string }[] } }) => {
  if (!result.success) throw new Error(issueMessage(result.error.issues[0]?.message ?? ''));
  return result.data;
};

// Someone's server nickname; the viewer's own goes through /members/me.
export function NicknameForm({ serverId, userId, current, placeholder, onDone }: { serverId: string; userId: string; current: string | null; placeholder: string; onDone: () => void }) {
  const { t } = useTranslation();
  const me = useCurrentUser();
  return (
    <NameForm
      label={t('serverMenu.nickname')}
      hint={t(userId === me.id ? 'serverMenu.nicknameHint' : 'userMenu.nicknameHint')}
      initial={current ?? ''}
      placeholder={placeholder}
      maxLength={32}
      submit={t('actions.save')}
      onSubmit={async (value) => {
        const nickname = parsed(nicknameSchema.safeParse(value));
        await api<unknown>(`/api/servers/${serverId}/members/${userId === me.id ? 'me' : userId}/nickname`, { method: 'PATCH', body: { nickname } });
        onDone();
      }}
    />
  );
}

// Marks every matching channel read up to its newest message.
function useMarkRead(match: (state: UnreadState) => boolean) {
  const unread = useUnread().data;
  const pending = (unread ?? []).filter((s) => match(s) && isUnread(s));
  return {
    any: pending.length > 0,
    run: () => {
      for (const state of pending) void markRead(state.channelId, state.lastMessageId!);
    },
  };
}

type ServerPage = 'menu' | 'mute' | 'notifications' | 'nickname' | 'serverProfile';

export function ServerMenu({ server, visible, onClose }: { server: ServerDetail; visible: boolean; onClose: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const [page, setPage] = useState<ServerPage>('menu');
  const read = useMarkRead((s) => s.serverId === server.id);
  const close = () => {
    setPage('menu');
    onClose();
  };
  const perms = server.permissions;
  const owner = server.ownerId === me.id;
  const canInvite = canAny(perms, Permission.CREATE_INVITE | Permission.ADMINISTRATOR);
  const canNick = canAny(perms, Permission.CHANGE_NICKNAME | Permission.ADMINISTRATOR);
  const canChannels = canAny(perms, Permission.MANAGE_CHANNELS | Permission.ADMINISTRATOR);
  const canSettings = canOpenSettings(server, me.id);

  const confirmLeave = () =>
    Alert.alert(t('serverMenu.leave'), t('serverMenu.leaveConfirm', { name: server.name }), [
      { text: t('actions.cancel'), style: 'cancel' },
      {
        text: t('serverMenu.leave'),
        style: 'destructive',
        onPress: () => leaveServer(server.id).catch((err: unknown) => Alert.alert(t('serverMenu.leave'), errorText(err))),
      },
    ]);

  const titles: Record<ServerPage, string> = {
    menu: server.name,
    mute: t('notify.muteServer'),
    notifications: t('notify.title'),
    nickname: t('serverMenu.nickname'),
    serverProfile: t('looks.serverProfile.title'),
  };
  const members = useMembers(server.id).data;
  const myRoles = members?.find((m) => m.user.id === me.id)?.roleIds ?? [];
  const greeter = isGreeterIn(server.roles, myRoles);
  const go = (pathname: '/channel-create' | '/category-create' | '/channel-order' | '/server-settings' | '/newcomers') => {
    close();
    router.push({ pathname, params: { serverId: server.id } });
  };
  return (
    <Sheet visible={visible} onClose={close}>
      {page === 'menu' ? (
        <View style={styles.serverHead}>
          <ServerIcon server={server} size={64} />
          <Text accessibilityRole="header" numberOfLines={2} style={styles.serverName}>
            {server.name}
          </Text>
          {members && (
            <View style={styles.serverCounts}>
              <View style={[styles.countDot, { backgroundColor: colors.success }]} />
              <Text style={styles.countText}>{t('home.onlineCount', { count: members.filter((m) => m.presence !== 'OFFLINE').length })}</Text>
              <View style={[styles.countDot, { backgroundColor: colors.faint }]} />
              <Text style={styles.countText}>{t('home.memberCount', { count: members.length })}</Text>
            </View>
          )}
          {server.description && (
            <Text numberOfLines={3} style={styles.serverDescription}>
              {server.description}
            </Text>
          )}
        </View>
      ) : (
        <SheetHeader title={titles[page]} onBack={() => setPage('menu')} />
      )}
      {page === 'menu' && (
        <SheetScroll>
          <QuickActions
            actions={[
              ...(canInvite
                ? [
                    {
                      icon: 'userPlus' as const,
                      label: t('details.invite'),
                      onPress: () => {
                        close();
                        openInviteSheet({ serverId: server.id });
                      },
                    },
                  ]
                : []),
              { icon: 'bell' as const, label: t('details.notifications'), onPress: () => setPage('notifications') },
              ...(canSettings ? [{ icon: 'gear' as const, label: t('settings.title'), onPress: () => go('/server-settings') }] : []),
            ]}
          />
          <SheetGroup>
            {read.any && (
              <SheetItem
                icon="check"
                label={t('serverMenu.markRead')}
                onPress={() => {
                  read.run();
                  close();
                }}
              />
            )}
            {greeter && <SheetItem icon="hand" label={t('rituals.newcomers.title')} more onPress={() => go('/newcomers')} />}
            <MuteItem scopeIds={[server.id]} onPick={() => setPage('mute')} onDone={close} />
          </SheetGroup>
          <SheetGroup>
            {canChannels && <SheetItem icon="plus" label={t('serverMenu.createChannel')} more onPress={() => go('/channel-create')} />}
            {canChannels && <SheetItem icon="folder" label={t('serverMenu.createCategory')} more onPress={() => go('/category-create')} />}
            {canChannels && <SheetItem icon="sort" label={t('channelSettings.order.title')} more onPress={() => go('/channel-order')} />}
            {canNick && <SheetItem icon="pencil" label={t('serverMenu.nickname')} more onPress={() => setPage('nickname')} />}
            <SheetItem icon="users" label={t('looks.serverProfile.title')} more onPress={() => setPage('serverProfile')} />
          </SheetGroup>
          <SheetGroup>
            <SheetItem
              icon="copy"
              label={t('userMenu.serverIdCopy')}
              onPress={() => {
                void copyText(server.id);
                close();
              }}
            />
            {!owner && (
              <SheetItem
                icon="logout"
                label={t('serverMenu.leave')}
                danger
                onPress={() => {
                  close();
                  confirmLeave();
                }}
              />
            )}
          </SheetGroup>
        </SheetScroll>
      )}
      {page === 'mute' && <MuteChoices scopeIds={[server.id]} onDone={close} />}
      {page === 'notifications' && <NotificationOptions scopeId={server.id} inherit={false} server onDone={close} />}
      {page === 'nickname' && <OwnNickname server={server} onDone={close} />}
      {page === 'serverProfile' && <ServerProfile server={server} onDone={close} />}
    </Sheet>
  );
}

function OwnNickname({ server, onDone }: { server: ServerDetail; onDone: () => void }) {
  const me = useCurrentUser();
  const members = useMembers(server.id).data;
  return (
    <NicknameForm
      serverId={server.id}
      userId={me.id}
      current={members?.find((m) => m.user.id === me.id)?.nickname ?? null}
      placeholder={me.displayName ?? me.username}
      onDone={onDone}
    />
  );
}

// The avatar and about text shown in this server instead of the user's own.
function ServerProfile({ server, onDone }: { server: ServerDetail; onDone: () => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const member = useMembers(server.id).data?.find((m) => m.user.id === me.id);
  const profile = useQuery({
    queryKey: ['profile', me.id, server.id],
    queryFn: () => api<UserProfile>(`/api/users/${me.id}/profile?serverId=${server.id}`),
  });
  const [busy, setBusy] = useState(false);
  const refresh = () => queryClient.invalidateQueries({ queryKey: serverKeys.members(server.id) });
  const pick = async () => {
    try {
      const picked = await pickAndCrop('circle');
      if (!picked) return;
      const { asset } = picked;
      if (asset.fileSize && asset.fileSize > AVATAR_MAX_BYTES) return Alert.alert(t('looks.serverProfile.title'), t('looks.serverProfile.tooLarge'));
      setBusy(true);
      const form = fileForm('avatar', { uri: asset.uri, name: asset.fileName ?? 'avatar.jpg', type: asset.mimeType ?? 'image/jpeg' });
      form.append('crop', cropField(picked.crop));
      await upload<void>(`/api/servers/${server.id}/members/me/avatar`, form, 'PUT');
      await refresh();
    } catch (err) {
      Alert.alert(t('looks.serverProfile.title'), errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const removeAvatar = () =>
    api<void>(`/api/servers/${server.id}/members/me/avatar`, { method: 'DELETE' }).then(refresh, (err: unknown) =>
      Alert.alert(t('looks.serverProfile.title'), errorText(err)),
    );
  return (
    <SheetScroll>
      <View style={styles.block}>
        <Text style={styles.hint}>{t('looks.serverProfile.description')}</Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
          <Avatar user={member?.avatarUrl ? { ...me, avatarUrl: member.avatarUrl } : me} size={56} />
          <Button title={t('looks.serverProfile.changeAvatar')} variant="secondary" busy={busy} onPress={() => void pick()} />
        </View>
        {member?.avatarUrl && <Button title={t('looks.serverProfile.removeAvatar')} variant="secondary" onPress={() => void removeAvatar()} />}
      </View>
      {profile.data && (
        <NameForm
          label={t('looks.serverProfile.about')}
          hint={t('looks.serverProfile.aboutPlaceholder')}
          initial={profile.data.member?.about ?? ''}
          maxLength={1000}
          submit={t('looks.serverProfile.save')}
          onSubmit={async (about) => {
            await api<void>(`/api/servers/${server.id}/members/me/profile`, { method: 'PATCH', body: { about } });
            await queryClient.invalidateQueries({ queryKey: ['profile', me.id, server.id] });
            onDone();
          }}
        />
      )}
    </SheetScroll>
  );
}

async function changeGroupIcon(channelId: string) {
  await whenModalsClosed();
  const picked = await pickAndCrop('circle');
  if (!picked) return;
  const { asset } = picked;
  if (asset.fileSize && asset.fileSize > GROUP_DM_ICON_MAX_BYTES) throw new Error(i18next.t('looks.groupIcon.tooLarge'));
  const form = fileForm('icon', { uri: asset.uri, name: asset.fileName ?? 'icon.jpg', type: asset.mimeType ?? 'image/jpeg' });
  form.append('crop', cropField(picked.crop));
  const { channel } = await upload<DmChannelResponse>(`/api/dms/${channelId}/icon`, form, 'PUT');
  upsertDm(channel);
}

// Long press on a folder in the server rail.
export function FolderMenu({ folder, onClose }: { folder: ServerRailFolder | null; onClose: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const rail = useServerRail();
  const [renaming, setRenaming] = useState(false);
  const read = useMarkRead((s) => !!s.serverId && !!folder?.serverIds.includes(s.serverId));
  const close = () => {
    setRenaming(false);
    onClose();
  };
  return (
    <Sheet visible={folder !== null} onClose={close}>
      {folder && rail && (
        <>
          <SheetHeader
            leading={
              <View style={[styles.folderIcon, { backgroundColor: `${folder.color ?? colors.fieldBorder}33` }]}>
                <Icon name="folder" size={20} color={folder.color ?? colors.fieldBorder} />
              </View>
            }
            title={renaming ? t('serverMenu.renameFolder') : (folder.name ?? t('shell.folder'))}
            subtitle={renaming ? undefined : t('serverMenu.folderServers', { count: folder.serverIds.length })}
            onBack={renaming ? () => setRenaming(false) : undefined}
          />
          {renaming ? (
            <NameForm
              label={t('serverMenu.folderName')}
              initial={folder.name ?? ''}
              placeholder={t('shell.folder')}
              maxLength={32}
              submit={t('actions.save')}
              onSubmit={async (name) => {
                await saveRail(rail.map((e) => (e.type === 'folder' && e.id === folder.id ? { ...e, name: name.trim() || null } : e)));
                close();
              }}
            />
          ) : (
            <SheetGroup>
              {read.any && (
                <SheetItem
                  icon="check"
                  label={t('serverMenu.markRead')}
                  onPress={() => {
                    read.run();
                    close();
                  }}
                />
              )}
              <SheetItem icon="pencil" label={t('serverMenu.renameFolder')} more onPress={() => setRenaming(true)} />
              <SheetItem
                icon="sliders"
                label={t('channelSettings.rail.title')}
                more
                onPress={() => {
                  close();
                  router.push('/rail-edit');
                }}
              />
              <SheetItem
                icon="folder"
                label={t('serverMenu.ungroup')}
                onPress={() => {
                  close();
                  saveRail(
                    rail.flatMap((e) => (e.type === 'folder' && e.id === folder.id ? e.serverIds.map((id) => ({ type: 'server' as const, id })) : [e])),
                  ).catch((err: unknown) => Alert.alert(t('serverMenu.ungroup'), errorText(err)));
                }}
              />
            </SheetGroup>
          )}
        </>
      )}
    </Sheet>
  );
}

type ChannelPage = 'menu' | 'mute' | 'notifications';

// `details`: opened from the conversation's title, so it also leads to pins and threads.
export function ChannelMenu({
  server,
  channel,
  details,
  onJoin,
  onClose,
}: {
  server: ServerDetail;
  channel: Channel | null;
  details?: boolean;
  onJoin: (channel: Channel) => void;
  onClose: () => void;
}) {
  const colors = useColors();
  const { t } = useTranslation();
  const voice = useVoice();
  const [page, setPage] = useState<ChannelPage>('menu');
  const read = useMarkRead((s) => s.channelId === channel?.id);
  const close = () => {
    setPage('menu');
    onClose();
  };
  if (!channel) return <Sheet visible={false} onClose={close}>{null}</Sheet>;
  const isVoice = hasVoiceRoom(channel.type);
  const canInvite = canAny(channel.permissions, Permission.CREATE_INVITE | Permission.ADMINISTRATOR);
  const canEdit = canAny(channel.permissions, Permission.MANAGE_CHANNELS | Permission.ADMINISTRATOR);
  const canJoin = canAny(channel.permissions, Permission.CONNECT | Permission.ADMINISTRATOR);
  const forum = isForumType(channel.type);
  const go = (open: () => void) => () => {
    close();
    open();
  };
  return (
    <Sheet visible onClose={close}>
      <SheetHeader
        leading={<Icon name={channelTypeIcons[channel.type]} size={22} color={colors.muted} />}
        title={page === 'menu' ? channel.name : t(page === 'mute' ? 'notify.muteChannel' : 'notify.title')}
        subtitle={page === 'menu' ? channel.topic : undefined}
        onBack={page === 'menu' ? undefined : () => setPage('menu')}
      />
      {page === 'menu' && (
        <SheetScroll>
          {details && (
            <QuickActions
              actions={[
                ...(forum
                  ? []
                  : [
                      {
                        icon: 'thread' as const,
                        label: t('threads.title'),
                        onPress: go(() => router.push({ pathname: '/threads', params: { serverId: server.id, channelId: channel.id } })),
                      },
                      { icon: 'pin' as const, label: t('details.pins'), onPress: go(() => openPins(channel.id, server.id)) },
                    ]),
                ...(isVoice ? [] : [{ icon: 'bell' as const, label: t('details.notifications'), onPress: () => setPage('notifications') }]),
                ...(canInvite
                  ? [{ icon: 'userPlus' as const, label: t('details.invite'), onPress: go(() => openInviteSheet({ serverId: server.id, channelId: channel.id })) }]
                  : []),
              ]}
            />
          )}
          <SheetGroup>
            {isVoice && canJoin && (
              <SheetItem
                icon={isIn(voice, channel.id) ? 'maximize' : 'phone'}
                label={t(isIn(voice, channel.id) ? 'voice.openRoomShort' : 'voice.join')}
                onPress={() => {
                  close();
                  onJoin(channel);
                }}
              />
            )}
            {read.any && (
              <SheetItem
                icon="check"
                label={t('serverMenu.markRead')}
                onPress={() => {
                  read.run();
                  close();
                }}
              />
            )}
            {details && channel.type === 'ANNOUNCEMENT' && (
              <SheetItem
                icon="megaphone"
                label={t('channelKinds.follow.follow.button')}
                onPress={go(() => router.push({ pathname: '/channel-follow', params: { serverId: server.id, channelId: channel.id } }))}
              />
            )}
            {canInvite && !details && (
              <SheetItem
                icon="userPlus"
                label={t('serverMenu.inviteChannel')}
                onPress={() => {
                  close();
                  openInviteSheet({ serverId: server.id, channelId: channel.id });
                }}
              />
            )}
            <SheetItem
              icon="link"
              label={t('serverMenu.copyLink')}
              onPress={() => {
                void copyText(webLink({ serverId: server.id, channelId: channel.id }));
                close();
              }}
            />
            <FavoriteItem channelId={channel.id} onDone={close} />
          </SheetGroup>
          <SheetGroup>
            <MuteItem scopeIds={[channel.id]} onPick={() => setPage('mute')} onDone={close} />
            {!isVoice && !details && <SheetItem icon="bell" label={t('notify.title')} more onPress={() => setPage('notifications')} />}
          </SheetGroup>
          <SheetGroup>
            {canEdit && (
              <SheetItem
                icon="gear"
                label={t('serverMenu.editChannel')}
                more
                onPress={() => {
                  close();
                  router.push({ pathname: '/channel-settings', params: { serverId: server.id, channelId: channel.id } });
                }}
              />
            )}
            {canEdit && (
              <SheetItem
                icon="copy"
                label={t('serverMenu.duplicateChannel')}
                onPress={() => {
                  close();
                  api<ChannelResponse>(`/api/servers/${server.id}/channels/${channel.id}/clone`, { method: 'POST' }).catch((err: unknown) =>
                    Alert.alert(t('serverMenu.duplicateChannel'), errorText(err)),
                  );
                }}
              />
            )}
            <SheetItem
              icon="copy"
              label={t('userMenu.copyChannelId')}
              onPress={() => {
                void copyText(channel.id);
                close();
              }}
            />
          </SheetGroup>
        </SheetScroll>
      )}
      {page === 'mute' && <MuteChoices scopeIds={[channel.id]} onDone={close} />}
      {page === 'notifications' && <NotificationOptions scopeId={channel.id} inherit onDone={close} />}
    </Sheet>
  );
}

// A thread's header menu: joining (posting joins too) lists it under its channel and lets "all
// messages" notify; its own notification level and mute.
export function ThreadMenu({ thread, serverId, visible, onClose }: { thread: ThreadSummary; serverId: string; visible: boolean; onClose: () => void }) {
  const colors = useColors();
  const { t } = useTranslation();
  const [page, setPage] = useState<ChannelPage>('menu');
  const joined = !!useJoinedThreads().data?.some((th) => th.id === thread.id);
  const close = () => {
    setPage('menu');
    onClose();
  };
  return (
    <Sheet visible={visible} onClose={close}>
      <SheetHeader
        leading={<Icon name="thread" size={22} color={colors.muted} />}
        title={page === 'menu' ? thread.name : t(page === 'mute' ? 'notify.muteChannel' : 'organize.threads.notifications')}
        onBack={page === 'menu' ? undefined : () => setPage('menu')}
      />
      {page === 'menu' && (
        <SheetGroup>
          <SheetItem
            icon="pin"
            label={t('pins.title')}
            onPress={() => {
              close();
              openPins(thread.id, serverId);
            }}
          />
          <SheetItem
            icon={joined ? 'logout' : 'plus'}
            label={joined ? t('organize.threads.leave') : t('organize.threads.join')}
            onPress={() => {
              close();
              setThreadJoined(thread.id, !joined).catch((err: unknown) => Alert.alert(thread.name, errorText(err)));
            }}
          />
          <MuteItem scopeIds={[thread.id]} onPick={() => setPage('mute')} onDone={close} />
          <SheetItem icon="bell" label={t('organize.threads.notifications')} more onPress={() => setPage('notifications')} />
        </SheetGroup>
      )}
      {page === 'mute' && <MuteChoices scopeIds={[thread.id]} onDone={close} />}
      {page === 'notifications' && <NotificationOptions scopeId={thread.id} inherit onDone={close} />}
    </Sheet>
  );
}

type CategoryPage = 'menu' | 'mute';

export function CategoryMenu({
  server,
  category,
  collapsed,
  onToggle,
  onClose,
}: {
  server: ServerDetail;
  category: Category | null;
  collapsed: boolean;
  onToggle: () => void;
  onClose: () => void;
}) {
  const colors = useColors();
  const { t } = useTranslation();
  const [page, setPage] = useState<CategoryPage>('menu');
  const channels = server.channels.filter((c) => c.categoryId === category?.id);
  const ids = channels.map((c) => c.id);
  const read = useMarkRead((s) => ids.includes(s.channelId));
  const close = () => {
    setPage('menu');
    onClose();
  };
  const canEdit = canAny(server.permissions, Permission.MANAGE_CHANNELS | Permission.ADMINISTRATOR);
  return (
    <Sheet visible={category !== null} onClose={close}>
      {category && (
        <>
          <SheetHeader
            leading={<Icon name="folder" size={22} color={colors.muted} />}
            title={page === 'menu' ? category.name : t('notify.muteCategory')}
            subtitle={page === 'menu' ? t('serverMenu.channelCount', { count: channels.length }) : undefined}
            onBack={page === 'menu' ? undefined : () => setPage('menu')}
          />
          {page === 'menu' && (
            <>
              <SheetGroup>
                {read.any && (
                  <SheetItem
                    icon="check"
                    label={t('serverMenu.markRead')}
                    onPress={() => {
                      read.run();
                      close();
                    }}
                  />
                )}
                <SheetItem
                  icon={collapsed ? 'chevronDown' : 'chevronRight'}
                  label={t(collapsed ? 'serverMenu.expand' : 'serverMenu.collapse')}
                  onPress={() => {
                    onToggle();
                    close();
                  }}
                />
                <MuteItem scopeIds={ids} onPick={() => setPage('mute')} onDone={close} />
              </SheetGroup>
              <SheetGroup>
                {canEdit && (
                  <SheetItem
                    icon="plus"
                    label={t('serverMenu.createChannel')}
                    more
                    onPress={() => {
                      close();
                      router.push({ pathname: '/channel-create', params: { serverId: server.id, categoryId: category.id } });
                    }}
                  />
                )}
                {canEdit && (
                  <SheetItem
                    icon="gear"
                    label={t('serverMenu.editCategory')}
                    more
                    onPress={() => {
                      close();
                      router.push({ pathname: '/category-settings', params: { serverId: server.id, categoryId: category.id } });
                    }}
                  />
                )}
                <SheetItem
                  icon="copy"
                  label={t('userMenu.copyChannelId')}
                  onPress={() => {
                    void copyText(category.id);
                    close();
                  }}
                />
              </SheetGroup>
            </>
          )}
          {page === 'mute' && <MuteChoices scopeIds={ids} onDone={close} />}
        </>
      )}
    </Sheet>
  );
}

type DmPage = 'menu' | 'mute' | 'notifications' | 'rename';

// Long press on a conversation in the DM list.
function FavoriteItem({ channelId, onDone }: { channelId: string; onDone: () => void }) {
  const { t } = useTranslation();
  const favorite = !!useFavorites().data?.channels.some((c) => c.id === channelId);
  return (
    <SheetItem
      icon="star"
      label={favorite ? t('organize.favorites.remove') : t('organize.favorites.add')}
      onPress={() => {
        onDone();
        setFavorite(channelId, !favorite).catch((err: unknown) => Alert.alert(t('organize.favorites.title'), errorText(err)));
      }}
    />
  );
}

// `details`: opened from the conversation's title; calls are in the header there and members open the member panel.
export function DmMenu({ dm, details, onClose }: { dm: DmChannel | null; details?: { onMembers?: () => void }; onClose: () => void }) {
  const colors = useColors();
  const { t } = useTranslation();
  const favorites = useFavorites().data;
  const me = useCurrentUser();
  const voice = useVoice();
  const [page, setPage] = useState<DmPage>('menu');
  const read = useMarkRead((s) => s.channelId === dm?.id);
  const close = () => {
    setPage('menu');
    onClose();
  };
  const relationships = useRelationships().data;
  const other = dm?.type === 'DM' ? otherRecipients(dm, me.id)[0] : undefined;
  const group = dm?.type === 'GROUP_DM';
  const canCall = !!dm && canWriteDm(dm, me.id, relationships);
  const name = dm ? dmName(dm, me.id) : '';
  const titles: Record<DmPage, string> = { menu: name, mute: t('notify.muteDm'), notifications: t('notify.title'), rename: t('dmMenu.rename') };
  const go = (open: () => void) => () => {
    close();
    open();
  };

  const confirmDelete = (channel: DmChannel) =>
    Alert.alert(t('dmMenu.delete'), t('dmMenu.deleteConfirm'), [
      { text: t('actions.cancel'), style: 'cancel' },
      {
        text: t('actions.delete'),
        style: 'destructive',
        onPress: () => deleteDm(channel.id).catch((err: unknown) => Alert.alert(t('dmMenu.delete'), errorText(err))),
      },
    ]);

  const confirmLeave = (channel: DmChannel) =>
    Alert.alert(t('dmMenu.leave'), t('dmMenu.leaveConfirm', { name }), [
      { text: t('actions.cancel'), style: 'cancel' },
      {
        text: t('dmMenu.leave'),
        style: 'destructive',
        onPress: () => leaveGroupDm(channel.id, me.id).catch((err: unknown) => Alert.alert(t('dmMenu.leave'), errorText(err))),
      },
    ]);

  return (
    <Sheet visible={dm !== null} onClose={close}>
      {dm && (
        <>
          <SheetHeader
            leading={other ? <Avatar user={other} size={40} ring={colors.surface} /> : <ServerIcon server={{ name, iconUrl: dm.iconUrl }} size={40} />}
            title={titles[page]}
            subtitle={page === 'menu' ? (other ? `@${other.username}` : t('dm.memberCount', { count: dm.recipients.length })) : undefined}
            onBack={page === 'menu' ? undefined : () => setPage('menu')}
          />
          {page === 'menu' && (
            <SheetScroll>
              {details && (
                <QuickActions
                  actions={[
                    ...(other ? [{ icon: 'users' as const, label: t('userMenu.profile'), onPress: go(() => openProfile(other.id, null)) }] : []),
                    ...(group && details.onMembers ? [{ icon: 'users' as const, label: t('members.title'), onPress: go(details.onMembers) }] : []),
                    ...(group && dm.ownerId === me.id && dm.recipients.length < DM_GROUP_MAX_MEMBERS
                      ? [{ icon: 'userPlus' as const, label: t('voiceExtras.dm.addPeople'), onPress: go(() => router.push({ pathname: '/new-dm', params: { dmId: dm.id } })) }]
                      : []),
                    { icon: 'pin', label: t('details.pins'), onPress: go(() => openPins(dm.id, null)) },
                    { icon: 'bell', label: t('details.notifications'), onPress: () => setPage('notifications') },
                  ]}
                />
              )}
              <SheetGroup>
                {other && !details && (
                  <SheetItem
                    icon="users"
                    label={t('userMenu.profile')}
                    onPress={() => {
                      close();
                      openProfile(other.id, null);
                    }}
                  />
                )}
                {canCall && !details && (
                  <SheetItem
                    icon="phone"
                    label={t('voice.startVoiceCall')}
                    onPress={() => {
                      close();
                      if (!isIn(voice, dm.id)) startCall(dm, me.id, false);
                      router.push('/voice');
                    }}
                  />
                )}
                {read.any && (
                  <SheetItem
                    icon="check"
                    label={t('serverMenu.markRead')}
                    onPress={() => {
                      read.run();
                      close();
                    }}
                  />
                )}
                <SheetItem
                  icon="pin"
                  label={favorites?.pinnedDmIds.includes(dm.id) ? t('organize.favorites.unpinDm') : t('organize.favorites.pinDm')}
                  onPress={() => {
                    close();
                    setDmPinned(dm.id, !favorites?.pinnedDmIds.includes(dm.id)).catch((err: unknown) =>
                      Alert.alert(t('organize.favorites.pinDm'), errorText(err)),
                    );
                  }}
                />
                <FavoriteItem channelId={dm.id} onDone={close} />
              </SheetGroup>
              <SheetGroup>
                <MuteItem scopeIds={[dm.id]} onPick={() => setPage('mute')} onDone={close} />
                {!details && <SheetItem icon="bell" label={t('notify.title')} more onPress={() => setPage('notifications')} />}
                {group && <SheetItem icon="pencil" label={t('dmMenu.rename')} more onPress={() => setPage('rename')} />}
                {group && (
                  <SheetItem
                    icon="image"
                    label={t('looks.groupIcon.change')}
                    onPress={() => {
                      close();
                      changeGroupIcon(dm.id).catch((err: unknown) => Alert.alert(t('looks.groupIcon.change'), errorText(err)));
                    }}
                  />
                )}
                {group && dm.iconUrl && (
                  <SheetItem
                    icon="close"
                    label={t('looks.groupIcon.remove')}
                    onPress={() => {
                      close();
                      api<DmChannelResponse>(`/api/dms/${dm.id}/icon`, { method: 'DELETE' }).then(
                        ({ channel }) => upsertDm(channel),
                        (err: unknown) => Alert.alert(t('looks.groupIcon.remove'), errorText(err)),
                      );
                    }}
                  />
                )}
              </SheetGroup>
              <SheetGroup>
                <SheetItem
                  icon="copy"
                  label={t(other ? 'userMenu.copyUserId' : 'userMenu.copyChannelId')}
                  onPress={() => {
                    void copyText(other?.id ?? dm.id);
                    close();
                  }}
                />
                {group ? (
                  <SheetItem
                    icon="logout"
                    label={t('dmMenu.leave')}
                    danger
                    onPress={() => {
                      close();
                      confirmLeave(dm);
                    }}
                  />
                ) : (
                  <SheetItem
                    icon="close"
                    label={t('dmMenu.close')}
                    onPress={() => {
                      close();
                      hideDm(dm);
                    }}
                  />
                )}
                {dm.type === 'DM' && !other && (
                  <SheetItem
                    icon="trash"
                    label={t('dmMenu.delete')}
                    danger
                    onPress={() => {
                      close();
                      confirmDelete(dm);
                    }}
                  />
                )}
              </SheetGroup>
            </SheetScroll>
          )}
          {page === 'mute' && <MuteChoices scopeIds={[dm.id]} onDone={close} />}
          {page === 'notifications' && <NotificationOptions scopeId={dm.id} inherit={false} onDone={close} />}
          {page === 'rename' && (
            <NameForm
              label={t('dmMenu.groupName')}
              initial={dm.name ?? ''}
              placeholder={name}
              submit={t('actions.save')}
              onSubmit={async (value) => {
                await renameGroupDm(dm.id, value.trim());
                close();
              }}
            />
          )}
        </>
      )}
    </Sheet>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  hint: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 19 },
  block: { paddingHorizontal: space.lg, paddingTop: space.sm, paddingBottom: space.sm, gap: space.md },
  label: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5, paddingHorizontal: space.xs },
  group: { borderRadius: radius.card, backgroundColor: colors.base, overflow: 'hidden' },
  option: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 50, paddingHorizontal: space.lg },
  optionText: { flex: 1, color: colors.text, fontSize: font.base, fontFamily: fonts.medium },
  radio: { width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: colors.fieldBorder, alignItems: 'center', justifyContent: 'center' },
  radioOn: { borderColor: colors.accent },
  radioDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.accent },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: { paddingHorizontal: space.md + 2, minHeight: 36, borderRadius: radius.pill, justifyContent: 'center', backgroundColor: colors.base },
  chipText: { color: colors.text, fontSize: font.sm, fontFamily: fonts.medium },
  mutedRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, backgroundColor: colors.base, borderRadius: radius.card, padding: space.md },
  mutedText: { flex: 1, color: colors.text, fontSize: font.sm, fontFamily: fonts.medium },
  link: { color: colors.accent, fontSize: font.sm, fontFamily: fonts.semibold },
  folderIcon: { width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  serverHead: { alignItems: 'center', gap: space.xs, paddingHorizontal: space.xl, paddingBottom: space.md },
  serverName: { color: colors.text, fontSize: font.xl, fontFamily: fonts.bold, textAlign: 'center', marginTop: space.sm },
  serverCounts: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  countDot: { width: 8, height: 8, borderRadius: 4, marginLeft: space.xs },
  countText: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.medium },
  serverDescription: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 19, textAlign: 'center', marginTop: space.xs },
  quick: { flexDirection: 'row', gap: space.xs, paddingHorizontal: space.md, paddingTop: space.xs, paddingBottom: space.sm },
  quickItem: { flex: 1, minWidth: 0, alignItems: 'center', gap: space.xs, paddingVertical: space.xs },
  quickIcon: { width: 48, height: 48, borderRadius: 24, backgroundColor: colors.base, alignItems: 'center', justifyContent: 'center' },
  quickText: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.medium },
  input: {
    minHeight: 48,
    backgroundColor: colors.field,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radius.xl,
    paddingHorizontal: space.md,
    color: colors.text,
    fontSize: font.lg,
    fontFamily: fonts.regular,
  },
}));
