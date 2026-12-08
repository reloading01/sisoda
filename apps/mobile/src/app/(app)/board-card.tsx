import {
  BOARD_CARD_ASSIGNEES_MAX,
  BOARD_CARD_DESCRIPTION_MAX,
  BOARD_CARD_LABELS_MAX,
  BOARD_LABEL_NAME_MAX,
  MESSAGE_MAX_LENGTH,
  ROLE_COLOR_PRESETS,
  type BoardCard,
  type BoardColumn,
  type Channel,
  type UpdateBoardCardInput,
} from '@sisoda/shared';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Alert } from '../../dialog';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { errorText, useCurrentUser } from '../../api';
import { LabelChip, memberAvatar } from '../../components/Board';
import { useConversationUsers } from '../../components/ChatPane';
import { ColorSwatches } from '../../components/ColorSwatches';
import { DateTimeSheet } from '../../components/DateTimeSheet';
import { Markdown } from '../../components/Markdown';
import { ScreenHeader } from '../../components/ScreenHeader';
import { InfoRow, LinkRow, Section, SettingsScreen, useSettingsStyles } from '../../components/SettingsList';
import {
  Avatar,
  Button,
  EmptyState,
  ErrorText,
  Field,
  Icon,
  IconButton,
  ListSkeleton,
  Sheet,
  SheetGroup,
  SheetHeader,
  SheetItem,
  SheetScroll,
} from '../../components/ui';
import {
  canRemoveCard,
  canWriteBoard,
  deleteCard,
  firstComment,
  isOverdue,
  moveCard,
  openCardThread,
  updateCard,
  useArchivedCards,
  useBoard,
} from '../../boards';
import { formatDateTime, formatDay } from '../../format';
import { openLocation } from '../../navigation';
import { displayName, useMembers, useServer, type Member } from '../../servers';
import { font, fonts, makeStyles, radius, space, useColors } from '../../theme';

// A card opened from the board (cardId) or from its thread's header (threadId).
export default function BoardCardScreen() {
  const { serverId, channelId, cardId, threadId } = useLocalSearchParams<{ serverId: string; channelId: string; cardId?: string; threadId?: string }>();
  const { t } = useTranslation();
  const settingsStyles = useSettingsStyles();
  const insets = useSafeAreaInsets();
  const board = useServer(serverId).data?.channels.find((c) => c.id === channelId);
  const cards = useBoard(channelId);
  const matches = (c: BoardCard) => (cardId ? c.id === cardId : c.threadId === threadId);
  const active = cards.data?.cards.find(matches);
  const archived = useArchivedCards(channelId, cards.isSuccess && !active);
  const card = active ?? archived.data?.cards.find(matches);
  if (!board || !card || !cards.data) {
    const missing = cards.isError || archived.isError || archived.isSuccess;
    return (
      <View style={[settingsStyles.root, { paddingTop: insets.top }]}>
        <ScreenHeader title={t('boards.panel.title')} subtitle={board ? `#${board.name}` : undefined} />
        {missing ? <EmptyState title={t('boards.card.notFound')} text={errorText(cards.error ?? archived.error ?? '') || undefined} /> : <ListSkeleton rows={5} />}
      </View>
    );
  }
  return <CardDetails key={card.id} serverId={serverId} board={board} card={card} columns={cards.data.columns} fromThread={!!threadId} />;
}

type Picker = 'column' | 'assign' | 'label' | 'due' | 'menu' | null;

function CardDetails({
  serverId,
  board,
  card,
  columns,
  fromThread,
}: {
  serverId: string;
  board: Channel;
  card: BoardCard;
  columns: BoardColumn[];
  fromThread: boolean;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const { users, nameOf } = useConversationUsers({ serverId, channelId: board.id });
  const memberList = useMembers(serverId).data;
  const members = useMemo(() => new Map(memberList?.map((m) => [m.user.id, m])), [memberList]);
  const [title, setTitle] = useState(card.title);
  const [editing, setEditing] = useState(false);
  const [description, setDescription] = useState(card.description);
  const [picker, setPicker] = useState<Picker>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setTitle(card.title), [card.title]);
  useEffect(() => {
    if (!editing) setDescription(card.description);
  }, [card.description, editing]);

  const canWrite = canWriteBoard(board);
  const canRemove = canRemoveCard(board, card, me.id);
  const column = columns.find((c) => c.id === card.columnId);
  const creator = card.creatorId ? members.get(card.creatorId) : undefined;
  const overdue = isOverdue(card, columns, Date.now());
  const nameOfMember = (userId: string) => {
    const member = members.get(userId);
    return member ? displayName(member) : t('boards.panel.formerMember');
  };

  const run = async (action: () => Promise<unknown>) => {
    setError(null);
    setBusy(true);
    try {
      await action();
      return true;
    } catch (err) {
      setError(errorText(err));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const save = (body: UpdateBoardCardInput) => run(() => updateCard(card, body));
  const saveTitle = () => {
    const next = title.trim();
    if (next && next !== card.title) void save({ title: next });
    else setTitle(card.title);
  };
  const leave = () => {
    // The card's thread goes with it, so a card opened from there goes back to the board.
    if (fromThread) openLocation({ serverId, channelId: board.id });
    router.back();
  };
  const confirmDelete = () => {
    setPicker(null);
    Alert.alert(t('boards.panel.delete'), t('boards.panel.deleteMessage', { title: card.title }), [
      { text: t('actions.cancel'), style: 'cancel' },
      { text: t('boards.panel.deleteConfirm'), style: 'destructive', onPress: () => void run(() => deleteCard(card)).then((ok) => ok && leave()) },
    ]);
  };

  return (
    <SettingsScreen
      title={card.archived ? t('boards.panel.archivedNote') : (column?.name ?? t('boards.panel.title'))}
      subtitle={`#${board.name}`}
      actions={canRemove ? <IconButton icon="more" label={t('boards.panel.options')} onPress={() => setPicker('menu')} /> : undefined}
    >
      {canWrite ? (
        <Field
          label={t('boards.card.titleLabel')}
          value={title}
          onChangeText={setTitle}
          maxLength={100}
          onEndEditing={saveTitle}
          returnKeyType="done"
        />
      ) : (
        <Text accessibilityRole="header" style={styles.title}>
          {card.title}
        </Text>
      )}
      {error && <ErrorText>{error}</ErrorText>}

      <Section>
        {canWrite && !card.archived ? (
          <LinkRow icon="layers" label={t('boards.panel.column')} value={column?.name} onPress={() => setPicker('column')} />
        ) : (
          <InfoRow label={t('boards.panel.column')} value={card.archived ? t('boards.panel.archivedNote') : (column?.name ?? '')} />
        )}
        {canWrite ? (
          <LinkRow
            icon="clock"
            label={t('boards.panel.due')}
            value={card.dueAt ? formatDay(card.dueAt) : t('boards.panel.noDue')}
            hint={overdue ? t('boards.card.overdue') : undefined}
            onPress={() => setPicker('due')}
          />
        ) : (
          <InfoRow label={t('boards.panel.due')} value={card.dueAt ? formatDay(card.dueAt) : t('boards.panel.noDue')} />
        )}
        {canWrite && card.dueAt && <LinkRow icon="close" label={t('boards.panel.clearDue')} onPress={() => void save({ dueAt: null })} />}
      </Section>

      <Section title={t('boards.panel.assignees')}>
        {card.assigneeIds.map((userId) => {
          const member = members.get(userId);
          const name = nameOfMember(userId);
          return (
            <View key={userId} style={styles.row}>
              <Avatar user={member ? memberAvatar(member) : { username: name, avatarUrl: null }} size={28} />
              <Text numberOfLines={1} style={styles.rowText}>
                {name}
              </Text>
              {canWrite && (
                <IconButton
                  icon="close"
                  size={18}
                  label={t('boards.panel.unassign', { name })}
                  onPress={() => void save({ assigneeIds: card.assigneeIds.filter((id) => id !== userId) })}
                />
              )}
            </View>
          );
        })}
        {card.assigneeIds.length === 0 && !canWrite && <Text style={styles.none}>{t('boards.panel.nobody')}</Text>}
        {canWrite && card.assigneeIds.length < BOARD_CARD_ASSIGNEES_MAX && (
          <LinkRow icon="userPlus" label={t('boards.panel.assign')} onPress={() => setPicker('assign')} />
        )}
      </Section>

      <Section title={t('boards.panel.labels')}>
        {card.labels.length > 0 && (
          <View style={styles.labels}>
            {card.labels.map((label) => (
              <LabelChip
                key={label.name}
                label={label}
                {...(canWrite && { onRemove: () => void save({ labels: card.labels.filter((l) => l !== label) }) })}
              />
            ))}
          </View>
        )}
        {card.labels.length === 0 && !canWrite && <Text style={styles.none}>{t('boards.panel.noLabels')}</Text>}
        {canWrite && card.labels.length < BOARD_CARD_LABELS_MAX && (
          <LinkRow icon="tag" label={t('boards.panel.addLabel')} onPress={() => setPicker('label')} />
        )}
      </Section>

      <Section title={t('boards.panel.description')}>
        {editing ? (
          <View style={styles.block}>
            <TextInput
              autoFocus
              multiline
              value={description}
              onChangeText={setDescription}
              maxLength={BOARD_CARD_DESCRIPTION_MAX}
              placeholder={t('boards.panel.descriptionPlaceholder')}
              placeholderTextColor={colors.faint}
              selectionColor={colors.accent}
              cursorColor={colors.accent}
              accessibilityLabel={t('boards.panel.description')}
              style={styles.textarea}
            />
            <View style={styles.buttons}>
              <Button
                title={t('actions.save')}
                busy={busy}
                onPress={() => void save({ description }).then((ok) => ok && setEditing(false))}
              />
              <Button
                title={t('actions.cancel')}
                variant="secondary"
                onPress={() => {
                  setDescription(card.description);
                  setEditing(false);
                }}
              />
            </View>
          </View>
        ) : (
          <View style={styles.block}>
            {card.description ? (
              <Markdown content={card.description} users={users} nameOf={nameOf} serverId={serverId} />
            ) : (
              <Text style={styles.noneText}>{t('boards.panel.noDescription')}</Text>
            )}
            {canWrite && (
              <Pressable accessibilityRole="button" hitSlop={8} onPress={() => setEditing(true)} style={styles.edit}>
                <Icon name="pencil" size={14} color={colors.muted} />
                <Text style={styles.editText}>{t('boards.panel.editDescription')}</Text>
              </Pressable>
            )}
          </View>
        )}
      </Section>

      <Section title={t('boards.panel.comments')}>
        {card.threadId ? (
          <LinkRow
            icon="chat"
            label={t('boards.panel.comments')}
            value={card.commentCount > 0 ? t('boards.card.comments', { count: card.commentCount }) : undefined}
            onPress={() => void run(() => openCardThread(serverId, card))}
          />
        ) : canWrite ? (
          <FirstComment card={card} serverId={serverId} />
        ) : (
          <Text style={styles.none}>{t('boards.panel.noComments')}</Text>
        )}
      </Section>

      <Text style={styles.created}>
        {t('boards.panel.created', { name: creator ? displayName(creator) : t('boards.panel.formerMember'), date: formatDateTime(card.createdAt) })}
        {card.updatedAt !== card.createdAt && ` · ${t('boards.panel.updated', { date: formatDateTime(card.updatedAt) })}`}
      </Text>

      <Sheet visible={picker === 'column'} onClose={() => setPicker(null)}>
        <SheetHeader title={t('boards.move.toColumn')} subtitle={card.title} />
        <SheetScroll>
          <SheetGroup>
            {columns.map((c) => (
              <SheetItem
                key={c.id}
                icon="layers"
                label={c.name}
                selected={c.id === card.columnId}
                onPress={() => {
                  setPicker(null);
                  if (c.id !== card.columnId) void run(() => moveCard(card, c.id, Number.MAX_SAFE_INTEGER));
                }}
              />
            ))}
          </SheetGroup>
        </SheetScroll>
      </Sheet>
      <AssignSheet
        visible={picker === 'assign'}
        card={card}
        members={memberList ?? []}
        onPick={(userId) => {
          setPicker(null);
          void save({ assigneeIds: [...card.assigneeIds, userId] });
        }}
        onClose={() => setPicker(null)}
      />
      {picker === 'label' && (
        <LabelSheet
          card={card}
          onAdd={(name, color) => {
            setPicker(null);
            void save({ labels: [...card.labels, { name, color }] });
          }}
          onClose={() => setPicker(null)}
        />
      )}
      <DateTimeSheet
        key={picker === 'due' ? 'due' : 'closed'}
        visible={picker === 'due'}
        title={t('boards.panel.due')}
        value={card.dueAt ? new Date(card.dueAt) : endOfToday()}
        onClose={() => setPicker(null)}
        onPick={(date) => {
          setPicker(null);
          void save({ dueAt: date.toISOString() });
        }}
      />
      <Sheet visible={picker === 'menu'} onClose={() => setPicker(null)}>
        <SheetHeader leading={<Icon name="list" size={22} color={colors.muted} />} title={card.title} />
        <SheetGroup>
          <SheetItem
            icon="archive"
            label={card.archived ? t('boards.panel.unarchive') : t('boards.panel.archive')}
            onPress={() => {
              setPicker(null);
              void save({ archived: !card.archived });
            }}
          />
          <SheetItem icon="trash" danger label={t('boards.panel.delete')} onPress={confirmDelete} />
        </SheetGroup>
      </Sheet>
    </SettingsScreen>
  );
}

// Like the web's date field: a due date means the end of that day.
const endOfToday = () => {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59);
};

function AssignSheet({
  visible,
  card,
  members,
  onPick,
  onClose,
}: {
  visible: boolean;
  card: BoardCard;
  members: Member[];
  onPick: (userId: string) => void;
  onClose: () => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const [query, setQuery] = useState('');
  const needle = query.trim().toLocaleLowerCase('tr-TR');
  const assignable = members.filter((m) => !m.user.bot && !card.assigneeIds.includes(m.user.id));
  const matching = assignable
    .filter((m) => m.user.id !== me.id)
    .filter((m) => !needle || displayName(m).toLocaleLowerCase('tr-TR').includes(needle) || m.user.username.toLowerCase().includes(needle));
  const self = assignable.find((m) => m.user.id === me.id);
  return (
    <Sheet visible={visible} onClose={onClose}>
      <SheetHeader title={t('boards.panel.assign')} subtitle={card.title} />
      <View style={styles.sheetForm}>
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder={t('boards.panel.searchMembers')}
          placeholderTextColor={colors.faint}
          selectionColor={colors.accent}
          cursorColor={colors.accent}
          accessibilityLabel={t('boards.panel.searchMembers')}
          autoCorrect={false}
          autoCapitalize="none"
          style={styles.input}
        />
      </View>
      <SheetScroll>
        <SheetGroup>
          {self && !needle && <SheetItem leading={<Avatar user={memberAvatar(self)} size={28} />} label={t('boards.panel.assignMe')} onPress={() => onPick(me.id)} />}
          {matching.map((m) => (
            <SheetItem key={m.user.id} leading={<Avatar user={memberAvatar(m)} size={28} />} label={displayName(m)} onPress={() => onPick(m.user.id)} />
          ))}
        </SheetGroup>
        {matching.length === 0 && !(self && !needle) && <Text style={styles.sheetEmpty}>{t('boards.panel.noMembers')}</Text>}
      </SheetScroll>
    </Sheet>
  );
}

function LabelSheet({ card, onAdd, onClose }: { card: BoardCard; onAdd: (name: string, color: string) => void; onClose: () => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [color, setColor] = useState(ROLE_COLOR_PRESETS[0]!);
  const trimmed = name.trim();
  const taken = card.labels.some((l) => l.name.toLocaleLowerCase('tr-TR') === trimmed.toLocaleLowerCase('tr-TR'));
  return (
    <Sheet visible onClose={onClose}>
      <SheetHeader title={t('boards.panel.addLabel')} subtitle={card.title} />
      <View style={styles.sheetForm}>
        <Field
          autoFocus
          label={t('boards.panel.labelName')}
          value={name}
          onChangeText={setName}
          maxLength={BOARD_LABEL_NAME_MAX}
          error={taken ? t('boards.panel.labelTaken') : undefined}
        />
        <ColorSwatches value={color} allowNone={false} onChange={(next) => next && setColor(next)} />
        <Button title={t('boards.panel.addLabel')} disabled={!trimmed || taken} onPress={() => onAdd(trimmed, color)} />
      </View>
    </Sheet>
  );
}

function FirstComment({ card, serverId }: { card: BoardCard; serverId: string }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const [content, setContent] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async () => {
    if (!content.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await openCardThread(serverId, await firstComment(card, content));
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  return (
    <View style={styles.block}>
      <TextInput
        multiline
        value={content}
        onChangeText={setContent}
        maxLength={MESSAGE_MAX_LENGTH}
        placeholder={t('boards.panel.firstComment')}
        placeholderTextColor={colors.faint}
        selectionColor={colors.accent}
        cursorColor={colors.accent}
        accessibilityLabel={t('boards.panel.firstComment')}
        style={styles.textarea}
      />
      {error && <ErrorText>{error}</ErrorText>}
      <Button title={t('boards.panel.send')} busy={busy} disabled={!content.trim()} onPress={() => void send()} />
    </View>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  title: { color: colors.text, fontSize: font.xl, fontFamily: fonts.bold, lineHeight: 26 },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 52, paddingLeft: space.lg, paddingRight: space.xs },
  rowText: { flex: 1, minWidth: 0, color: colors.text, fontSize: font.base, fontFamily: fonts.medium },
  none: { color: colors.faint, fontSize: font.sm, fontFamily: fonts.regular, paddingHorizontal: space.lg, paddingVertical: space.md },
  noneText: { color: colors.faint, fontSize: font.sm, fontFamily: fonts.regular },
  labels: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs, paddingHorizontal: space.lg, paddingTop: space.md, paddingBottom: space.xs },
  block: { gap: space.md, padding: space.lg },
  buttons: { flexDirection: 'row', gap: space.sm },
  edit: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', minHeight: 32 },
  editText: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.semibold },
  textarea: {
    minHeight: 120,
    maxHeight: 320,
    textAlignVertical: 'top',
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.fieldBorder,
    backgroundColor: colors.field,
    color: colors.text,
    fontSize: font.base,
    fontFamily: fonts.regular,
  },
  created: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular, paddingHorizontal: space.xs },
  sheetForm: { gap: space.md, paddingHorizontal: space.lg, paddingBottom: space.sm },
  sheetEmpty: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, paddingHorizontal: space.lg, paddingVertical: space.md },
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
}));
