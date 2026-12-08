import { auditActions, displayNameOf, type AuditAction, type AuditLogEntry, type AuditLogResponse, type ServerDetail } from '@sisoda/shared';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Pressable, RefreshControl, SectionList, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api } from '../../../api';
import { ScreenHeader } from '../../../components/ScreenHeader';
import { useSettingsStyles } from '../../../components/SettingsList';
import { Avatar, Button, EmptyState, ErrorText, Icon, ListSkeleton, Sheet, SheetGroup, SheetHeader, SheetItem, SheetScroll, type IconName } from '../../../components/ui';
import { formatDay, formatTime, sameDay } from '../../../format';
import { currentLanguage, upper } from '../../../i18n';
import { formatRemaining, settingsKeys, SettingsGate } from '../../../serverSettings';
import { useMembers, type Member } from '../../../servers';
import { font, fonts, makeStyles, radius, space, useColors } from '../../../theme';

function iconOf(action: AuditAction): IconName {
  if (action === 'OWNERSHIP_TRANSFER') return 'crown';
  if (action === 'MEMBER_KICK') return 'userMinus';
  if (action === 'MEMBER_BAN' || action === 'MEMBER_UNBAN') return 'hammer';
  if (action === 'MEMBER_TIMEOUT' || action === 'AUTOMOD_TIMEOUT') return 'clock';
  if (action === 'MEMBER_VOICE_MUTE') return 'micOff';
  if (action === 'MEMBER_VOICE_DEAFEN') return 'headphonesOff';
  if (action === 'MEMBER_VOICE_MOVE') return 'move';
  if (action === 'MEMBER_VOICE_DISCONNECT') return 'speakerOff';
  if (action === 'MESSAGE_PIN' || action === 'MESSAGE_UNPIN') return 'pin';
  if (action === 'MESSAGE_PUBLISH' || action === 'CHANNEL_FOLLOW' || action === 'CHANNEL_UNFOLLOW') return 'megaphone';
  if (action === 'REPORT_RESOLVE') return 'flag';
  if (action === 'BOT_ADD') return 'bot';
  if (action.endsWith('_DELETE') && action.startsWith('MESSAGE')) return 'trash';
  const prefixes: [string, IconName][] = [
    ['SERVER_', 'gear'],
    ['CHANNEL_OVERWRITE', 'lock'],
    ['CATEGORY_OVERWRITE', 'lock'],
    ['CHANNEL_', 'hash'],
    ['CATEGORY_', 'folder'],
    ['ROLE_', 'shield'],
    ['MEMBER_ROLE', 'tag'],
    ['STAGE_', 'stage'],
    ['MESSAGE_', 'chat'],
    ['INVITE_', 'link'],
    ['WEBHOOK_', 'webhook'],
    ['AUTOMOD_', 'shieldCheck'],
    ['TEMPLATE_', 'layers'],
    ['VANITY_', 'globe'],
    ['DISCOVERY_', 'compass'],
    ['STICKER_', 'sticker'],
    ['SOUND_', 'music'],
  ];
  return prefixes.find(([prefix]) => action.startsWith(prefix))?.[1] ?? 'history';
}

// Details are free-form per action; these are the keys the API writes that are worth showing (web: useAuditText).
function useAuditText(server: ServerDetail, members: Member[] | undefined) {
  const { t } = useTranslation();
  const names = new Map<string, string>([
    ...(members ?? []).map((m) => [m.user.id, m.user.username] as const),
    ...server.roles.map((r) => [r.id, r.name] as const),
    ...server.channels.map((c) => [c.id, c.name] as const),
    ...server.categories.map((c) => [c.id, c.name] as const),
  ]);
  const someone = t('serverSettings.auditLog.someone');
  return (entry: AuditLogEntry) => {
    const details = entry.details ?? {};
    const text = (value: unknown) => (typeof value === 'string' ? value : undefined);
    const nameOf = (id: unknown) => (typeof id === 'string' ? names.get(id) : undefined);
    const before = (details.before ?? {}) as Record<string, unknown>;
    const after = (details.after ?? {}) as Record<string, unknown>;
    let action: string = entry.action;
    if (action === 'ROLE_UPDATE' && details.order) action = 'ROLE_REORDER';
    if (action === 'MEMBER_TIMEOUT' && details.minutes == null) action = 'MEMBER_TIMEOUT_LIFT';
    if (action === 'MEMBER_VOICE_MUTE' && details.muted === false) action = 'MEMBER_VOICE_UNMUTE';
    if (action === 'MEMBER_VOICE_DEAFEN' && details.deafened === false) action = 'MEMBER_VOICE_UNDEAFEN';
    if (action === 'AUTOMOD_BLOCK' && details.blocked === false) action = 'AUTOMOD_FLAG';
    if (action === 'DISCOVERY_DELIST' && details.delisted === false) action = 'DISCOVERY_RELIST';
    if (action === 'VANITY_UPDATE' && details.code === null) action = 'VANITY_REMOVE';
    const target =
      (action === 'MESSAGE_DELETE' ? nameOf(details.authorId) : undefined) ??
      text(after.name) ??
      text(details.name) ??
      text(details.username) ??
      text(details.code) ??
      nameOf(entry.targetId);
    const line = t(`serverSettings.auditLog.actions.${action}`, {
      actor: entry.actor ? displayNameOf(entry.actor) : (text(details.webhookName) ?? t('chat.deletedUser')),
      target: target ?? someone,
      role: text(details.roleName) ?? nameOf(details.roleId) ?? someone,
      channel: nameOf(details.to) ?? text(details.channelName) ?? someone,
      count: typeof details.count === 'number' ? details.count : 0,
    });
    const oldName = text(before.name);
    const content = text(details.content);
    const match = text(details.match);
    const extras = [
      oldName && oldName !== text(after.name) && t('serverSettings.auditLog.renamed', { name: oldName }),
      typeof details.minutes === 'number' && t('serverSettings.auditLog.duration', { duration: formatRemaining(details.minutes * 60_000) }),
      text(details.reason) && t('serverSettings.auditLog.reason', { reason: text(details.reason) }),
      content && t('serverSettings.auditLog.message', { content: content.length > 120 ? `${content.slice(0, 120)}…` : content }),
      entry.action === 'AUTOMOD_BLOCK' && ['KEYWORD', 'LINK'].includes(text(details.ruleType) ?? '') && match && t('serverSettings.auditLog.match', { match }),
    ].filter((extra): extra is string => !!extra);
    return { line, extras };
  };
}

function FilterButton({ label, value, active, onPress }: { label: string; value: string; active: boolean; onPress: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${value}`}
      onPress={onPress}
      style={({ pressed }) => [styles.filter, active && styles.filterActive, pressed && { backgroundColor: colors.hover }]}
    >
      <Text numberOfLines={1} style={styles.filterText}>
        <Text style={styles.filterLabel}>{label}: </Text>
        {value}
      </Text>
      <Icon name="chevronDown" size={14} color={colors.muted} />
    </Pressable>
  );
}

function AuditLog({ server }: { server: ServerDetail }) {
  const colors = useColors();
  const settingsStyles = useSettingsStyles();
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ action?: string }>();
  const members = useMembers(server.id).data;
  const describe = useAuditText(server, members);
  const [actorId, setActorId] = useState('');
  const [action, setAction] = useState<string>(() => auditActions.find((a) => a === params.action) ?? '');
  const [picker, setPicker] = useState<'actor' | 'action' | null>(null);
  const audit = useInfiniteQuery({
    queryKey: [...settingsKeys.audit(server.id), actorId, action],
    queryFn: ({ pageParam }) => {
      const query = new URLSearchParams({ ...(pageParam && { before: pageParam }), ...(actorId && { actorId }), ...(action && { action }) });
      return api<AuditLogResponse>(`/api/servers/${server.id}/audit-log?${query}`);
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => (page.hasMore ? page.entries.at(-1)?.id : undefined),
  });
  const entries = audit.data?.pages.flatMap((page) => page.entries) ?? [];
  const sections: { title: string; data: AuditLogEntry[] }[] = [];
  for (const entry of entries) {
    const last = sections.at(-1);
    if (last && sameDay(last.data[0]!.createdAt, entry.createdAt)) last.data.push(entry);
    else sections.push({ title: formatDay(entry.createdAt), data: [entry] });
  }
  const sortedMembers = [...(members ?? [])].sort((a, b) => a.user.username.localeCompare(b.user.username, currentLanguage()));
  const actor = members?.find((m) => m.user.id === actorId);

  return (
    <View style={[settingsStyles.root, { paddingTop: insets.top }]}>
      <ScreenHeader title={t('serverSettings.audit')} subtitle={server.name} />
      <View style={styles.filters}>
        <FilterButton
          label={t('serverSettings.auditLog.filterActor')}
          value={actor ? actor.user.username : t('serverSettings.auditLog.anyone')}
          active={!!actorId}
          onPress={() => setPicker('actor')}
        />
        <FilterButton
          label={t('serverSettings.auditLog.filterAction')}
          value={action ? t(`serverSettings.auditLog.actionNames.${action}`) : t('serverSettings.auditLog.anyAction')}
          active={!!action}
          onPress={() => setPicker('action')}
        />
      </View>
      {audit.isPending ? (
        <ListSkeleton avatar />
      ) : audit.isError ? (
        <View style={styles.error}>
          <ErrorText>{audit.error.message}</ErrorText>
          <Button title={t('actions.retry')} variant="secondary" onPress={() => void audit.refetch()} />
        </View>
      ) : (
        <SectionList
          showsVerticalScrollIndicator={false}
          sections={sections}
          keyExtractor={(entry) => entry.id}
          stickySectionHeadersEnabled={false}
          contentContainerStyle={{ paddingBottom: insets.bottom + space.xl, flexGrow: 1 }}
          ListEmptyComponent={
            <EmptyState title={t(actorId || action ? 'serverSettings.auditLog.noMatch' : 'serverSettings.auditLog.empty')} text={t('serverSettings.auditLog.description')} />
          }
          refreshControl={<RefreshControl refreshing={audit.isRefetching && !audit.isFetchingNextPage} onRefresh={() => void audit.refetch()} tintColor={colors.accent} colors={[colors.accent]} />}
          onEndReached={() => {
            if (audit.hasNextPage && !audit.isFetchingNextPage) void audit.fetchNextPage();
          }}
          onEndReachedThreshold={0.5}
          ListFooterComponent={audit.isFetchingNextPage ? <ActivityIndicator style={{ padding: space.lg }} color={colors.accent} /> : undefined}
          renderSectionHeader={({ section }) => <Text style={styles.day}>{upper(section.title)}</Text>}
          renderItem={({ item: entry }) => {
            const { line, extras } = describe(entry);
            return (
              <View style={styles.entry}>
                <View>
                  {entry.actor ? <Avatar user={entry.actor} size={36} /> : <View style={styles.noActor} />}
                  <View style={styles.actionIcon}>
                    <Icon name={iconOf(entry.action)} size={12} color={colors.text} />
                  </View>
                </View>
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text style={styles.line}>{line}</Text>
                  {extras.length > 0 && <Text style={styles.extras}>{extras.join(' · ')}</Text>}
                </View>
                <Text style={styles.time}>{formatTime(entry.createdAt)}</Text>
              </View>
            );
          }}
        />
      )}
      <Sheet visible={picker !== null} onClose={() => setPicker(null)}>
        <SheetHeader title={picker === 'actor' ? t('serverSettings.auditLog.filterActor') : t('serverSettings.auditLog.filterAction')} />
        <SheetScroll>
          <SheetGroup>
            {picker === 'actor' && (
              <>
                <SheetItem
                  icon="users"
                  label={t('serverSettings.auditLog.anyone')}
                  selected={!actorId}
                  onPress={() => {
                    setActorId('');
                    setPicker(null);
                  }}
                />
                {sortedMembers.map((m) => (
                  <SheetItem
                    key={m.user.id}
                    leading={<Avatar user={m.user} size={24} ring={colors.base} />}
                    label={m.user.username}
                    selected={actorId === m.user.id}
                    onPress={() => {
                      setActorId(m.user.id);
                      setPicker(null);
                    }}
                  />
                ))}
              </>
            )}
            {picker === 'action' && (
              <>
                <SheetItem
                  icon="list"
                  label={t('serverSettings.auditLog.anyAction')}
                  selected={!action}
                  onPress={() => {
                    setAction('');
                    setPicker(null);
                  }}
                />
                {auditActions.map((a) => (
                  <SheetItem
                    key={a}
                    icon={iconOf(a)}
                    label={t(`serverSettings.auditLog.actionNames.${a}`)}
                    selected={action === a}
                    onPress={() => {
                      setAction(a);
                      setPicker(null);
                    }}
                  />
                ))}
              </>
            )}
          </SheetGroup>
        </SheetScroll>
      </Sheet>
    </View>
  );
}

export default function ServerAuditLog() {
  const { t } = useTranslation();
  return (
    <SettingsGate section="audit-log" title={t('serverSettings.audit')}>
      {(server) => <AuditLog server={server} />}
    </SettingsGate>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  filters: { flexDirection: 'row', gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.sm },
  filter: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    minHeight: 40,
    paddingHorizontal: space.md,
    borderRadius: 20,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  filterActive: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  filterText: { flex: 1, color: colors.text, fontSize: font.sm, fontFamily: fonts.medium },
  filterLabel: { color: colors.muted, fontFamily: fonts.regular },
  error: { alignItems: 'center', gap: space.md, padding: space.xl },
  day: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5, paddingHorizontal: space.lg, paddingTop: space.lg, paddingBottom: space.xs },
  entry: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md, paddingHorizontal: space.lg, paddingVertical: space.sm },
  noActor: { width: 36, height: 36, borderRadius: 18, backgroundColor: colors.raised },
  actionIcon: {
    position: 'absolute',
    right: -4,
    bottom: -4,
    width: 20,
    height: 20,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.raised,
    borderWidth: 2,
    borderColor: colors.base,
  },
  line: { color: colors.text, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 19 },
  extras: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.regular, lineHeight: 16 },
  time: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular, paddingTop: 2 },
}));
