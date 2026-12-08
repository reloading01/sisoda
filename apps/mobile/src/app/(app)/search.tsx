import { displayNameOf, hasVoiceRoom, isTextChannelType, searchHasValues, type JumpToDateResponse, type PublicUser, type SearchHas } from '@sisoda/shared';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { locale } from '../../format';
import { FlatList, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Alert } from '../../dialog';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api, errorText } from '../../api';
import { useSearch, type SearchFilters } from '../../community';
import { MessageCard } from '../../components/MessageCard';
import { Avatar, Button, EmptyState, ErrorText, Field, Icon, IconButton, ListSkeleton, Sheet, SheetHeader, SheetItem, SheetGroup } from '../../components/ui';
import { upper } from '../../i18n';
import { openMessage, type Location } from '../../navigation';
import { displayName, useMembers, useServer } from '../../servers';
import { useDms } from '../../social';
import { font, fonts, makeStyles, radius, space, useColors } from '../../theme';

function Chip({ label, on, onPress, icon }: { label: string; on: boolean; onPress: () => void; icon?: 'close' }) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
      onPress={onPress}
      style={[styles.chip, on && styles.chipOn]}
    >
      <Text style={[styles.chipText, on && styles.chipTextOn]}>{label}</Text>
      {icon && on && <Icon name="close" size={12} color={colors.accentFg} />}
    </Pressable>
  );
}

const pad = (n: number) => String(n).padStart(2, '0');
const isoDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
function parseDay(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return isoDay(date) === value.trim() ? date : null;
}
const daysAgo = (days: number) => {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return d;
};
const shownDay = (d: Date) => d.toLocaleDateString(locale(), { day: 'numeric', month: 'short', year: 'numeric' });

type DateKey = 'after' | 'before' | 'jump';

// Picks a local day; the search sends it as that day's local midnight, like the web.
function DayPicker({ which, onPick }: { which: DateKey; onPick: (day: Date) => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | undefined>();
  const presets = [
    { days: 0, label: t('voiceExtras.search.dates.today') },
    { days: 1, label: t('voiceExtras.search.dates.yesterday') },
    { days: 7, label: t('voiceExtras.search.dates.week') },
    { days: 30, label: t('voiceExtras.search.dates.month') },
  ];
  return (
    <>
      <SheetHeader title={t(`voiceExtras.search.${which}Title`)} subtitle={t(`voiceExtras.search.${which}Hint`)} />
      <SheetGroup>
        {presets.map((preset) => (
          <SheetItem
            key={preset.days}
            icon="calendar"
            label={preset.label}
            hint={shownDay(daysAgo(preset.days))}
            onPress={() => onPick(daysAgo(preset.days))}
          />
        ))}
      </SheetGroup>
      <View style={styles.dayForm}>
        <Field
          label={t('voiceExtras.search.day')}
          value={typed}
          onChangeText={(value) => {
            setTyped(value);
            setError(undefined);
          }}
          placeholder={isoDay(new Date())}
          keyboardType="numbers-and-punctuation"
          maxLength={10}
          error={error}
        />
        <Button
          title={t('voiceExtras.search.apply')}
          variant="secondary"
          disabled={!typed.trim()}
          onPress={() => {
            const day = parseDay(typed);
            if (day) onPick(day);
            else setError(t('voiceExtras.search.badDay'));
          }}
        />
      </View>
    </>
  );
}

export default function Search() {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ serverId?: string; channelId?: string; dmId?: string }>();
  const serverId = params.serverId || null;
  const server = useServer(serverId).data;
  const members = useMembers(serverId).data;
  const dm = useDms().data?.find((c) => c.id === params.dmId);
  const [text, setText] = useState('');
  const [filters, setFilters] = useState<SearchFilters>({ q: '', has: [], channelId: params.channelId || undefined });
  const [submitted, setSubmitted] = useState(false);
  const [picking, setPicking] = useState<'author' | 'mentions' | 'channel' | DateKey | null>(null);
  const [days, setDays] = useState<Record<'after' | 'before', Date | null>>({ after: null, before: null });
  const scope = serverId ? { serverId } : { dmId: params.dmId ?? '' };
  const active =
    submitted &&
    (filters.q.trim() !== '' ||
      !!filters.authorId ||
      !!filters.mentionsId ||
      !!filters.pinned ||
      filters.has.length > 0 ||
      !!filters.channelId ||
      !!filters.since ||
      !!filters.until);
  const results = useSearch(scope, filters, active);

  const update = (patch: Partial<SearchFilters>) => {
    setFilters((current) => ({ ...current, ...patch }));
    setSubmitted(true);
  };
  const toggleHas = (value: SearchHas) => update({ has: filters.has.includes(value) ? filters.has.filter((h) => h !== value) : [...filters.has, value] });
  // "After" a day starts at the next local midnight; "before" ends at that day's own.
  const setDay = (which: 'after' | 'before', day: Date | null) => {
    setPicking(null);
    setDays((current) => ({ ...current, [which]: day }));
    if (which === 'after') update({ since: day ? new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1).toISOString() : undefined });
    else update({ until: day ? day.toISOString() : undefined });
  };

  const channels = server?.channels.filter((c) => isTextChannelType(c.type) || hasVoiceRoom(c.type)) ?? [];
  const channelName = (id: string) => channels.find((c) => c.id === id)?.name;
  const people: { user: PublicUser; name: string }[] = serverId
    ? (members ?? []).map((m) => ({ user: m.user, name: displayName(m) }))
    : (dm?.recipients ?? []).map((user) => ({ user, name: displayNameOf(user) }));
  const author = people.find((p) => p.user.id === filters.authorId);
  const mentioned = people.find((p) => p.user.id === filters.mentionsId);
  // The conversation this search was opened from: a DM, or a channel picked in the filter.
  const jumpChannelId = serverId ? filters.channelId : params.dmId;
  const jumpTo = async (day: Date) => {
    setPicking(null);
    if (!jumpChannelId) return;
    try {
      const { messageId } = await api<JumpToDateResponse>(`/api/channels/${jumpChannelId}/jump?date=${encodeURIComponent(day.toISOString())}`);
      if (!messageId) {
        Alert.alert(t('voiceExtras.search.jumpTitle'), t('voiceExtras.search.jumpEmpty'));
        return;
      }
      openMessage(serverId ? { serverId, channelId: jumpChannelId } : { serverId: null, channelId: jumpChannelId }, messageId);
      router.dismissTo('/');
    } catch (err) {
      Alert.alert(t('voiceExtras.search.jumpTitle'), errorText(err));
    }
  };
  const messages = results.data?.pages.flatMap((p) => p.messages) ?? [];
  const threads = new Map(results.data?.pages.flatMap((p) => p.threads.map((th) => [th.id, th] as const)));
  const total = results.data?.pages[0]?.total;

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <IconButton icon="chevronLeft" label={t('actions.back')} color={colors.text} onPress={() => router.back()} />
        <View style={styles.search}>
          <Icon name="search" size={18} color={colors.faint} />
          <TextInput
            value={text}
            onChangeText={setText}
            onSubmitEditing={() => update({ q: text })}
            returnKeyType="search"
            autoCapitalize="none"
            autoCorrect={false}
            autoFocus
            placeholder={server ? t('search.inServer', { name: server.name }) : t('search.inDm')}
            placeholderTextColor={colors.faint}
            selectionColor={colors.accent}
            cursorColor={colors.accent}
            accessibilityLabel={t('search.title')}
            style={styles.input}
          />
        </View>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={styles.chips}>
        {people.length > 0 && (
          <Chip
            label={author ? t('search.from', { name: author.name }) : t('search.fromAnyone')}
            on={!!author}
            icon="close"
            onPress={() => (author ? update({ authorId: undefined }) : setPicking('author'))}
          />
        )}
        {people.length > 0 && (
          <Chip
            label={mentioned ? t('voiceExtras.search.mentions', { name: mentioned.name }) : t('voiceExtras.search.mentionsAnyone')}
            on={!!mentioned}
            icon="close"
            onPress={() => (mentioned ? update({ mentionsId: undefined }) : setPicking('mentions'))}
          />
        )}
        <Chip label={t('voiceExtras.search.pinned')} on={!!filters.pinned} onPress={() => update({ pinned: !filters.pinned })} />
        {serverId && (
          <Chip
            label={filters.channelId ? `#${channelName(filters.channelId) ?? ''}` : t('search.anyChannel')}
            on={!!filters.channelId}
            icon="close"
            onPress={() => (filters.channelId ? update({ channelId: undefined }) : setPicking('channel'))}
          />
        )}
        {searchHasValues.map((value) => (
          <Chip key={value} label={t(`search.has.${value}`)} on={filters.has.includes(value)} onPress={() => toggleHas(value)} />
        ))}
        {jumpChannelId && <Chip label={t('voiceExtras.search.jump')} on={false} onPress={() => setPicking('jump')} />}
        {(['after', 'before'] as const).map((which) => {
          const day = days[which];
          return (
            <Chip
              key={which}
              label={day ? t(`voiceExtras.search.${which}`, { date: shownDay(day) }) : t(`voiceExtras.search.${which}Any`)}
              on={!!day}
              icon="close"
              onPress={() => (day ? setDay(which, null) : setPicking(which))}
            />
          );
        })}
      </ScrollView>

      {!active ? (
        // At the top, not centred: the keyboard covers the middle of the screen while typing.
        <View style={styles.idle}>
          <Text style={styles.idleTitle}>{t('search.idleTitle')}</Text>
          <Text style={styles.idleText}>{t('search.idle')}</Text>
        </View>
      ) : results.isPending ? (
        <ListSkeleton avatar rows={5} />
      ) : results.isError ? (
        <View style={{ padding: space.lg }}>
          <ErrorText>{errorText(results.error)}</ErrorText>
        </View>
      ) : (
        <FlatList
          showsVerticalScrollIndicator={false}
          data={messages}
          keyExtractor={(m) => m.id}
          keyboardShouldPersistTaps="handled"
          onEndReached={() => {
            if (results.hasNextPage && !results.isFetchingNextPage) void results.fetchNextPage();
          }}
          contentContainerStyle={{ padding: space.md, gap: space.sm, paddingBottom: insets.bottom + space.lg, flexGrow: 1 }}
          ListHeaderComponent={total !== undefined ? <Text style={styles.count}>{upper(t('search.results', { count: total }))}</Text> : undefined}
          ListEmptyComponent={<EmptyState title={t('search.emptyTitle')} text={t('search.empty')} />}
          renderItem={({ item }) => {
            const thread = threads.get(item.channelId);
            const where = serverId ? (thread ? `${channelName(thread.parentId) ?? ''} / ${thread.name}` : channelName(item.channelId)) : undefined;
            const location: Location = serverId
              ? { serverId, channelId: item.channelId, ...(thread && { parentId: thread.parentId }) }
              : { serverId: null, channelId: item.channelId };
            return (
              <MessageCard
                message={item}
                where={where}
                location={location}
                onPress={() => {
                  openMessage(location, item.id);
                  router.dismissTo('/');
                }}
              />
            );
          }}
        />
      )}

      <Sheet visible={picking !== null} onClose={() => setPicking(null)}>
        {(picking === 'after' || picking === 'before') && <DayPicker which={picking} onPick={(day) => setDay(picking, day)} />}
        {picking === 'jump' && <DayPicker which="jump" onPick={(day) => void jumpTo(day)} />}
        <ScrollView showsVerticalScrollIndicator={false} style={{ maxHeight: 460 }} contentContainerStyle={{ paddingHorizontal: space.md, paddingBottom: space.md }}>
          {(picking === 'author' || picking === 'mentions') &&
            [...people]
              .sort((a, b) => a.name.localeCompare(b.name, 'tr'))
              .map((m) => (
                <Pressable
                  key={m.user.id}
                  accessibilityRole="button"
                  onPress={() => {
                    setPicking(null);
                    update(picking === 'author' ? { authorId: m.user.id } : { mentionsId: m.user.id });
                  }}
                  style={({ pressed }) => [styles.pick, pressed && { backgroundColor: colors.hover }]}
                >
                  <Avatar user={m.user} size={32} ring={colors.surface} />
                  <Text numberOfLines={1} style={styles.pickText}>
                    {m.name}
                  </Text>
                  <Text numberOfLines={1} style={styles.pickMeta}>
                    @{m.user.username}
                  </Text>
                </Pressable>
              ))}
          {picking === 'channel' &&
            channels.map((c) => (
              <Pressable
                key={c.id}
                accessibilityRole="button"
                onPress={() => {
                  setPicking(null);
                  update({ channelId: c.id });
                }}
                style={({ pressed }) => [styles.pick, pressed && { backgroundColor: colors.hover }]}
              >
                <Icon name={hasVoiceRoom(c.type) ? 'speaker' : 'hash'} size={18} color={colors.faint} />
                <Text numberOfLines={1} style={styles.pickText}>
                  {c.name}
                </Text>
              </Pressable>
            ))}
        </ScrollView>
      </Sheet>
    </View>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.base },
  idle: { paddingHorizontal: space.lg, paddingTop: space.lg, gap: space.xs },
  idleTitle: { color: colors.text, fontSize: font.base, fontFamily: fonts.semibold },
  idleText: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 19 },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.xs, paddingHorizontal: space.xs, paddingRight: space.md, minHeight: 60 },
  search: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.md,
    borderRadius: radius.pill,
    backgroundColor: colors.field,
    borderWidth: 1,
    borderColor: colors.border,
  },
  input: { flex: 1, minHeight: 44, color: colors.text, fontSize: font.base, fontFamily: fonts.regular },
  chips: { gap: space.sm, paddingHorizontal: space.md, paddingBottom: space.sm },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: space.md, minHeight: 34, borderRadius: 17, backgroundColor: colors.raised },
  chipOn: { backgroundColor: colors.accent },
  chipText: { color: colors.text, fontSize: font.sm, fontFamily: fonts.medium },
  chipTextOn: { color: colors.accentFg, fontFamily: fonts.semibold },
  count: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5, paddingHorizontal: space.xs, paddingBottom: space.xs },
  pick: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 48, paddingHorizontal: space.sm, borderRadius: radius.lg },
  pickText: { flex: 1, color: colors.text, fontSize: font.base, fontFamily: fonts.medium },
  pickMeta: { flexShrink: 1, color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular },
  dayForm: { paddingHorizontal: space.lg, paddingTop: space.sm, gap: space.md },
}));
