import type { MessageLocation, ScheduledMessage } from '@sisoda/shared';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FlatList, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Alert } from '../../dialog';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { errorText } from '../../api';
import { markInboxRead, setSaved, useInbox, useSaved } from '../../community';
import { MessageCard } from '../../components/MessageCard';
import { ScreenHeader } from '../../components/ScreenHeader';
import { Button, EmptyState, ErrorText, ListSkeleton, Sheet, SheetHeader, SheetItem } from '../../components/ui';
import { DateTimeSheet } from '../../components/DateTimeSheet';
import { dateTimeLabel } from '../../events';
import { issueMessage } from '../../i18n';
import {
  cancelScheduled,
  deleteReminder,
  editScheduled,
  setReminderDone,
  setThreadJoined,
  useHighlights,
  useJoinedThreads,
  useReminders,
  useScheduledMessages,
} from '../../organize';
import { formatAgo } from '../../format';
import { locationOf, openLocation } from '../../navigation';
import { useServers } from '../../servers';
import { isUnread, useUnread } from '../../unread';
import { font, fonts, makeStyles, radius, space, useColors } from '../../theme';

const tabs = ['mentions', 'following', 'reminders', 'scheduled', 'highlights', 'saved'] as const;
type Tab = (typeof tabs)[number];

function go(item: MessageLocation) {
  openLocation(locationOf(item));
  router.dismissTo('/');
}

const whereOf = (item: MessageLocation) => (item.serverName ? `${item.serverName} / ${item.channelName}` : item.channelName);

function Mentions() {
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const inbox = useInbox();
  if (inbox.isPending) return <ListSkeleton avatar rows={5} />;
  if (inbox.isError) return <ErrorText>{errorText(inbox.error)}</ErrorText>;
  const items = inbox.data.pages.flatMap((p) => p.items);
  const unread = inbox.data.pages[0]?.unreadCount ?? 0;
  return (
    <FlatList
      showsVerticalScrollIndicator={false}
      data={items}
      keyExtractor={(item) => item.message.id}
      onEndReached={() => {
        if (inbox.hasNextPage && !inbox.isFetchingNextPage) void inbox.fetchNextPage();
      }}
      contentContainerStyle={{ padding: space.md, gap: space.sm, paddingBottom: insets.bottom + space.lg, flexGrow: 1 }}
      ListHeaderComponent={
        unread > 0 ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => markInboxRead().catch((err: unknown) => Alert.alert(t('inbox.title'), errorText(err)))}
            style={styles.markAll}
          >
            <Text style={styles.markAllText}>{t('inbox.markAll', { count: unread })}</Text>
          </Pressable>
        ) : undefined
      }
      ListEmptyComponent={<EmptyState title={t('inbox.emptyTitle')} text={t('inbox.empty')} />}
      renderItem={({ item }) => (
        <MessageCard
          message={item.message}
          where={`${whereOf(item)} · ${t(`inbox.reasons.${item.reason}`)}`}
          location={locationOf(item)}
          unread={!item.readAt}
          onPress={() => {
            if (!item.readAt) void markInboxRead([item.message.id]);
            go(item);
          }}
          menu={(close) =>
            !item.readAt && (
              <SheetItem
                icon="check"
                label={t('inbox.markRead')}
                onPress={() => {
                  close();
                  markInboxRead([item.message.id]).catch((err: unknown) => Alert.alert(t('inbox.markRead'), errorText(err)));
                }}
              />
            )
          }
        />
      )}
    />
  );
}

function Saved() {
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const saved = useSaved();
  if (saved.isPending) return <ListSkeleton avatar rows={5} />;
  if (saved.isError) return <ErrorText>{errorText(saved.error)}</ErrorText>;
  const items = saved.data.pages.flatMap((p) => p.items);
  return (
    <FlatList
      showsVerticalScrollIndicator={false}
      data={items}
      keyExtractor={(item) => item.message.id}
      onEndReached={() => {
        if (saved.hasNextPage && !saved.isFetchingNextPage) void saved.fetchNextPage();
      }}
      contentContainerStyle={{ padding: space.md, gap: space.sm, paddingBottom: insets.bottom + space.lg, flexGrow: 1 }}
      ListEmptyComponent={<EmptyState title={t('inbox.savedEmptyTitle')} text={t('inbox.savedEmpty')} />}
      renderItem={({ item }) => (
        <MessageCard
          message={item.message}
          where={whereOf(item)}
          location={locationOf(item)}
          onPress={() => go(item)}
          menu={(close) => (
            <SheetItem
              icon="bookmark"
              label={t('chat.unsave')}
              onPress={() => {
                close();
                setSaved(item.message.id, false).catch((err: unknown) => Alert.alert(t('chat.unsave'), errorText(err)));
              }}
            />
          )}
          actions={
            <Pressable
              accessibilityRole="button"
              onPress={() => setSaved(item.message.id, false).catch((err: unknown) => Alert.alert(t('chat.unsave'), errorText(err)))}
              hitSlop={6}
              style={styles.remove}
            >
              <Text style={styles.removeText}>{t('chat.unsave')}</Text>
            </Pressable>
          }
        />
      )}
    />
  );
}

function Reminders() {
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const reminders = useReminders();
  if (reminders.isPending) return <ListSkeleton avatar rows={5} />;
  if (reminders.isError) return <ErrorText>{errorText(reminders.error)}</ErrorText>;
  const fail = (err: unknown) => Alert.alert(t('organize.reminders.action'), errorText(err));
  return (
    <FlatList
      showsVerticalScrollIndicator={false}
      data={reminders.data}
      keyExtractor={(item) => item.id}
      contentContainerStyle={{ padding: space.md, gap: space.sm, paddingBottom: insets.bottom + space.lg, flexGrow: 1 }}
      ListEmptyComponent={<EmptyState title={t('organize.reminders.emptyTitle')} text={t('organize.reminders.empty')} />}
      renderItem={({ item }) => (
        <MessageCard
          message={item.message}
          where={`${whereOf(item)} · ${item.doneAt ? t('organize.reminders.done') : item.firedAt ? t('organize.reminders.overdue') : dateTimeLabel(item.remindAt)}`}
          location={locationOf(item)}
          unread={!!item.firedAt && !item.doneAt}
          onPress={() => go(item)}
          menu={(close) => (
            <SheetItem
              icon="trash"
              label={t('organize.reminders.delete')}
              danger
              onPress={() => {
                close();
                deleteReminder(item.id).catch(fail);
              }}
            />
          )}
          actions={
            <Pressable
              accessibilityRole="button"
              onPress={() => setReminderDone(item.id, !item.doneAt).catch(fail)}
              hitSlop={6}
              style={styles.remove}
            >
              <Text style={styles.removeText}>{item.doneAt ? t('organize.reminders.markUndone') : t('organize.reminders.markDone')}</Text>
            </Pressable>
          }
        />
      )}
    />
  );
}

function Scheduled() {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const scheduled = useScheduledMessages();
  const [editing, setEditing] = useState<ScheduledMessage | null>(null);
  const [editingText, setEditingText] = useState<ScheduledMessage | null>(null);
  const [draft, setDraft] = useState('');
  const fail = (err: unknown) => Alert.alert(t('organize.scheduled.action'), errorText(err));
  if (scheduled.isPending) return <ListSkeleton rows={4} />;
  if (scheduled.isError) return <ErrorText>{errorText(scheduled.error)}</ErrorText>;
  return (
    <>
      <FlatList
        showsVerticalScrollIndicator={false}
        data={scheduled.data}
        keyExtractor={(item) => item.id}
        contentContainerStyle={{ padding: space.md, gap: space.sm, paddingBottom: insets.bottom + space.lg, flexGrow: 1 }}
        ListEmptyComponent={<EmptyState title={t('organize.scheduled.emptyTitle')} text={t('organize.scheduled.empty')} />}
        renderItem={({ item }) => (
          <View style={styles.scheduled}>
            <Text style={[styles.scheduledWhen, item.failedAt !== null && { color: colors.danger }]}>
              {item.failedAt
                ? t('organize.scheduled.failed', { reason: issueMessage(item.failureReason ?? '') })
                : t('organize.scheduled.sendAt', { time: dateTimeLabel(item.sendAt) })}
            </Text>
            <Text numberOfLines={1} style={styles.scheduledWhere}>
              {whereOf(item)}
            </Text>
            <Text numberOfLines={4} style={styles.scheduledText}>
              {item.content}
            </Text>
            <View style={styles.scheduledActions}>
              <Pressable accessibilityRole="button" hitSlop={6} onPress={() => setEditing(item)}>
                <Text style={styles.removeText}>{t('organize.scheduled.edit')}</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                hitSlop={6}
                onPress={() => {
                  setDraft(item.content);
                  setEditingText(item);
                }}
              >
                <Text style={styles.removeText}>{t('organize.scheduled.editText')}</Text>
              </Pressable>
              <Pressable accessibilityRole="button" hitSlop={6} onPress={() => cancelScheduled(item.id).catch(fail)}>
                <Text style={styles.removeText}>{t('organize.scheduled.cancel')}</Text>
              </Pressable>
            </View>
          </View>
        )}
      />
      <DateTimeSheet
        key={editing?.id ?? 'closed'}
        visible={editing !== null}
        title={t('organize.scheduled.title')}
        value={editing ? new Date(Math.max(Date.parse(editing.sendAt), Date.now() + 60_000)) : new Date()}
        onClose={() => setEditing(null)}
        onPick={(sendAt) => {
          if (editing) editScheduled(editing.id, { sendAt }).catch(fail);
          setEditing(null);
        }}
      />
      <Sheet visible={editingText !== null} onClose={() => setEditingText(null)}>
        <SheetHeader title={t('organize.scheduled.editText')} />
        <View style={styles.editBody}>
          <TextInput
            value={draft}
            onChangeText={setDraft}
            multiline
            maxLength={4000}
            autoFocus
            selectionColor={colors.accent}
            cursorColor={colors.accent}
            style={styles.editInput}
          />
          <Button
            title={t('organize.scheduled.save')}
            disabled={!draft.trim()}
            onPress={() => {
              if (editingText) editScheduled(editingText.id, { content: draft.trim() }).catch(fail);
              setEditingText(null);
            }}
          />
        </View>
      </Sheet>
    </>
  );
}

function Highlights() {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const highlights = useHighlights();
  if (highlights.isPending) return <ListSkeleton avatar rows={5} />;
  if (highlights.isError) return <ErrorText>{errorText(highlights.error)}</ErrorText>;
  const items = highlights.data.pages.flatMap((p) => p.items);
  return (
    <FlatList
      showsVerticalScrollIndicator={false}
      data={items}
      keyExtractor={(item) => item.message.id}
      onEndReached={() => {
        if (highlights.hasNextPage && !highlights.isFetchingNextPage) void highlights.fetchNextPage();
      }}
      contentContainerStyle={{ padding: space.md, gap: space.sm, paddingBottom: insets.bottom + space.lg, flexGrow: 1 }}
      ListEmptyComponent={<EmptyState title={t('organize.highlights.emptyTitle')} text={t('organize.highlights.empty')} />}
      renderItem={({ item }) => (
        <MessageCard
          message={item.message}
          where={whereOf(item)}
          location={locationOf(item)}
          unread={!item.readAt}
          onPress={() => {
            if (!item.readAt) void markInboxRead([item.message.id]);
            go(item);
          }}
        />
      )}
    />
  );
}

function Following() {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const threads = useJoinedThreads();
  const unread = useUnread().data;
  const servers = useServers().data;
  if (threads.isPending) return <ListSkeleton rows={5} />;
  if (threads.isError) return <ErrorText>{errorText(threads.error)}</ErrorText>;
  const sorted = [...threads.data].sort((a, b) => (b.lastMessageAt ?? '').localeCompare(a.lastMessageAt ?? ''));
  return (
    <FlatList
      showsVerticalScrollIndicator={false}
      data={sorted}
      keyExtractor={(item) => item.id}
      contentContainerStyle={{ padding: space.md, gap: space.sm, paddingBottom: insets.bottom + space.lg, flexGrow: 1 }}
      ListEmptyComponent={<EmptyState title={t('inbox.followingEmptyTitle')} text={t('inbox.followingEmpty')} />}
      renderItem={({ item }) => {
        const server = servers?.find((s) => s.id === item.serverId)?.name;
        return (
          <View style={styles.scheduled}>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                openLocation({ serverId: item.serverId, channelId: item.id, parentId: item.parentId });
                router.dismissTo('/');
              }}
              style={styles.threadRow}
            >
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={styles.threadName}>
                  {item.name}
                </Text>
                <Text numberOfLines={1} style={styles.scheduledWhere}>
                  {server ? `${server} / #${item.parentName}` : `#${item.parentName}`}
                  {item.lastMessageAt ? ` · ${formatAgo(item.lastMessageAt)}` : ''}
                </Text>
              </View>
              {isUnread(unread?.find((s) => s.channelId === item.id)) && (
                <View accessibilityLabel={t('shell.unread')} style={[styles.dot, { backgroundColor: colors.accent }]} />
              )}
            </Pressable>
            <Pressable
              accessibilityRole="button"
              hitSlop={6}
              onPress={() => setThreadJoined(item.id, false).catch((err: unknown) => Alert.alert(t('organize.threads.leave'), errorText(err)))}
              style={styles.remove}
            >
              <Text style={styles.removeText}>{t('organize.threads.leave')}</Text>
            </Pressable>
          </View>
        );
      }}
    />
  );
}

// Mentions and replies from every server in one list, next to reminders, scheduled messages,
// highlights and saved messages.
export default function Inbox() {
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ tab?: Tab }>();
  const [tab, setTab] = useState<Tab>(tabs.includes(params.tab as Tab) ? (params.tab as Tab) : 'mentions');
  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <ScreenHeader title={t('inbox.title')} />
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.tabsScroll} contentContainerStyle={styles.tabs} accessibilityRole="tablist">
        {tabs.map((value) => (
          <Pressable
            key={value}
            accessibilityRole="tab"
            accessibilityState={{ selected: tab === value }}
            onPress={() => setTab(value)}
            style={[styles.tab, tab === value && styles.tabOn]}
          >
            <Text style={[styles.tabText, tab === value && styles.tabTextOn]}>{t(`inbox.tabs.${value}`)}</Text>
          </Pressable>
        ))}
      </ScrollView>
      {tab === 'mentions' ? (
        <Mentions />
      ) : tab === 'following' ? (
        <Following />
      ) : tab === 'reminders' ? (
        <Reminders />
      ) : tab === 'scheduled' ? (
        <Scheduled />
      ) : tab === 'highlights' ? (
        <Highlights />
      ) : (
        <Saved />
      )}
    </View>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.base },
  tabsScroll: { flexGrow: 0 },
  tabs: { flexDirection: 'row', gap: space.xs, paddingHorizontal: space.md, paddingVertical: space.sm },
  tab: { alignItems: 'center', justifyContent: 'center', minHeight: 36, borderRadius: radius.pill, paddingHorizontal: space.md + 2, backgroundColor: colors.surface },
  scheduled: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: space.md, gap: 4 },
  scheduledWhen: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.semibold },
  scheduledWhere: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular },
  scheduledText: { color: colors.text, fontSize: font.base, fontFamily: fonts.regular },
  threadRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  threadName: { color: colors.text, fontSize: font.base, fontFamily: fonts.semibold },
  dot: { width: 8, height: 8, borderRadius: 4 },
  scheduledActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: space.lg, paddingTop: space.xs },
  editBody: { paddingHorizontal: space.lg, gap: space.md },
  editInput: {
    minHeight: 96,
    maxHeight: 240,
    textAlignVertical: 'top',
    backgroundColor: colors.field,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radius.lg,
    padding: space.md,
    color: colors.text,
    fontSize: font.base,
    fontFamily: fonts.regular,
  },
  tabOn: { backgroundColor: colors.raised },
  tabText: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.semibold },
  tabTextOn: { color: colors.text },
  markAll: { alignSelf: 'flex-end', paddingVertical: space.xs, paddingHorizontal: space.sm, borderRadius: radius.md },
  markAllText: { color: colors.accent, fontSize: font.sm, fontFamily: fonts.semibold },
  remove: { alignSelf: 'flex-end' },
  removeText: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.semibold },
}));
