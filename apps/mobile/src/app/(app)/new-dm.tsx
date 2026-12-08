import { DM_GROUP_MAX_MEMBERS, displayNameOf } from '@sisoda/shared';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api, errorText, queryClient } from '../../api';
import { ScreenHeader } from '../../components/ScreenHeader';
import { Avatar, Button, EmptyState, ErrorText, Icon, ListSkeleton } from '../../components/ui';
import { openLocation } from '../../navigation';
import { dmsKey, openDm, useDms, useRelationships } from '../../social';
import { font, fonts, makeStyles, radius, space, useColors } from '../../theme';

// Picks friends for a new direct message (one person) or group DM (two or more); with dmId, people to add to that group.
export default function NewDm() {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const { dmId } = useLocalSearchParams<{ dmId?: string }>();
  const group = useDms().data?.find((c) => c.id === dmId);
  const relationships = useRelationships();
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const inGroup = new Set(group?.recipients.map((u) => u.id));
  const room = group ? DM_GROUP_MAX_MEMBERS - group.recipients.length : DM_GROUP_MAX_MEMBERS - 1;
  const friends = (relationships.data ?? [])
    .filter((r) => r.type === 'FRIEND' && !inGroup.has(r.user.id))
    .filter((r) => {
      const q = query.trim().toLocaleLowerCase('tr-TR');
      return !q || r.user.username.includes(q) || displayNameOf(r.user).toLocaleLowerCase('tr-TR').includes(q);
    })
    .sort((a, b) => displayNameOf(a.user).localeCompare(displayNameOf(b.user), 'tr'));
  const full = picked.length >= room;

  const toggle = (id: string) => setPicked((list) => (list.includes(id) ? list.filter((x) => x !== id) : full ? list : [...list, id]));

  // One request per person; whoever fails stays picked so the user can retry.
  const add = async (channelId: string) => {
    const failed: { id: string; reason: string }[] = [];
    for (const userId of picked) {
      try {
        await api<unknown>(`/api/dms/${channelId}/recipients/${userId}`, { method: 'PUT' });
      } catch (err) {
        failed.push({ id: userId, reason: errorText(err) });
      }
    }
    void queryClient.invalidateQueries({ queryKey: dmsKey });
    if (failed.length === 0) {
      router.back();
      return;
    }
    const name = (id: string) => {
      const user = friends.find((r) => r.user.id === id)?.user;
      return user ? displayNameOf(user) : id;
    };
    setPicked(failed.map((f) => f.id));
    setError(t('voiceExtras.dm.addFailed', { list: failed.map((f) => `${name(f.id)} (${f.reason})`).join(', ') }));
  };

  const create = async () => {
    setBusy(true);
    setError(null);
    if (group) {
      await add(group.id);
      setBusy(false);
      return;
    }
    try {
      const channel = await openDm(picked);
      openLocation({ serverId: null, channelId: channel.id });
      router.dismissTo('/');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <ScreenHeader
        title={group ? t('voiceExtras.dm.addPeople') : t('newDm.title')}
        subtitle={t('newDm.picked', { count: picked.length, max: room })}
        close
      />
      <View style={styles.search}>
        <Icon name="search" size={18} color={colors.faint} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder={t('newDm.search')}
          placeholderTextColor={colors.faint}
          selectionColor={colors.accent}
          cursorColor={colors.accent}
          autoCapitalize="none"
          accessibilityLabel={t('newDm.search')}
          style={styles.searchInput}
        />
      </View>
      {relationships.isPending ? (
        <ListSkeleton avatar rows={6} />
      ) : (
        <FlatList
          showsVerticalScrollIndicator={false}
          data={friends}
          keyExtractor={(r) => r.user.id}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ padding: space.sm, flexGrow: 1 }}
          ListEmptyComponent={
            group ? <EmptyState title={t('voiceExtras.dm.noFriendsToAdd')} /> : <EmptyState title={t('newDm.emptyTitle')} text={t('newDm.empty')} />
          }
          renderItem={({ item }) => {
            const on = picked.includes(item.user.id);
            return (
              <Pressable
                accessibilityRole="checkbox"
                accessibilityState={{ checked: on, disabled: !on && full }}
                onPress={() => toggle(item.user.id)}
                style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.hover }, !on && full && { opacity: 0.5 }]}
              >
                <Avatar user={item.user} size={40} presence={item.presence?.presence ?? 'OFFLINE'} ring={colors.base} />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text numberOfLines={1} style={styles.name}>
                    {displayNameOf(item.user)}
                  </Text>
                  <Text numberOfLines={1} style={styles.handle}>
                    @{item.user.username}
                  </Text>
                </View>
                <View style={[styles.check, on && styles.checkOn]}>{on && <Icon name="check" size={14} color={colors.accentFg} />}</View>
              </Pressable>
            );
          }}
        />
      )}
      <View style={[styles.footer, { paddingBottom: insets.bottom + space.md }]}>
        {error && <ErrorText>{error}</ErrorText>}
        {relationships.isError && <ErrorText>{errorText(relationships.error)}</ErrorText>}
        <Button
          title={group ? t('voiceExtras.dm.add') : picked.length > 1 ? t('newDm.createGroup') : t('newDm.create')}
          disabled={picked.length === 0}
          busy={busy}
          onPress={() => void create()}
        />
      </View>
    </View>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.base },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    margin: space.md,
    paddingHorizontal: space.md + 2,
    borderRadius: radius.pill,
    backgroundColor: colors.field,
    borderWidth: 1,
    borderColor: colors.border,
  },
  searchInput: { flex: 1, minHeight: 44, color: colors.text, fontSize: font.base, fontFamily: fonts.regular },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 60, paddingHorizontal: space.sm, borderRadius: radius.lg },
  name: { color: colors.text, fontSize: font.base, fontFamily: fonts.semibold },
  handle: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.regular },
  check: { width: 24, height: 24, borderRadius: 12, borderWidth: 2, borderColor: colors.fieldBorder, alignItems: 'center', justifyContent: 'center' },
  checkOn: { backgroundColor: colors.accent, borderColor: colors.accent },
  footer: { paddingHorizontal: space.lg, paddingTop: space.md, gap: space.sm, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
}));
