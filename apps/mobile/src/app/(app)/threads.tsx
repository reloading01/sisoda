import { createThreadSchema, Permission, type ThreadSummary } from '@sisoda/shared';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FlatList, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { errorText } from '../../api';
import { createThread, useThreads } from '../../community';
import { ScreenHeader } from '../../components/ScreenHeader';
import { Button, copyText, EmptyState, ErrorText, Icon, ListSkeleton, PressableScale, Sheet, SheetGroup, SheetHeader, SheetItem, withHaptics } from '../../components/ui';
import { formatDay, formatTime } from '../../format';
import { issueMessage, upper } from '../../i18n';
import { openLocation, webLink } from '../../navigation';
import { canAny, useServer } from '../../servers';
import { font, fonts, makeStyles, radius, space, squircle, useColors } from '../../theme';
import { isUnread, markRead, useUnread } from '../../unread';

export default function Threads() {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const { serverId, channelId } = useLocalSearchParams<{ serverId: string; channelId: string }>();
  const threads = useThreads(channelId);
  const channel = useServer(serverId).data?.channels.find((c) => c.id === channelId);
  const canCreate = !!channel && !channel.archived && canAny(channel.permissions, Permission.CREATE_THREADS | Permission.ADMINISTRATOR);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [menuFor, setMenuFor] = useState<ThreadSummary | null>(null);
  const unread = useUnread().data;
  const menuState = menuFor ? unread?.find((s) => s.channelId === menuFor.id) : undefined;
  const closeMenu = () => setMenuFor(null);

  const open = (thread: ThreadSummary) => {
    openLocation({ serverId, channelId: thread.id, parentId: thread.parentId });
    router.back();
  };

  const create = async () => {
    const parsed = createThreadSchema.safeParse({ name });
    if (!parsed.success) return setError(issueMessage(parsed.error.issues[0]?.message ?? ''));
    setBusy(true);
    setError(null);
    try {
      open(await createThread(channelId, parsed.data.name));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const list = [...(threads.data ?? [])].sort((a, b) => Number(a.archived) - Number(b.archived) || (b.lastMessageAt ?? '').localeCompare(a.lastMessageAt ?? ''));
  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <ScreenHeader title={t('threads.title')} subtitle={channel ? `#${channel.name}` : undefined} />
      {canCreate && (
        <View style={styles.create}>
          <TextInput
            value={name}
            onChangeText={setName}
            placeholder={t('threads.namePlaceholder')}
            placeholderTextColor={colors.faint}
            selectionColor={colors.accent}
            cursorColor={colors.accent}
            maxLength={100}
            accessibilityLabel={t('threads.name')}
            style={styles.input}
          />
          <Button title={t('threads.create')} busy={busy} disabled={!name.trim()} onPress={() => void create()} />
          {error && <ErrorText>{error}</ErrorText>}
        </View>
      )}
      {threads.isPending ? (
        <ListSkeleton rows={5} />
      ) : threads.isError ? (
        <View style={{ padding: space.lg }}>
          <ErrorText>{errorText(threads.error)}</ErrorText>
        </View>
      ) : (
        <FlatList
          showsVerticalScrollIndicator={false}
          data={list}
          keyExtractor={(th) => th.id}
          contentContainerStyle={{ padding: space.md, gap: space.sm, paddingBottom: insets.bottom + space.lg, flexGrow: 1 }}
          ListHeaderComponent={list.length ? <Text style={styles.label}>{upper(t('threads.count', { count: list.length }))}</Text> : undefined}
          ListEmptyComponent={<EmptyState title={t('threads.emptyTitle')} text={t('threads.empty')} />}
          renderItem={({ item }) => (
            <PressableScale
              accessibilityRole="button"
              onPress={() => open(item)}
              onLongPress={withHaptics(() => setMenuFor(item))}
              style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.hover }]}
            >
              <View style={styles.icon}>
                <Icon name="thread" size={20} color={item.archived ? colors.faint : colors.text} />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={[styles.name, item.archived && { color: colors.muted }]}>
                  {item.name}
                </Text>
                <Text numberOfLines={1} style={styles.meta}>
                  {t('threads.messages', { count: item.messageCount })}
                  {item.lastMessageAt ? ` · ${formatDay(item.lastMessageAt)} ${formatTime(item.lastMessageAt)}` : ''}
                  {item.archived ? ` · ${t('threads.archived')}` : ''}
                </Text>
              </View>
              <Icon name="chevronRight" size={16} color={colors.faint} />
            </PressableScale>
          )}
        />
      )}
      <Sheet visible={menuFor !== null} onClose={closeMenu}>
        {menuFor && (
          <>
            <SheetHeader
              leading={<Icon name="thread" size={22} color={colors.muted} />}
              title={menuFor.name}
              subtitle={t('threads.messages', { count: menuFor.messageCount })}
            />
            <SheetGroup>
              <SheetItem
                icon="chat"
                label={t('threads.open')}
                onPress={() => {
                  closeMenu();
                  open(menuFor);
                }}
              />
              {isUnread(menuState) && menuState?.lastMessageId && (
                <SheetItem
                  icon="check"
                  label={t('serverMenu.markRead')}
                  onPress={() => {
                    closeMenu();
                    void markRead(menuFor.id, menuState.lastMessageId!);
                  }}
                />
              )}
              <SheetItem
                icon="link"
                label={t('serverMenu.copyLink')}
                onPress={() => {
                  closeMenu();
                  void copyText(webLink({ serverId, channelId: menuFor.id, parentId: menuFor.parentId }));
                }}
              />
              <SheetItem
                icon="copy"
                label={t('userMenu.copyChannelId')}
                onPress={() => {
                  closeMenu();
                  void copyText(menuFor.id);
                }}
              />
            </SheetGroup>
          </>
        )}
      </Sheet>
    </View>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.base },
  create: { padding: space.lg, gap: space.sm, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  input: {
    minHeight: 48,
    backgroundColor: colors.field,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radius.xl,
    paddingHorizontal: space.md,
    color: colors.text,
    fontSize: font.base,
    fontFamily: fonts.regular,
  },
  label: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5, paddingHorizontal: space.xs, paddingBottom: space.xs },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, backgroundColor: colors.raised, borderRadius: radius.card, padding: space.md, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  icon: { width: 40, height: 40, borderRadius: squircle(40), backgroundColor: colors.base, alignItems: 'center', justifyContent: 'center' },
  name: { color: colors.text, fontSize: font.base, fontFamily: fonts.semibold },
  meta: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.regular },
}));
