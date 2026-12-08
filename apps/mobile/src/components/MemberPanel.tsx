import { DM_GROUP_MAX_MEMBERS, displayNameOf, type DmChannel, type Presence, type PublicUser } from '@sisoda/shared';
import { router } from 'expo-router';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, SectionList, StyleSheet, Text, View } from 'react-native';
import { Alert } from '../dialog';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api, errorText, queryClient, useCurrentUser } from '../api';
import { upperName } from '../i18n';
import { activeCustomStatus, activityText } from '../profile';
import { useAppearance } from '../appearance';
import { displayName, useMembers, useServer, type Member } from '../servers';
import { openProfile, openUserMenu } from '../sheets';
import { dmName, dmsKey, leaveGroupDm, useRelationships } from '../social';
import { font, fonts, makeStyles, radius, space, useColors } from '../theme';
import { Avatar, BotBadge, Button, ErrorText, Icon, IconButton, Layer, ListSkeleton, RoleIconView, TagBadge, withHaptics } from './ui';
import { gradientColors, memberColors, memberLooks, type RoleLook } from '../chat';
import { byRoleRank } from '../serverSettings';

interface Row {
  user: PublicUser;
  name: string;
  presence?: Presence;
  status?: string | undefined;
  badge?: string | undefined;
  look?: RoleLook | undefined;
  color?: string | undefined;
  trailing?: ReactNode;
}

function MemberRow({ row, serverId, first, last }: { row: Row; serverId: string | null; first: boolean; last: boolean }) {
  const colors = useColors();
  const styles = useStyles();
  const offline = row.presence === 'OFFLINE';
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => openProfile(row.user.id, serverId)}
      onLongPress={withHaptics(() => openUserMenu(row.user, serverId))}
      style={({ pressed }) => [styles.row, first && styles.rowFirst, last && styles.rowLast, pressed && { backgroundColor: colors.hover }]}
    >
      <View style={[styles.rowBody, offline && { opacity: 0.55 }]}>
        <Avatar user={row.user} size={36} presence={row.presence} ring={colors.base} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <View style={styles.nameRow}>
            <Text numberOfLines={1} style={[styles.name, row.color !== undefined && { color: row.color }]}>
              {row.look?.gradient && !offline
                ? gradientColors(row.name, row.look.gradient).map(({ char, color }, i) => <Text key={i} style={{ color }}>{char}</Text>)
                : row.name}
            </Text>
            <RoleIconView icon={row.look?.icon} />
            {row.user.bot && <BotBadge />}
            <TagBadge tag={row.user.tag} />
            {row.badge && (
              <View accessible accessibilityLabel={row.badge}>
                <Icon name="crown" size={14} color={colors.warning} />
              </View>
            )}
          </View>
          {row.status && <Text numberOfLines={1} style={styles.status}>{row.status}</Text>}
        </View>
      </View>
      {row.trailing}
    </Pressable>
  );
}

function Panel({
  title,
  sections,
  serverId,
  header,
  footer,
  onClose,
}: {
  title: string;
  sections: { title: string; data: Row[] }[];
  serverId: string | null;
  header?: ReactNode;
  footer?: ReactNode;
  // Missing while the list stays open beside the chat on a wide screen.
  onClose?: () => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  return (
    // Always the rightmost panel, so it alone keeps clear of the right safe area.
    <Layer kind="surface" style={[styles.root, { paddingTop: insets.top, paddingRight: insets.right }]}>
      <View style={[styles.titleRow, !onClose && { paddingLeft: space.lg }]}>
        {onClose && <IconButton icon="arrowLeft" label={t('actions.back')} color={colors.text} onPress={onClose} />}
        <Text accessibilityRole="header" style={styles.title}>
          {title}
        </Text>
      </View>
      <SectionList
        sections={sections}
        keyExtractor={(row) => row.user.id}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingHorizontal: space.md, paddingBottom: insets.bottom + space.md }}
        renderSectionHeader={({ section }) => <Text style={styles.section}>{upperName(section.title)}</Text>}
        renderItem={({ item, index, section }) => <MemberRow row={item} serverId={serverId} first={index === 0} last={index === section.data.length - 1} />}
        ListHeaderComponent={header ? <View style={styles.header}>{header}</View> : undefined}
        ListFooterComponent={footer ? <View style={styles.footer}>{footer}</View> : undefined}
        stickySectionHeadersEnabled={false}
      />
    </Layer>
  );
}

const byName = (a: Row, b: Row) => a.name.localeCompare(b.name, 'tr');

export function ServerMembers({ serverId, onClose }: { serverId: string; onClose?: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const members = useMembers(serverId);
  const server = useServer(serverId).data;
  const roles = server?.roles ?? [];
  const { roleColors } = useAppearance();
  const looks = memberLooks(members.data, roles, roleColors, colors);
  const nameColors = memberColors(members.data, roles, roleColors, colors);
  if (members.isPending) {
    return (
      <View style={styles.root}>
        <ListSkeleton avatar rows={10} />
      </View>
    );
  }
  if (members.isError) {
    return (
      <View style={[styles.root, { padding: space.md }]}>
        <ErrorText>{errorText(members.error)}</ErrorText>
      </View>
    );
  }
  const toRow = (m: Member): Row => ({
    user: m.avatarUrl ? { ...m.user, avatarUrl: m.avatarUrl } : m.user,
    name: displayName(m),
    presence: m.presence,
    status: activeCustomStatus(m.customStatus)?.text ?? (m.presence === 'OFFLINE' ? undefined : activityText(m.activities)),
    look: looks.get(m.user.id),
    color: nameColors.get(m.user.id),
    badge: m.user.id === server?.ownerId ? t('members.owner') : undefined,
  });
  // Like the web: online members under their highest hoisted role, highest role first.
  const hoisted = roles.filter((r) => r.hoist && !r.isDefault).sort(byRoleRank);
  const groupOf = (m: Member) => hoisted.find((r) => m.roleIds.includes(r.id))?.id ?? null;
  const online = members.data.filter((m) => m.presence !== 'OFFLINE');
  const offline = members.data.filter((m) => m.presence === 'OFFLINE').map(toRow).sort(byName);
  const rest = online.filter((m) => groupOf(m) === null).map(toRow).sort(byName);
  return (
    <Panel
      serverId={serverId}
      title={t('members.title')}
      onClose={onClose}
      sections={[
        ...hoisted.map((role) => {
          const data = online.filter((m) => groupOf(m) === role.id).map(toRow).sort(byName);
          return { title: t('members.role', { name: role.name, count: data.length }), data };
        }),
        { title: t('members.online', { count: rest.length }), data: rest },
        { title: t('members.offline', { count: offline.length }), data: offline },
      ].filter((s) => s.data.length > 0)}
    />
  );
}

// DMs carry no presence for recipients; friends show theirs from the friends list. A group's owner adds and removes people.
export function DmMembers({
  users,
  nameOf,
  dm,
  onClose,
}: {
  users: PublicUser[];
  nameOf: (user: PublicUser) => string;
  dm?: DmChannel | undefined;
  onClose?: () => void;
}) {
  const colors = useColors();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const relationships = useRelationships().data;
  const group = dm?.type === 'GROUP_DM' ? dm : undefined;
  const isOwner = !!group && group.ownerId === me.id;

  const remove = (channel: DmChannel, user: PublicUser) =>
    Alert.alert(t('voiceExtras.dm.removeTitle'), t('voiceExtras.dm.removeMessage', { name: displayNameOf(user) }), [
      { text: t('actions.cancel'), style: 'cancel' },
      {
        text: t('voiceExtras.dm.remove'),
        style: 'destructive',
        onPress: () =>
          api<void>(`/api/dms/${channel.id}/recipients/${user.id}`, { method: 'DELETE' }).then(
            () => queryClient.invalidateQueries({ queryKey: dmsKey }),
            (err: unknown) => Alert.alert(t('voiceExtras.dm.removeTitle'), errorText(err)),
          ),
      },
    ]);
  const leave = (channel: DmChannel) =>
    Alert.alert(t('dmMenu.leave'), t('dmMenu.leaveConfirm', { name: dmName(channel, me.id) }), [
      { text: t('actions.cancel'), style: 'cancel' },
      {
        text: t('dmMenu.leave'),
        style: 'destructive',
        onPress: () => leaveGroupDm(channel.id, me.id).catch((err: unknown) => Alert.alert(t('dmMenu.leave'), errorText(err))),
      },
    ]);

  const rows = users
    .map((user): Row => {
      const friend = relationships?.find((r) => r.user.id === user.id && r.type === 'FRIEND');
      return {
        user,
        name: nameOf(user),
        presence: friend ? (friend.presence?.presence ?? 'OFFLINE') : undefined,
        status: friend ? (activeCustomStatus(friend.presence?.customStatus)?.text ?? activityText(friend.presence?.activities)) : undefined,
        badge: group?.ownerId === user.id ? t('voiceExtras.dm.owner') : undefined,
        trailing: isOwner && group && user.id !== me.id && (
          <IconButton icon="userMinus" label={t('voiceExtras.dm.removePerson', { name: displayNameOf(user) })} color={colors.muted} onPress={() => remove(group, user)} />
        ),
      };
    })
    .sort(byName);
  return (
    <Panel
      serverId={null}
      title={t('members.recipients')}
      onClose={onClose}
      sections={[{ title: t('dm.memberCount', { count: users.length }), data: rows }]}
      header={
        isOwner && group && group.recipients.length < DM_GROUP_MAX_MEMBERS ? (
          <Button title={t('voiceExtras.dm.addPeople')} variant="secondary" onPress={() => router.push({ pathname: '/new-dm', params: { dmId: group.id } })} />
        ) : undefined
      }
      footer={group ? <Button title={t('dmMenu.leave')} variant="danger" onPress={() => leave(group)} /> : undefined}
    />
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.surface },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.xs,
    minHeight: 56,
  },
  title: { flex: 1, color: colors.text, fontSize: 18, fontFamily: fonts.bold },
  section: {
    color: colors.faint,
    fontSize: font.xs,
    fontFamily: fonts.bold,
    letterSpacing: 0.5,
    paddingHorizontal: space.sm,
    paddingTop: space.lg,
    paddingBottom: space.sm,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 52, paddingHorizontal: space.md, backgroundColor: colors.base },
  rowFirst: { borderTopLeftRadius: radius.card, borderTopRightRadius: radius.card, paddingTop: space.xs },
  rowLast: { borderBottomLeftRadius: radius.card, borderBottomRightRadius: radius.card, paddingBottom: space.xs },
  rowBody: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: space.md },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  name: { color: colors.text, fontSize: font.base, fontFamily: fonts.medium, flexShrink: 1 },
  status: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.regular },
  header: { paddingTop: space.md },
  footer: { paddingTop: space.xl },
}));
