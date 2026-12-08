import { Permission, SOUND_COOLDOWN_SECONDS, SOUND_MAX_SECONDS, type Channel, type SoundboardSound } from '@sisoda/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { createAudioPlayer, type AudioPlayer } from 'expo-audio';
import { File, Paths } from 'expo-file-system';
import { router } from 'expo-router';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { FlatList, StyleSheet, Text, TextInput, View } from 'react-native';
import { api, errorText, queryClient } from '../api';
import { absoluteUrl } from '../config';
import { canAny, useServer } from '../servers';
import { inCallOnIos, playInCall } from '../voice/cues';
import { socket } from '../socket';
import { font, fonts, makeStyles, radius, space, squircle, useColors } from '../theme';
import { getVoice, isIn, subscribe, useVoice } from '../voice/connection';
import { getPrefs, playbackVolumeOf, useVoicePrefs } from '../voice/prefs';
import { ErrorText, Icon, ListSkeleton, PressableScale, Sheet, SheetHeader, TextLink } from './ui';

const soundsKey = (serverId: string) => ['sounds', serverId];
const activityMs = 3000;

interface Played {
  key: number;
  channelId: string;
  userId: string;
  sound: SoundboardSound;
}
let played: Played[] = [];
let playedKey = 0;
const playedListeners = new Set<() => void>();
const setPlayed = (next: Played[]) => {
  played = next;
  for (const listener of playedListeners) listener();
};
const subscribePlayed = (listener: () => void) => {
  playedListeners.add(listener);
  return () => {
    playedListeners.delete(listener);
  };
};

function playClip(url: string, volume: number) {
  const level = Math.min(1, Math.max(0, volume));
  if (inCallOnIos()) {
    // The in-call player reads only local files, so the clip is cached first.
    const name = url.replace(/[^\w.-]/g, '_').slice(-120);
    File.downloadFileAsync(absoluteUrl(url), new File(Paths.cache, `sound-${name}`), { idempotent: true }).then(
      (file) => playInCall(file.uri, level),
      (err: unknown) => console.error('Playing a soundboard sound failed', err),
    );
    return;
  }
  try {
    const player = createAudioPlayer(absoluteUrl(url));
    player.volume = level;
    player.play();
    clips.add(player);
    setTimeout(() => {
      if (clips.delete(player)) player.remove();
    }, SOUND_MAX_SECONDS * 1000 + 500);
  } catch (err) {
    console.error('Playing a soundboard sound failed', err);
  }
}

// Clips still playing, so leaving the room cuts them off.
const clips = new Set<AudioPlayer>();
subscribe(() => {
  if (getVoice().status !== 'idle' || clips.size === 0) return;
  for (const player of clips) player.remove();
  clips.clear();
});

// Played on this device rather than mixed into the room, so deafen and the per-person volume of whoever played it apply.
socket.on('soundboard:played', ({ channelId, userId, sound }) => {
  const voice = getVoice();
  if (!isIn(voice, channelId)) return;
  if (!voice.deafened && !voice.serverDeafened && !getPrefs().soundboardMuted) playClip(sound.url, sound.volume * playbackVolumeOf(userId));
  const entry = { key: ++playedKey, channelId, userId, sound };
  setPlayed([...played, entry]);
  setTimeout(() => setPlayed(played.filter((p) => p !== entry)), activityMs);
});

socket.on('soundboard:updated', ({ serverId, sounds }) => queryClient.setQueryData(soundsKey(serverId), sounds));

export const maySoundboard = (channel: Channel) => canAny(channel.permissions, Permission.SPEAK | Permission.ADMINISTRATOR);

function useCooldown() {
  const [until, setUntil] = useState(0);
  const [, tick] = useState(0);
  useEffect(() => {
    const left = until - Date.now();
    if (left <= 0) return;
    const timer = setTimeout(() => tick((n) => n + 1), left);
    return () => clearTimeout(timer);
  }, [until]);
  return { coolingDown: until > Date.now(), start: () => setUntil(Date.now() + SOUND_COOLDOWN_SECONDS * 1000) };
}

export function SoundboardSheet({ serverId, channel, visible, onClose }: { serverId: string; channel: Channel; visible: boolean; onClose: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const voice = useVoice();
  const server = useServer(serverId).data;
  const [filter, setFilter] = useState('');
  const cooldown = useCooldown();
  const sounds = useQuery({
    queryKey: soundsKey(serverId),
    queryFn: async () => (await api<{ sounds: SoundboardSound[] }>(`/api/servers/${serverId}/soundboard`)).sounds,
    enabled: visible,
  });
  const defaults = useQuery({
    queryKey: ['soundboard', 'defaults', i18n.language],
    queryFn: async () => (await api<{ sounds: SoundboardSound[] }>('/api/soundboard/defaults')).sounds,
    staleTime: Infinity,
    enabled: visible,
  });
  const play = useMutation({
    mutationFn: (sound: SoundboardSound) => api<void>(`/api/voice/${channel.id}/soundboard`, { method: 'POST', body: { soundId: sound.id } }),
    onSuccess: cooldown.start,
  });
  const canManage = !!server && canAny(server.permissions, Permission.MANAGE_EMOJIS | Permission.ADMINISTRATOR);
  const prefs = useVoicePrefs();
  const deafened = voice.deafened || voice.serverDeafened;
  const query = filter.trim().toLocaleLowerCase('tr-TR');
  const list = [...(sounds.data ?? []), ...(defaults.data ?? [])].filter((s) => !query || s.name.toLocaleLowerCase('tr-TR').includes(query) || s.emoji === query);
  const disabled = deafened || cooldown.coolingDown || play.isPending;
  const error = sounds.error ?? defaults.error ?? play.error;

  return (
    <Sheet visible={visible} onClose={onClose}>
      <SheetHeader leading={<View style={styles.headIcon}><Icon name="music" color={colors.muted} /></View>} title={t('voiceExtras.soundboard.title')} />
      <View style={styles.body}>
        <View style={styles.search}>
          <Icon name="search" size={18} color={colors.faint} />
          <TextInput
            value={filter}
            onChangeText={setFilter}
            placeholder={t('voiceExtras.soundboard.search')}
            placeholderTextColor={colors.faint}
            selectionColor={colors.accent}
            cursorColor={colors.accent}
            accessibilityLabel={t('voiceExtras.soundboard.search')}
            style={styles.searchInput}
          />
        </View>
        {deafened && <Text style={styles.hint}>{t('voiceExtras.soundboard.deafened')}</Text>}
        {prefs.soundboardMuted && <Text style={styles.hint}>{t('voiceExtras.soundboard.muted')}</Text>}
        {error && <ErrorText>{errorText(error)}</ErrorText>}
        {sounds.isPending ? (
          <ListSkeleton rows={3} />
        ) : (
          <FlatList
            showsVerticalScrollIndicator={false}
            data={list}
            keyExtractor={(s) => s.id}
            numColumns={2}
            style={styles.grid}
            columnWrapperStyle={{ gap: space.sm }}
            contentContainerStyle={{ gap: space.sm, flexGrow: 1 }}
            keyboardShouldPersistTaps="handled"
            ListEmptyComponent={
              sounds.data ? <Text style={styles.hint}>{t(query ? 'voiceExtras.soundboard.noMatch' : 'voiceExtras.soundboard.empty')}</Text> : undefined
            }
            renderItem={({ item }) => (
              <PressableScale
                accessibilityRole="button"
                accessibilityLabel={t('voiceExtras.soundboard.play', { name: item.name })}
                accessibilityState={{ disabled }}
                disabled={disabled}
                onPress={() => {
                  play.reset();
                  play.mutate(item);
                }}
                style={({ pressed }) => [styles.sound, pressed && { backgroundColor: colors.hover }, disabled && { opacity: 0.5 }]}
              >
                {item.emoji && (
                  <View style={styles.emojiWell}>
                    <Text style={styles.emoji}>{item.emoji}</Text>
                  </View>
                )}
                <Text numberOfLines={1} style={styles.soundName}>
                  {item.name}
                </Text>
              </PressableScale>
            )}
          />
        )}
        {canManage && (
          <View style={styles.manage}>
            <TextLink
              onPress={() => {
                onClose();
                router.push({ pathname: '/server-settings/soundboard', params: { serverId } });
              }}
            >
              {t('voiceExtras.soundboard.manage')}
            </TextLink>
          </View>
        )}
      </View>
    </Sheet>
  );
}

// Who just played a sound, shown briefly to everyone connected to the channel.
export function SoundboardActivity({ channelId, nameOf }: { channelId: string; nameOf: (userId: string) => string | undefined }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const entries = useSyncExternalStore(subscribePlayed, () => played).filter((p) => p.channelId === channelId);
  if (entries.length === 0) return null;
  return (
    <View accessibilityLiveRegion="polite" style={styles.activity}>
      {entries.map((entry) => {
        const name = nameOf(entry.userId);
        return (
          name && (
            <Text key={entry.key} numberOfLines={1} style={styles.played}>
              {entry.sound.emoji ? `${entry.sound.emoji}  ` : ''}
              {t('voiceExtras.soundboard.played', { user: name, sound: entry.sound.name })}
            </Text>
          )
        );
      })}
    </View>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  headIcon: { width: 40, height: 40, borderRadius: 20, backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' },
  body: { paddingHorizontal: space.lg, paddingBottom: space.sm, gap: space.sm },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.md,
    borderRadius: radius.pill,
    backgroundColor: colors.field,
  },
  searchInput: { flex: 1, minHeight: 44, color: colors.text, fontSize: font.base, fontFamily: fonts.regular },
  hint: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 19 },
  grid: { maxHeight: 320 },
  sound: {
    flex: 1,
    maxWidth: '49%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    minHeight: 52,
    minWidth: 0,
    paddingLeft: space.sm,
    paddingRight: space.md,
    borderRadius: radius.card,
    backgroundColor: colors.base,
  },
  emojiWell: { width: 36, height: 36, borderRadius: squircle(36), backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' },
  emoji: { fontSize: font.lg },
  soundName: { flex: 1, color: colors.text, fontSize: font.sm, fontFamily: fonts.medium },
  manage: { alignItems: 'flex-start', paddingVertical: space.xs },
  activity: { alignItems: 'center', gap: space.xs, paddingHorizontal: space.lg, paddingBottom: space.sm },
  played: {
    maxWidth: '100%',
    color: colors.muted,
    fontSize: font.xs,
    fontFamily: fonts.medium,
    backgroundColor: colors.raised,
    borderRadius: radius.pill,
    paddingHorizontal: space.md,
    paddingVertical: 4,
    overflow: 'hidden',
  },
}));
