import { FORWARD_COMMENT_MAX_LENGTH, FORWARD_TARGETS_MAX } from '@sisoda/shared';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, SectionList, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { errorText, useCurrentUser } from '../../api';
import { forwardMessage } from '../../community';
import { ScreenHeader } from '../../components/ScreenHeader';
import { Avatar, Button, ErrorText, Icon, ServerIcon } from '../../components/ui';
import { upper } from '../../i18n';
import { channelGroups, useServerDetails, useServers } from '../../servers';
import { dmName, otherRecipients, useDms } from '../../social';
import { font, fonts, makeStyles, radius, space, useColors } from '../../theme';

interface Target {
  id: string;
  label: string;
  kind: 'dm' | 'channel';
  avatar?: { username: string; avatarUrl: string | null };
}

export default function Forward() {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const me = useCurrentUser();
  const { channelId, messageId } = useLocalSearchParams<{ channelId: string; messageId: string }>();
  const dms = useDms().data ?? [];
  const servers = useServers().data ?? [];
  const [picked, setPicked] = useState<string[]>([]);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const details = useServerDetails(servers.map((s) => s.id));
  const sections = [
    {
      title: t('forward.dms'),
      data: dms.map((dm): Target => ({ id: dm.id, label: dmName(dm, me.id), kind: 'dm', avatar: otherRecipients(dm, me.id)[0] })),
    },
    ...servers.flatMap((s, i) => {
      const detail = details[i]?.data;
      if (!detail) return [];
      const channels = channelGroups(detail)
        .flatMap((g) => g.channels)
        .filter((c) => c.type === 'TEXT' && !c.archived);
      return channels.length ? [{ title: s.name, server: s, data: channels.map((c): Target => ({ id: c.id, label: c.name, kind: 'channel' })) }] : [];
    }),
  ].filter((section) => section.data.length > 0);

  const toggle = (id: string) =>
    setPicked((list) => (list.includes(id) ? list.filter((x) => x !== id) : list.length >= FORWARD_TARGETS_MAX ? list : [...list, id]));

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      await forwardMessage(channelId, messageId, picked, comment);
      router.back();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <ScreenHeader title={t('forward.title')} subtitle={t('forward.picked', { count: picked.length, max: FORWARD_TARGETS_MAX })} close />
      <SectionList
        showsVerticalScrollIndicator={false}
        sections={sections}
        keyExtractor={(item) => item.id}
        stickySectionHeadersEnabled={false}
        contentContainerStyle={{ paddingHorizontal: space.sm, paddingBottom: space.lg }}
        renderSectionHeader={({ section }) => (
          <View style={styles.section}>
            {'server' in section && section.server ? <ServerIcon server={section.server} size={20} /> : null}
            <Text style={styles.sectionText}>{upper(section.title)}</Text>
          </View>
        )}
        renderItem={({ item }) => {
          const on = picked.includes(item.id);
          return (
            <Pressable
              accessibilityRole="checkbox"
              accessibilityState={{ checked: on }}
              onPress={() => toggle(item.id)}
              style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.hover }]}
            >
              {item.kind === 'dm' && item.avatar ? <Avatar user={item.avatar} size={32} /> : <Icon name={item.kind === 'dm' ? 'users' : 'hash'} size={20} color={colors.faint} />}
              <Text numberOfLines={1} style={styles.label}>
                {item.label}
              </Text>
              <View style={[styles.check, on && styles.checkOn]}>{on && <Icon name="check" size={14} color={colors.accentFg} />}</View>
            </Pressable>
          );
        }}
      />
      <View style={[styles.footer, { paddingBottom: insets.bottom + space.md }]}>
        <TextInput
          value={comment}
          onChangeText={setComment}
          placeholder={t('forward.comment')}
          placeholderTextColor={colors.faint}
          selectionColor={colors.accent}
          cursorColor={colors.accent}
          maxLength={FORWARD_COMMENT_MAX_LENGTH}
          accessibilityLabel={t('forward.comment')}
          style={styles.input}
        />
        {error && <ErrorText>{error}</ErrorText>}
        <Button title={t('forward.send')} disabled={picked.length === 0} busy={busy} onPress={() => void send()} />
      </View>
    </View>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.base },
  section: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.sm, paddingTop: space.lg, paddingBottom: space.xs },
  sectionText: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5 },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 48, paddingHorizontal: space.sm, borderRadius: radius.lg },
  label: { flex: 1, color: colors.text, fontSize: font.base, fontFamily: fonts.medium },
  check: { width: 24, height: 24, borderRadius: 6, borderWidth: 2, borderColor: colors.fieldBorder, alignItems: 'center', justifyContent: 'center' },
  checkOn: { backgroundColor: colors.accent, borderColor: colors.accent },
  footer: { paddingHorizontal: space.lg, paddingTop: space.md, gap: space.sm, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  input: {
    minHeight: 44,
    backgroundColor: colors.field,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radius.xl,
    paddingHorizontal: space.md,
    color: colors.text,
    fontSize: font.base,
    fontFamily: fonts.regular,
  },
}));
