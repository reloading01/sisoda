import { displayNameOf, type WikiPage, type WikiPageResponse, type WikiRevisionResponse, type WikiRevisionsResponse, type WikiRevisionSummary } from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Alert } from '../../dialog';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api, errorText, queryClient } from '../../api';
import { ScreenHeader } from '../../components/ScreenHeader';
import { useSettingsStyles } from '../../components/SettingsList';
import { Button, EmptyState, ErrorText, ListSkeleton, Sheet, SheetHeader, sheetScroll } from '../../components/ui';
import { formatDateTime } from '../../format';
import { displayName, useMembers } from '../../servers';
import { font, fonts, makeStyles, radius, space, useColors } from '../../theme';
import { storeWikiPage, useWikiPage, wikiKeys } from '../../wiki';

type DiffLine = { kind: 'same' | 'add' | 'del'; text: string };

// Longest common subsequence over lines, after trimming the shared start and end; the web's
// apps/web/src/pages/wiki.tsx. Past a size that would be slow it shows everything removed, then added.
function lineDiff(before: string, after: string): DiffLine[] {
  const a = before === '' ? [] : before.split('\n');
  const b = after === '' ? [] : after.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const head = a.slice(0, start).map((text) => ({ kind: 'same' as const, text }));
  const tail = a.slice(endA).map((text) => ({ kind: 'same' as const, text }));
  const x = a.slice(start, endA);
  const y = b.slice(start, endB);
  if (x.length * y.length > 1_000_000) {
    return [...head, ...x.map((text) => ({ kind: 'del' as const, text })), ...y.map((text) => ({ kind: 'add' as const, text })), ...tail];
  }
  const width = y.length + 1;
  const lcs = new Uint32Array((x.length + 1) * width);
  for (let i = x.length - 1; i >= 0; i--) {
    for (let j = y.length - 1; j >= 0; j--) {
      lcs[i * width + j] = x[i] === y[j] ? lcs[(i + 1) * width + j + 1]! + 1 : Math.max(lcs[(i + 1) * width + j]!, lcs[i * width + j + 1]!);
    }
  }
  const middle: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) {
      middle.push({ kind: 'same', text: x[i]! });
      i++;
      j++;
    } else if (j < y.length && (i === x.length || lcs[i * width + j + 1]! >= lcs[(i + 1) * width + j]!)) {
      middle.push({ kind: 'add', text: y[j]! });
      j++;
    } else {
      middle.push({ kind: 'del', text: x[i]! });
      i++;
    }
  }
  return [...head, ...middle, ...tail];
}

function useRevision(serverId: string, pageId: string, revisionId: string | undefined) {
  return useQuery({
    queryKey: wikiKeys.revision(serverId, pageId, revisionId ?? ''),
    queryFn: async () => (await api<WikiRevisionResponse>(`/api/servers/${serverId}/wiki/${pageId}/revisions/${revisionId}`)).revision,
    enabled: !!revisionId,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

export default function WikiHistory() {
  const settingsStyles = useSettingsStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const { serverId, slug } = useLocalSearchParams<{ serverId: string; slug: string }>();
  const page = useWikiPage(serverId, slug);
  if (page.data) return <History key={page.data.id} serverId={serverId} page={page.data} />;
  return (
    <View style={[settingsStyles.root, { paddingTop: insets.top }]}>
      <ScreenHeader title={t('wiki.history')} />
      {page.isPending ? <ListSkeleton rows={6} /> : <EmptyState title={t('wiki.notFound')} text={errorText(page.error)} />}
    </View>
  );
}

function History({ serverId, page }: { serverId: string; page: WikiPage }) {
  const colors = useColors();
  const styles = useStyles();
  const settingsStyles = useSettingsStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const members = useMembers(serverId).data;
  const revisions = useQuery({
    queryKey: wikiKeys.revisions(serverId, page.id),
    queryFn: async () => (await api<WikiRevisionsResponse>(`/api/servers/${serverId}/wiki/${page.id}/revisions`)).revisions,
  });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const list = revisions.data ?? [];
  const authorName = (author: WikiRevisionSummary['author']) => {
    if (!author) return t('chat.deletedUser');
    const member = members?.find((m) => m.user.id === author.id);
    return member ? displayName(member) : displayNameOf(author);
  };

  return (
    <View style={[settingsStyles.root, { paddingTop: insets.top }]}>
      <ScreenHeader title={t('wiki.history')} subtitle={page.title} />
      {revisions.isPending ? (
        <ListSkeleton rows={6} />
      ) : revisions.isError ? (
        <EmptyState
          title={t('wiki.loadFailed')}
          text={errorText(revisions.error)}
          action={<Button title={t('actions.retry')} variant="secondary" onPress={() => void revisions.refetch()} />}
        />
      ) : (
        <FlatList
          showsVerticalScrollIndicator={false}
          data={list}
          keyExtractor={(r) => r.id}
          contentContainerStyle={{ padding: space.lg, paddingBottom: insets.bottom + space.xl }}
          refreshControl={
            <RefreshControl refreshing={revisions.isRefetching} onRefresh={() => void revisions.refetch()} tintColor={colors.accent} colors={[colors.accent]} />
          }
          renderItem={({ item, index }) => (
            <Pressable
              accessibilityRole="button"
              onPress={() => setSelectedId(item.id)}
              style={({ pressed }) => [
                settingsStyles.row,
                styles.revision,
                index === 0 && styles.first,
                index === list.length - 1 && styles.last,
                index > 0 && styles.divider,
                pressed && { backgroundColor: colors.hover },
              ]}
            >
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={settingsStyles.rowText}>{formatDateTime(item.createdAt)}</Text>
                <Text numberOfLines={1} style={settingsStyles.rowSub}>
                  {authorName(item.author)} · {t('wiki.size', { count: item.size })}
                  {index === 0 && ` · ${t('wiki.current')}`}
                </Text>
              </View>
            </Pressable>
          )}
        />
      )}
      <Sheet visible={selectedId !== null} onClose={() => setSelectedId(null)} full>
        {selectedId && (
          <RevisionDetail
            key={selectedId}
            serverId={serverId}
            page={page}
            revisions={list}
            revisionId={selectedId}
            authorName={authorName}
            onClose={() => setSelectedId(null)}
          />
        )}
      </Sheet>
    </View>
  );
}

// One revision, as its changes against the one before it.
function RevisionDetail({
  serverId,
  page,
  revisions,
  revisionId,
  authorName,
  onClose,
}: {
  serverId: string;
  page: WikiPage;
  revisions: WikiRevisionSummary[];
  revisionId: string;
  authorName: (author: WikiRevisionSummary['author']) => string;
  onClose: () => void;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const index = revisions.findIndex((r) => r.id === revisionId);
  const selected = revisions[index];
  const previous = revisions[index + 1];
  const shown = useRevision(serverId, page.id, selected?.id);
  const before = useRevision(serverId, page.id, previous?.id);
  const [busy, setBusy] = useState(false);
  const diff = shown.data && (!previous || before.data) ? lineDiff(before.data?.body ?? '', shown.data.body) : null;
  const error = shown.error ?? before.error;

  const restore = () =>
    Alert.alert(t('wiki.restore'), t('wiki.restoreConfirm'), [
      { text: t('actions.cancel'), style: 'cancel' },
      {
        text: t('wiki.restore'),
        onPress: () => {
          setBusy(true);
          api<WikiPageResponse>(`/api/servers/${serverId}/wiki/${page.id}/revisions/${revisionId}/restore`, { method: 'POST' }).then(
            ({ page: saved }) => {
              storeWikiPage(saved);
              void queryClient.invalidateQueries({ queryKey: wikiKeys.revisions(serverId, page.id) });
              onClose();
              router.back();
            },
            (err: unknown) => {
              console.error('Restoring the wiki revision failed', err);
              setBusy(false);
              Alert.alert(t('wiki.restore'), errorText(err));
            },
          );
        },
      },
    ]);

  if (!selected) return null;
  return (
    <>
      <SheetHeader
        title={formatDateTime(selected.createdAt)}
        subtitle={`${authorName(selected.author)} · ${previous ? t('wiki.diffAgainst', { date: formatDateTime(previous.createdAt) }) : t('wiki.firstRevision')}`}
      />
      <ScrollView showsVerticalScrollIndicator={false} style={sheetScroll} contentContainerStyle={styles.detail}>
        {page.canEdit && index > 0 && <Button title={t('wiki.restore')} busy={busy} onPress={restore} />}
        {error && <ErrorText>{error.message}</ErrorText>}
        {!diff && !error && <ListSkeleton rows={4} />}
        {diff && (
          <View style={styles.diff}>
            {diff.map((line, i) => (
              <Text
                key={i}
                selectable
                accessibilityLabel={line.kind === 'same' ? undefined : `${t(line.kind === 'add' ? 'wiki.added' : 'wiki.removed')}: ${line.text}`}
                style={[styles.diffLine, line.kind === 'add' && styles.diffAdd, line.kind === 'del' && styles.diffDel]}
              >
                <Text style={styles.diffMark}>{line.kind === 'add' ? '+ ' : line.kind === 'del' ? '- ' : '  '}</Text>
                {line.text || ' '}
              </Text>
            ))}
          </View>
        )}
      </ScrollView>
    </>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  revision: { backgroundColor: colors.surface },
  first: { borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl },
  last: { borderBottomLeftRadius: radius.xl, borderBottomRightRadius: radius.xl },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  detail: { paddingHorizontal: space.lg, paddingBottom: space.md, gap: space.md },
  diff: { borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, backgroundColor: colors.sunken, paddingVertical: space.xs },
  diffLine: { color: colors.muted, fontFamily: fonts.mono, fontSize: font.sm, lineHeight: 19, paddingHorizontal: space.sm },
  diffAdd: { color: colors.text, backgroundColor: `${colors.success}26` },
  diffDel: { color: colors.text, backgroundColor: colors.dangerSoft, textDecorationLine: 'line-through' },
  diffMark: { color: colors.faint },
}));
