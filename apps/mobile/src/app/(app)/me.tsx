import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { locale } from '../../format';
import { upper } from '../../i18n';
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCurrentUser } from '../../api';
import { Markdown } from '../../components/Markdown';
import { SelfMenu, usePermanentNavigatorWidth } from '../../components/Navigator';
import { Avatar, Button, Icon, IconButton, TagBadge } from '../../components/ui';
import { absoluteUrl } from '../../config';
import { activeCustomStatus, presenceOf } from '../../profile';
import { useRelationships } from '../../social';
import { font, fonts, italic, makeStyles, radius, space, tintOf, useColors } from '../../theme';

const avatarSize = 96;
const noUsers = new Map();

// One's own profile, like Discord's "You" tab: banner, status bubble, edit button, friends.
export default function Me() {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const me = useCurrentUser();
  const friends = useRelationships().data?.filter((r) => r.type === 'FRIEND') ?? [];
  const custom = activeCustomStatus(me.customStatus);
  const [statusMenu, setStatusMenu] = useState(false);
  const name = me.displayName ?? me.username;
  // Beside the permanent channel list the banner is a rounded card in the column, not a full-bleed header.
  const wide = usePermanentNavigatorWidth() !== null;
  const barTop = wide ? space.sm : insets.top;

  return (
    <ScrollView showsVerticalScrollIndicator={false} style={styles.screen} contentContainerStyle={{ paddingBottom: insets.bottom + space.xl }}>
      <View
        style={[
          styles.banner,
          { height: barTop + 128, backgroundColor: me.bannerColor ?? me.theme?.primary ?? tintOf(me.username) },
          wide && [styles.bannerWide, { marginTop: insets.top + space.lg }],
        ]}
      >
        {me.bannerUrl && <Image source={{ uri: absoluteUrl(me.bannerUrl) }} style={StyleSheet.absoluteFill} />}
        <View style={[styles.bannerBar, { top: barTop }]}>
          <View style={styles.round}>
            <IconButton icon="chevronLeft" label={t('actions.back')} overlay onPress={() => router.back()} />
          </View>
          <View style={styles.round}>
            <IconButton icon="gear" label={t('settings.title')} overlay onPress={() => router.push('/settings')} />
          </View>
        </View>
      </View>

      <View style={[styles.top, wide && styles.topWide]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('home.me.status')}
          onPress={() => setStatusMenu(true)}
          style={styles.avatar}
        >
          <Avatar user={me} size={avatarSize} presence={presenceOf(me.status)} ring={colors.base} />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={custom ? `${t('selfMenu.editCustom')}, ${custom.text}` : t('home.me.setStatus')}
          onPress={() => router.push('/profile')}
          style={({ pressed }) => [styles.bubble, pressed && { backgroundColor: colors.hover }]}
        >
          {!custom && <Icon name="plus" size={16} color={colors.muted} />}
          <Text numberOfLines={2} style={[styles.bubbleText, !custom && { color: colors.muted }]}>
            {custom?.text ?? t('home.me.setStatus')}
          </Text>
        </Pressable>
      </View>

      <View style={styles.body}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${name}, ${t('home.me.status')}`}
          onPress={() => setStatusMenu(true)}
          style={styles.nameRow}
        >
          <Text numberOfLines={1} style={styles.name}>
            {name}
          </Text>
          <Icon name="chevronDown" size={20} color={colors.muted} />
        </Pressable>
        <View style={styles.handleRow}>
          <Text numberOfLines={1} style={styles.handle}>
            {me.username}
            {me.pronouns ? `  ·  ${me.pronouns}` : ''}
          </Text>
          <TagBadge tag={me.tag} />
        </View>

        <View style={[styles.actions, wide && styles.editWide]}>
          <View style={{ flex: 1 }}>
            <Button title={t('profile.edit')} icon="pencil" onPress={() => router.push('/profile')} />
          </View>
          <IconButton icon="smile" label={t('home.me.status')} color={colors.text} filled diameter={48} onPress={() => setStatusMenu(true)} />
        </View>

        <View style={styles.card}>
          <View style={styles.section}>
            <Text style={styles.label}>{upper(t('home.me.memberSince'))}</Text>
            <View style={styles.since}>
              <Image source={require('../../../assets/logo-mark.png')} style={styles.sinceMark} />
              <Text style={styles.value}>
                {new Date(me.createdAt).toLocaleDateString(locale(), { day: 'numeric', month: 'short', year: 'numeric' })}
              </Text>
            </View>
          </View>
          <View style={styles.divider} />
          <View style={styles.section}>
            <Text style={styles.label}>{upper(t('home.me.about'))}</Text>
            {me.about ? <Markdown content={me.about} users={noUsers} /> : <Text style={styles.muted}>{t('home.me.noAbout')}</Text>}
          </View>
        </View>

        <Pressable
          accessibilityRole="button"
          onPress={() => router.push('/friends')}
          style={({ pressed }) => [styles.card, styles.row, pressed && { backgroundColor: colors.hover }]}
        >
          <Icon name="users" size={20} color={colors.muted} />
          <Text style={[styles.rowText, { flex: 1 }]}>{t('home.me.friends')}</Text>
          <View style={styles.faces}>
            {friends.slice(0, 3).map((r, i) => (
              <View key={r.user.id} style={[styles.face, { marginLeft: i === 0 ? 0 : -10 }]}>
                <Avatar user={r.user} size={28} />
              </View>
            ))}
          </View>
          <Icon name="chevronRight" size={20} color={colors.muted} />
        </Pressable>
      </View>
      <SelfMenu visible={statusMenu} onClose={() => setStatusMenu(false)} />
    </ScrollView>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.base },
  banner: { overflow: 'hidden' },
  bannerWide: { marginHorizontal: space.lg, borderTopLeftRadius: 16, borderTopRightRadius: 16 },
  topWide: { paddingHorizontal: space.lg * 2 },
  editWide: { alignSelf: 'flex-start', minWidth: 280 },
  actions: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  bannerBar: { position: 'absolute', left: space.sm, right: space.sm, flexDirection: 'row', justifyContent: 'space-between' },
  round: { borderRadius: radius.pill, backgroundColor: colors.scrim },
  top: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm, paddingHorizontal: space.lg, marginTop: -avatarSize / 2 },
  avatar: { borderRadius: avatarSize / 2 + 5, borderWidth: 5, borderColor: colors.base },
  bubble: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    marginTop: avatarSize / 2 + space.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    minHeight: 44,
    borderRadius: radius.xl,
    borderTopLeftRadius: radius.sm,
    backgroundColor: colors.raised,
  },
  bubbleText: { flexShrink: 1, color: colors.text, fontSize: font.sm, ...italic },
  body: { paddingHorizontal: space.lg, gap: space.md, marginTop: space.md },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: space.xs, alignSelf: 'flex-start', maxWidth: '100%' },
  name: { flexShrink: 1, color: colors.text, fontSize: 24, fontFamily: fonts.bold },
  handleRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginTop: -space.sm },
  handle: { flexShrink: 1, color: colors.muted, fontSize: font.base, fontFamily: fonts.regular },
  card: { backgroundColor: colors.raised, borderRadius: radius.card, paddingHorizontal: space.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  section: { paddingVertical: space.md + 2, gap: space.sm },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: colors.border },
  label: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5 },
  since: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  sinceMark: { width: 18, height: 16, tintColor: colors.muted },
  value: { color: colors.text, fontSize: font.base, fontFamily: fonts.regular },
  muted: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 56, paddingVertical: space.sm },
  rowText: { color: colors.text, fontSize: font.base, fontFamily: fonts.semibold },
  faces: { flexDirection: 'row' },
  face: { borderRadius: 16, borderWidth: 2, borderColor: colors.raised },
}));
