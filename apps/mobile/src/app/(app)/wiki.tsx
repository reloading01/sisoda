import { displayNameOf, type WikiPage, type WikiPageSummary } from '@sisoda/shared';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Alert } from '../../dialog';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api, ApiError, errorText, queryClient } from '../../api';
import { ScreenHeader } from '../../components/ScreenHeader';
import { useSettingsStyles } from '../../components/SettingsList';
import { WikiMarkdown } from '../../components/Wiki';
import { Button, copyText, EmptyState, Icon, IconButton, ListSkeleton, Sheet, SheetGroup, SheetHeader, SheetItem } from '../../components/ui';
import { formatDateTime } from '../../format';
import { locationFromPath, openMessage } from '../../navigation';
import { displayName, useMembers, useServer } from '../../servers';
import { font, fonts, makeStyles, space, useColors } from '../../theme';
import { useWikiPage, useWikiPages, wikiKeys, wikiTree, wikiWebLink } from '../../wiki';

const createPage = (serverId: string) => router.push({ pathname: '/wiki-edit', params: { serverId } });

// Without a slug: the server's page list. With one: that page.
export default function Wiki() {
  const { serverId, slug } = useLocalSearchParams<{ serverId: string; slug?: string }>();
  return slug ? <PageView serverId={serverId} slug={slug} /> : <PageList serverId={serverId} />;
}

function PageList({ serverId }: { serverId: string }) {
  const colors = useColors();
  const styles = useStyles();
  const settingsStyles = useSettingsStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const server = useServer(serverId).data;
  const list = useWikiPages(serverId);
  const canManage = !!list.data?.canManage;
  const tree = list.data ? wikiTree(list.data.pages) : [];
  const row = (page: WikiPageSummary, child: boolean) => (
    <Pressable
      key={page.id}
      accessibilityRole="button"
      onPress={() => router.push({ pathname: '/wiki', params: { serverId, slug: page.slug } })}
      style={({ pressed }) => [settingsStyles.row, child && styles.child, pressed && { backgroundColor: colors.hover }]}
    >
      {!child && <Icon name="book" size={18} color={colors.faint} />}
      <Text numberOfLines={1} style={[settingsStyles.rowText, { flex: 1 }, child && { color: colors.muted }]}>
        {page.title}
      </Text>
      <Icon name="chevronRight" size={16} color={colors.faint} />
    </Pressable>
  );

  return (
    <View style={[settingsStyles.root, { paddingTop: insets.top }]}>
      <ScreenHeader
        title={t('wiki.title')}
        subtitle={server?.name}
        actions={canManage ? <IconButton icon="plus" label={t('wiki.newPage')} color={colors.text} onPress={() => createPage(serverId)} /> : undefined}
      />
      {list.isPending ? (
        <ListSkeleton rows={6} />
      ) : list.isError ? (
        <EmptyState
          title={t('wiki.loadFailed')}
          text={errorText(list.error)}
          action={<Button title={t('actions.retry')} variant="secondary" onPress={() => void list.refetch()} />}
        />
      ) : tree.length === 0 ? (
        <EmptyState
          title={t('wiki.empty')}
          text={canManage ? t('wiki.emptyManage') : t('wiki.emptyRead')}
          action={canManage ? <Button title={t('wiki.createFirst')} onPress={() => createPage(serverId)} /> : undefined}
        />
      ) : (
        <ScrollView
          showsVerticalScrollIndicator={false}
          contentContainerStyle={[settingsStyles.content, { paddingBottom: insets.bottom + space.xl }]}
          refreshControl={
            <RefreshControl refreshing={list.isRefetching} onRefresh={() => void list.refetch()} tintColor={colors.accent} colors={[colors.accent]} />
          }
        >
          <View style={settingsStyles.group}>
            {tree.map(({ page, children }, i) => (
              <View key={page.id} style={i > 0 && styles.divider}>
                {row(page, false)}
                {children.map((child) => row(child, true))}
              </View>
            ))}
          </View>
        </ScrollView>
      )}
    </View>
  );
}

function PageView({ serverId, slug }: { serverId: string; slug: string }) {
  const colors = useColors();
  const styles = useStyles();
  const settingsStyles = useSettingsStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const server = useServer(serverId).data;
  const list = useWikiPages(serverId);
  const page = useWikiPage(serverId, slug);
  const [menuOpen, setMenuOpen] = useState(false);
  // A renamed page 404s under its old slug; the list still finds it by id.
  const shownId = useRef<string | null>(null);
  useEffect(() => {
    if (page.data) shownId.current = page.data.id;
  }, [page.data]);
  const gone = page.error instanceof ApiError && page.error.status === 404;
  const moved = gone ? list.data?.pages.find((p) => p.id === shownId.current && p.slug !== slug) : undefined;
  useEffect(() => {
    if (moved) router.setParams({ slug: moved.slug });
  }, [moved]);

  const data = page.data;
  const canManage = !!list.data?.canManage;
  return (
    <View style={[settingsStyles.root, { paddingTop: insets.top }]}>
      <ScreenHeader
        title={data?.title ?? t('wiki.title')}
        subtitle={server ? `${server.name} · ${t('wiki.title')}` : t('wiki.title')}
        actions={
          data && (
            <>
              {data.canEdit && (
                <IconButton
                  icon="pencil"
                  label={t('wiki.edit')}
                  color={colors.text}
                  onPress={() => router.push({ pathname: '/wiki-edit', params: { serverId, slug: data.slug } })}
                />
              )}
              <IconButton
                icon="history"
                label={t('wiki.history')}
                color={colors.text}
                onPress={() => router.push({ pathname: '/wiki-history', params: { serverId, slug: data.slug } })}
              />
              <IconButton icon="more" label={t('wiki.options')} color={colors.text} onPress={() => setMenuOpen(true)} />
            </>
          )
        }
      />
      {page.isPending ? (
        <ListSkeleton rows={6} />
      ) : !data ? (
        <EmptyState
          title={gone ? t('wiki.notFound') : t('wiki.loadFailed')}
          text={gone ? undefined : errorText(page.error)}
          action={
            gone ? (
              <Button title={t('wiki.title')} variant="secondary" onPress={() => router.replace({ pathname: '/wiki', params: { serverId } })} />
            ) : (
              <Button title={t('actions.retry')} variant="secondary" onPress={() => void page.refetch()} />
            )
          }
        />
      ) : (
        <ScrollView
          showsVerticalScrollIndicator={false}
          contentContainerStyle={[styles.article, { paddingBottom: insets.bottom + space.xl }]}
          refreshControl={
            <RefreshControl refreshing={page.isRefetching} onRefresh={() => void page.refetch()} tintColor={colors.accent} colors={[colors.accent]} />
          }
        >
          <Article serverId={serverId} page={data} />
        </ScrollView>
      )}
      {data && (
        <PageMenu serverId={serverId} page={data} pages={list.data?.pages ?? []} canManage={canManage} visible={menuOpen} onClose={() => setMenuOpen(false)} />
      )}
    </View>
  );
}

function Article({ serverId, page }: { serverId: string; page: WikiPage }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const author = useMembers(serverId).data?.find((m) => m.user.id === page.author?.id);
  const source = page.source;
  const openSource = () => {
    if (!source) return;
    const location = locationFromPath(source.path);
    if (!location) return;
    openMessage(location, source.messageId);
    router.dismissTo('/');
  };
  const meta = [
    t('wiki.updatedAt', { date: formatDateTime(page.updatedAt) }),
    page.author && t('wiki.createdBy', { name: author ? displayName(author) : displayNameOf(page.author) }),
    page.communityEditable && t('wiki.communityBadge'),
  ].filter(Boolean);
  return (
    <>
      <View style={styles.header}>
        <Text accessibilityRole="header" style={styles.title}>
          {page.title}
        </Text>
        <Text style={styles.meta}>{meta.join(' · ')}</Text>
        {source && (
          <Text accessibilityRole="link" onPress={openSource} style={styles.source}>
            {t('wiki.sourceMessage')}
          </Text>
        )}
      </View>
      {page.body.trim() ? <WikiMarkdown serverId={serverId} content={page.body} /> : <Text style={styles.empty}>{t('wiki.emptyBody')}</Text>}
    </>
  );
}

function PageMenu({
  serverId,
  page,
  pages,
  canManage,
  visible,
  onClose,
}: {
  serverId: string;
  page: WikiPage;
  pages: WikiPageSummary[];
  canManage: boolean;
  visible: boolean;
  onClose: () => void;
}) {
  const colors = useColors();
  const { t } = useTranslation();
  const siblings = pages
    .filter((p) => p.parentId === page.parentId)
    .sort((a, b) => a.position - b.position || a.id.localeCompare(b.id))
    .map((p) => p.id);
  const index = siblings.indexOf(page.id);
  const move = (by: number) => {
    onClose();
    const next = [...siblings];
    next.splice(index, 1);
    next.splice(index + by, 0, page.id);
    api<void>(`/api/servers/${serverId}/wiki/order`, { method: 'PUT', body: { pageIds: next } }).then(
      () => void queryClient.invalidateQueries({ queryKey: wikiKeys.list(serverId) }),
      (err: unknown) => Alert.alert(t(by < 0 ? 'wiki.moveUp' : 'wiki.moveDown'), errorText(err)),
    );
  };
  const remove = () =>
    Alert.alert(t('wiki.delete'), t('wiki.deleteMessage', { title: page.title }), [
      { text: t('actions.cancel'), style: 'cancel' },
      {
        text: t('wiki.deleteConfirm'),
        style: 'destructive',
        onPress: () => {
          api<void>(`/api/servers/${serverId}/wiki/${page.id}`, { method: 'DELETE' }).then(
            () => {
              void queryClient.invalidateQueries({ queryKey: wikiKeys.list(serverId) });
              router.back();
            },
            (err: unknown) => {
              console.error('Deleting the wiki page failed', err);
              Alert.alert(t('wiki.delete'), errorText(err));
            },
          );
        },
      },
    ]);
  return (
    <Sheet visible={visible} onClose={onClose}>
      <SheetHeader leading={<Icon name="book" size={22} color={colors.muted} />} title={page.title} subtitle={t('wiki.options')} />
      <SheetGroup>
        <SheetItem
          icon="link"
          label={t('wiki.copyLink')}
          onPress={() => {
            onClose();
            void copyText(wikiWebLink(serverId, page.slug));
          }}
        />
      </SheetGroup>
      {canManage && (
        <SheetGroup>
          {index > 0 && <SheetItem icon="arrowUp" label={t('wiki.moveUp')} onPress={() => move(-1)} />}
          {index >= 0 && index < siblings.length - 1 && <SheetItem icon="arrowDown" label={t('wiki.moveDown')} onPress={() => move(1)} />}
          <SheetItem
            icon="trash"
            label={t('wiki.delete')}
            danger
            onPress={() => {
              onClose();
              remove();
            }}
          />
        </SheetGroup>
      )}
    </Sheet>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  child: { paddingLeft: space.lg + 18 + space.md },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  article: { paddingHorizontal: space.lg, paddingTop: space.lg, gap: space.md },
  header: { gap: space.xs, paddingBottom: space.md, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  title: { color: colors.text, fontSize: 24, lineHeight: 30, fontFamily: fonts.bold },
  meta: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular, lineHeight: 16 },
  source: { alignSelf: 'flex-start', marginTop: space.xs, color: colors.muted, fontSize: font.sm, fontFamily: fonts.medium, textDecorationLine: 'underline', textDecorationColor: colors.faint },
  empty: { color: colors.muted, fontSize: font.base, fontFamily: fonts.regular },
}));
