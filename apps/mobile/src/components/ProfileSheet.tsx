import { displayNameOf, isTextChannelType, type PublicUser, type ServerDetailResponse, type UserProfile } from '@sisoda/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { locale } from '../format';
import { Image, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Alert } from '../dialog';
import { api, errorText, queryClient, useCurrentUser } from '../api';
import { absoluteUrl } from '../config';
import { upper } from '../i18n';
import { openLocation } from '../navigation';
import { BirthdayLine } from './Rituals';
import { activeCustomStatus, presenceOf } from '../profile';
import { channelGroups, serverKeys, useMembers, useServer, useServers } from '../servers';
import { closeProfile, openProfile, openUserMenu, profileSheet } from '../sheets';
import { acceptFriend, blockUser, openDm, removeFriend, sendFriendRequest, unblockUser, useRelationships } from '../social';
import { font, fonts, makeStyles, radius, space, tintOf, useColors } from '../theme';
import { startCall } from '../voice/calls';
import { Markdown } from './Markdown';
import { Avatar, BotBadge, Button, ErrorText, Icon, IconButton, ListSkeleton, openWeb, ServerIcon, Sheet, SheetGroup, SheetItem, withHaptics } from './ui';

const noUsers = new Map();
const noteMax = 256;
const dateOf = (value: string) => new Date(value).toLocaleDateString(locale(), { day: 'numeric', month: 'long', year: 'numeric' });

const hostOf = (url: string) => new URL(url).hostname;

// Opens the server on its first text channel the viewer can see.
async function openServer(serverId: string) {
  const server = await queryClient.fetchQuery({
    queryKey: serverKeys.detail(serverId),
    queryFn: async () => (await api<ServerDetailResponse>(`/api/servers/${serverId}`)).server,
  });
  const channel = channelGroups(server)
    .flatMap((group) => group.channels)
    .find((c) => isTextChannelType(c.type));
  closeProfile();
  if (channel) openLocation({ serverId, channelId: channel.id });
  router.dismissTo('/');
}

// Saved when the field loses focus or the sheet closes while it is being edited.
function NoteField({ userId, note }: { userId: string; note: string | null }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const [value, setValue] = useState(note ?? '');
  const pending = useRef({ value: note ?? '', saved: note ?? '' });
  pending.current.value = value;
  const save = useMutation({
    mutationFn: (next: string) => api<{ note: string | null }>(`/api/users/${userId}/note`, { method: 'PUT', body: { note: next } }),
    onSuccess: ({ note: saved }) =>
      queryClient.setQueriesData<UserProfile>({ queryKey: ['profile', userId] }, (profile) => profile && { ...profile, note: saved }),
    onError: (err) => console.error('Saving the note failed', err),
  });
  const { mutate } = save;
  const saveIfChanged = () => {
    const { value: next, saved } = pending.current;
    if (next.trim() === saved) return;
    pending.current.saved = next.trim();
    mutate(next);
  };
  const saveOnUnmount = useRef(saveIfChanged);
  saveOnUnmount.current = saveIfChanged;
  useEffect(() => () => saveOnUnmount.current(), []);
  return (
    <View style={styles.section}>
      <Text style={styles.label}>{upper(t('voiceExtras.profile.note'))}</Text>
      <TextInput
        value={value}
        onChangeText={setValue}
        onBlur={saveIfChanged}
        multiline
        maxLength={noteMax}
        placeholder={t('voiceExtras.profile.notePlaceholder')}
        placeholderTextColor={colors.faint}
        selectionColor={colors.accent}
        cursorColor={colors.accent}
        accessibilityLabel={t('voiceExtras.profile.note')}
        style={styles.note}
      />
      {save.error && <ErrorText>{errorText(save.error)}</ErrorText>}
    </View>
  );
}

type Tab = 'friends' | 'servers';

// Shared friends and servers; on your own profile, all of yours.
function PeopleAndServers({ friends, servers, self }: { friends: PublicUser[]; servers: { id: string; name: string; iconUrl: string | null }[]; self: boolean }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const [tab, setTab] = useState<Tab>(friends.length === 0 && servers.length > 0 ? 'servers' : 'friends');
  const count = { friends: friends.length, servers: servers.length };
  return (
    <View style={styles.card}>
      <View style={styles.tabs} accessibilityRole="tablist">
        {(['friends', 'servers'] as const).map((key) => (
          <Pressable
            key={key}
            accessibilityRole="tab"
            accessibilityState={{ selected: tab === key }}
            onPress={() => setTab(key)}
            style={[styles.tab, tab === key && styles.tabOn]}
          >
            <Text numberOfLines={1} style={[styles.tabText, tab === key && styles.tabTextOn]}>
              {t(`voiceExtras.profile.${self ? 'ownTabs' : 'tabs'}.${key}`)}
            </Text>
            <Text style={styles.tabCount}>{count[key]}</Text>
          </Pressable>
        ))}
      </View>
      {tab === 'friends' &&
        (friends.length === 0 ? (
          <Text style={styles.empty}>{t(self ? 'voiceExtras.profile.emptyOwnFriends' : 'voiceExtras.profile.emptyFriends')}</Text>
        ) : (
          friends.map((u) => (
            <Pressable
              key={u.id}
              accessibilityRole="button"
              onPress={() => openProfile(u.id, null)}
              onLongPress={withHaptics(() => openUserMenu(u, null))}
              style={({ pressed }) => [styles.mutual, pressed && { opacity: 0.7 }]}
            >
              <Avatar user={u} size={32} ring={colors.base} />
              <Text numberOfLines={1} style={styles.value}>
                {displayNameOf(u)}
              </Text>
            </Pressable>
          ))
        ))}
      {tab === 'servers' &&
        (servers.length === 0 ? (
          <Text style={styles.empty}>{t(self ? 'voiceExtras.profile.emptyOwnServers' : 'voiceExtras.profile.emptyServers')}</Text>
        ) : (
          servers.map((s) => (
            <Pressable
              key={s.id}
              accessibilityRole="button"
              onPress={() => openServer(s.id).catch((err: unknown) => Alert.alert(s.name, errorText(err)))}
              style={({ pressed }) => [styles.mutual, pressed && { opacity: 0.7 }]}
            >
              <ServerIcon server={s} size={32} />
              <Text numberOfLines={1} style={styles.value}>
                {s.name}
              </Text>
            </Pressable>
          ))
        ))}
    </View>
  );
}

function ProfileBody({ userId, serverId }: { userId: string; serverId: string | null }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const profile = useQuery({
    queryKey: ['profile', userId, serverId],
    queryFn: () => api<UserProfile>(`/api/users/${userId}/profile${serverId ? `?serverId=${serverId}` : ''}`),
  });
  const server = useServer(serverId).data;
  const member = useMembers(serverId).data?.find((m) => m.user.id === userId);
  const relationships = useRelationships().data;
  const relationship = relationships?.find((r) => r.user.id === userId);
  const ownServers = useServers().data;

  if (profile.isPending) return <ListSkeleton avatar rows={4} />;
  if (profile.isError) {
    return (
      <View style={{ padding: space.xl }}>
        <ErrorText>{errorText(profile.error)}</ErrorText>
      </View>
    );
  }
  const p = profile.data;
  const self = userId === me.id;
  const name = p.member?.nickname ?? relationship?.nickname ?? displayNameOf(p.user);
  const shownUser = (member?.avatarUrl ?? p.member?.avatarUrl) ? { ...p.user, avatarUrl: member?.avatarUrl ?? p.member?.avatarUrl ?? null } : p.user;
  const about = p.member?.about ?? p.about;
  const activities = member?.activities ?? relationship?.presence?.activities ?? p.activities;
  const roles = (server?.roles ?? []).filter((r) => p.member?.roleIds.includes(r.id) && !r.isDefault).sort((a, b) => b.position - a.position);
  const presence = member?.presence ?? (relationship?.type === 'FRIEND' ? relationship.presence?.presence : undefined);
  const custom = activeCustomStatus(member?.customStatus ?? relationship?.presence?.customStatus ?? (self ? me.customStatus : null));

  const run = (action: () => Promise<unknown>) => action().catch((err: unknown) => Alert.alert(name, errorText(err)));
  const message = () =>
    run(async () => {
      const channel = await openDm([userId]);
      closeProfile();
      openLocation({ serverId: null, channelId: channel.id });
      router.dismissTo('/');
    });
  const call = (video: boolean) =>
    run(async () => {
      const channel = await openDm([userId]);
      closeProfile();
      startCall(channel, me.id, video);
      router.push('/voice');
    });
  const confirmBlock = () =>
    Alert.alert(t('profile.block'), t('profile.blockConfirm', { name }), [
      { text: t('actions.cancel'), style: 'cancel' },
      { text: t('profile.block'), style: 'destructive', onPress: () => void run(() => blockUser(userId)) },
    ]);

  return (
    <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: space.md }}>
      <View style={[styles.banner, p.bannerUrl && styles.bannerImage, { backgroundColor: p.bannerColor ?? p.theme?.primary ?? tintOf(p.user.username) }]}>
        {p.bannerUrl && <Image source={{ uri: absoluteUrl(p.bannerUrl) }} style={StyleSheet.absoluteFill} />}
        <View style={styles.more}>
          <IconButton icon="more" label={t('userMenu.more')} overlay onPress={() => openUserMenu(p.user, serverId)} />
        </View>
      </View>
      <View style={styles.head}>
        <View style={styles.avatar}>
          <Avatar user={shownUser} size={88} presence={self ? presenceOf(me.status) : presence} ring={colors.surface} />
        </View>
        <View style={styles.nameRow}>
          <Text numberOfLines={2} style={styles.name}>
            {name}
          </Text>
          {p.user.bot && <BotBadge />}
        </View>
        <Text style={styles.handle}>
          @{p.user.username}
          {p.pronouns ? `  ·  ${p.pronouns}` : ''}
        </Text>
        {custom && <Text style={styles.custom}>{custom.text}</Text>}
        {p.badges.length > 0 && (
          <View style={styles.roles} accessibilityLabel={t('looks.badges.title')}>
            {p.badges.map((badge) => (
              <View key={badge} style={styles.role}>
                <Text style={styles.roleText}>{t(`looks.badges.${badge}`)}</Text>
              </View>
            ))}
          </View>
        )}
      </View>

      {self ? (
        <View style={styles.quick}>
          <View style={{ flex: 1 }}>
            <Button
              title={t('profile.edit')}
              icon="pencil"
              onPress={() => {
                closeProfile();
                router.push('/profile');
              }}
            />
          </View>
        </View>
      ) : (
        !p.user.bot && (
          <View style={styles.quick}>
            <View style={{ flex: 1 }}>
              <Button title={t('profile.message')} icon="chat" onPress={() => void message()} />
            </View>
            {relationship?.type === 'FRIEND' && (
              <>
                <IconButton icon="phone" label={t('voice.startVoiceCall')} filled diameter={48} size={20} color={colors.text} onPress={() => void call(false)} />
                <IconButton icon="video" label={t('voice.startVideoCall')} filled diameter={48} size={20} color={colors.text} onPress={() => void call(true)} />
              </>
            )}
          </View>
        )
      )}

      <View style={styles.card}>
        {(p.deactivated || p.restricted) && (
          <View style={styles.section}>
            {p.deactivated && <Text style={[styles.label, { color: colors.warning }]}>{upper(t('security.deactivate.badge'))}</Text>}
            {p.restricted && <Text style={{ color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular }}>{t('security.privacy.hidden')}</Text>}
          </View>
        )}
        {activities.map((activity) => (
          <View key={activity.type} style={styles.section}>
            <Text style={styles.label}>{upper(t(activity.type === 'PLAYING' ? 'looks.activity.playing' : 'looks.activity.listening'))}</Text>
            {activity.type === 'PLAYING' ? (
              <Text style={styles.value}>{activity.name}</Text>
            ) : (
              <Pressable
                accessibilityRole={activity.url ? 'link' : undefined}
                disabled={!activity.url}
                onPress={() => activity.url && openWeb(activity.url)}
                style={({ pressed }) => pressed && { opacity: 0.7 }}
              >
                <Text style={[styles.value, { fontFamily: fonts.semibold }]}>{activity.track}</Text>
                <Text style={styles.linkHost}>{activity.artists}</Text>
              </Pressable>
            )}
          </View>
        ))}
        {about && (
          <View style={styles.section}>
            <Text style={styles.label}>{upper(t('profile.about'))}</Text>
            <Markdown content={about} users={noUsers} />
          </View>
        )}
        {p.links.length > 0 && (
          <View style={styles.section}>
            <Text style={styles.label}>{upper(t('voiceExtras.profile.links'))}</Text>
            {p.links.map((link, i) => (
              <Pressable
                key={i}
                accessibilityRole="link"
                accessibilityLabel={`${link.label}, ${hostOf(link.url)}`}
                onPress={() => openWeb(link.url)}
                style={({ pressed }) => [styles.link, pressed && { opacity: 0.7 }]}
              >
                <Icon name="link" size={16} color={colors.muted} />
                <Text numberOfLines={1} style={styles.linkLabel}>
                  {link.label}
                </Text>
                <Text numberOfLines={1} style={styles.linkHost}>
                  {hostOf(link.url)}
                </Text>
              </Pressable>
            ))}
          </View>
        )}
        {p.connections.length > 0 && (
          <View style={styles.section}>
            <Text style={styles.label}>{upper(t('looks.connections.section'))}</Text>
            {p.connections.map((connection) => (
              <Pressable
                key={connection.provider}
                accessibilityRole={connection.url ? 'link' : undefined}
                disabled={!connection.url}
                onPress={() => connection.url && openWeb(connection.url)}
                style={({ pressed }) => [styles.link, pressed && { opacity: 0.7 }]}
              >
                <Text style={styles.linkHost}>{t(`looks.connections.providers.${connection.provider}`)}</Text>
                <Text numberOfLines={1} style={styles.linkLabel}>
                  {connection.name}
                </Text>
              </Pressable>
            ))}
          </View>
        )}
        {roles.length > 0 && (
          <View style={styles.section}>
            <Text style={styles.label}>{upper(t('profile.roles'))}</Text>
            <View style={styles.roles}>
              {roles.map((role) => (
                <View key={role.id} style={styles.role}>
                  <View style={[styles.roleDot, { backgroundColor: role.color ?? colors.faint }]} />
                  <Text style={styles.roleText}>{role.name}</Text>
                </View>
              ))}
            </View>
          </View>
        )}
        <View style={styles.section}>
          <Text style={styles.label}>{upper(t('profile.memberSince'))}</Text>
          <Text style={styles.value}>{t('voiceExtras.profile.sisoda', { date: dateOf(p.createdAt) })}</Text>
          {p.member && server && <Text style={styles.value}>{t('voiceExtras.profile.joinedServer', { server: server.name, date: dateOf(p.member.joinedAt) })}</Text>}
          {p.friendSince && <Text style={styles.value}>{t('voiceExtras.profile.friendsSince', { date: dateOf(p.friendSince) })}</Text>}
          <BirthdayLine birthday={p.birthday} />
        </View>
        {!self && <NoteField key={userId} userId={userId} note={p.note} />}
      </View>

      <PeopleAndServers
        self={self}
        friends={self ? (relationships?.filter((r) => r.type === 'FRIEND').map((r) => r.user) ?? []) : p.mutualFriends}
        servers={self ? (ownServers ?? []) : p.mutualServers}
      />

      {!self && !p.user.bot && (
        <SheetGroup>
          {!relationship && <SheetItem icon="userPlus" label={t('profile.addFriend')} onPress={() => void run(() => sendFriendRequest(p.user.username))} />}
          {relationship?.type === 'INCOMING' && <SheetItem icon="check" label={t('friends.accept')} onPress={() => void run(() => acceptFriend(userId))} />}
          {relationship?.type === 'OUTGOING' && <SheetItem icon="close" label={t('friends.cancel')} onPress={() => void run(() => removeFriend(userId))} />}
          {relationship?.type === 'FRIEND' && (
            <SheetItem
              icon="close"
              label={t('friends.remove')}
              danger
              onPress={() =>
                Alert.alert(t('friends.remove'), t('friends.removeConfirm', { name }), [
                  { text: t('actions.cancel'), style: 'cancel' },
                  { text: t('friends.remove'), style: 'destructive', onPress: () => void run(() => removeFriend(userId)) },
                ])
              }
            />
          )}
          {relationship?.type === 'BLOCKED' ? (
            <SheetItem icon="ban" label={t('friends.unblock')} onPress={() => void run(() => unblockUser(userId))} />
          ) : (
            <SheetItem icon="ban" label={t('profile.block')} danger onPress={confirmBlock} />
          )}
          <SheetItem
            icon="flag"
            label={t('report.user')}
            danger
            onPress={() => {
              closeProfile();
              router.push({ pathname: '/report', params: { userId, ...(serverId && { serverId }) } });
            }}
          />
        </SheetGroup>
      )}
    </ScrollView>
  );
}

// Mounted once in the signed-in layout.
export function ProfileSheet() {
  const current = profileSheet.use();
  return (
    <Sheet visible={current !== null} onClose={closeProfile}>
      <View style={{ maxHeight: 640 }}>{current && <ProfileBody userId={current.userId} serverId={current.serverId} />}</View>
    </Sheet>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  banner: { height: 104, marginHorizontal: space.md, borderRadius: radius.card, overflow: 'hidden', opacity: 0.9 },
  bannerImage: { height: 'auto', aspectRatio: 5 / 2, opacity: 1 },
  more: { position: 'absolute', top: space.sm, right: space.sm, borderRadius: 20, backgroundColor: colors.scrim },
  head: { paddingHorizontal: space.xl, marginTop: -48, gap: 2 },
  avatar: { alignSelf: 'flex-start', borderRadius: 50, borderWidth: 6, borderColor: colors.surface, marginBottom: space.xs },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  name: { flexShrink: 1, color: colors.text, fontSize: 22, fontFamily: fonts.bold },
  handle: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular },
  custom: { color: colors.text, fontSize: font.sm, fontFamily: fonts.regular, marginTop: space.xs },
  quick: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.lg, marginTop: space.lg },
  card: { marginHorizontal: space.md, marginTop: space.md, backgroundColor: colors.base, borderRadius: radius.card, padding: space.lg, gap: space.lg },
  section: { gap: 6 },
  label: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5 },
  value: { flexShrink: 1, color: colors.text, fontSize: font.sm, fontFamily: fonts.regular },
  roles: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  role: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: colors.raised, borderRadius: radius.pill, paddingLeft: space.sm, paddingRight: 10, paddingVertical: 4 },
  roleDot: { width: 10, height: 10, borderRadius: 5 },
  roleText: { color: colors.text, fontSize: font.xs, fontFamily: fonts.medium },
  mutual: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 48 },
  link: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 40 },
  linkLabel: { flexShrink: 1, color: colors.text, fontSize: font.sm, fontFamily: fonts.semibold },
  linkHost: { flexShrink: 2, color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular },
  note: {
    minHeight: 44,
    color: colors.text,
    fontSize: font.sm,
    fontFamily: fonts.regular,
    paddingHorizontal: space.sm,
    paddingVertical: space.sm,
    borderRadius: radius.lg,
    backgroundColor: colors.field,
    textAlignVertical: 'top',
  },
  tabs: { flexDirection: 'row', gap: space.xs, padding: 3, borderRadius: radius.pill, backgroundColor: colors.surface },
  tab: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, minHeight: 36, borderRadius: radius.pill, paddingHorizontal: space.sm },
  tabOn: { backgroundColor: colors.raised },
  tabText: { flexShrink: 1, color: colors.muted, fontSize: font.sm, fontFamily: fonts.semibold },
  tabTextOn: { color: colors.text },
  tabCount: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.medium },
  empty: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, paddingVertical: space.sm },
}));
