import {
  discoveryLanguages,
  discoveryTags,
  type DiscoveryLanguage,
  type DiscoveryResponse,
  type DiscoveryServer,
  type DiscoveryTag,
  type ServerDetailResponse,
  type ServerResponse,
} from '@sisoda/shared';
import { useInfiniteQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, FlatList, Image, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Alert } from '../../dialog';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api, errorText, queryClient } from '../../api';
import { ScreenHeader } from '../../components/ScreenHeader';
import { Button, EmptyState, Icon, IconButton, ListSkeleton, ServerIcon, Sheet, SheetGroup, SheetHeader, SheetItem, SheetScroll, withHaptics } from '../../components/ui';
import { absoluteUrl } from '../../config';
import { upper } from '../../i18n';
import { openLocation } from '../../navigation';
import { channelGroups, serverKeys, upsertServer } from '../../servers';
import { font, fonts, makeStyles, radius, space, tintOf, useColors } from '../../theme';

// Same key as the web client.
const discoveryKey = ['discovery'];
const searchDelayMs = 250;
type Sort = 'members' | 'activity';

async function openServer(serverId: string) {
  const server = await queryClient.fetchQuery({
    queryKey: serverKeys.detail(serverId),
    queryFn: async () => (await api<ServerDetailResponse>(`/api/servers/${serverId}`)).server,
  });
  const first = channelGroups(server).flatMap((g) => g.channels).find((c) => c.type === 'TEXT');
  if (first) openLocation({ serverId, channelId: first.id });
  router.dismissTo('/');
}

export default function Discover() {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const [input, setInput] = useState('');
  const [q, setQ] = useState('');
  const [tag, setTag] = useState<DiscoveryTag | null>(null);
  const [language, setLanguage] = useState<DiscoveryLanguage | null>(null);
  const [sort, setSort] = useState<Sort>('members');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [menuFor, setMenuFor] = useState<DiscoveryServer | null>(null);
  const [joining, setJoining] = useState<string | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setQ(input.trim()), searchDelayMs);
    return () => clearTimeout(timer);
  }, [input]);

  const list = useInfiniteQuery({
    queryKey: [...discoveryKey, q, tag, language ?? '', sort],
    initialPageParam: 1,
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ q, sort, page: String(pageParam) });
      if (tag) params.set('tag', tag);
      if (language) params.set('language', language);
      return api<DiscoveryResponse>(`/api/discovery?${params}`);
    },
    getNextPageParam: (last, pages) => (last.hasMore ? pages.length + 1 : undefined),
  });
  const servers = list.data?.pages.flatMap((page) => page.servers) ?? [];
  const filtered = !!(q || tag || language);

  const join = async (server: DiscoveryServer) => {
    setJoining(server.id);
    try {
      const { server: joined } = await api<ServerResponse>(`/api/discovery/${server.id}/join`, { method: 'POST' });
      upsertServer(joined);
      void queryClient.invalidateQueries({ queryKey: discoveryKey });
      await openServer(joined.id);
    } catch (err) {
      Alert.alert(t('explore.discover.joinFailed'), errorText(err));
    } finally {
      setJoining(null);
    }
  };
  const open = (server: DiscoveryServer) => openServer(server.id).catch((err: unknown) => Alert.alert(server.name, errorText(err)));

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <ScreenHeader
        title={t('explore.discover.title')}
        actions={<IconButton icon="sliders" label={t('explore.discover.filters')} color={language || sort !== 'members' ? colors.accent : colors.text} onPress={() => setFiltersOpen(true)} />}
      />
      <View style={styles.search}>
        <Icon name="search" size={18} color={colors.faint} />
        <TextInput
          value={input}
          onChangeText={setInput}
          returnKeyType="search"
          placeholder={t('explore.discover.searchPlaceholder')}
          placeholderTextColor={colors.faint}
          selectionColor={colors.accent}
          cursorColor={colors.accent}
          autoCorrect={false}
          accessibilityLabel={t('explore.discover.search')}
          style={styles.input}
        />
        {input !== '' && <IconButton icon="close" size={16} label={t('explore.discover.clear')} onPress={() => setInput('')} />}
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={styles.chips}>
        {[null, ...discoveryTags].map((value) => {
          const on = tag === value;
          return (
            <Pressable
              key={value ?? 'all'}
              accessibilityRole="button"
              accessibilityState={{ selected: on }}
              onPress={() => setTag(value === tag ? null : value)}
              style={[styles.chip, on && styles.chipOn]}
            >
              <Text style={[styles.chipText, on && styles.chipTextOn]}>{value ? t(`explore.tags.${value}`) : t('explore.discover.allTags')}</Text>
            </Pressable>
          );
        })}
      </ScrollView>
      {list.isPending ? (
        <ListSkeleton rows={6} avatar />
      ) : list.isError ? (
        <EmptyState
          title={t('explore.discover.loadFailed')}
          text={errorText(list.error)}
          action={<Button title={t('actions.retry')} variant="secondary" onPress={() => void list.refetch()} />}
        />
      ) : (
        <FlatList
          showsVerticalScrollIndicator={false}
          data={servers}
          keyExtractor={(s) => s.id}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={{ padding: space.md, gap: space.md, paddingBottom: insets.bottom + space.xl, flexGrow: 1 }}
          refreshControl={<RefreshControl refreshing={list.isRefetching && !list.isFetchingNextPage} onRefresh={() => void list.refetch()} tintColor={colors.accent} colors={[colors.accent]} />}
          onEndReachedThreshold={0.5}
          onEndReached={() => {
            if (list.hasNextPage && !list.isFetchingNextPage) void list.fetchNextPage();
          }}
          ListHeaderComponent={servers.length && !filtered ? <Text style={styles.description}>{t('explore.discover.description')}</Text> : undefined}
          ListEmptyComponent={
            <EmptyState
              title={filtered ? t('explore.discover.noMatch') : t('explore.discover.empty')}
              text={filtered ? t('explore.discover.noMatchHint') : t('explore.discover.emptyHint')}
            />
          }
          ListFooterComponent={list.isFetchingNextPage ? <ActivityIndicator color={colors.accent} style={{ padding: space.lg }} /> : undefined}
          renderItem={({ item }) => (
            <DiscoveryCard
              server={item}
              joining={joining === item.id}
              onJoin={() => void join(item)}
              onOpen={() => void open(item)}
              onMenu={() => setMenuFor(item)}
            />
          )}
        />
      )}
      <Sheet visible={filtersOpen} onClose={() => setFiltersOpen(false)}>
        <SheetScroll>
          <SheetHeader title={t('explore.discover.filters')} />
          <Text style={styles.sheetLabel}>{upper(t('explore.discover.sort'))}</Text>
          <SheetGroup>
            {(['members', 'activity'] as const).map((value) => (
              <SheetItem key={value} label={t(`explore.discover.sorts.${value}`)} selected={sort === value} onPress={() => setSort(value)} />
            ))}
          </SheetGroup>
          <Text style={styles.sheetLabel}>{upper(t('explore.discover.language'))}</Text>
          <SheetGroup>
            {[null, ...discoveryLanguages].map((value) => (
              <SheetItem
                key={value ?? 'any'}
                label={value ? t(`explore.languages.${value}`) : t('explore.discover.anyLanguage')}
                selected={language === value}
                onPress={() => setLanguage(value)}
              />
            ))}
          </SheetGroup>
        </SheetScroll>
      </Sheet>
      <Sheet visible={menuFor !== null} onClose={() => setMenuFor(null)}>
        {menuFor && (
          <>
            <SheetHeader leading={<ServerIcon server={menuFor} size={40} />} title={menuFor.name} subtitle={menuFor.description} />
            <SheetGroup>
              {menuFor.joined ? (
                <SheetItem
                  icon="chat"
                  label={t('explore.discover.open')}
                  onPress={() => {
                    setMenuFor(null);
                    void open(menuFor);
                  }}
                />
              ) : (
                <SheetItem
                  icon="userPlus"
                  label={t('explore.discover.join')}
                  onPress={() => {
                    setMenuFor(null);
                    void join(menuFor);
                  }}
                />
              )}
            </SheetGroup>
            <SheetGroup>
              <SheetItem
                icon="flag"
                danger
                label={t('explore.discover.report')}
                onPress={() => {
                  setMenuFor(null);
                  router.push({
                    pathname: '/report',
                    params: { userId: menuFor.owner.id, subject: t('explore.discover.reportSubject', { name: menuFor.name, id: menuFor.id }) },
                  });
                }}
              />
            </SheetGroup>
          </>
        )}
      </Sheet>
    </View>
  );
}

function DiscoveryCard({
  server,
  joining,
  onJoin,
  onOpen,
  onMenu,
}: {
  server: DiscoveryServer;
  joining: boolean;
  onJoin: () => void;
  onOpen: () => void;
  onMenu: () => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={server.name}
      accessibilityHint={server.joined ? t('explore.discover.open') : undefined}
      onPress={server.joined ? onOpen : onMenu}
      onLongPress={withHaptics(onMenu)}
      style={({ pressed }) => [styles.card, pressed && { backgroundColor: colors.hover }]}
    >
      <View style={[styles.banner, { backgroundColor: tintOf(server.name) }]}>
        {server.bannerUrl && <Image source={{ uri: absoluteUrl(server.bannerUrl) }} style={StyleSheet.absoluteFill} />}
      </View>
      <View style={styles.cardBody}>
        <View style={styles.cardTop}>
          <View style={styles.icon}>
            <ServerIcon server={server} size={52} />
          </View>
          <View style={styles.cardActions}>
            {server.joined ? (
              <Button title={t('explore.discover.open')} variant="secondary" onPress={onOpen} />
            ) : (
              <Button title={t('explore.discover.join')} busy={joining} onPress={onJoin} />
            )}
            <IconButton icon="more" label={t('explore.discover.more', { name: server.name })} onPress={onMenu} />
          </View>
        </View>
        <Text numberOfLines={1} style={styles.name}>
          {server.name}
        </Text>
        {server.description && (
          <Text numberOfLines={2} style={styles.cardDescription}>
            {server.description}
          </Text>
        )}
        <View style={styles.meta}>
          <View style={styles.count}>
            <View style={[styles.dot, { backgroundColor: colors.success }]} />
            <Text style={styles.countText}>{t('explore.discover.online', { count: server.onlineCount })}</Text>
          </View>
          <View style={styles.count}>
            <View style={[styles.dot, { backgroundColor: colors.faint }]} />
            <Text style={styles.countText}>{t('explore.discover.members', { count: server.memberCount })}</Text>
          </View>
        </View>
        <View style={styles.tags}>
          {server.tags.map((value) => (
            <Text key={value} style={styles.tag}>
              {t(`explore.tags.${value}`)}
            </Text>
          ))}
          <Text style={[styles.tag, styles.language]}>{t(`explore.languages.${server.language}`)}</Text>
        </View>
      </View>
    </Pressable>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.base },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    marginHorizontal: space.md,
    marginTop: space.md,
    paddingLeft: space.md + 2,
    paddingRight: space.xs,
    borderRadius: radius.pill,
    backgroundColor: colors.field,
    borderWidth: 1,
    borderColor: colors.border,
  },
  input: { flex: 1, minHeight: 44, color: colors.text, fontSize: font.base, fontFamily: fonts.regular },
  chips: { gap: space.sm, paddingHorizontal: space.md, paddingVertical: space.md },
  chip: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.md, minHeight: 34, borderRadius: 17, backgroundColor: colors.raised },
  chipOn: { backgroundColor: colors.accent },
  chipText: { color: colors.text, fontSize: font.sm, fontFamily: fonts.medium },
  chipTextOn: { color: colors.accentFg, fontFamily: fonts.semibold },
  description: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 19, paddingHorizontal: space.xs },
  card: { backgroundColor: colors.raised, borderRadius: radius.card, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  banner: { height: 64, opacity: 0.85 },
  cardBody: { paddingHorizontal: space.md, paddingBottom: space.md, gap: space.xs },
  cardTop: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', gap: space.sm },
  icon: { marginTop: -28, borderRadius: 20, borderWidth: 4, borderColor: colors.raised },
  cardActions: { flexDirection: 'row', alignItems: 'center', gap: space.xs, paddingTop: space.sm },
  name: { color: colors.text, fontSize: font.lg, fontFamily: fonts.bold, marginTop: space.xs },
  cardDescription: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 19 },
  meta: { flexDirection: 'row', flexWrap: 'wrap', gap: space.lg, marginTop: space.xs },
  count: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  countText: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.medium },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs, marginTop: space.xs },
  tag: {
    color: colors.muted,
    fontSize: font.xs,
    fontFamily: fonts.medium,
    backgroundColor: colors.raised,
    borderRadius: radius.sm,
    paddingHorizontal: 6,
    paddingVertical: 2,
    overflow: 'hidden',
  },
  language: { backgroundColor: 'transparent', color: colors.faint },
  sheetLabel: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5, paddingHorizontal: space.xl, paddingTop: space.md },
}));
