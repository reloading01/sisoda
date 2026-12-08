import { displayNameOf, FRIEND_REQUEST_NOTE_MAX, usernameSchema, type FriendActivity, type Relationship } from '@sisoda/shared';
import { router } from 'expo-router';
import { Fragment, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Alert } from '../../dialog';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { errorText, useCurrentUser } from '../../api';
import { ScreenHeader } from '../../components/ScreenHeader';
import { Avatar, Button, EmptyState, ErrorText, Icon, IconButton, ListSkeleton, MentionBadge, withHaptics, type IconName } from '../../components/ui';
import { issueMessage, upper } from '../../i18n';
import { openLocation } from '../../navigation';
import { openVoiceChannel } from '../../components/Navigator';
import { activityText, activeCustomStatus } from '../../profile';
import { openProfile, openUserMenu } from '../../sheets';
import { useServers } from '../../servers';
import { acceptFriend, dmName, openDm, removeFriend, sendFriendRequest, unblockUser, useDms, useFriendActivity, useRelationships } from '../../social';
import { font, fonts, makeStyles, radius, space, useColors } from '../../theme';
import { startCall } from '../../voice/calls';

type Tab = 'online' | 'all' | 'pending' | 'blocked';
const tabs: Tab[] = ['online', 'all', 'pending', 'blocked'];

function ActivityLine({ activity }: { activity: FriendActivity }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const server = useServers().data?.find((s) => s.id === activity.serverId);
  const dm = useDms().data?.find((c) => c.id === activity.channelId);
  const label = activity.serverId
    ? server
      ? `${server.name} · ${activity.channelName ?? ''}`
      : (activity.channelName ?? '')
    : dm
      ? t('voiceExtras.friends.inCallWith', { name: dmName(dm, me.id) })
      : t('voiceExtras.friends.inCall');
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => openVoiceChannel(activity.serverId, { id: activity.channelId, name: activity.channelName ?? label, type: activity.stage ? 'STAGE' : 'VOICE' })}
      style={({ pressed }) => [styles.activityLine, pressed && { opacity: 0.7 }]}
    >
      <Icon name="speaker" size={14} color={colors.success} />
      <Text numberOfLines={1} style={styles.activityText}>
        {label}
      </Text>
    </Pressable>
  );
}

// Friends in a voice channel or with a status message, voice first.
function ActiveNow({ friends }: { friends: Relationship[] }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const activity = useFriendActivity();
  const byUser = new Map(activity.data?.map((a) => [a.userId, a]));
  const active = friends
    .map((r) => ({ relationship: r, voice: byUser.get(r.user.id), status: activeCustomStatus(r.presence?.customStatus) }))
    .filter((a) => a.voice || a.status || a.relationship.presence?.activities.length)
    .sort((a, b) => Number(!!b.voice) - Number(!!a.voice));
  if (activity.isError) return <ErrorText>{errorText(activity.error)}</ErrorText>;
  if (active.length === 0) return null;
  return (
    <View style={styles.active}>
      <Text style={styles.count}>{upper(t('voiceExtras.friends.activeNow'))}</Text>
      <View style={styles.activeCard}>
        {active.map(({ relationship: r, voice, status }, i) => (
          <Fragment key={r.user.id}>
            {i > 0 && <View style={styles.activeDivider} />}
            <Pressable
              accessibilityRole="button"
              onPress={() => openProfile(r.user.id, null)}
              onLongPress={withHaptics(() => openUserMenu(r.user, null))}
              style={({ pressed }) => [styles.activeRow, pressed && { backgroundColor: colors.hover }]}
            >
              <Avatar user={r.user} size={36} presence={r.presence?.presence ?? 'OFFLINE'} ring={colors.raised} />
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text numberOfLines={1} style={styles.name}>
                  {r.nickname ?? displayNameOf(r.user)}
                </Text>
                {(status?.text ?? activityText(r.presence?.activities)) && (
                  <Text numberOfLines={1} style={styles.sub}>
                    {status?.text ?? activityText(r.presence?.activities)}
                  </Text>
                )}
                {voice && <ActivityLine activity={voice} />}
              </View>
            </Pressable>
          </Fragment>
        ))}
      </View>
    </View>
  );
}

function RowButton({ icon, label, onPress, tone }: { icon: IconName; label: string; onPress: () => void; tone?: 'accept' | 'danger' }) {
  const colors = useColors();
  return (
    <IconButton
      icon={icon}
      label={label}
      onPress={onPress}
      filled
      diameter={38}
      size={18}
      color={tone === 'accept' ? colors.success : tone === 'danger' ? colors.danger : colors.text}
    />
  );
}

export default function Friends() {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const me = useCurrentUser();
  const relationships = useRelationships();
  // Nobody online would open on an empty tab, so it starts on everyone then.
  const [tab, setTab] = useState<Tab>(() =>
    relationships.data?.some((r) => r.type === 'FRIEND' && r.presence && r.presence.presence !== 'OFFLINE') === false ? 'all' : 'online',
  );
  const [username, setUsername] = useState('');
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<{ text: string; error: boolean } | null>(null);
  const [query, setQuery] = useState('');

  const all = relationships.data ?? [];
  const pending = all.filter((r) => r.type === 'INCOMING' || r.type === 'OUTGOING');
  const incoming = pending.filter((r) => r.type === 'INCOMING').length;
  const needle = query.trim().toLocaleLowerCase('tr-TR');
  const inTab = all
    .filter((r) =>
      tab === 'online'
        ? r.type === 'FRIEND' && r.presence && r.presence.presence !== 'OFFLINE'
        : tab === 'all'
          ? r.type === 'FRIEND'
          : tab === 'pending'
            ? r.type === 'INCOMING' || r.type === 'OUTGOING'
            : r.type === 'BLOCKED',
    )
    .sort((a, b) => displayNameOf(a.user).localeCompare(displayNameOf(b.user), 'tr'));
  const shown = needle
    ? inTab.filter((r) => r.user.username.includes(needle) || displayNameOf(r.user).toLocaleLowerCase('tr-TR').includes(needle))
    : inTab;
  const friends = all.filter((r) => r.type === 'FRIEND');

  const act = (action: () => Promise<unknown>) =>
    action().catch((err: unknown) => Alert.alert(t('friends.title'), errorText(err)));

  const send = async () => {
    const parsed = usernameSchema.safeParse(username);
    if (!parsed.success) {
      setResult({ text: issueMessage(parsed.error.issues[0]?.message ?? ''), error: true });
      return;
    }
    setSending(true);
    setResult(null);
    try {
      const relationship = await sendFriendRequest(parsed.data, note);
      setUsername('');
      setNote('');
      setResult({ text: t(relationship.type === 'FRIEND' ? 'friends.nowFriends' : 'friends.requestSent', { name: displayNameOf(relationship.user) }), error: false });
    } catch (err) {
      setResult({ text: errorText(err), error: true });
    } finally {
      setSending(false);
    }
  };

  const message = (r: Relationship) =>
    act(async () => {
      const channel = await openDm([r.user.id]);
      openLocation({ serverId: null, channelId: channel.id });
      router.dismissTo('/');
    });

  const call = (r: Relationship) =>
    act(async () => {
      const channel = await openDm([r.user.id]);
      startCall(channel, me.id, false);
      router.push('/voice');
    });

  const subtitle = (r: Relationship) => {
    if (r.type === 'INCOMING') return t('friends.incoming');
    if (r.type === 'OUTGOING') return t('friends.outgoing');
    if (r.type === 'BLOCKED') return t('friends.blocked');
    return (
      activeCustomStatus(r.presence?.customStatus)?.text ?? activityText(r.presence?.activities) ?? t(`presence.${r.presence?.presence ?? 'OFFLINE'}`)
    );
  };

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <ScreenHeader title={t('friends.title')} />
      <View style={styles.add}>
        <Text style={styles.addTitle}>{t('friends.addTitle')}</Text>
        <View style={styles.addRow}>
          <TextInput
            value={username}
            onChangeText={(value) => {
              setUsername(value);
              setResult(null);
            }}
            placeholder={t('friends.addPlaceholder')}
            placeholderTextColor={colors.faint}
            selectionColor={colors.accent}
            cursorColor={colors.accent}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="send"
            onSubmitEditing={() => void send()}
            accessibilityLabel={t('friends.addPlaceholder')}
            style={styles.addInput}
          />
          <Button title={t('friends.send')} busy={sending} disabled={username.trim().length === 0} onPress={() => void send()} />
        </View>
        <TextInput
          value={note}
          onChangeText={setNote}
          maxLength={FRIEND_REQUEST_NOTE_MAX}
          placeholder={t('looks.requestNote.placeholder')}
          placeholderTextColor={colors.faint}
          selectionColor={colors.accent}
          cursorColor={colors.accent}
          accessibilityLabel={t('looks.requestNote.label')}
          style={styles.addInput}
        />
        {result && (result.error ? <ErrorText>{result.text}</ErrorText> : <Text style={styles.ok}>{result.text}</Text>)}
      </View>

      <View style={styles.tabs} accessibilityRole="tablist">
        {tabs.map((value) => (
          <Pressable
            key={value}
            accessibilityRole="tab"
            accessibilityState={{ selected: tab === value }}
            onPress={() => setTab(value)}
            style={[styles.tab, tab === value && styles.tabActive]}
          >
            <Text style={[styles.tabText, tab === value && styles.tabTextActive]}>{t(`friends.tabs.${value}`)}</Text>
            {value === 'pending' && incoming > 0 && <MentionBadge count={incoming} />}
          </Pressable>
        ))}
      </View>

      {relationships.isPending ? (
        <ListSkeleton avatar rows={6} />
      ) : relationships.isError ? (
        <View style={{ padding: space.lg }}>
          <ErrorText>{errorText(relationships.error)}</ErrorText>
        </View>
      ) : (
        <FlatList
          showsVerticalScrollIndicator={false}
          data={shown}
          keyExtractor={(r) => r.user.id}
          contentContainerStyle={{ paddingHorizontal: space.sm, paddingBottom: insets.bottom + space.lg, flexGrow: 1 }}
          keyboardShouldPersistTaps="handled"
          ListHeaderComponent={
            <>
              {tab === 'online' && <ActiveNow friends={friends} />}
              {inTab.length > 0 && (
                <View style={styles.filter}>
                  <Icon name="search" size={16} color={colors.faint} />
                  <TextInput
                    value={query}
                    onChangeText={setQuery}
                    placeholder={t('voiceExtras.friends.search')}
                    placeholderTextColor={colors.faint}
                    selectionColor={colors.accent}
                    cursorColor={colors.accent}
                    autoCapitalize="none"
                    autoCorrect={false}
                    accessibilityLabel={t('voiceExtras.friends.search')}
                    style={styles.filterInput}
                  />
                </View>
              )}
              {shown.length > 0 && <Text style={styles.count}>{upper(t(`friends.counts.${tab}`, { count: shown.length }))}</Text>}
            </>
          }
          ListEmptyComponent={
            inTab.length > 0 ? (
              <EmptyState title={t('voiceExtras.friends.noMatch')} />
            ) : (
              <EmptyState
                title={t(`friends.empty.${tab}Title`)}
                text={t(`friends.empty.${tab}`)}
                action={tab === 'online' && friends.length > 0 ? <Button title={t('voiceExtras.friends.showAll')} variant="secondary" onPress={() => setTab('all')} /> : undefined}
              />
            )
          }
          renderItem={({ item: r }) => (
            <Pressable
              onPress={() => openProfile(r.user.id, null)}
              onLongPress={withHaptics(() => openUserMenu(r.user, null))}
              accessibilityLabel={r.nickname ?? displayNameOf(r.user)}
              style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.hover }]}
            >
              <Avatar user={r.user} size={40} presence={r.type === 'FRIEND' ? (r.presence?.presence ?? 'OFFLINE') : undefined} ring={colors.base} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={styles.name}>
                  {r.nickname ?? displayNameOf(r.user)}
                </Text>
                <Text numberOfLines={1} style={styles.sub}>
                  {subtitle(r)}
                </Text>
                {r.note && (
                  <Text numberOfLines={2} style={styles.sub}>
                    {t('looks.requestNote.shown', { note: r.note })}
                  </Text>
                )}
              </View>
              {r.type === 'FRIEND' && (
                <>
                  <RowButton icon="chat" label={t('friends.message')} onPress={() => void message(r)} />
                  <RowButton icon="phone" label={t('voice.startVoiceCall')} onPress={() => void call(r)} />
                </>
              )}
              {r.type === 'INCOMING' && (
                <>
                  <RowButton icon="check" label={t('friends.accept')} tone="accept" onPress={() => void act(() => acceptFriend(r.user.id))} />
                  <RowButton icon="close" label={t('friends.decline')} tone="danger" onPress={() => void act(() => removeFriend(r.user.id))} />
                </>
              )}
              {r.type === 'OUTGOING' && (
                <RowButton icon="close" label={t('friends.cancel')} tone="danger" onPress={() => void act(() => removeFriend(r.user.id))} />
              )}
              {r.type === 'BLOCKED' && <RowButton icon="ban" label={t('friends.unblock')} onPress={() => void act(() => unblockUser(r.user.id))} />}
            </Pressable>
          )}
        />
      )}
    </View>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.base },
  add: { paddingHorizontal: space.lg, paddingTop: space.sm, paddingBottom: space.md, gap: space.sm },
  addTitle: { color: colors.text, fontSize: font.base, fontFamily: fonts.semibold },
  addRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  addInput: {
    flex: 1,
    minHeight: 48,
    backgroundColor: colors.field,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radius.xl,
    paddingHorizontal: space.md + 2,
    color: colors.text,
    fontSize: font.base,
    fontFamily: fonts.regular,
  },
  ok: { color: colors.success, fontSize: font.sm, fontFamily: fonts.medium },
  tabs: { flexDirection: 'row', gap: 2, marginHorizontal: space.lg, marginVertical: space.xs, padding: 3, borderRadius: radius.pill, backgroundColor: colors.surface },
  tab: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, paddingHorizontal: space.xs, minHeight: 34, borderRadius: radius.pill },
  tabActive: { backgroundColor: colors.raised },
  tabText: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.semibold },
  tabTextActive: { color: colors.text },
  count: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5, paddingHorizontal: space.sm, paddingVertical: space.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 60, paddingHorizontal: space.sm, borderRadius: radius.lg },
  name: { color: colors.text, fontSize: font.base, fontFamily: fonts.semibold },
  sub: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.regular },
  active: { paddingTop: space.xs, paddingBottom: space.sm },
  activeCard: { borderRadius: radius.card, backgroundColor: colors.raised, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  activeRow: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md, minHeight: 56, paddingHorizontal: space.md, paddingVertical: space.sm },
  activeDivider: { height: StyleSheet.hairlineWidth, marginLeft: space.md + 36 + space.md, backgroundColor: colors.border },
  activityLine: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 28, alignSelf: 'flex-start', maxWidth: '100%' },
  activityText: { flexShrink: 1, color: colors.success, fontSize: font.xs, fontFamily: fonts.medium },
  filter: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    marginHorizontal: space.xs,
    marginTop: space.xs,
    paddingHorizontal: space.md + 2,
    borderRadius: radius.pill,
    backgroundColor: colors.field,
    borderWidth: 1,
    borderColor: colors.border,
  },
  filterInput: { flex: 1, minHeight: 44, color: colors.text, fontSize: font.base, fontFamily: fonts.regular },
}));
