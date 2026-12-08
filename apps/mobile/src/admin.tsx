import { ADMIN_PAGE_SIZE } from '@sisoda/shared';
import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { useState, type ReactElement, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api, errorText, queryClient } from './api';
import { ScreenHeader } from './components/ScreenHeader';
import { Button, EmptyState, ErrorText, Icon, ListSkeleton } from './components/ui';
import { font, fonts, makeStyles, radius, space, useColors } from './theme';

export const adminKey = ['admin'];

export const refreshAdmin = () => queryClient.invalidateQueries({ queryKey: adminKey });

// A small outlined status pill, drawn like BotBadge.
export function Tag({ tone, children }: { tone?: 'danger' | 'success'; children: string }) {
  const colors = useColors();
  const styles = useStyles();
  const color = tone === 'danger' ? colors.danger : tone === 'success' ? colors.success : colors.muted;
  return (
    <View style={[styles.tag, { borderColor: tone ? color : colors.fieldBorder }]}>
      <Text numberOfLines={1} style={[styles.tagText, { color }]}>
        {children}
      </Text>
    </View>
  );
}

export function NotAdmin() {
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.root, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
      <ScreenHeader title={t('admin.title')} />
      <EmptyState title={t('admin.title')} text={t('admin.notAdmin')} />
    </View>
  );
}

export function QueryError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <View style={styles.error}>
      <ErrorText>{errorText(error)}</ErrorText>
      <Button title={t('actions.retry')} variant="secondary" onPress={onRetry} />
    </View>
  );
}

interface ChipGroup {
  name: string;
  label: string;
  options: { value: string; label: string }[];
}

// One row of single-choice chips; the label names the group for screen readers and heads the row.
export function ChipRow({ label, options, value, onChange }: { label: string; options: ChipGroup['options']; value: string; onChange: (value: string) => void }) {
  const styles = useStyles();
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
      keyboardShouldPersistTaps="handled"
      style={styles.chipScroll}
      contentContainerStyle={styles.chips}
    >
      <Text style={styles.chipLabel}>{label}</Text>
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityState={{ selected }}
            onPress={() => onChange(option.value)}
            style={[styles.chip, selected && styles.chipOn]}
          >
            <Text style={[styles.chipText, selected && styles.chipTextOn]}>{option.label}</Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

// One of the paged admin lists: search, infinite scroll over the API's numbered pages, pull to refresh.
export function AdminList<R extends { total: number }, T extends { id: string }>({
  kind,
  title,
  searchPlaceholder,
  groups = [],
  empty,
  items,
  renderItem,
  children,
}: {
  kind: 'users' | 'servers' | 'feedback';
  title: string;
  // Without one the list has no search box.
  searchPlaceholder?: string;
  // Filter and sort choices; the first option of each is the default.
  groups?: ChipGroup[];
  empty: string;
  items: (response: R) => T[];
  renderItem: (item: T) => ReactElement;
  // Sheets the rows open.
  children?: ReactNode;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const [q, setQ] = useState('');
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [pulling, setPulling] = useState(false);
  const query = useInfiniteQuery({
    queryKey: [...adminKey, kind, q, choices],
    queryFn: ({ pageParam }) => api<R>(`/api/admin/${kind}?${new URLSearchParams({ ...choices, q, page: String(pageParam) })}`),
    initialPageParam: 1,
    getNextPageParam: (last, pages) => (pages.length * ADMIN_PAGE_SIZE < last.total ? pages.length + 1 : undefined),
    placeholderData: keepPreviousData,
  });
  const total = query.data?.pages[0]?.total;
  const refresh = () => {
    setPulling(true);
    query.refetch().finally(() => setPulling(false));
  };

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <ScreenHeader title={title} subtitle={total === undefined ? undefined : t('admin.total', { count: total })} />
      {searchPlaceholder && (
        <View style={styles.search}>
          <Icon name="search" size={18} color={colors.faint} />
          <TextInput
            value={q}
            onChangeText={setQ}
            placeholder={searchPlaceholder}
            placeholderTextColor={colors.faint}
            selectionColor={colors.accent}
            cursorColor={colors.accent}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            accessibilityLabel={searchPlaceholder}
            style={styles.searchInput}
          />
        </View>
      )}
      {groups.map((group) => (
        <ChipRow
          key={group.name}
          label={group.label}
          options={group.options}
          value={choices[group.name] ?? group.options[0]!.value}
          onChange={(value) => setChoices((current) => ({ ...current, [group.name]: value }))}
        />
      ))}
      {query.isPending ? (
        <ListSkeleton avatar rows={8} />
      ) : query.isError && !query.data ? (
        <QueryError error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        <FlatList
          showsVerticalScrollIndicator={false}
          data={query.data.pages.flatMap(items)}
          keyExtractor={(item) => item.id}
          renderItem={({ item }) => renderItem(item)}
          keyboardShouldPersistTaps="handled"
          onEndReached={() => {
            if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
          }}
          refreshControl={<RefreshControl refreshing={pulling} onRefresh={refresh} tintColor={colors.accent} colors={[colors.accent]} progressBackgroundColor={colors.raised} />}
          ItemSeparatorComponent={Separator}
          ListHeaderComponent={query.isError ? <QueryError error={query.error} onRetry={() => void query.refetch()} /> : undefined}
          ListEmptyComponent={<EmptyState title={empty} />}
          ListFooterComponent={query.isFetchingNextPage ? <ActivityIndicator color={colors.accent} style={{ padding: space.lg }} /> : undefined}
          contentContainerStyle={{ flexGrow: 1, paddingBottom: insets.bottom + space.lg }}
        />
      )}
      {children}
    </View>
  );
}

const Separator = () => {
  const styles = useStyles();
  return <View style={styles.separator} />;
};

// Rows of the admin lists and the forms their sheets open.
export const useAdminStyles = makeStyles((colors) => StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md, minHeight: 64, paddingHorizontal: space.lg, paddingVertical: space.md },
  body: { flex: 1, minWidth: 0, gap: 2 },
  titleLine: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 6, rowGap: 2 },
  title: { flexShrink: 1, color: colors.text, fontSize: font.base, fontFamily: fonts.semibold },
  sub: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular },
  meta: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular, lineHeight: 16 },
  danger: { color: colors.danger, fontSize: font.xs, fontFamily: fonts.medium, lineHeight: 16 },
  more: { alignSelf: 'center' },
  form: { paddingHorizontal: space.lg, paddingBottom: space.md, gap: space.md },
  message: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 19 },
  multiline: {
    minHeight: 88,
    textAlignVertical: 'top',
    paddingTop: space.md,
    backgroundColor: colors.field,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radius.lg,
    paddingHorizontal: space.md,
    color: colors.text,
    fontSize: font.base,
    fontFamily: fonts.regular,
  },
}));

const useStyles = makeStyles((colors) => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.base },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    margin: space.md,
    paddingHorizontal: space.md,
    borderRadius: radius.lg,
    backgroundColor: colors.field,
    borderWidth: 1,
    borderColor: colors.border,
  },
  searchInput: { flex: 1, minHeight: 44, color: colors.text, fontSize: font.base, fontFamily: fonts.regular },
  separator: { height: StyleSheet.hairlineWidth, backgroundColor: colors.border, marginLeft: space.lg + 40 + space.md },
  error: { padding: space.lg, gap: space.md },
  chipScroll: { flexGrow: 0, marginBottom: space.sm },
  chips: { alignItems: 'center', gap: space.sm, paddingHorizontal: space.md },
  chipLabel: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.medium },
  chip: { minHeight: 34, justifyContent: 'center', paddingHorizontal: space.md, borderRadius: 17, backgroundColor: colors.raised },
  chipOn: { backgroundColor: colors.accent },
  chipText: { color: colors.text, fontSize: font.sm, fontFamily: fonts.medium },
  chipTextOn: { color: colors.accentFg, fontFamily: fonts.semibold },
  tag: { borderWidth: 1, borderRadius: radius.sm, paddingHorizontal: 4 },
  tagText: { fontSize: 10, fontFamily: fonts.bold, letterSpacing: 0.4 },
}));
