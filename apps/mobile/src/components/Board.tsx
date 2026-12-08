import type { BoardCard, BoardColumn, BoardLabel, Channel } from '@sisoda/shared';
import { router } from 'expo-router';
import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { Alert } from '../dialog';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { errorText, useCurrentUser } from '../api';
import {
  byPosition,
  canRemoveCard,
  canWriteBoard,
  columnOrder,
  createCard,
  deleteCard,
  isOverdue,
  moveCard,
  updateCard,
  useArchivedCards,
  useBoard,
} from '../boards';
import { locale } from '../format';
import { upper } from '../i18n';
import { displayName, useMembers, type Member } from '../servers';
import { font, fonts, makeStyles, radius, space, useColors } from '../theme';
import { Avatar, Button, EmptyState, ErrorText, Icon, IconButton, ListSkeleton, Sheet, SheetGroup, SheetHeader, SheetItem, SheetScroll, withHaptics } from './ui';

interface Filters {
  mine: boolean;
  label: string;
  assignee: string;
}
const noFilters: Filters = { mine: false, label: '', assignee: '' };

const shortDate = (value: string) => new Date(value).toLocaleDateString(locale(), { day: 'numeric', month: 'short' });
export const memberAvatar = (member: Member) => (member.avatarUrl ? { ...member.user, avatarUrl: member.avatarUrl } : member.user);

const openCard = (serverId: string, card: BoardCard) =>
  router.push({ pathname: '/board-card', params: { serverId, channelId: card.channelId, cardId: card.id } });

export function LabelChip({ label, onRemove }: { label: BoardLabel; onRemove?: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <View style={[styles.label, { backgroundColor: label.color }, onRemove && styles.labelLarge]}>
      <Text numberOfLines={1} style={[styles.labelText, onRemove && { fontSize: font.sm }]}>
        {label.name}
      </Text>
      {onRemove && (
        <Pressable accessibilityRole="button" accessibilityLabel={t('boards.panel.removeLabel', { name: label.name })} hitSlop={8} onPress={onRemove}>
          <Icon name="close" size={14} color={colors.white} />
        </Pressable>
      )}
    </View>
  );
}

function CardFace({
  card,
  members,
  overdue,
  onPress,
  onLongPress,
}: {
  card: BoardCard;
  members: Map<string, Member>;
  overdue: boolean;
  onPress: () => void;
  onLongPress: () => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const assignees = card.assigneeIds.flatMap((id) => members.get(id) ?? []);
  const details = [
    card.dueAt && `${shortDate(card.dueAt)}${overdue ? `, ${t('boards.card.overdue')}` : ''}`,
    card.commentCount > 0 && t('boards.card.comments', { count: card.commentCount }),
    assignees.length > 0 && t('boards.card.assignees', { names: assignees.map(displayName).join(', ') }),
  ].filter(Boolean);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[card.title, ...card.labels.map((l) => l.name), ...details].join(', ')}
      onPress={onPress}
      onLongPress={withHaptics(onLongPress)}
      delayLongPress={280}
      style={({ pressed }) => [styles.card, pressed && { backgroundColor: colors.hover }]}
    >
      {card.labels.length > 0 && (
        <View style={styles.labels}>
          {card.labels.map((label) => (
            <LabelChip key={label.name} label={label} />
          ))}
        </View>
      )}
      <Text style={styles.cardTitle}>{card.title}</Text>
      {(card.dueAt || card.commentCount > 0 || assignees.length > 0) && (
        <View style={styles.meta}>
          {card.dueAt && (
            <View style={styles.metaItem}>
              <Icon name="clock" size={14} color={overdue ? colors.danger : colors.faint} />
              <Text style={[styles.metaText, overdue && styles.overdue]}>{shortDate(card.dueAt)}</Text>
            </View>
          )}
          {card.commentCount > 0 && (
            <View style={styles.metaItem}>
              <Icon name="chat" size={14} color={colors.faint} />
              <Text style={styles.metaText}>{card.commentCount}</Text>
            </View>
          )}
          {assignees.length > 0 && (
            <View style={styles.avatars}>
              {assignees.map((member, i) => (
                <View key={member.user.id} style={[styles.avatarRing, i > 0 && { marginLeft: -6 }]}>
                  <Avatar user={memberAvatar(member)} size={20} />
                </View>
              ))}
            </View>
          )}
        </View>
      )}
    </Pressable>
  );
}

function AddCardSheet({ channelId, column, onClose }: { channelId: string; column: BoardColumn | null; onClose: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    if (!column || !title.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await createCard(channelId, column.id, title.trim());
      setTitle('');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet visible={column !== null} onClose={onClose}>
      <SheetHeader title={t('boards.card.add')} subtitle={column?.name} />
      <View style={styles.sheetForm}>
        <TextInput
          autoFocus
          value={title}
          onChangeText={setTitle}
          placeholder={t('boards.card.titlePlaceholder')}
          placeholderTextColor={colors.faint}
          selectionColor={colors.accent}
          cursorColor={colors.accent}
          accessibilityLabel={t('boards.card.titleLabel')}
          maxLength={100}
          returnKeyType="done"
          submitBehavior="submit"
          onSubmitEditing={() => void submit()}
          style={styles.input}
        />
        {error && <ErrorText>{error}</ErrorText>}
        <Button title={t('boards.card.create')} busy={busy} disabled={!title.trim()} onPress={() => void submit()} />
      </View>
    </Sheet>
  );
}

// The long-press menu of a card in the list, with a page for picking the column.
function CardMenu({
  serverId,
  board,
  card,
  columns,
  shown,
  onClose,
}: {
  serverId: string;
  board: Channel;
  card: BoardCard | null;
  columns: BoardColumn[];
  // The card's column as it is on screen (filters applied), for moving it past its visible neighbours.
  shown: string[];
  onClose: () => void;
}) {
  const colors = useColors();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const [page, setPage] = useState<'menu' | 'columns'>('menu');
  const all = useBoard(board.id).data?.cards ?? [];
  if (!card) return null;
  const close = () => {
    setPage('menu');
    onClose();
  };
  const canWrite = canWriteBoard(board);
  const column = columns.find((c) => c.id === card.columnId);
  const others = (columnOrder(columns, all).get(card.columnId) ?? []).filter((id) => id !== card.id);
  const at = shown.indexOf(card.id);
  const previous = shown[at - 1];
  const next = shown[at + 1];
  const run = (action: () => Promise<unknown>, what: string) => {
    close();
    action().catch((err: unknown) => {
      console.error(`${what} failed`, err);
      Alert.alert(t('boards.panel.options'), errorText(err));
    });
  };
  const move = (columnId: string, index: number) => run(() => moveCard(card, columnId, index), 'Moving the card');
  const confirmDelete = () => {
    close();
    Alert.alert(t('boards.panel.delete'), t('boards.panel.deleteMessage', { title: card.title }), [
      { text: t('actions.cancel'), style: 'cancel' },
      {
        text: t('boards.panel.deleteConfirm'),
        style: 'destructive',
        onPress: () =>
          deleteCard(card).catch((err: unknown) => {
            console.error('Deleting the card failed', err);
            Alert.alert(t('boards.panel.delete'), errorText(err));
          }),
      },
    ]);
  };
  return (
    <Sheet visible onClose={close}>
      {page === 'columns' ? (
        <>
          <SheetHeader title={t('boards.move.toColumn')} subtitle={card.title} onBack={() => setPage('menu')} />
          <SheetScroll>
            <SheetGroup>
              {columns.map((c) => (
                <SheetItem
                  key={c.id}
                  icon="layers"
                  label={c.name}
                  selected={c.id === card.columnId}
                  onPress={() => (c.id === card.columnId ? close() : move(c.id, Number.MAX_SAFE_INTEGER))}
                />
              ))}
            </SheetGroup>
          </SheetScroll>
        </>
      ) : (
        <>
          <SheetHeader leading={<Icon name="list" size={22} color={colors.muted} />} title={card.title} subtitle={column?.name} />
          <SheetScroll>
          <SheetGroup>
            <SheetItem
              icon="external"
              label={t('boards.card.open')}
              onPress={() => {
                close();
                openCard(serverId, card);
              }}
            />
          </SheetGroup>
          {canWrite && (
            <SheetGroup>
              <SheetItem icon="move" label={t('boards.move.toColumn')} more onPress={() => setPage('columns')} />
              {previous && <SheetItem icon="arrowUp" label={t('boards.move.up')} onPress={() => move(card.columnId, others.indexOf(previous))} />}
              {next && <SheetItem icon="arrowDown" label={t('boards.move.down')} onPress={() => move(card.columnId, others.indexOf(next) + 1)} />}
            </SheetGroup>
          )}
          {canRemoveCard(board, card, me.id) && (
            <SheetGroup>
              <SheetItem icon="archive" label={t('boards.panel.archive')} onPress={() => run(() => updateCard(card, { archived: true }), 'Archiving the card')} />
              <SheetItem icon="trash" danger label={t('boards.panel.delete')} onPress={confirmDelete} />
            </SheetGroup>
          )}
          </SheetScroll>
        </>
      )}
    </Sheet>
  );
}

function ArchiveSheet({ serverId, board, visible, onClose }: { serverId: string; board: Channel; visible: boolean; onClose: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const archived = useArchivedCards(board.id, visible);
  const [error, setError] = useState<string | null>(null);
  const cards = archived.data?.cards ?? [];
  const restore = (card: BoardCard) => {
    setError(null);
    updateCard(card, { archived: false }).catch((err: unknown) => setError(errorText(err)));
  };
  return (
    <Sheet visible={visible} onClose={onClose}>
      <SheetHeader leading={<Icon name="archive" size={22} color={colors.muted} />} title={t('boards.archived.title')} />
      {(archived.error || error) && <ErrorText>{error ?? errorText(archived.error)}</ErrorText>}
      {archived.isPending ? (
        <ListSkeleton rows={3} />
      ) : cards.length === 0 ? (
        <Text style={styles.sheetEmpty}>{t('boards.archived.empty')}</Text>
      ) : (
        <SheetScroll>
          <SheetGroup>
            {cards.map((card) => (
              <View key={card.id} style={styles.archivedRow}>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    onClose();
                    openCard(serverId, card);
                  }}
                  style={({ pressed }) => [styles.archivedTitle, pressed && { opacity: 0.7 }]}
                >
                  <Text numberOfLines={2} style={styles.archivedText}>
                    {card.title}
                  </Text>
                </Pressable>
                {canRemoveCard(board, card, me.id) && <Button title={t('boards.panel.unarchive')} variant="secondary" onPress={() => restore(card)} />}
              </View>
            ))}
          </SheetGroup>
        </SheetScroll>
      )}
    </Sheet>
  );
}

function FilterSheet({
  visible,
  filters,
  labels,
  assignees,
  members,
  onChange,
  onClose,
}: {
  visible: boolean;
  filters: Filters;
  labels: BoardLabel[];
  assignees: string[];
  members: Map<string, Member>;
  onChange: (filters: Filters) => void;
  onClose: () => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <Sheet visible={visible} onClose={onClose}>
      <SheetHeader leading={<Icon name="filter" size={22} color={colors.muted} />} title={t('boards.filters.title')} />
      <SheetScroll>
        <Text style={styles.sheetSection}>{upper(t('boards.filters.byLabel'))}</Text>
        <SheetGroup>
          <SheetItem icon="tag" label={t('boards.filters.anyLabel')} selected={filters.label === ''} onPress={() => onChange({ ...filters, label: '' })} />
          {labels.map((label) => (
            <SheetItem
              key={label.name}
              leading={<View style={[styles.dot, { backgroundColor: label.color }]} />}
              label={label.name}
              selected={filters.label === label.name}
              onPress={() => onChange({ ...filters, label: label.name })}
            />
          ))}
        </SheetGroup>
        <Text style={styles.sheetSection}>{upper(t('boards.filters.byAssignee'))}</Text>
        <SheetGroup>
          <SheetItem icon="users" label={t('boards.filters.anyAssignee')} selected={filters.assignee === ''} onPress={() => onChange({ ...filters, assignee: '' })} />
          {assignees.map((id) => {
            const member = members.get(id)!;
            return (
              <SheetItem
                key={id}
                leading={<Avatar user={memberAvatar(member)} size={24} />}
                label={displayName(member)}
                selected={filters.assignee === id}
                onPress={() => onChange({ ...filters, assignee: id })}
              />
            );
          })}
        </SheetGroup>
      </SheetScroll>
    </Sheet>
  );
}

// Columns side by side as pages, one screen wide each; the tabs above show where you are.
export function BoardView({ serverId, channel }: { serverId: string; channel: Channel }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const board = useBoard(channel.id);
  const memberList = useMembers(serverId).data;
  const members = useMemo(() => new Map(memberList?.map((m) => [m.user.id, m])), [memberList]);
  const [filters, setFilters] = useState<Filters>(noFilters);
  const [filterOpen, setFilterOpen] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [page, setPage] = useState(0);
  const [adding, setAdding] = useState<BoardColumn | null>(null);
  const [menuFor, setMenuFor] = useState<BoardCard | null>(null);
  const pager = useRef<FlatList<BoardColumn>>(null);

  const columns = board.data?.columns ?? [];
  const cards = board.data?.cards ?? [];
  const canWrite = canWriteBoard(channel);
  const now = Date.now();
  const labels = [...new Map(cards.flatMap((c) => c.labels).map((l) => [l.name, l])).values()].sort((a, b) => a.name.localeCompare(b.name, locale()));
  const assignees = [...new Set(cards.flatMap((c) => c.assigneeIds))].filter((id) => members.has(id));
  const filtered = filters.mine || filters.label !== '' || filters.assignee !== '';
  const visible = cards
    .filter(
      (c) =>
        (!filters.mine || c.assigneeIds.includes(me.id)) &&
        (!filters.label || c.labels.some((l) => l.name === filters.label)) &&
        (!filters.assignee || c.assigneeIds.includes(filters.assignee)),
    )
    .sort(byPosition);
  const current = Math.min(page, Math.max(0, columns.length - 1));
  const shownIn = (columnId: string) => visible.filter((c) => c.columnId === columnId);

  const goTo = (index: number) => {
    setPage(index);
    pager.current?.scrollToIndex({ index, animated: true });
  };

  if (board.isPending) return <ListSkeleton rows={6} />;
  if (board.isError) {
    return <EmptyState title={errorText(board.error)} action={<Button title={t('actions.retry')} variant="secondary" onPress={() => void board.refetch()} />} />;
  }

  return (
    <View style={{ flex: 1 }}>
      <View style={styles.toolbar}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ selected: filters.mine }}
          onPress={() => setFilters((f) => ({ ...f, mine: !f.mine }))}
          style={({ pressed }) => [styles.chip, filters.mine && styles.chipOn, pressed && { backgroundColor: colors.hover }]}
        >
          <Text style={[styles.chipText, filters.mine && { color: colors.text }]}>{t('boards.filters.mine')}</Text>
        </Pressable>
        {(labels.length > 0 || assignees.length > 0) && (
          <Pressable
            accessibilityRole="button"
            onPress={() => setFilterOpen(true)}
            style={({ pressed }) => [styles.chip, (filters.label || filters.assignee) !== '' && styles.chipOn, pressed && { backgroundColor: colors.hover }]}
          >
            <Icon name="filter" size={14} color={colors.muted} />
            <Text numberOfLines={1} style={[styles.chipText, (filters.label || filters.assignee) !== '' && { color: colors.text }]}>
              {filters.label || (filters.assignee && members.get(filters.assignee) ? displayName(members.get(filters.assignee)!) : t('boards.filters.more'))}
            </Text>
          </Pressable>
        )}
        {filtered && <IconButton icon="close" size={18} label={t('boards.filters.clear')} onPress={() => setFilters(noFilters)} />}
        <View style={{ flex: 1 }} />
        <IconButton icon="archive" label={t('boards.archived.open')} onPress={() => setArchiveOpen(true)} />
      </View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        accessibilityRole="tablist"
        style={styles.tabBar}
        contentContainerStyle={styles.tabs}
      >
        {columns.map((column, index) => (
          <Pressable
            key={column.id}
            accessibilityRole="tab"
            accessibilityState={{ selected: index === current }}
            onPress={() => goTo(index)}
            style={({ pressed }) => [styles.tab, index === current && styles.tabOn, pressed && { backgroundColor: colors.hover }]}
          >
            <Text numberOfLines={1} style={[styles.tabText, index === current && styles.tabTextOn]}>
              {column.name}
            </Text>
            <Text style={styles.tabCount}>{shownIn(column.id).length}</Text>
          </Pressable>
        ))}
      </ScrollView>
      <FlatList
        ref={pager}
        data={columns}
        keyExtractor={(column) => column.id}
        extraData={visible}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        initialScrollIndex={current}
        getItemLayout={(_, index) => ({ length: width, offset: width * index, index })}
        onMomentumScrollEnd={(e) => setPage(Math.round(e.nativeEvent.contentOffset.x / width))}
        renderItem={({ item: column }) => {
          const shown = shownIn(column.id);
          return (
            <View style={{ width }}>
              <FlatList
                showsVerticalScrollIndicator={false}
                data={shown}
                keyExtractor={(card) => card.id}
                contentContainerStyle={[styles.column, { paddingBottom: space.lg + insets.bottom }]}
                refreshControl={
                  <RefreshControl
                    refreshing={board.isRefetching}
                    onRefresh={() => void board.refetch()}
                    colors={[colors.accent]}
                    tintColor={colors.accent}
                    progressBackgroundColor={colors.raised}
                  />
                }
                ListEmptyComponent={<Text style={styles.empty}>{t('boards.columns.empty')}</Text>}
                ListFooterComponent={
                  canWrite ? (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => setAdding(column)}
                      style={({ pressed }) => [styles.add, pressed && { backgroundColor: colors.hover }]}
                    >
                      <Icon name="plus" size={18} color={colors.muted} />
                      <Text style={styles.addText}>{t('boards.card.add')}</Text>
                    </Pressable>
                  ) : undefined
                }
                renderItem={({ item: card }) => (
                  <CardFace
                    card={card}
                    members={members}
                    overdue={isOverdue(card, columns, now)}
                    onPress={() => openCard(serverId, card)}
                    onLongPress={() => setMenuFor(card)}
                  />
                )}
              />
            </View>
          );
        }}
      />
      <AddCardSheet channelId={channel.id} column={adding} onClose={() => setAdding(null)} />
      <CardMenu
        key={menuFor?.id}
        serverId={serverId}
        board={channel}
        card={menuFor}
        columns={columns}
        shown={menuFor ? shownIn(menuFor.columnId).map((c) => c.id) : []}
        onClose={() => setMenuFor(null)}
      />
      <ArchiveSheet serverId={serverId} board={channel} visible={archiveOpen} onClose={() => setArchiveOpen(false)} />
      <FilterSheet
        visible={filterOpen}
        filters={filters}
        labels={labels}
        assignees={assignees}
        members={members}
        onChange={(next) => {
          setFilters(next);
          setFilterOpen(false);
        }}
        onClose={() => setFilterOpen(false)}
      />
    </View>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: space.xs, paddingHorizontal: space.md, paddingTop: space.sm },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: 36,
    maxWidth: 180,
    paddingHorizontal: space.md,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  chipOn: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  chipText: { flexShrink: 1, color: colors.muted, fontSize: font.sm, fontFamily: fonts.semibold },
  tabBar: { flexGrow: 0, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  tabs: { gap: space.xs, paddingHorizontal: space.md, paddingVertical: space.sm },
  tab: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 36, maxWidth: 200, paddingHorizontal: space.md, borderRadius: radius.lg },
  tabOn: { backgroundColor: colors.raised },
  tabText: { flexShrink: 1, color: colors.muted, fontSize: font.sm, fontFamily: fonts.medium },
  tabTextOn: { color: colors.text, fontFamily: fonts.semibold },
  tabCount: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular },
  column: { padding: space.md, gap: space.sm, flexGrow: 1 },
  empty: { color: colors.faint, fontSize: font.sm, fontFamily: fonts.regular, paddingVertical: space.sm, paddingHorizontal: space.xs },
  card: { gap: 6, padding: space.md, borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  cardTitle: { color: colors.text, fontSize: font.base, fontFamily: fonts.medium, lineHeight: 20 },
  labels: { flexDirection: 'row', flexWrap: 'wrap', gap: 4 },
  label: { flexDirection: 'row', alignItems: 'center', gap: 4, height: 20, maxWidth: '100%', paddingHorizontal: 6, borderRadius: radius.sm },
  labelLarge: { height: 28, paddingHorizontal: space.sm },
  labelText: { flexShrink: 1, color: colors.white, fontSize: font.xs, fontFamily: fonts.semibold },
  meta: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  metaItem: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  metaText: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular },
  overdue: { color: colors.danger, fontFamily: fonts.semibold },
  avatars: { flexDirection: 'row', marginLeft: 'auto' },
  avatarRing: { borderRadius: 12, borderWidth: 2, borderColor: colors.surface },
  add: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 44, paddingHorizontal: space.sm, borderRadius: radius.lg },
  addText: { color: colors.muted, fontSize: font.base, fontFamily: fonts.medium },
  sheetForm: { gap: space.md, paddingHorizontal: space.lg, paddingBottom: space.sm },
  input: {
    minHeight: 48,
    paddingHorizontal: space.md,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.fieldBorder,
    backgroundColor: colors.field,
    color: colors.text,
    fontSize: font.base,
    fontFamily: fonts.regular,
  },
  sheetSection: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5, paddingHorizontal: space.lg, paddingTop: space.sm },
  sheetEmpty: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, paddingHorizontal: space.lg, paddingVertical: space.md },
  dot: { width: 16, height: 16, borderRadius: 8 },
  archivedRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 52, paddingHorizontal: space.lg, paddingVertical: space.xs },
  archivedTitle: { flex: 1, minWidth: 0, justifyContent: 'center', minHeight: 44 },
  archivedText: { color: colors.text, fontSize: font.base, fontFamily: fonts.medium },
}));
