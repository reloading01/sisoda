import {
  ATTACHMENT_DESCRIPTION_MAX,
  ATTACHMENT_MAX_BYTES,
  commandPath,
  searchEmojis,
  skinTones,
  timestampMarkup,
  timestampStyles,
  VOICE_MESSAGE_MAX_SECONDS,
  type Attachment,
  type GifResult,
  type AttachmentResponse,
  type SkinTone,
  type AutocompleteInput,
  type AutocompleteResponse,
  localize,
  type BotCommand,
  type BotCommandOption,
  type CommandChoice,
  type CommandLeaf,
  EMOJI_KEYWORDS_TR,
  type CommandValueOption,
  type CreateInteractionInput,
  type InteractionResponse,
  type PublicUser,
  type Role,
  type ServerCommandsResponse,
  type ServerEmoji,
} from '@sisoda/shared';
import { RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder, useAudioRecorderState } from 'expo-audio';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useQuery } from '@tanstack/react-query';
import * as DocumentPicker from 'expo-document-picker';
import { Image as ExpoImage } from 'expo-image';
import { AssetField, MediaType, Query, usePermissions } from 'expo-media-library';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, FlatList, Image, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { Alert } from '../dialog';
import { api, errorText, useCurrentUser } from '../api';
import { updatePreferences } from '../organize';
import { readableColor, showInteractionNotice, uploadImage } from '../chat';
import { useGifSearch } from '../community';
import { absoluteUrl, apiUrl, playBuild } from '../config';
import { formatBytes, formatTimestamp } from '../format';
import { requestErrors, type FieldErrors } from '../forms';
import i18next, { upper } from '../i18n';
import { RoleDot } from '../serverSettings';
import { channelTypeIcons, useServer } from '../servers';
import { font, fonts, makeStyles, radius, space, useColors } from '../theme';
import { Avatar, Button, ErrorText, Field, Icon, IconButton, Sheet, SheetHeader, SheetItem, SheetScroll } from './ui';

// The web's emoji set (Emojibase, served by the site); group 2 holds skin-tone components, not emoji.
const emojiGroups = [
  { group: 0, key: 'smileys', icon: '😀' },
  { group: 1, key: 'people', icon: '👋' },
  { group: 3, key: 'nature', icon: '🐻' },
  { group: 4, key: 'food', icon: '🍔' },
  { group: 5, key: 'travel', icon: '🚗' },
  { group: 6, key: 'activities', icon: '⚽' },
  { group: 7, key: 'objects', icon: '💡' },
  { group: 8, key: 'symbols', icon: '❤️' },
  { group: 9, key: 'flags', icon: '🏳️' },
] as const;

interface EmojiEntry {
  emoji: string;
  label: string;
  // Turkish search words, folded.
  tr: string;
  tags: string[];
  group: number;
  // The emoji in each skin tone, for those that have them.
  skins?: Partial<Record<SkinTone, string>>;
}

// Emojibase numbers skin tones 1-5 from light to dark; mixed tones (arrays) are left out.
const toneNames: Record<number, SkinTone> = { 1: 'light', 2: 'medium-light', 3: 'medium', 4: 'medium-dark', 5: 'dark' };
const toneSamples: Record<SkinTone, string> = { none: '✋', light: '✋🏻', 'medium-light': '✋🏼', medium: '✋🏽', 'medium-dark': '✋🏾', dark: '✋🏿' };
const withTone = (entry: EmojiEntry, tone: SkinTone) => (tone !== 'none' && entry.skins?.[tone]) || entry.emoji;

// Lowercase without Turkish letters, so a search matches with or without them.
const fold = (text: string) =>
  text
    .toLocaleLowerCase('tr-TR')
    .replace(/[ıİ]/g, 'i')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c');

const bare = (emoji: string) => emoji.replace(/\uFE0F/g, '');
const turkishKeywords = new Map(Object.entries(EMOJI_KEYWORDS_TR).map(([emoji, words]) => [bare(emoji), words]));

// The newest emoji version each Android release draws; newer emoji would show as empty boxes.
const androidEmojiVersion = (api: number) =>
  api >= 36 ? 16 : api >= 35 ? 15.1 : api >= 34 ? 15 : api >= 33 ? 14 : api >= 31 ? 13.1 : api >= 30 ? 13 : api >= 29 ? 12 : api >= 28 ? 11 : 5;
const drawableEmojiVersion = Platform.OS === 'android' ? androidEmojiVersion(Number(Platform.Version)) : Infinity;

function useEmojibase() {
  return useQuery({
    queryKey: ['emojibase'],
    queryFn: async (): Promise<EmojiEntry[]> => {
      const res = await fetch(`${apiUrl}/emojibase/en/data.json`);
      if (!res.ok) throw new Error(i18next.t('emoji.loadFailed'));
      const data = (await res.json()) as {
        emoji: string;
        label: string;
        tags?: string[];
        group?: number;
        order?: number;
        version?: number;
        skins?: { emoji: string; tone: number | number[] }[];
      }[];
      return data
        .filter((e) => e.group !== undefined && e.group !== 2 && (e.version ?? 0) <= drawableEmojiVersion)
        .sort((x, y) => (x.order ?? 0) - (y.order ?? 0))
        .map((e) => ({
          emoji: e.emoji,
          label: e.label,
          tr: fold((turkishKeywords.get(bare(e.emoji)) ?? []).join(' ')),
          tags: e.tags ?? [],
          group: e.group!,
          ...(e.skins && {
            skins: Object.fromEntries(e.skins.flatMap((skin) => (typeof skin.tone === 'number' ? [[toneNames[skin.tone], skin.emoji]] : []))),
          }),
        }));
    },
    staleTime: Infinity,
    gcTime: Infinity,
  });
}

const recentKey = 'sisoda.recentEmojis';
const RECENT_MAX = 24;
let recents: string[] = [];
AsyncStorage.getItem(recentKey).then(
  (value) => {
    if (value) recents = JSON.parse(value) as string[];
  },
  (err: unknown) => console.error('Loading recent emojis failed', err),
);
export function rememberEmoji(text: string) {
  recents = [text, ...recents.filter((e) => e !== text)].slice(0, RECENT_MAX);
  AsyncStorage.setItem(recentKey, JSON.stringify(recents)).catch((err: unknown) => console.error('Saving recent emojis failed', err));
}

// The long-press sheet's reaction row, same as the web's: recent unicode emoji, topped up with common ones.
export function quickReactions(count = 5) {
  return [...new Set([...recents.filter((e) => !e.startsWith('<')), '👍', '❤️', '😂', '😮', '😢'])].slice(0, count);
}

type EmojiCell = { kind: 'unicode'; emoji: string; label: string } | { kind: 'server'; emoji: ServerEmoji };
type EmojiRow = { kind: 'header'; key: string; title: string } | { kind: 'row'; key: string; cells: EmojiCell[] };

const CELL = 46;
const HEADER = 34;
const serverText = (emoji: ServerEmoji) => `<${emoji.animated ? 'a' : ''}:${emoji.name}:${emoji.id}>`;

export function EmojiPicker({
  visible,
  onClose,
  onPick,
  serverEmojis,
  otherEmojis = [],
}: {
  visible: boolean;
  onClose: () => void;
  onPick: (text: string) => void;
  serverEmojis: ServerEmoji[];
  // The user's other servers' emoji, listed after the current server's; usable here too.
  otherEmojis?: ServerEmoji[];
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const tone = useCurrentUser().preferences.emojiSkinTone;
  const [choosingTone, setChoosingTone] = useState(false);
  const { width, height } = useWindowDimensions();
  const emojis = useEmojibase();
  const [query, setQuery] = useState('');
  const [section, setSection] = useState<string | null>(null);
  const list = useRef<FlatList<EmojiRow>>(null);
  const columns = Math.max(6, Math.floor((width - space.md * 2) / CELL));

  const rows = useMemo(() => {
    const out: EmojiRow[] = [];
    const add = (key: string, title: string | null, cells: EmojiCell[]) => {
      if (cells.length === 0) return;
      if (title) out.push({ kind: 'header', key: `h-${key}`, title });
      for (let i = 0; i < cells.length; i += columns) out.push({ kind: 'row', key: `${key}-${i}`, cells: cells.slice(i, i + columns) });
    };
    const q = fold(query.trim());
    const all = emojis.data ?? [];
    if (q) {
      const server = searchEmojis([...serverEmojis, ...otherEmojis], q, (e) => [e.name]).map((emoji): EmojiCell => ({ kind: 'server', emoji }));
      const unicode = searchEmojis(all, q, (e) => [e.label, e.tr], (e) => e.tags).map(
        (e): EmojiCell => ({ kind: 'unicode', emoji: withTone(e, tone), label: e.label }),
      );
      add('search', null, [...server, ...unicode]);
      return out;
    }
    const byServerText = new Map([...serverEmojis, ...otherEmojis].map((e) => [serverText(e), e]));
    const recent = recents.flatMap((text): EmojiCell[] => {
      const server = byServerText.get(text);
      if (server) return [{ kind: 'server', emoji: server }];
      return text.startsWith('<') ? [] : [{ kind: 'unicode', emoji: text, label: text }];
    });
    add('recent', t('emoji.recent'), recent);
    add('server', t('emoji.server'), [...serverEmojis, ...otherEmojis].map((emoji) => ({ kind: 'server', emoji })));
    for (const g of emojiGroups) {
      add(
        g.key,
        t(`emoji.groups.${g.key}`),
        all.filter((e) => e.group === g.group).map((e) => ({ kind: 'unicode', emoji: withTone(e, tone), label: e.label })),
      );
    }
    return out;
    // `recents` is module state; it changes only on a pick, which closes the sheet.
  }, [emojis.data, serverEmojis, otherEmojis, query, columns, t, visible, tone]);

  const offsets = useMemo(() => {
    let y = 0;
    return rows.map((row) => {
      const at = y;
      y += row.kind === 'header' ? HEADER : CELL;
      return at;
    });
  }, [rows]);

  const pick = (text: string) => {
    rememberEmoji(text);
    setQuery('');
    onPick(text);
  };
  const tabs = [
    ...(rows.some((r) => r.key === 'h-recent') ? [{ key: 'recent', icon: null as string | null }] : []),
    ...(serverEmojis.length + otherEmojis.length > 0 ? [{ key: 'server', icon: null as string | null }] : []),
    ...emojiGroups.map((g) => ({ key: g.key, icon: g.icon as string | null })),
  ];
  const jump = (key: string) => {
    const index = rows.findIndex((r) => r.key === `h-${key}`);
    if (index < 0) return;
    setSection(key);
    list.current?.scrollToOffset({ offset: offsets[index]!, animated: false });
  };

  return (
    <Sheet
      visible={visible}
      onClose={() => {
        setQuery('');
        onClose();
      }}
    >
      <View style={styles.emojiTop}>
        <View style={styles.search}>
          <Icon name="search" size={18} color={colors.faint} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder={t('emoji.search')}
            placeholderTextColor={colors.faint}
            selectionColor={colors.accent}
            cursorColor={colors.accent}
            accessibilityLabel={t('emoji.search')}
            autoCapitalize="none"
            autoCorrect={false}
            style={styles.searchInput}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('organize.skinTone.label')}
            accessibilityState={{ expanded: choosingTone }}
            onPress={() => setChoosingTone(!choosingTone)}
            hitSlop={6}
          >
            <Text style={styles.toneButton}>{toneSamples[tone]}</Text>
          </Pressable>
        </View>
        {choosingTone && (
          <View accessibilityRole="radiogroup" accessibilityLabel={t('organize.skinTone.label')} style={styles.tones}>
            {skinTones.map((value) => (
              <Pressable
                key={value}
                accessibilityRole="radio"
                accessibilityLabel={t(`organize.skinTone.tones.${value}`)}
                accessibilityState={{ checked: tone === value }}
                onPress={() => {
                  setChoosingTone(false);
                  updatePreferences({ emojiSkinTone: value }).catch((err: unknown) => console.error('Saving the skin tone failed', err));
                }}
                style={[styles.toneOption, tone === value && { backgroundColor: colors.accentSoft }]}
              >
                <Text style={styles.emojiText}>{toneSamples[value]}</Text>
              </Pressable>
            ))}
          </View>
        )}
        {!query && (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.emojiTabs}>
            {tabs.map((tab) => (
              <Pressable
                key={tab.key}
                accessibilityRole="tab"
                accessibilityLabel={tab.key === 'recent' ? t('emoji.recent') : tab.key === 'server' ? t('emoji.server') : t(`emoji.groups.${tab.key}`)}
                accessibilityState={{ selected: section === tab.key }}
                onPress={() => jump(tab.key)}
                style={[styles.emojiTab, section === tab.key && { backgroundColor: colors.hover }]}
              >
                {tab.key === 'recent' ? (
                  <Icon name="clock" size={18} color={colors.muted} />
                ) : tab.key === 'server' ? (
                  <Image source={{ uri: absoluteUrl((serverEmojis[0] ?? otherEmojis[0])!.url) }} style={styles.emojiTabImage} />
                ) : (
                  <Text style={styles.emojiTabIcon}>{tab.icon}</Text>
                )}
              </Pressable>
            ))}
          </ScrollView>
        )}
      </View>
      {emojis.isPending ? (
        <ActivityIndicator color={colors.muted} style={{ height: Math.min(380, height * 0.5) }} />
      ) : (
        <FlatList
          ref={list}
          data={rows}
          keyExtractor={(row) => row.key}
          showsVerticalScrollIndicator={false}
          style={{ height: Math.min(380, height * 0.5) }}
          contentContainerStyle={styles.emojiBody}
          keyboardShouldPersistTaps="handled"
          initialNumToRender={14}
          windowSize={7}
          getItemLayout={(_, index) => ({ length: rows[index]?.kind === 'header' ? HEADER : CELL, offset: offsets[index] ?? 0, index })}
          onScroll={(e) => {
            if (query) return;
            const y = e.nativeEvent.contentOffset.y + 1;
            let current: string | null = null;
            rows.forEach((row, i) => {
              if (row.kind === 'header' && offsets[i]! <= y) current = row.key.slice(2);
            });
            if (current !== section) setSection(current);
          }}
          scrollEventThrottle={64}
          ListEmptyComponent={<Text style={styles.empty}>{emojis.isError ? errorText(emojis.error) : t('emoji.empty')}</Text>}
          renderItem={({ item }) =>
            item.kind === 'header' ? (
              <Text style={[styles.label, { height: HEADER }]}>{upper(item.title)}</Text>
            ) : (
              <View style={styles.emojiGrid}>
                {item.cells.map((cell) =>
                  cell.kind === 'server' ? (
                    <Pressable
                      key={cell.emoji.id}
                      accessibilityRole="button"
                      accessibilityLabel={`:${cell.emoji.name}:`}
                      onPress={() => pick(serverText(cell.emoji))}
                      style={({ pressed }) => [styles.emojiCell, pressed && { backgroundColor: colors.hover }]}
                    >
                      <Image source={{ uri: absoluteUrl(cell.emoji.url) }} style={styles.emojiImage} />
                    </Pressable>
                  ) : (
                    <Pressable
                      key={cell.emoji}
                      accessibilityRole="button"
                      accessibilityLabel={cell.label}
                      onPress={() => pick(cell.emoji)}
                      style={({ pressed }) => [styles.emojiCell, pressed && { backgroundColor: colors.hover }]}
                    >
                      <Text style={styles.emojiText}>{cell.emoji}</Text>
                    </Pressable>
                  ),
                )}
              </View>
            )
          }
        />
      )}
    </Sheet>
  );
}

// `initialQuery` comes from "/gif cats" and fills the search when the picker opens.
export function GifPicker({ visible, initialQuery, onClose, onPick }: { visible: boolean; initialQuery?: string; onClose: () => void; onPick: (gif: GifResult, query: string) => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const { width } = useWindowDimensions();
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    if (visible && initialQuery) setQuery(initialQuery);
  }, [visible, initialQuery]);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query.trim()), 350);
    return () => clearTimeout(timer);
  }, [query]);
  const gifs = useGifSearch(debounced);
  const cell = (width - space.lg * 2 - space.sm) / 2;
  return (
    <Sheet visible={visible} onClose={onClose}>
      <View style={styles.gifBody}>
        <View style={styles.search}>
          <Icon name="search" size={18} color={colors.faint} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder={t('gif.search')}
            placeholderTextColor={colors.faint}
            selectionColor={colors.accent}
            cursorColor={colors.accent}
            accessibilityLabel={t('gif.search')}
            style={styles.searchInput}
          />
        </View>
        {gifs.isPending ? (
          <ActivityIndicator color={colors.muted} style={{ padding: space.xl }} />
        ) : gifs.isError ? (
          <ErrorText>{errorText(gifs.error)}</ErrorText>
        ) : (
          <FlatList
            data={gifs.data.gifs}
            numColumns={2}
            keyExtractor={(g) => g.slug}
            showsVerticalScrollIndicator={false}
            style={{ maxHeight: 420 }}
            columnWrapperStyle={{ gap: space.sm }}
            contentContainerStyle={{ gap: space.sm }}
            ListEmptyComponent={<Text style={styles.empty}>{t('gif.empty')}</Text>}
            renderItem={({ item }) => (
              <Pressable accessibilityRole="button" accessibilityLabel={item.title} onPress={() => onPick(item, debounced)}>
                <ExpoImage
                  source={{ uri: item.previewUrl }}
                  style={{ width: cell, height: Math.min(220, (cell * item.height) / Math.max(1, item.width)), borderRadius: radius.md, backgroundColor: colors.raised }}
                />
              </Pressable>
            )}
          />
        )}
        <Text style={styles.attribution}>{t('gif.poweredBy')}</Text>
      </View>
    </Sheet>
  );
}

export interface Recording {
  uri: string;
  durationMs: number;
}

// Records a voice message as AAC in an .m4a file, which the API accepts as audio/mp4.
export function VoiceRecorder({ onDone, onCancel }: { onDone: (recording: Recording) => void; onCancel: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const state = useAudioRecorderState(recorder, 200);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { granted } = await requestRecordingPermissionsAsync();
      if (!granted) throw new Error(t('voiceMessage.micDenied'));
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync();
      if (!cancelled) recorder.record();
    })().catch((err: unknown) => {
      console.error('Starting the recording failed', err);
      setError(errorText(err));
    });
    return () => {
      cancelled = true;
    };
  }, [recorder, t]);

  const seconds = Math.floor(state.durationMillis / 1000);
  useEffect(() => {
    if (seconds >= VOICE_MESSAGE_MAX_SECONDS) void finish();
  }, [seconds]);

  const stop = async () => {
    const durationMs = recorder.currentTime * 1000;
    await recorder.stop();
    await setAudioModeAsync({ allowsRecording: false });
    return { uri: recorder.uri, durationMs: Math.max(1, Math.round(durationMs)) };
  };

  const finish = async () => {
    try {
      const { uri, durationMs } = await stop();
      if (uri) onDone({ uri, durationMs });
      else onCancel();
    } catch (err) {
      setError(errorText(err));
    }
  };

  // The recorder is released once onCancel unmounts this, so nothing may read it after the await.
  const cancel = () => {
    recorder
      .stop()
      .then(() => setAudioModeAsync({ allowsRecording: false }))
      .catch((err: unknown) => console.error('Stopping the recording failed', err));
    onCancel();
  };

  return (
    <View style={styles.recorder}>
      <Pressable accessibilityRole="button" accessibilityLabel={t('actions.cancel')} onPress={cancel} style={styles.recorderButton}>
        <Icon name="trash" size={20} color={colors.danger} />
      </Pressable>
      <View style={styles.recorderMiddle}>
        <View style={[styles.recDot, !state.isRecording && { opacity: 0.3 }]} />
        <Text style={styles.recTime}>
          {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
        </Text>
        <Text numberOfLines={1} style={styles.recHint}>
          {error ?? t('voiceMessage.recording')}
        </Text>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('chat.send')}
        disabled={!state.isRecording}
        onPress={() => void finish()}
        style={[styles.recorderSend, !state.isRecording && { opacity: 0.5 }]}
      >
        <Icon name="send" size={20} color={colors.accentFg} />
      </Pressable>
    </View>
  );
}

export type ServerCommand = BotCommand & { bot: PublicUser };

// Names and descriptions in the interface language where the bot gave them. Subcommand and option names
// stay as registered: the API takes those. Commands run by id, so the shown name may differ.
export function localizeCommands(commands: ServerCommand[], locale: string): ServerCommand[] {
  const option = <T extends BotCommandOption>(o: T): T => ({
    ...o,
    description: localize(o.description, o.descriptionLocalizations, locale),
    ...('choices' in o && o.choices && { choices: o.choices.map((c) => ({ ...c, name: localize(c.name, c.nameLocalizations, locale) })) }),
    ...(o.type === 'subcommand' && { options: o.options.map(option) }),
    ...(o.type === 'subcommandGroup' && { options: o.options.map(option) }),
  });
  return commands.map((c) => ({
    ...c,
    name: localize(c.name, c.nameLocalizations, locale),
    description: localize(c.description, c.descriptionLocalizations, locale),
    options: c.options.map(option),
  }));
}

// The user or message commands of the server's bots ("Apps" on a person or a message), for this channel.
export function useAppCommands(type: 'user' | 'message', serverId: string | null, channelId: string | undefined) {
  const { i18n } = useTranslation();
  return useQuery({
    queryKey: ['commands', serverId ?? '', channelId ?? '', type],
    queryFn: async () => (await api<ServerCommandsResponse>(`/api/servers/${serverId}/commands?channelId=${channelId}&type=${type}`)).commands,
    select: (commands) => localizeCommands(commands, i18n.language),
    enabled: serverId !== null && !!channelId,
    staleTime: 5 * 60_000,
  }).data ?? [];
}

export function AppCommandItems({ commands, channelId, targetId, onDone }: { commands: ServerCommand[]; channelId: string; targetId: string; onDone: () => void }) {
  return commands.map((command) => (
    <SheetItem
      key={command.id}
      icon="bot"
      label={command.name}
      hint={command.bot.displayName ?? command.bot.username}
      onPress={() => {
        onDone();
        api<InteractionResponse>(`/api/channels/${channelId}/interactions`, {
          method: 'POST',
          body: { type: 'command', commandId: command.id, targetId } satisfies CreateInteractionInput,
        }).catch((err: unknown) => Alert.alert(command.name, errorText(err)));
      }}
    />
  ));
}

// Commands Sisoda handles itself in every channel; `text` says what may follow the name.
export const builtinCommands = [
  { name: 'ban', text: 'required' },
  { name: 'clear', text: 'required' },
  { name: 'gif', text: 'optional' },
  { name: 'invite', text: 'none' },
  { name: 'kick', text: 'required' },
  { name: 'me', text: 'required' },
  { name: 'nick', text: 'optional' },
  { name: 'poll', text: 'none' },
  { name: 'shrug', text: 'optional' },
  { name: 'slowmode', text: 'required' },
  { name: 'spoiler', text: 'required' },
  { name: 'tableflip', text: 'optional' },
  { name: 'thread', text: 'none' },
  { name: 'timeout', text: 'required' },
  { name: 'tts', text: 'required' },
  { name: 'unflip', text: 'optional' },
] as const;
export type BuiltinCommand = (typeof builtinCommands)[number];

// "@name" suggests people and roles (and @everyone/@here), ":name" server emoji, a leading "/name" commands.
export type Candidate =
  | { kind: 'user'; user: PublicUser }
  | { kind: 'everyone' | 'here' }
  | { kind: 'role'; role: Role }
  | { kind: 'emoji'; emoji: ServerEmoji }
  | { kind: 'builtin'; command: BuiltinCommand }
  | { kind: 'command'; command: ServerCommand; leaf: CommandLeaf };

const candidateKey = (c: Candidate) =>
  c.kind === 'user'
    ? c.user.id
    : c.kind === 'emoji'
      ? c.emoji.id
      : c.kind === 'role'
        ? `role:${c.role.id}`
        : c.kind === 'command'
        ? `${c.command.id}:${commandPath(c.command.name, c.leaf)}`
        : c.kind === 'builtin'
          ? `builtin:${c.command.name}`
          : c.kind;

export function Suggestions({ candidates, nameOf, onPick }: { candidates: Candidate[]; nameOf: (user: PublicUser) => string; onPick: (candidate: Candidate) => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  if (candidates.length === 0) return null;
  const commands = candidates[0]!.kind === 'builtin' || candidates[0]!.kind === 'command';
  return (
    <View style={styles.commands}>
      {commands && <Text style={styles.label}>{upper(t('commands.title'))}</Text>}
      <ScrollView style={{ maxHeight: 264 }} keyboardShouldPersistTaps="always">
        {candidates.map((c) => (
          <Pressable
            key={candidateKey(c)}
            accessibilityRole="button"
            onPress={() => onPick(c)}
            style={({ pressed }) => [styles.command, pressed && { backgroundColor: colors.hover }]}
          >
            {c.kind === 'user' ? (
              <>
                <Avatar user={c.user} size={24} ring={colors.surface} />
                <Text numberOfLines={1} style={styles.commandName}>
                  {nameOf(c.user)}
                </Text>
                <Text numberOfLines={1} style={styles.commandText}>
                  @{c.user.username}
                </Text>
              </>
            ) : c.kind === 'role' ? (
              <>
                <Icon name="at" size={20} color={c.role.color ? readableColor(c.role.color, colors) : colors.muted} />
                <Text numberOfLines={1} style={[styles.commandName, c.role.color ? { color: readableColor(c.role.color, colors) } : null]}>
                  @{c.role.name}
                </Text>
                <Text numberOfLines={1} style={styles.commandText}>
                  {t('chatExtras.mentionRole')}
                </Text>
              </>
            ) : c.kind === 'everyone' || c.kind === 'here' ? (
              <>
                <Icon name="at" size={20} color={colors.muted} />
                <Text style={styles.commandName}>@{c.kind}</Text>
                <Text numberOfLines={1} style={styles.commandText}>
                  {t(c.kind === 'everyone' ? 'chatExtras.mentionEveryone' : 'chatExtras.mentionHere')}
                </Text>
              </>
            ) : c.kind === 'emoji' ? (
              <>
                <Image source={{ uri: absoluteUrl(c.emoji.url) }} style={styles.suggestEmoji} />
                <Text numberOfLines={1} style={styles.commandName}>
                  :{c.emoji.name}:
                </Text>
              </>
            ) : c.kind === 'builtin' ? (
              <>
                <Text style={styles.commandName}>/{c.command.name}</Text>
                <Text numberOfLines={1} style={styles.commandText}>
                  {t(`chatExtras.slash.${c.command.name}`)}
                </Text>
                <Text style={styles.commandBot}>{t('chatExtras.slash.builtin')}</Text>
              </>
            ) : c.kind === 'command' ? (
              <>
                <Text style={styles.commandName}>/{commandPath(c.command.name, c.leaf)}</Text>
                <Text numberOfLines={1} style={styles.commandText}>
                  {c.leaf.description}
                </Text>
                <Text style={styles.commandBot}>{c.command.bot.displayName ?? c.command.bot.username}</Text>
              </>
            ) : null}
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}

type OptionValue = string | number | boolean;

// Field values are strings; the API wants each option in its own type, within the option's limits.
function toValue(option: CommandValueOption, raw: string): OptionValue | { error: string } {
  const t = i18next.t.bind(i18next);
  if (option.type === 'boolean') return raw === 'true';
  if (option.type === 'integer' || option.type === 'number') {
    const value = Number(raw.replace(',', '.'));
    if (!Number.isFinite(value) || (option.type === 'integer' && !Number.isInteger(value))) {
      return { error: t(option.type === 'integer' ? 'chatExtras.command.integer' : 'chatExtras.command.number') };
    }
    const { minValue: min, maxValue: max } = option;
    if ((min !== undefined && value < min) || (max !== undefined && value > max)) {
      if (min !== undefined && max !== undefined) return { error: t('chatExtras.command.between', { min, max }) };
      return { error: min !== undefined ? t('chatExtras.command.atLeast', { min }) : t('chatExtras.command.atMost', { max }) };
    }
    return value;
  }
  if (option.type === 'string') {
    const { minLength: min, maxLength: max } = option;
    if (min !== undefined && raw.length < min) return { error: t('chatExtras.command.minLength', { count: min }) };
    if (max !== undefined && raw.length > max) return { error: t('chatExtras.command.maxLength', { count: max }) };
  }
  return raw;
}

interface Choice {
  value: string;
  label: string;
  // Heading above the choice when a list mixes kinds (members and roles).
  group?: string;
  leading?: ReactNode;
}

// A text box whose suggestions come from the bot as the member types; picking one stores its value.
function AutocompleteField({
  option,
  label,
  error,
  suggest,
  onChange,
}: {
  option: CommandValueOption;
  label: string;
  error: string | undefined;
  suggest: (text: string) => Promise<CommandChoice[]>;
  onChange: (value: string) => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const [text, setText] = useState('');
  // The text to ask the bot about; null while nothing new was typed.
  const [query, setQuery] = useState<string | null>(null);
  const [choices, setChoices] = useState<CommandChoice[]>([]);
  const [suggestError, setSuggestError] = useState<string | null>(null);
  const suggestRef = useRef(suggest);
  suggestRef.current = suggest;

  useEffect(() => {
    if (query === null) return;
    let stale = false;
    const timer = setTimeout(() => {
      suggestRef.current(query).then(
        (next) => {
          if (stale) return;
          setSuggestError(null);
          setChoices(next);
        },
        (err: unknown) => {
          if (!stale) setSuggestError(errorText(err));
        },
      );
    }, 250);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [query]);

  const choose = (choice: CommandChoice) => {
    setText(choice.name);
    onChange(String(choice.value));
    setQuery(null);
    setChoices([]);
  };

  return (
    <View style={{ gap: space.xs }}>
      <Field
        label={label}
        placeholder={option.description}
        keyboardType={option.type === 'string' ? 'default' : 'numeric'}
        autoCapitalize="none"
        autoCorrect={false}
        value={text}
        error={error ?? suggestError ?? undefined}
        onFocus={() => setQuery((q) => q ?? text)}
        onChangeText={(value) => {
          setText(value);
          onChange(value);
          setQuery(value);
        }}
      />
      {choices.length > 0 && (
        <View style={styles.suggestions}>
          {choices.map((choice) => (
            <Pressable
              key={String(choice.value)}
              accessibilityRole="button"
              onPress={() => choose(choice)}
              style={({ pressed }) => [styles.suggestion, pressed && { backgroundColor: colors.hover }]}
            >
              <Text numberOfLines={1} style={styles.suggestionText}>
                {choice.name}
              </Text>
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
}

interface PickedFile {
  name: string;
  size: number;
  done: boolean;
  error?: string;
}

function AttachmentField({
  channelId,
  label,
  error,
  onChange,
  onUploading,
}: {
  channelId: string;
  label: string;
  error: string | undefined;
  onChange: (attachmentId: string) => void;
  onUploading: (uploading: boolean) => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const [file, setFile] = useState<PickedFile | null>(null);
  // Bumped on every pick and removal, so a finished upload of a replaced file is ignored.
  const generation = useRef(0);

  const reset = () => {
    generation.current++;
    setFile(null);
    onChange('');
    onUploading(false);
  };

  const pick = async () => {
    let result: DocumentPicker.DocumentPickerResult;
    try {
      result = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true });
    } catch (err) {
      console.error('Document picker failed', err);
      setFile({ name: '', size: 0, done: false, error: errorText(err) });
      return;
    }
    const asset = result.assets?.[0];
    if (result.canceled || !asset) return;
    reset();
    const size = asset.size ?? 0;
    if (size > ATTACHMENT_MAX_BYTES) {
      setFile({ name: asset.name, size, done: false, error: t('chatExtras.command.tooLarge', { name: asset.name, size: formatBytes(ATTACHMENT_MAX_BYTES) }) });
      return;
    }
    const current = generation.current;
    setFile({ name: asset.name, size, done: false });
    onUploading(true);
    uploadImage(channelId, { uri: asset.uri, name: asset.name, type: asset.mimeType ?? 'application/octet-stream' }).then(
      (attachment) => {
        if (generation.current !== current) return;
        setFile((f) => f && { ...f, done: true });
        onChange(attachment.id);
        onUploading(false);
      },
      (err: unknown) => {
        if (generation.current !== current) return;
        setFile((f) => f && { ...f, error: errorText(err) });
        onUploading(false);
      },
    );
  };

  const shownError = file?.error ?? error;
  return (
    <View style={{ gap: 6 }}>
      <Text style={styles.fieldLabel}>{upper(label)}</Text>
      {file?.name ? (
        <View style={[styles.select, shownError !== undefined && { borderColor: colors.danger }]}>
          <Icon name="file" size={18} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text numberOfLines={1} style={styles.selectValue}>
              {file.name}
            </Text>
            <Text style={styles.fileSize}>{formatBytes(file.size)}</Text>
          </View>
          {!file.done && !file.error && <ActivityIndicator size="small" color={colors.accent} />}
          <IconButton icon="close" label={t('chatExtras.command.removeFile', { name: file.name })} onPress={reset} />
        </View>
      ) : (
        <View style={{ alignSelf: 'flex-start' }}>
          <Button variant="secondary" title={t('chatExtras.command.pickFile')} onPress={() => void pick()} />
        </View>
      )}
      {shownError !== undefined && <ErrorText>{shownError}</ErrorText>}
    </View>
  );
}

// Typed text for an option; one with choices takes a choice's name or value, else nothing.
function typedValue(option: BotCommandOption, text: string) {
  if (!('choices' in option) || !option.choices) return text;
  const wanted = text.toLocaleLowerCase('tr-TR');
  const choice = option.choices.find((c) => [c.name, String(c.value)].some((v) => v.toLocaleLowerCase('tr-TR') === wanted));
  return choice ? String(choice.value) : '';
}

// Picking a bot command opens this: one field per option, then the bot gets the interaction. typed: the
// text after a command typed out in full; it fills the first option, and the command runs at once when
// nothing required is left empty.
export function CommandSheet({
  command,
  leaf,
  typed,
  channelId,
  serverId,
  users,
  nameOf,
  onClose,
}: {
  command: ServerCommand;
  leaf: CommandLeaf;
  typed?: string | undefined;
  channelId: string;
  serverId: string;
  users: Map<string, PublicUser>;
  nameOf: (user: PublicUser) => string;
  onClose: () => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const server = useServer(serverId).data;
  const me = useCurrentUser();
  const first = leaf.options[0];
  const [values, setValues] = useState<Record<string, string>>(() => (first && typed ? { [first.name]: typedValue(first, typed) } : {}));
  const [errors, setErrors] = useState<FieldErrors>({});
  const [uploading, setUploading] = useState<Set<string>>(new Set());
  const [picking, setPicking] = useState<CommandValueOption | null>(null);
  const [busy, setBusy] = useState(false);
  const target = { commandId: command.id, group: leaf.group, subcommand: leaf.subcommand };
  const path = commandPath(command.name, leaf);

  const members = (): Choice[] =>
    [...users.values()]
      .map((user) => ({ value: user.id, label: nameOf(user), group: t('chatExtras.command.members'), leading: <Avatar user={user} size={28} ring={colors.surface} /> }))
      .sort((a, b) => a.label.localeCompare(b.label, 'tr'));
  const roles = (): Choice[] =>
    (server?.roles ?? []).map((r) => ({
      value: r.id,
      label: r.isDefault ? '@everyone' : r.name,
      group: t('chatExtras.command.roles'),
      leading: <RoleDot color={r.color} />,
    }));
  // Null: the option is typed in, not picked.
  const choicesOf = (option: CommandValueOption): Choice[] | null => {
    if (option.choices) return option.choices.map((c) => ({ value: String(c.value), label: c.name }));
    if (option.type === 'boolean') return [{ value: 'true', label: t('chatExtras.command.yes') }, { value: 'false', label: t('chatExtras.command.no') }];
    if (option.type === 'user') return members();
    if (option.type === 'role') return roles();
    if (option.type === 'mentionable') return [...members(), ...roles()];
    if (option.type === 'channel') {
      return (server?.channels ?? []).map((c) => ({
        value: c.id,
        label: c.name,
        group: t('chatExtras.command.channels'),
        leading: <Icon name={channelTypeIcons[c.type]} size={18} color={colors.faint} />,
      }));
    }
    return null;
  };
  const labelOf = (option: CommandValueOption) => (option.required ? option.name : t('chatExtras.command.optional', { name: option.name }));
  const set = (name: string, value: string) => setValues((current) => ({ ...current, [name]: value }));

  const suggest = async (focused: string, text: string) => {
    const options = Object.fromEntries(Object.entries({ ...values, [focused]: text }).filter(([, v]) => v !== ''));
    const result = await api<AutocompleteResponse>(`/api/channels/${channelId}/autocomplete`, {
      method: 'POST',
      body: { ...target, options, focused } satisfies AutocompleteInput,
    });
    return result.choices;
  };

  const submit = () => {
    if (uploading.size > 0) return;
    const next: FieldErrors = {};
    const options: Record<string, OptionValue> = {};
    for (const option of leaf.options) {
      const raw = (values[option.name] ?? '').trim();
      if (!raw) {
        if (option.required) next[option.name] = t('chatExtras.command.required');
        continue;
      }
      const value = toValue(option, raw);
      if (typeof value === 'object') next[option.name] = value.error;
      else options[option.name] = value;
    }
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    setBusy(true);
    api<InteractionResponse>(`/api/channels/${channelId}/interactions`, {
      method: 'POST',
      body: { type: 'command', ...target, options } satisfies CreateInteractionInput,
    }).then(({ interaction }) => {
      showInteractionNotice(interaction.id, channelId, command.bot, 'thinking', false, { commandName: path, user: me });
      onClose();
    }, (err: unknown) => {
      setErrors(Object.fromEntries(Object.entries(requestErrors(err)).map(([field, message]) => [field.replace(/^options\./, ''), message])));
      setBusy(false);
    });
  };

  const ranTyped = useRef(false);
  useEffect(() => {
    if (typed === undefined || ranTyped.current) return;
    ranTyped.current = true;
    const used = !typed || (first !== undefined && values[first.name] !== '');
    if (used && leaf.options.every((o) => !o.required || values[o.name])) submit();
  });

  const pickChoices = picking ? (choicesOf(picking) ?? []) : [];
  return (
    <Sheet visible onClose={picking ? () => setPicking(null) : onClose}>
      {picking && (
        <>
          <SheetHeader title={labelOf(picking)} subtitle={picking.description} onBack={() => setPicking(null)} />
          <SheetScroll>
            {pickChoices.length === 0 && <Text style={styles.empty}>{t('chatExtras.command.noChoices')}</Text>}
            {pickChoices.map((choice, i) => (
              <View key={`${choice.group ?? ''}:${choice.value}`}>
                {choice.group && choice.group !== pickChoices[i - 1]?.group && <Text style={[styles.label, styles.pickGroup]}>{upper(choice.group)}</Text>}
                <SheetItem
                  leading={choice.leading}
                  label={choice.label}
                  selected={values[picking.name] === choice.value}
                  onPress={() => {
                    set(picking.name, values[picking.name] === choice.value && !picking.required ? '' : choice.value);
                    setPicking(null);
                  }}
                />
              </View>
            ))}
          </SheetScroll>
        </>
      )}
      {/* Hidden rather than unmounted while picking, so typed autocomplete text and uploads survive. */}
      <View style={picking && { display: 'none' }}>
        <SheetHeader
          leading={<Avatar user={command.bot} size={32} ring={colors.surface} />}
          title={`/${path}`}
          subtitle={`${command.bot.displayName ?? command.bot.username} · ${leaf.description}`}
        />
        <ScrollView style={{ maxHeight: 460 }} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.commandForm}>
          {leaf.options.map((option) => {
            const label = labelOf(option);
            const error = errors[option.name];
            if (option.type === 'attachment') {
              return (
                <AttachmentField
                  key={option.name}
                  channelId={channelId}
                  label={label}
                  error={error}
                  onChange={(value) => set(option.name, value)}
                  onUploading={(active) =>
                    setUploading((current) => {
                      const next = new Set(current);
                      if (active) next.add(option.name);
                      else next.delete(option.name);
                      return next;
                    })
                  }
                />
              );
            }
            if (option.autocomplete) {
              return (
                <AutocompleteField
                  key={option.name}
                  option={option}
                  label={label}
                  error={error}
                  suggest={(text) => suggest(option.name, text)}
                  onChange={(value) => set(option.name, value)}
                />
              );
            }
            const choices = choicesOf(option);
            if (!choices) {
              return (
                <Field
                  key={option.name}
                  label={label}
                  placeholder={option.description}
                  keyboardType={option.type === 'string' ? 'default' : 'numeric'}
                  maxLength={option.type === 'string' ? option.maxLength : undefined}
                  autoCorrect={option.type === 'string'}
                  value={values[option.name] ?? ''}
                  error={error}
                  onChangeText={(value) => set(option.name, value)}
                />
              );
            }
            const picked = choices.find((c) => c.value === values[option.name]);
            return (
              <View key={option.name} style={{ gap: 6 }}>
                <Text style={styles.fieldLabel}>{upper(label)}</Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${label}: ${picked?.label ?? t('chatExtras.command.choose')}`}
                  onPress={() => setPicking(option)}
                  style={({ pressed }) => [styles.select, pressed && { backgroundColor: colors.hover }, error !== undefined && { borderColor: colors.danger }]}
                >
                  <Text numberOfLines={1} style={picked ? styles.selectValue : styles.selectPlaceholder}>
                    {picked?.label ?? option.description}
                  </Text>
                  <Icon name="chevronDown" size={16} color={colors.faint} />
                </Pressable>
                {error !== undefined && <ErrorText>{error}</ErrorText>}
              </View>
            );
          })}
          {errors[''] && <ErrorText>{errors['']}</ErrorText>}
        </ScrollView>
        <View style={styles.commandActions}>
          <Button title={t('chatExtras.command.run')} busy={busy} disabled={uploading.size > 0} onPress={submit} />
        </View>
      </View>
    </Sheet>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  photos: { gap: space.sm, paddingHorizontal: space.lg, paddingBottom: space.md },
  photoTile: { width: 88, height: 88, borderRadius: radius.lg, overflow: 'hidden', backgroundColor: colors.sunken },
  photo: { width: '100%', height: '100%' },
  photoAction: { alignItems: 'center', justifyContent: 'center', gap: space.xs, backgroundColor: colors.raised },
  photoActionText: { color: colors.text, fontSize: font.xs, fontFamily: fonts.medium },
  photoAllow: { width: 132, alignItems: 'center', justifyContent: 'center', padding: space.sm, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  photoAllowText: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.medium, textAlign: 'center' },
  photoCheck: {
    position: 'absolute',
    top: 6,
    right: 6,
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
    borderColor: colors.white,
    backgroundColor: 'rgba(0, 0, 0, 0.25)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  photoCheckOn: { borderColor: colors.accent, backgroundColor: colors.accent },
  photoCheckText: { color: colors.accentFg, fontSize: 11, fontFamily: fonts.bold },
  toneButton: { fontSize: 22 },
  tones: { flexDirection: 'row', justifyContent: 'space-between', paddingTop: space.sm },
  toneOption: { width: 44, height: 44, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
  timestampFields: { flexDirection: 'row', gap: space.md, paddingHorizontal: space.lg, paddingBottom: space.sm },
  altForm: { paddingHorizontal: space.lg, gap: space.md, paddingBottom: space.sm },
  altRow: { flexDirection: 'row', gap: space.md, alignItems: 'flex-start' },
  altThumb: { width: 64, height: 64, borderRadius: radius.md, backgroundColor: colors.sunken, marginTop: 22 },
  label: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5, paddingVertical: space.sm },
  emojiTop: { paddingHorizontal: space.md, gap: space.sm, paddingBottom: space.xs },
  emojiTabs: { gap: 2 },
  emojiTab: { width: 40, height: 36, alignItems: 'center', justifyContent: 'center', borderRadius: radius.md },
  emojiTabIcon: { fontSize: 20 },
  emojiTabImage: { width: 20, height: 20 },
  emojiBody: { paddingHorizontal: space.md, paddingBottom: space.md },
  emojiGrid: { flexDirection: 'row', height: CELL },
  emojiCell: { width: CELL, height: CELL, alignItems: 'center', justifyContent: 'center', borderRadius: radius.lg },
  emojiText: { fontSize: 28 },
  emojiImage: { width: 30, height: 30 },
  gifBody: { paddingHorizontal: space.lg, paddingBottom: space.sm, gap: space.md },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.md,
    borderRadius: radius.lg,
    backgroundColor: colors.field,
    borderWidth: 1,
    borderColor: colors.border,
  },
  searchInput: { flex: 1, minHeight: 44, color: colors.text, fontSize: font.base, fontFamily: fonts.regular },
  empty: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, textAlign: 'center', padding: space.xl },
  attribution: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular, textAlign: 'right' },
  recorder: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 48 },
  recorderButton: { width: 42, height: 42, borderRadius: 21, backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' },
  recorderMiddle: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: space.sm, backgroundColor: colors.raised, borderRadius: 21, minHeight: 42, paddingHorizontal: space.lg },
  recDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.danger },
  recTime: { color: colors.text, fontSize: font.base, fontFamily: fonts.semibold, fontVariant: ['tabular-nums'] },
  recHint: { flex: 1, color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular },
  recorderSend: { width: 42, height: 42, borderRadius: 21, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' },
  commands: { backgroundColor: colors.surface, borderRadius: radius.xl, paddingHorizontal: space.md, paddingBottom: space.xs, borderWidth: 1, borderColor: colors.border },
  command: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 44, borderRadius: radius.md, paddingHorizontal: space.xs },
  commandName: { color: colors.text, fontSize: font.base, fontFamily: fonts.semibold },
  commandText: { flex: 1, color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular },
  commandBot: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.medium },
  suggestEmoji: { width: 24, height: 24 },
  commandForm: { paddingHorizontal: space.lg, gap: space.md, paddingBottom: space.sm },
  commandActions: { paddingHorizontal: space.lg, paddingTop: space.sm },
  fieldLabel: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5 },
  select: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.fieldBorder,
    backgroundColor: colors.field,
    paddingHorizontal: space.md,
  },
  selectValue: { flex: 1, color: colors.text, fontSize: font.base, fontFamily: fonts.regular },
  selectPlaceholder: { flex: 1, color: colors.faint, fontSize: font.base, fontFamily: fonts.regular },
  fileSize: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular },
  suggestions: { borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.raised, padding: space.xs },
  suggestion: { minHeight: 40, justifyContent: 'center', borderRadius: radius.sm, paddingHorizontal: space.sm },
  suggestionText: { color: colors.text, fontSize: font.sm, fontFamily: fonts.regular },
  pickGroup: { paddingHorizontal: space.lg },
}));

const pad = (n: number) => String(n).padStart(2, '0');

type RecentPhoto = { uri: string; name: string; type: string };

const recentPhotoCount = 30;
const photoTypes: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', heic: 'image/heic', heif: 'image/heif', avif: 'image/avif' };

async function loadRecentPhotos(): Promise<RecentPhoto[]> {
  const assets = await new Query()
    .eq(AssetField.MEDIA_TYPE, MediaType.IMAGE)
    .orderBy({ key: AssetField.CREATION_TIME, ascending: false })
    .limit(recentPhotoCount)
    .exe();
  const infos = await Promise.all(assets.map((asset) => asset.getInfo()));
  return infos.map((info) => ({
    uri: info.uri,
    name: info.filename,
    type: photoTypes[info.filename.split('.').pop()?.toLowerCase() ?? ''] ?? 'image/jpeg',
  }));
}

// The top of the "+" sheet, like Discord's: camera, the system picker, then the newest photos for a one-tap pick.
export function RecentPhotos({
  selected,
  full,
  onToggle,
  onCamera,
  onGallery,
}: {
  // URIs already added to the message.
  selected: string[];
  // No more files fit in this message.
  full: boolean;
  onToggle: (photo: RecentPhoto) => void;
  onCamera: () => void;
  onGallery: () => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const [permission, requestPermission] = usePermissions({ granularPermissions: ['photo'] });
  const granted = !playBuild && !!permission?.granted;
  const photos = useQuery({ queryKey: ['recent-photos'], queryFn: loadRecentPhotos, enabled: granted, staleTime: 0, gcTime: 60_000 });
  const tile = (key: string, icon: 'camera' | 'image', label: string, onPress: () => void) => (
    <Pressable
      key={key}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [styles.photoTile, styles.photoAction, pressed && { backgroundColor: colors.hover }]}
    >
      <Icon name={icon} size={24} color={colors.text} />
      <Text numberOfLines={1} style={styles.photoActionText}>
        {label}
      </Text>
    </Pressable>
  );
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.photos}>
      {tile('camera', 'camera', t('chatExtras.attach.camera'), onCamera)}
      {tile('gallery', 'image', t('chatExtras.attach.gallery'), onGallery)}
      {!playBuild && permission && !granted && permission.canAskAgain && (
        <Pressable
          accessibilityRole="button"
          onPress={() => void requestPermission()}
          style={({ pressed }) => [styles.photoTile, styles.photoAllow, pressed && { backgroundColor: colors.hover }]}
        >
          <Text style={styles.photoAllowText}>{t('chatExtras.attach.allowPhotos')}</Text>
        </Pressable>
      )}
      {photos.isError && <ErrorText>{errorText(photos.error)}</ErrorText>}
      {photos.data?.map((photo) => {
        const at = selected.indexOf(photo.uri);
        const disabled = at === -1 && full;
        return (
          <Pressable
            key={photo.uri}
            accessibilityRole="button"
            accessibilityState={{ selected: at !== -1, disabled }}
            accessibilityLabel={photo.name}
            disabled={disabled}
            onPress={() => onToggle(photo)}
            style={[styles.photoTile, disabled && { opacity: 0.4 }]}
          >
            <ExpoImage source={{ uri: photo.uri }} contentFit="cover" recyclingKey={photo.uri} style={styles.photo} />
            <View style={[styles.photoCheck, at !== -1 && styles.photoCheckOn]}>
              {at !== -1 && <Text style={styles.photoCheckText}>{at + 1}</Text>}
            </View>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

// A moment typed as a day and a time, then a style; inserts <t:unix:style>, shown in each reader's own time zone.
export function TimestampSheet({ visible, onInsert, onClose }: { visible: boolean; onInsert: (markup: string) => void; onClose: () => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [day, setDay] = useState('');
  const [time, setTime] = useState('');
  useEffect(() => {
    if (!visible) return;
    const next = new Date();
    next.setMinutes(0, 0, 0);
    next.setHours(next.getHours() + 1);
    setDay(`${next.getFullYear()}-${pad(next.getMonth() + 1)}-${pad(next.getDate())}`);
    setTime(`${pad(next.getHours())}:${pad(next.getMinutes())}`);
  }, [visible]);
  const dayMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day.trim());
  const timeMatch = /^(\d{1,2})[:.](\d{2})$/.exec(time.trim());
  const date =
    dayMatch && timeMatch && Number(timeMatch[1]) < 24 && Number(timeMatch[2]) < 60
      ? new Date(Number(dayMatch[1]), Number(dayMatch[2]) - 1, Number(dayMatch[3]), Number(timeMatch[1]), Number(timeMatch[2]))
      : null;
  // Date rolls 2026-02-31 over to March; such a day is refused instead.
  const valid = date !== null && date.getMonth() === Number(dayMatch?.[2]) - 1;
  return (
    <Sheet visible={visible} onClose={onClose}>
      <SheetHeader title={t('chatExtras.timestamp.title')} subtitle={t('chatExtras.timestamp.hint')} />
      <View style={styles.timestampFields}>
        <View style={{ flex: 3 }}>
          <Field label={t('chatExtras.timestamp.day')} value={day} onChangeText={setDay} placeholder="2026-12-31" keyboardType="numbers-and-punctuation" maxLength={10} />
        </View>
        <View style={{ flex: 2 }}>
          <Field label={t('chatExtras.timestamp.time')} value={time} onChangeText={setTime} placeholder="20:30" keyboardType="numbers-and-punctuation" maxLength={5} />
        </View>
      </View>
      <SheetScroll>
        {valid ? (
          timestampStyles.map((style) => (
            <SheetItem
              key={style}
              icon="clock"
              label={formatTimestamp(date.getTime(), style)}
              hint={t(`chatExtras.timestamp.styles.${style}`)}
              onPress={() => onInsert(timestampMarkup(date, style))}
            />
          ))
        ) : (
          <View style={styles.timestampFields}>
            <ErrorText>{t('chatExtras.timestamp.invalid')}</ErrorText>
          </View>
        )}
      </SheetScroll>
    </Sheet>
  );
}

// Alt text of the user's own images: on an upload before sending, or on a sent message.
export function AltTextSheet({
  channelId,
  attachments,
  onSaved,
  onClose,
}: {
  channelId: string;
  attachments: Attachment[] | null;
  onSaved?: (attachment: Attachment) => void;
  onClose: () => void;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setValues(Object.fromEntries((attachments ?? []).map((a) => [a.id, a.description ?? ''])));
    setError(null);
  }, [attachments]);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      for (const attachment of attachments ?? []) {
        const description = values[attachment.id]?.trim() ?? '';
        if (description === (attachment.description ?? '')) continue;
        const saved = await api<AttachmentResponse>(`/api/channels/${channelId}/attachments/${attachment.id}`, {
          method: 'PATCH',
          body: { description: description || null },
        });
        onSaved?.(saved.attachment);
      }
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet visible={attachments !== null} onClose={onClose}>
      <SheetHeader title={t('chatExtras.alt.title')} subtitle={t('chatExtras.alt.hint')} />
      <SheetScroll>
        <View style={styles.altForm}>
          {(attachments ?? []).map((attachment) => (
            <View key={attachment.id} style={styles.altRow}>
              <Image source={{ uri: absoluteUrl(attachment.url) }} style={styles.altThumb} />
              <View style={{ flex: 1 }}>
                <Field
                  label={t('chatExtras.alt.label')}
                  value={values[attachment.id] ?? ''}
                  onChangeText={(text) => setValues((current) => ({ ...current, [attachment.id]: text }))}
                  multiline
                  maxLength={ATTACHMENT_DESCRIPTION_MAX}
                />
              </View>
            </View>
          ))}
          {error && <ErrorText>{error}</ErrorText>}
          <Button title={t('chatExtras.alt.save')} onPress={() => void save()} busy={busy} />
        </View>
      </SheetScroll>
    </Sheet>
  );
}
