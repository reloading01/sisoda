import {
  BANNER_MAX_BYTES,
  nicknameSchema,
  PROFILE_LINKS_MAX,
  updateProfileSchema,
  type MeResponse,
  type ProfileLink,
  type ProfileTheme,
  type ServerProfilesResponse,
  type UpdateProfileInput,
} from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { locale } from '../../format';
import { ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Alert } from '../../dialog';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api, errorText, fileForm, meKey, queryClient, upload, useCurrentUser } from '../../api';
import { ColorSwatches } from '../../components/ColorSwatches';
import { ScreenHeader } from '../../components/ScreenHeader';
import { Avatar, Button, ErrorText, Field, Icon, IconButton, Sheet, sheetScroll, ToggleRow } from '../../components/ui';
import { absoluteUrl } from '../../config';
import { issueMessage, upper } from '../../i18n';
import { issuesByField, requestErrors, type FieldErrors } from '../../forms';
import { activeCustomStatus, useUpdateProfile } from '../../profile';
import { LinkRow, Option, Section } from '../../components/SettingsList';
import { useServers } from '../../servers';
import { font, fonts, makeStyles, radius, space, tintOf, useColors } from '../../theme';
import { cropField, pickAndCrop } from '../../components/ImageCrop';

// Minutes until a custom status clears itself; null keeps it.
const durations = [30, 60, 240, 1440, null] as const;

type LinkErrors = Partial<Record<'label' | 'url', string>>[];

const setMe = (data: MeResponse) => queryClient.setQueryData(meKey, data.user);

// Saved on tap, apart from the profile form.
function TagPicker() {
  const { t } = useTranslation();
  const me = useCurrentUser();
  const tagged = (useServers().data ?? []).filter((s) => s.tag);
  const [error, setError] = useState<string | null>(null);
  const pick = (serverId: string | null) => {
    setError(null);
    api<MeResponse>('/api/users/me/tag', { method: 'PUT', body: { serverId } }).then(setMe, (err: unknown) => setError(errorText(err)));
  };
  const current = me.tagServerId && tagged.some((s) => s.id === me.tagServerId) ? me.tagServerId : null;
  return (
    <Section title={t('serverAdmin.tag.pick')} hint={tagged.length === 0 ? t('serverAdmin.tag.noneAvailable') : t('serverAdmin.tag.pickHint')} radio>
      <Option label={t('serverAdmin.tag.none')} selected={current === null} onPress={() => pick(null)} />
      {tagged.map((s) => (
        <Option key={s.id} label={`${s.tag} · ${s.name}`} selected={current === s.id} onPress={() => pick(s.id)} />
      ))}
      {error && <ErrorText>{error}</ErrorText>}
    </Section>
  );
}

const serverProfilesKey = ['server-profiles'];

// Each row saves on its own, apart from the profile form.
function ServerProfiles() {
  const styles = useStyles();
  const { t } = useTranslation();
  const servers = useServers().data ?? [];
  const profiles = useQuery({ queryKey: serverProfilesKey, queryFn: async () => (await api<ServerProfilesResponse>('/api/users/me/server-profiles')).profiles });
  const [editing, setEditing] = useState<{ serverId: string; name: string } | null>(null);
  const [nickname, setNickname] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if (!editing) return;
    const parsed = nicknameSchema.safeParse(nickname);
    if (!parsed.success) return setError(issueMessage(parsed.error.issues[0]?.message ?? ''));
    setBusy(true);
    try {
      await api<void>(`/api/servers/${editing.serverId}/members/me/nickname`, { method: 'PATCH', body: { nickname: parsed.data } });
      await queryClient.invalidateQueries({ queryKey: serverProfilesKey });
      setEditing(null);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Section title={t('userSettings.profileServers.title')} hint={t('userSettings.profileServers.hint')}>
        {servers.length === 0 && (
          <View style={styles.emptyRow}>
            <Text style={styles.hint}>{t('userSettings.profileServers.none')}</Text>
          </View>
        )}
        {servers.map((server) => {
          const profile = profiles.data?.find((p) => p.serverId === server.id);
          return (
            <LinkRow
              key={server.id}
              icon="hash"
              label={server.name}
              hint={profile?.canChangeNickname === false ? t('userSettings.profileServers.locked') : undefined}
              value={profile?.nickname ?? t('userSettings.profileServers.noNickname')}
              onPress={() => {
                if (profile?.canChangeNickname === false) return Alert.alert(server.name, t('userSettings.profileServers.locked'));
                setNickname(profile?.nickname ?? '');
                setError(undefined);
                setEditing({ serverId: server.id, name: server.name });
              }}
            />
          );
        })}
        {profiles.error && <ErrorText>{errorText(profiles.error)}</ErrorText>}
      </Section>
      <Sheet visible={editing !== null} onClose={() => setEditing(null)}>
        <ScrollView showsVerticalScrollIndicator={false} style={sheetScroll} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.sheetForm}>
          <Text style={styles.sheetTitle}>{t('userSettings.profileServers.sheetTitle', { server: editing?.name ?? '' })}</Text>
          <Field label={t('userSettings.profileServers.nickname')} value={nickname} onChangeText={setNickname} maxLength={32} error={error} />
          <Text style={styles.hint}>{t('userSettings.profileServers.nicknameHint')}</Text>
          <Button title={t('actions.save')} busy={busy} onPress={() => void save()} />
        </ScrollView>
      </Sheet>
    </>
  );
}

export default function EditProfile() {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const me = useCurrentUser();
  const update = useUpdateProfile();
  const current = activeCustomStatus(me.customStatus);
  const [username, setUsername] = useState(me.username);
  const [displayName, setDisplayName] = useState(me.displayName ?? '');
  const [pronouns, setPronouns] = useState(me.pronouns ?? '');
  const [about, setAbout] = useState(me.about ?? '');
  const [bannerColor, setBannerColor] = useState(me.bannerColor);
  const [theme, setTheme] = useState<ProfileTheme | null>(me.theme);
  const [links, setLinks] = useState<ProfileLink[]>(me.links);
  const [status, setStatus] = useState(current?.text ?? '');
  const [duration, setDuration] = useState<number | null>(null);
  const [birthdayDay, setBirthdayDay] = useState(me.birthday ? String(me.birthday.day) : '');
  const [birthdayMonth, setBirthdayMonth] = useState(me.birthday ? String(me.birthday.month) : '');
  const [birthdayVisible, setBirthdayVisible] = useState(me.birthdayVisible);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [linkErrors, setLinkErrors] = useState<LinkErrors>([]);
  const [busy, setBusy] = useState<'avatar' | 'banner' | null>(null);

  const statusChanged = status.trim() !== (current?.text ?? '') || (status.trim() !== '' && duration !== null);

  // A theme is a pair: picking one color starts it with both the same, clearing either removes it.
  const pickTheme = (part: keyof ProfileTheme) => (color: string | null) =>
    setTheme(color === null ? null : { primary: color, accent: color, ...theme, [part]: color });
  const editLink = (index: number, patch: Partial<ProfileLink>) => setLinks((list) => list.map((link, i) => (i === index ? { ...link, ...patch } : link)));

  const changes = () => {
    const input: UpdateProfileInput = {};
    if (username.trim().toLowerCase() !== me.username) input.username = username;
    if ((displayName.trim() || null) !== me.displayName) input.displayName = displayName;
    if ((pronouns.trim() || null) !== me.pronouns) input.pronouns = pronouns;
    if ((about.trim() || null) !== me.about) input.about = about.trim() || null;
    if (bannerColor !== me.bannerColor) input.bannerColor = bannerColor;
    if (theme?.primary !== me.theme?.primary || theme?.accent !== me.theme?.accent) input.theme = theme;
    if (JSON.stringify(links) !== JSON.stringify(me.links)) input.links = links;
    const day = Number(birthdayDay.trim());
    const month = Number(birthdayMonth.trim());
    const birthday = birthdayDay.trim() || birthdayMonth.trim() ? { day, month } : null;
    if (birthday?.day !== me.birthday?.day || birthday?.month !== me.birthday?.month) input.birthday = birthday;
    if ((!!birthday && birthdayVisible) !== me.birthdayVisible) input.birthdayVisible = !!birthday && birthdayVisible;
    if (statusChanged) input.customStatus = status.trim() ? { text: status, expiresInMinutes: duration } : null;
    return input;
  };

  const save = () => {
    const input = changes();
    if (Object.keys(input).length === 0) {
      router.back();
      return;
    }
    const parsed = updateProfileSchema.safeParse(input);
    if (!parsed.success) {
      const fields = issuesByField(parsed.error);
      const rows: LinkErrors = [];
      for (const issue of parsed.error.issues) {
        const [field, index, part] = issue.path;
        if (field === 'links' && typeof index === 'number' && (part === 'label' || part === 'url')) {
          (rows[index] ??= {})[part] ??= issueMessage(issue.message);
        }
      }
      // A problem in a single link row is shown on that row only.
      if (rows.length > 0) delete fields.links;
      setErrors(fields);
      setLinkErrors(rows);
      return;
    }
    setErrors({});
    setLinkErrors([]);
    update.mutate(parsed.data, {
      onSuccess: () => router.back(),
      onError: (err) => setErrors(requestErrors(err)),
    });
  };

  const pickImage = async (kind: 'avatar' | 'banner') => {
    const title = t(kind === 'avatar' ? 'editProfile.avatar' : 'voiceExtras.profile.banner');
    try {
      const picked = await pickAndCrop(kind === 'avatar' ? 'circle' : 'banner');
      if (!picked) return;
      const { asset } = picked;
      if (kind === 'banner' && asset.fileSize && asset.fileSize > BANNER_MAX_BYTES) {
        Alert.alert(title, t('voiceExtras.profile.bannerSize', { mb: BANNER_MAX_BYTES / 1024 / 1024 }));
        return;
      }
      setBusy(kind);
      const form = fileForm(kind, { uri: asset.uri, name: asset.fileName ?? `${kind}.jpg`, type: asset.mimeType ?? 'image/jpeg' });
      form.append('crop', cropField(picked.crop));
      setMe(await upload<MeResponse>(`/api/users/me/${kind}`, form, 'PUT'));
    } catch (err) {
      Alert.alert(title, errorText(err));
    } finally {
      setBusy(null);
    }
  };

  const removeImage = async (kind: 'avatar' | 'banner') => {
    try {
      setMe(await api<MeResponse>(`/api/users/me/${kind}`, { method: 'DELETE' }));
    } catch (err) {
      Alert.alert(t(kind === 'avatar' ? 'editProfile.avatar' : 'voiceExtras.profile.banner'), errorText(err));
    }
  };

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <ScreenHeader title={t('profile.edit')} close />
      <KeyboardAwareScrollView
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        bottomOffset={space.xl}
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + space.xl }]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('voiceExtras.profile.uploadBanner')}
          onPress={() => void pickImage('banner')}
          style={[styles.banner, me.bannerUrl && styles.bannerImage, { backgroundColor: bannerColor ?? theme?.primary ?? tintOf(me.username) }]}
        >
          {me.bannerUrl && <Image source={{ uri: absoluteUrl(me.bannerUrl) }} style={StyleSheet.absoluteFill} />}
          <View style={styles.bannerBadge}>
            {busy === 'banner' ? <ActivityIndicator size="small" color={colors.white} /> : <Icon name="image" size={16} color={colors.white} />}
          </View>
        </Pressable>
        <View style={styles.avatarRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('editProfile.changeAvatar')}
            onPress={() => void pickImage('avatar')}
            style={styles.avatar}
          >
            <Avatar user={me} size={88} ring={colors.base} />
            <View style={styles.avatarBadge}>
              {busy === 'avatar' ? <ActivityIndicator size="small" color={colors.accentFg} /> : <Icon name="pencil" size={14} color={colors.accentFg} />}
            </View>
          </Pressable>
          <View style={styles.imageActions}>
            {me.avatarUrl && (
              <Pressable accessibilityRole="button" onPress={() => void removeImage('avatar')} hitSlop={8}>
                <Text style={styles.remove}>{t('editProfile.removeAvatar')}</Text>
              </Pressable>
            )}
            {me.bannerUrl && (
              <Pressable accessibilityRole="button" onPress={() => void removeImage('banner')} hitSlop={8}>
                <Text style={styles.remove}>{t('voiceExtras.profile.removeBanner')}</Text>
              </Pressable>
            )}
          </View>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>{upper(t('userSettings.profileForm.identity'))}</Text>
          <Field label={t('editProfile.displayName')} value={displayName} onChangeText={setDisplayName} placeholder={username.trim().toLowerCase() || me.username} maxLength={32} error={errors.displayName} />
          <Field
            label={t('auth.username')}
            value={username}
            onChangeText={setUsername}
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="username"
            maxLength={32}
            error={errors.username}
          />
          <Field label={t('editProfile.pronouns')} value={pronouns} onChangeText={setPronouns} maxLength={40} error={errors.pronouns} />
          <View style={{ gap: 6 }}>
            <Field
              label={t('profile.about')}
              value={about}
              onChangeText={setAbout}
              multiline
              maxLength={1000}
              style={styles.multiline}
              error={errors.about}
            />
            <Text style={styles.counter}>{about.length}/1000</Text>
          </View>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>{upper(t('editProfile.customStatus'))}</Text>
          <View style={styles.statusRow}>
            <View style={{ flex: 1 }}>
              <Field
                label={t('editProfile.statusText')}
                value={status}
                onChangeText={setStatus}
                placeholder={t('editProfile.statusPlaceholder')}
                maxLength={128}
                error={errors.customStatus}
              />
            </View>
            {status !== '' && <IconButton icon="close" label={t('voiceExtras.profile.clearStatus')} color={colors.muted} onPress={() => setStatus('')} />}
          </View>
          <Text style={styles.label}>{t('editProfile.clearAfter')}</Text>
          <View style={styles.chips}>
            {durations.map((minutes) => (
              <Pressable
                key={String(minutes)}
                accessibilityRole="radio"
                accessibilityState={{ checked: duration === minutes }}
                onPress={() => setDuration(minutes)}
                style={[styles.chip, duration === minutes && styles.chipOn]}
              >
                <Text style={[styles.chipText, duration === minutes && styles.chipTextOn]}>{t(`editProfile.durations.${minutes ?? 'never'}`)}</Text>
              </Pressable>
            ))}
          </View>
          {current?.expiresAt && (
            <Text style={styles.hint}>{t('editProfile.clearsAt', { time: new Date(current.expiresAt).toLocaleString(locale(), { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' }) })}</Text>
          )}
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>{upper(t('rituals.birthday.label'))}</Text>
          <View style={styles.statusRow}>
            <View style={{ flex: 1 }}>
              <Field label={t('rituals.birthday.day')} value={birthdayDay} onChangeText={setBirthdayDay} keyboardType="number-pad" maxLength={2} />
            </View>
            <View style={{ flex: 1 }}>
              <Field label={t('rituals.birthday.month')} value={birthdayMonth} onChangeText={setBirthdayMonth} keyboardType="number-pad" maxLength={2} />
            </View>
          </View>
          {errors.birthday && <ErrorText>{errors.birthday}</ErrorText>}
          <ToggleRow label={t('rituals.birthday.visible')} hint={t('rituals.birthday.visibleHint')} value={birthdayVisible} onChange={setBirthdayVisible} />
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>{upper(t('voiceExtras.profile.appearance'))}</Text>
          <Text style={styles.label}>{t('voiceExtras.profile.bannerColor')}</Text>
          <ColorSwatches value={bannerColor} onChange={setBannerColor} />
          <Text style={styles.hint}>{t('voiceExtras.profile.bannerColorHint')}</Text>
          {errors.bannerColor && <ErrorText>{errors.bannerColor}</ErrorText>}
          <Text style={styles.label}>{t('voiceExtras.profile.themePrimary')}</Text>
          <ColorSwatches value={theme?.primary ?? null} onChange={pickTheme('primary')} />
          <Text style={styles.label}>{t('voiceExtras.profile.themeAccent')}</Text>
          <ColorSwatches value={theme?.accent ?? null} onChange={pickTheme('accent')} />
          <Text style={styles.hint}>{t('voiceExtras.profile.themeHint')}</Text>
          {errors.theme && <ErrorText>{errors.theme}</ErrorText>}
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>{upper(t('voiceExtras.profile.links'))}</Text>
          <Text style={styles.hint}>{t('voiceExtras.profile.linksHint', { count: PROFILE_LINKS_MAX })}</Text>
          {links.map((link, i) => (
            <View key={i} style={styles.link}>
              <View style={{ flex: 1, gap: space.sm }}>
                <Field
                  label={t('voiceExtras.profile.linkLabel', { n: i + 1 })}
                  value={link.label}
                  onChangeText={(label) => editLink(i, { label })}
                  maxLength={32}
                  error={linkErrors[i]?.label}
                />
                <Field
                  label={t('voiceExtras.profile.linkUrl', { n: i + 1 })}
                  value={link.url}
                  onChangeText={(url) => editLink(i, { url })}
                  placeholder="https://"
                  keyboardType="url"
                  autoCapitalize="none"
                  autoCorrect={false}
                  maxLength={512}
                  error={linkErrors[i]?.url}
                />
              </View>
              <IconButton
                icon="trash"
                label={t('voiceExtras.profile.removeLink', { n: i + 1 })}
                color={colors.muted}
                onPress={() => {
                  setLinks((list) => list.filter((_, j) => j !== i));
                  setLinkErrors([]);
                }}
              />
            </View>
          ))}
          {errors.links && <ErrorText>{errors.links}</ErrorText>}
          {links.length < PROFILE_LINKS_MAX && (
            <Button title={t('voiceExtras.profile.addLink')} variant="secondary" onPress={() => setLinks((list) => [...list, { label: '', url: '' }])} />
          )}
        </View>

        {errors[''] && <ErrorText>{errors['']}</ErrorText>}
        <Button title={t('actions.save')} busy={update.isPending} onPress={save} />

        <ServerProfiles />
        <TagPicker />
      </KeyboardAwareScrollView>
    </View>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.base },
  content: { padding: space.lg, gap: space.lg },
  banner: { height: 104, borderRadius: radius.card, overflow: 'hidden', opacity: 0.9 },
  bannerImage: { height: 'auto', aspectRatio: 5 / 2, opacity: 1 },
  bannerBadge: {
    position: 'absolute',
    top: space.sm,
    right: space.sm,
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: colors.scrim,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarRow: { flexDirection: 'row', alignItems: 'flex-end', gap: space.lg, marginTop: -56, paddingLeft: space.md },
  avatar: { borderRadius: 50, borderWidth: 5, borderColor: colors.base },
  avatarBadge: {
    position: 'absolute',
    right: 0,
    bottom: 0,
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 3,
    borderColor: colors.base,
  },
  imageActions: { flexShrink: 1, gap: space.sm, marginBottom: space.sm },
  remove: { color: colors.danger, fontSize: font.sm, fontFamily: fonts.semibold },
  multiline: {
    minHeight: 110,
    textAlignVertical: 'top',
    paddingTop: space.md,
    backgroundColor: colors.field,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radius.xl,
    paddingHorizontal: space.md,
    color: colors.text,
    fontSize: font.base,
    fontFamily: fonts.regular,
  },
  counter: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular, alignSelf: 'flex-end' },
  section: { gap: space.md, backgroundColor: colors.raised, borderRadius: radius.card, padding: space.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  sectionTitle: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5 },
  label: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.medium },
  statusRow: { flexDirection: 'row', alignItems: 'flex-end', gap: space.xs },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: { paddingHorizontal: space.md, minHeight: 34, borderRadius: radius.pill, justifyContent: 'center', backgroundColor: colors.base },
  chipOn: { backgroundColor: colors.accent },
  chipText: { color: colors.text, fontSize: font.sm, fontFamily: fonts.medium },
  chipTextOn: { color: colors.accentFg, fontFamily: fonts.semibold },
  hint: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.regular },
  link: { flexDirection: 'row', alignItems: 'flex-start', gap: space.xs },
  emptyRow: { padding: space.lg },
  sheetForm: { paddingHorizontal: space.lg, paddingBottom: space.md, gap: space.md },
  sheetTitle: { color: colors.text, fontSize: font.lg, fontFamily: fonts.bold },
}));
