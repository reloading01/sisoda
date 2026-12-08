import { displayNameOf, isTextChannelType } from '@sisoda/shared';
import { router } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Alert } from '../../dialog';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { errorText, useCurrentUser } from '../../api';
import { Avatar, EmptyState, Icon, IconButton, ServerIcon, type IconName } from '../../components/ui';
import { openLocation, type Location } from '../../navigation';
import { channelGroups, channelTypeIcons, useServerDetails, useServers } from '../../servers';
import { dmName, openDm, otherRecipients, useDms, useRelationships } from '../../social';
import { font, fonts, makeStyles, radius, space, squircle, useColors } from '../../theme';
import { isUnread, useUnread } from '../../unread';

interface Target {
  key: string;
  kind: 'server' | 'channel' | 'dm' | 'friend';
  label: string;
  detail?: string | undefined;
  icon: ReactNode;
  unread: boolean;
  go: () => Promise<void> | void;
}

const maxResults = 30;

// Higher is better; -1 = no match. Prefix beats substring beats a scattered subsequence (same as the web).
function score(query: string, text: string) {
  const t = text.toLocaleLowerCase('tr-TR');
  const index = t.indexOf(query);
  if (index === 0) return 1000 - t.length;
  if (index > 0) return 500 - index;
  let from = 0;
  let gaps = 0;
  for (const ch of query) {
    const found = t.indexOf(ch, from);
    if (found === -1) return -1;
    gaps += found - from;
    from = found + 1;
  }
  return 100 - gaps;
}

function KindIcon({ name }: { name: IconName }) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <View style={styles.kindIcon}>
      <Icon name={name} size={18} color={colors.muted} />
    </View>
  );
}

export default function QuickSwitcher() {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const me = useCurrentUser();
  const servers = useServers().data ?? [];
  const details = useServerDetails(servers.map((s) => s.id));
  const dms = useDms().data ?? [];
  const friends = useRelationships().data?.filter((r) => r.type === 'FRIEND') ?? [];
  const unread = useUnread().data;
  const [query, setQuery] = useState('');

  const isNew = (channelId: string) => isUnread(unread?.find((s) => s.channelId === channelId));
  const open = (location: Location) => () => {
    openLocation(location);
    router.dismissTo('/');
  };

  const targets: Target[] = [
    ...dms.map((dm) => {
      const other = dm.type === 'DM' ? otherRecipients(dm, me.id)[0] : undefined;
      const label = dmName(dm, me.id);
      return {
        key: `dm:${dm.id}`,
        kind: 'dm' as const,
        label,
        icon: other ? <Avatar user={other} size={32} ring={colors.base} /> : <ServerIcon server={{ name: label, iconUrl: null }} size={32} />,
        unread: isNew(dm.id),
        go: open({ serverId: null, channelId: dm.id }),
      };
    }),
    ...details.flatMap(({ data: server }) => {
      if (!server) return [];
      const channels = channelGroups(server).flatMap((group) => group.channels);
      const first = channels.find((c) => isTextChannelType(c.type));
      return [
        ...(first
          ? [
              {
                key: `server:${server.id}`,
                kind: 'server' as const,
                label: server.name,
                icon: <ServerIcon server={server} size={32} />,
                unread: false,
                go: open({ serverId: server.id, channelId: first.id }),
              },
            ]
          : []),
        ...channels.map((channel) => ({
          key: `channel:${channel.id}`,
          kind: 'channel' as const,
          label: channel.name,
          detail: server.name,
          icon: <KindIcon name={channelTypeIcons[channel.type]} />,
          unread: isNew(channel.id),
          go: open({ serverId: server.id, channelId: channel.id }),
        })),
      ];
    }),
    ...friends.map((friend) => ({
      key: `friend:${friend.user.id}`,
      kind: 'friend' as const,
      label: displayNameOf(friend.user),
      detail: friend.user.displayName ? friend.user.username : undefined,
      icon: <Avatar user={friend.user} size={32} presence={friend.presence?.presence ?? 'OFFLINE'} ring={colors.base} />,
      unread: false,
      go: async () => {
        const channel = await openDm([friend.user.id]);
        openLocation({ serverId: null, channelId: channel.id });
        router.dismissTo('/');
      },
    })),
  ];

  const needle = query.trim().toLocaleLowerCase('tr-TR');
  const results = needle
    ? targets
        .map((target) => ({ target, score: score(needle, target.label) }))
        .filter((r) => r.score >= 0)
        .sort((a, b) => b.score - a.score)
        .map((r) => r.target)
        .slice(0, maxResults)
    : [...targets.filter((target) => target.unread), ...targets.filter((target) => !target.unread)].slice(0, maxResults);

  const go = (target: Target) =>
    Promise.resolve(target.go()).catch((err: unknown) => Alert.alert(t('voiceExtras.switcher.title'), errorText(err)));

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <IconButton icon="close" label={t('actions.close')} color={colors.text} onPress={() => router.back()} />
        <View style={styles.search}>
          <Icon name="search" size={18} color={colors.faint} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            autoFocus
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="go"
            onSubmitEditing={() => results[0] && void go(results[0])}
            placeholder={t('voiceExtras.switcher.placeholder')}
            placeholderTextColor={colors.faint}
            selectionColor={colors.accent}
            cursorColor={colors.accent}
            accessibilityLabel={t('voiceExtras.switcher.input')}
            style={styles.input}
          />
        </View>
      </View>
      <FlatList
        showsVerticalScrollIndicator={false}
        data={results}
        keyExtractor={(target) => target.key}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: space.sm, paddingBottom: insets.bottom + space.lg, flexGrow: 1 }}
        ListEmptyComponent={<EmptyState title={t('voiceExtras.switcher.empty')} />}
        renderItem={({ item }) => (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${item.label}${item.detail ? `, ${item.detail}` : ''}, ${t(`voiceExtras.switcher.kinds.${item.kind}`)}`}
            onPress={() => void go(item)}
            style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.hover }]}
          >
            {item.icon}
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text numberOfLines={1} style={[styles.label, item.unread && styles.labelUnread]}>
                {item.label}
              </Text>
              {item.detail && (
                <Text numberOfLines={1} style={styles.detail}>
                  {item.detail}
                </Text>
              )}
            </View>
            {item.unread && <View style={styles.dot} />}
            <Text style={styles.kind}>{t(`voiceExtras.switcher.kinds.${item.kind}`)}</Text>
          </Pressable>
        )}
      />
    </View>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.base },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.xs, paddingHorizontal: space.xs, paddingRight: space.md, minHeight: 60 },
  search: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.md + 2,
    borderRadius: radius.pill,
    backgroundColor: colors.field,
    borderWidth: 1,
    borderColor: colors.border,
  },
  input: { flex: 1, minHeight: 44, color: colors.text, fontSize: font.base, fontFamily: fonts.regular },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 52, paddingHorizontal: space.sm, borderRadius: radius.lg },
  kindIcon: { width: 32, height: 32, borderRadius: squircle(32), backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' },
  label: { color: colors.text, fontSize: font.base, fontFamily: fonts.medium },
  labelUnread: { fontFamily: fonts.bold },
  detail: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.text },
  kind: { flexShrink: 0, color: colors.faint, fontSize: font.xs, fontFamily: fonts.medium },
}));
