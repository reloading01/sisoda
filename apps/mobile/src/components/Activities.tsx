import {
  CHESS_MINUTES,
  CONNECT_FOUR_COLUMNS,
  CONNECT_FOUR_ROWS,
  DRAW_CHOOSE_SECONDS,
  DRAW_GUESS_MAX_LENGTH,
  DRAW_REVEAL_SECONDS,
  DRAW_TURN_SECONDS,
  playableEmbedOf,
  type ActivityAction,
  type ActivityResponse,
  type ClientToServerEvents,
  type ConnectFourActivity,
  type DrawActivity,
  type DrawStroke,
  type GamePrivate,
  type VoiceActivity,
  type WatchActivity,
} from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import * as Clipboard from 'expo-clipboard';
import { Image } from 'expo-image';
import { useEffect, useRef, useState, useSyncExternalStore, type ComponentType, type Ref } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type LayoutChangeEvent, type ScrollViewInstance } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import Animated, { Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withSequence, withTiming } from 'react-native-reanimated';
import Svg, { Circle, Path, Rect } from 'react-native-svg';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import type { AndroidWebViewProps } from 'react-native-webview/lib/WebViewTypes';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api, meKey, queryClient, useCurrentUser } from '../api';
import { useServer } from '../servers';
import { useVoice } from '../voice/connection';
import { getPrefs, setPrefs, useVoicePrefs } from '../voice/prefs';
import { currentLanguage } from '../i18n';
import { socket } from '../socket';
import { font, fonts, makeStyles, radius, space, useColors, type Palette } from '../theme';
import { Option } from './SettingsList';
import { cardBack, cardFace, redSuit } from './games/Cards';
import { canvasHeight, DrawToolbar, Paper, useDrawing } from './games/canvas';
import { TelephoneStage } from './games/Telephone';
import { WhiteboardStage } from './games/Whiteboard';
import { pieceColors, SeatCards, serverNow, setClockOffset, useAct, useTicker, type PersonOf } from './games/common';
import { ChessStage } from './games/Chess';
import { DamaStage } from './games/Dama';
import { OkeyStage } from './games/Okey';
import { Okey101Setup, Okey101Stage } from './games/Okey101';
import { WordsStage } from './games/Words';
import { PistiStage } from './games/Pisti';
import { TavlaStage } from './games/Tavla';
import { Avatar, Button, ErrorText, Field, Icon, IconButton, Sheet, SheetHeader, Slider, type IconName } from './ui';

export type { PersonOf } from './games/common';

// `at`: this phone's clock time of a watch activity's updatedAt, so playback never depends on clock skew.
// private: this phone's own cards in a card game its user sits in.
interface ActivityData {
  activity: VoiceActivity | null;
  at: number;
  private: GamePrivate | null;
}

const activityKey = (channelId: string) => ['activity', channelId];


interface ChatLine {
  key: number;
  userId: string;
  // null: the person guessed the word.
  text: string | null;
}
interface DrawLocal {
  strokes: DrawStroke[];
  secret: { choices: string[] | null; word: string | null } | null;
  chat: ChatLine[];
}
const emptyDraw: DrawLocal = { strokes: [], secret: null, chat: [] };
const drawStore = new Map<string, DrawLocal>();
const drawListeners = new Set<() => void>();
let chatKey = 0;

export function patchDraw(channelId: string, patch: (current: DrawLocal) => Partial<DrawLocal>) {
  const current = drawStore.get(channelId) ?? emptyDraw;
  drawStore.set(channelId, { ...current, ...patch(current) });
  for (const listener of drawListeners) listener();
}

export function useDrawLocal(channelId: string) {
  return useSyncExternalStore(
    (listener) => {
      drawListeners.add(listener);
      return () => {
        drawListeners.delete(listener);
      };
    },
    () => drawStore.get(channelId) ?? emptyDraw,
  );
}

// An undo naming who drew takes back that person's last stroke (the whiteboard); otherwise the last one.
export function withoutLast(strokes: DrawStroke[], by?: string) {
  const at = by === undefined ? strokes.length - 1 : strokes.findLastIndex((s) => s.by === by);
  return at === -1 ? strokes : strokes.filter((_, i) => i !== at);
}

const currentActivity = (channelId: string) => queryClient.getQueryData<ActivityData>(activityKey(channelId))?.activity ?? null;

socket.on('activity:state', ({ channelId, activity }) => {
  const currentActivityBefore = currentActivity(channelId);
  queryClient.setQueryData<ActivityData>(activityKey(channelId), (old) => ({
    activity,
    at: Date.now(),
    private: old?.activity?.kind === activity?.kind ? (old?.private ?? null) : null,
  }));
  const before = currentActivityBefore;
  if (activity?.kind === 'whiteboard') {
    if (before?.kind !== 'whiteboard' || before.startedBy !== activity.startedBy) patchDraw(channelId, () => ({ strokes: [] }));
  } else if (activity?.kind !== 'draw') {
    if (drawStore.delete(channelId)) for (const listener of drawListeners) listener();
  } else if ((activity.phase === 'lobby' || activity.phase === 'choosing') && (drawStore.get(channelId)?.strokes.length ?? 0) > 0) {
    patchDraw(channelId, () => ({ strokes: [] }));
  }
});

socket.on('activity:private', ({ channelId, private: own }) =>
  queryClient.setQueryData<ActivityData>(activityKey(channelId), (old) => old && { ...old, private: own }),
);

socket.on('activity:draw', (payload) => {
  const activity = currentActivity(payload.channelId);
  // The drawer already applied its own ops.
  if (activity?.kind === 'draw' && activity.drawer === queryClient.getQueryData<{ id: string }>(meKey)?.id) return;
  patchDraw(payload.channelId, ({ strokes }) => ({
    strokes: payload.op === 'stroke' ? [...strokes, payload.stroke] : payload.op === 'undo' ? withoutLast(strokes, payload.by) : [],
  }));
});

socket.on('activity:chat', (payload) => {
  const line: ChatLine = { key: chatKey++, userId: payload.userId, text: 'text' in payload ? payload.text : null };
  patchDraw(payload.channelId, ({ chat }) => ({ chat: [...chat.slice(-59), line] }));
});

socket.on('activity:secret', ({ channelId, choices, word }) => patchDraw(channelId, () => ({ secret: { choices, word } })));

export function useActivity(channelId: string | null) {
  return useQuery({
    queryKey: activityKey(channelId ?? ''),
    queryFn: async (): Promise<ActivityData> => {
      const res = await api<ActivityResponse>(`/api/voice/${channelId}/activity`);
      setClockOffset(Date.parse(res.now) - Date.now());
      if (res.activity?.kind === 'draw' || res.activity?.kind === 'whiteboard') patchDraw(res.activity.channelId, () => ({ strokes: res.strokes ?? [], secret: res.secret ?? null }));
      const age = res.activity?.kind === 'watch' ? Date.parse(res.now) - Date.parse(res.activity.updatedAt) : 0;
      return { activity: res.activity, at: Date.now() - age, private: res.private ?? null };
    },
    enabled: channelId !== null,
  });
}

const clock = (seconds: number) => {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const two = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
};

const youtubeIdOf = (url: string) => {
  // The parent host only matters for Twitch embeds.
  const embed = playableEmbedOf(url.trim(), '');
  return embed?.provider === 'youtube' ? (/\/embed\/([\w-]{11})/.exec(embed.src)?.[1] ?? null) : null;
};

export function activityTitle(t: TFunction, activity: VoiceActivity, personOf: PersonOf) {
  if (activity.kind === 'watch') return t('voiceExtras.activity.watchLabel', { name: personOf(activity.startedBy)?.name ?? t('voiceExtras.activity.someone') });
  return t(`voiceExtras.activity.${activity.kind}`);
}

// Small marks of the three activities, built from the app's own colors.
function ActivityMark({ kind }: { kind: VoiceActivity['kind'] }) {
  const colors = useColors();
  return (
    <Svg width={44} height={44} viewBox="0 0 44 44">
      <Rect width={44} height={44} rx={12} fill={colors.raised} />
      {kind === 'watch' ? (
        <>
          <Rect x={8} y={12} width={28} height={19} rx={4} fill="none" stroke={colors.text} strokeWidth={2} />
          <Path d="M19 17.5v8l7-4z" fill={colors.accent} />
          <Path d="M16 35h12" stroke={colors.muted} strokeWidth={2} strokeLinecap="round" />
        </>
      ) : kind === 'connect4' ? (
        <>
          <Rect x={7} y={10} width={30} height={25} rx={4} fill={colors.sunken} />
          {[0, 1, 2].map((col) =>
            [0, 1].map((row) => (
              <Circle
                key={`${col}-${row}`}
                cx={14 + col * 8}
                cy={18 + row * 9}
                r={3.2}
                fill={row === 0 ? (col === 1 ? colors.danger : colors.raised) : col === 2 ? colors.danger : colors.accent}
              />
            )),
          )}
        </>
      ) : kind === 'whiteboard' ? (
        <>
          <Rect x={7} y={9} width={30} height={22} rx={3} fill={colors.white} />
          <Path d="M11 25c3-7 5-8 8-3" fill="none" stroke="#0090ff" strokeWidth={2.2} strokeLinecap="round" />
          <Path d="M20 17c2 4 6 5 10 1" fill="none" stroke="#46a758" strokeWidth={2.2} strokeLinecap="round" />
          <Path d="M15 36l2-5M29 36l-2-5" stroke={colors.muted} strokeWidth={2} strokeLinecap="round" />
        </>
      ) : kind === 'telephone' ? (
        <>
          <Rect x={6} y={9} width={15} height={11} rx={2} fill={colors.sunken} />
          <Path d="M9 13h9M9 16.5h6" stroke={colors.text} strokeWidth={1.4} strokeLinecap="round" />
          <Rect x={23} y={23} width={15} height={11} rx={2} fill={colors.white} />
          <Path d="M25.5 31c2.5-4 4-4 5-1.5s2.5 1.2 4-2.5" fill="none" stroke={colors.danger} strokeWidth={1.6} strokeLinecap="round" />
          <Path d="M13 22v3.5a3 3 0 0 0 3 3h4m-2.5-2.5 2.5 2.5-2.5 2.5" fill="none" stroke={colors.accent} strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
        </>
      ) : kind === 'words' ? (
        <>
          <Rect x={7} y={7} width={30} height={30} rx={3} fill={colors.sunken} />
          <Rect x={9} y={9} width={7} height={7} fill="#87506a" />
          <Rect x={28} y={28} width={7} height={7} fill="#4f6b8a" />
          {[0, 1, 2].map((i) => (
            <Rect key={i} x={10 + i * 8.5} y={18.5} width={7.5} height={7.5} rx={1.2} fill={cardFace} stroke={pieceColors.lightEdge} strokeWidth={0.6} />
          ))}
        </>
      ) : kind === 'okey' || kind === 'okey101' ? (
        <>
          <Rect x={6} y={25} width={32} height={9} rx={2} fill="#94643a" opacity={0.7} />
          {['#ab4137', '#94640f', '#2f5f8f'].map((ink, i) => (
            <Rect key={ink} x={9 + i * 9} y={12} width={8} height={13} rx={1.6} fill={cardFace} stroke={pieceColors.lightEdge} strokeWidth={0.6} />
          ))}
          {['#ab4137', '#94640f', '#2f5f8f'].map((ink, i) => (
            <Circle key={ink} cx={13 + i * 9} cy={18.5} r={1.8} fill={ink} />
          ))}
        </>
      ) : kind === 'dama' ? (
        <>
          <Rect x={8} y={8} width={28} height={28} rx={3} fill="#97a5b3" />
          <Circle cx={18} cy={18} r={3.4} fill={pieceColors.dark} />
          <Circle cx={26} cy={18} r={3.4} fill={pieceColors.dark} />
          <Circle cx={18} cy={26} r={3.4} fill={pieceColors.light} stroke={pieceColors.lightEdge} strokeWidth={0.8} />
          <Circle cx={26} cy={26} r={3.4} fill={pieceColors.light} stroke={pieceColors.lightEdge} strokeWidth={0.8} />
          <Circle cx={26} cy={26} r={1.5} fill="none" stroke={colors.accent} strokeWidth={1} />
        </>
      ) : kind === 'chess' ? (
        <>
          <Rect x={8} y={8} width={28} height={28} rx={3} fill="#a5afbb" />
          {[0, 1, 2, 3].map((r) =>
            [0, 1, 2, 3].map((c) => ((r + c) % 2 === 1 ? <Rect key={`${r}${c}`} x={8 + c * 7} y={8 + r * 7} width={7} height={7} fill="#4f6b8a" /> : null)),
          )}
          <Path d="M17 32h10l-1.2-3.5h-7.6zm1.8-5h6.4l-1.2-7h-4zm1.2-8.5h4l1.2-3.5-1.8-1.8h-2.8l-1.8 1.8z" fill={pieceColors.light} stroke={pieceColors.dark} strokeWidth={1} />
        </>
      ) : kind === 'pisti' ? (
        <>
          <Rect x={9} y={11} width={15} height={21} rx={2.5} fill={cardBack} transform="rotate(-12 16 21)" />
          <Rect x={20} y={10} width={15} height={21} rx={2.5} fill={cardFace} stroke={pieceColors.lightEdge} strokeWidth={0.8} transform="rotate(10 27 20)" />
          <Path d="M27 17l2.4 3-2.4 3-2.4-3z" fill={redSuit} transform="rotate(10 27 20)" />
        </>
      ) : kind === 'tavla' ? (
        <>
          <Rect x={7} y={10} width={30} height={24} rx={3} fill={colors.sunken} />
          {[0, 1, 2, 3].map((i) => (
            <Path key={i} d={`M${9 + i * 3.6} 11h3.2l-1.6 9z`} fill={i % 2 ? '#4f6b8a' : '#94643a'} />
          ))}
          <Circle cx={13} cy={29} r={3} fill={pieceColors.light} />
          <Circle cx={19} cy={29} r={3} fill={pieceColors.dark} stroke={pieceColors.darkEdge} strokeWidth={0.8} />
          <Rect x={25} y={14} width={8} height={8} rx={1.6} fill={pieceColors.light} />
          <Circle cx={29} cy={18} r={1.1} fill={pieceColors.dark} />
        </>
      ) : (
        <>
          <Rect x={8} y={10} width={28} height={22} rx={3} fill={colors.white} />
          <Path d="M12 26c3-7 6-9 8-5s5 3 7-3 4-4 5 0" fill="none" stroke={colors.danger} strokeWidth={2.2} strokeLinecap="round" />
          <Path d="M27 36l9-9" stroke={colors.accent} strokeWidth={3} strokeLinecap="round" />
        </>
      )}
    </Svg>
  );
}

// Starting replaces whatever runs in the channel.
export function ActivityPicker({ channelId, running, visible, onClose }: { channelId: string; running: boolean; visible: boolean; onClose: () => void }) {
  const styles = useStyles();
  const colors = useColors();
  const { t } = useTranslation();
  const { error, run } = useAct();
  const [page, setPage] = useState<'menu' | 'watch' | 'draw' | 'chess' | 'okey101'>('menu');
  const [minutes, setMinutes] = useState<(typeof CHESS_MINUTES)[number]>(10);
  const [url, setUrl] = useState('');
  const [invalid, setInvalid] = useState(false);
  const [language, setLanguage] = useState<'tr' | 'en'>(currentLanguage());
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (!visible) return;
    setPage('menu');
    setUrl('');
    setInvalid(false);
    setLanguage(currentLanguage());
  }, [visible]);

  async function start(payload: Parameters<ClientToServerEvents['activity:start']>[0]) {
    setPending(true);
    const code = await run((ack) => socket.timeout(5000).emit('activity:start', payload, ack));
    setPending(false);
    if (!code) onClose();
  }
  const watch = (link: string) => {
    const videoId = youtubeIdOf(link);
    setInvalid(!videoId);
    if (videoId) void start({ channelId, kind: 'watch', videoId });
    return !!videoId;
  };

  const options: { kind: VoiceActivity['kind']; onPress: () => void }[] = [
    { kind: 'watch', onPress: () => setPage('watch') },
    { kind: 'connect4', onPress: () => void start({ channelId, kind: 'connect4' }) },
    { kind: 'draw', onPress: () => setPage('draw') },
    { kind: 'telephone', onPress: () => void start({ channelId, kind: 'telephone' }) },
    { kind: 'whiteboard', onPress: () => void start({ channelId, kind: 'whiteboard' }) },
    { kind: 'tavla', onPress: () => void start({ channelId, kind: 'tavla' }) },
    { kind: 'pisti', onPress: () => void start({ channelId, kind: 'pisti' }) },
    { kind: 'okey', onPress: () => void start({ channelId, kind: 'okey' }) },
    { kind: 'okey101', onPress: () => setPage('okey101') },
    { kind: 'words', onPress: () => void start({ channelId, kind: 'words' }) },
    { kind: 'chess', onPress: () => setPage('chess') },
    { kind: 'dama', onPress: () => void start({ channelId, kind: 'dama' }) },
  ];

  return (
    <Sheet visible={visible} onClose={onClose}>
      {page === 'menu' ? (
        <>
          <SheetHeader title={t('voiceExtras.activity.title')} subtitle={running ? t('voiceExtras.activity.replaces') : null} />
          <View style={styles.pickList}>
            {options.map(({ kind, onPress }) => (
              <View key={kind} style={styles.pickCell}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityHint={t(`voiceExtras.activity.${kind}About`)}
                  disabled={pending}
                  onPress={onPress}
                  style={({ pressed }) => [styles.pick, pressed && { backgroundColor: colors.hover }]}
                >
                  <ActivityMark kind={kind} />
                  <Text numberOfLines={2} style={styles.pickTitle}>
                    {t(`voiceExtras.activity.${kind}`)}
                  </Text>
                </Pressable>
              </View>
            ))}
          </View>
        </>
      ) : page === 'watch' ? (
        <>
          <SheetHeader title={t('voiceExtras.activity.watch')} onBack={() => setPage('menu')} />
          <View style={styles.form}>
            <Field
              label={t('voiceExtras.activity.url')}
              value={url}
              onChangeText={(text) => {
                setUrl(text);
                setInvalid(false);
              }}
              placeholder="https://youtu.be/…"
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              autoFocus
              error={invalid ? t('voiceExtras.activity.badUrl') : undefined}
            />
            <Button title={t('voiceExtras.activity.start')} busy={pending} disabled={!url.trim()} onPress={() => watch(url)} />
            <Button
              title={t('voiceExtras.activity.paste')}
              variant="secondary"
              disabled={pending}
              onPress={() =>
                void Clipboard.getStringAsync().then(watch, (err: unknown) => console.error('Reading the clipboard failed', err))
              }
            />
          </View>
        </>
      ) : page === 'chess' ? (
        <>
          <SheetHeader title={t('voiceExtras.activity.chess')} subtitle={t('voiceExtras.activity.chessAbout')} onBack={() => setPage('menu')} />
          <View style={styles.form}>
            <Text style={styles.label}>{t('voiceExtras.chess.clock')}</Text>
            <View accessibilityRole="radiogroup" style={styles.optionGroup}>
              {CHESS_MINUTES.map((m) => (
                <Option
                  key={m}
                  label={m === 0 ? t('voiceExtras.chess.noClock') : t('voiceExtras.chess.minutes', { count: m })}
                  selected={minutes === m}
                  onPress={() => setMinutes(m)}
                />
              ))}
            </View>
            <Button title={t('voiceExtras.activity.start')} busy={pending} onPress={() => void start({ channelId, kind: 'chess', minutes })} />
          </View>
        </>
      ) : page === 'okey101' ? (
        <>
          <SheetHeader title={t('voiceExtras.activity.okey101')} subtitle={t('voiceExtras.activity.okey101About')} onBack={() => setPage('menu')} />
          <Okey101Setup busy={pending} onStart={(rounds) => void start({ channelId, kind: 'okey101', rounds })} />
        </>
      ) : (
        <>
          <SheetHeader title={t('voiceExtras.activity.draw')} subtitle={t('voiceExtras.activity.drawAbout')} onBack={() => setPage('menu')} />
          <View style={styles.form}>
            <Text style={styles.label}>{t('voiceExtras.activity.language')}</Text>
            <View accessibilityRole="radiogroup" style={styles.optionGroup}>
              <Option label="Türkçe" selected={language === 'tr'} onPress={() => setLanguage('tr')} />
              <Option label="English" selected={language === 'en'} onPress={() => setLanguage('en')} />
            </View>
            <Button title={t('voiceExtras.activity.start')} busy={pending} onPress={() => void start({ channelId, kind: 'draw', language })} />
          </View>
        </>
      )}
      {error && (
        <View style={styles.form}>
          <ErrorText>{error}</ErrorText>
        </View>
      )}
    </Sheet>
  );
}

// The running activity as a stage tile; `focused` makes it playable, the grid shows a preview.
export function ActivityStage({
  data,
  focused,
  canControl,
  personOf,
  onUnfocus,
}: {
  data: ActivityData & { activity: VoiceActivity };
  focused: boolean;
  canControl: boolean;
  personOf: PersonOf;
  onUnfocus: () => void;
}) {
  const { activity } = data;
  if (activity.kind === 'watch') return <WatchStage activity={activity} at={data.at} focused={focused} canControl={canControl} personOf={personOf} onUnfocus={onUnfocus} />;
  if (activity.kind === 'connect4') return <ConnectFourStage activity={activity} focused={focused} canControl={canControl} personOf={personOf} onUnfocus={onUnfocus} />;
  if (activity.kind === 'whiteboard') return <WhiteboardStage activity={activity} focused={focused} canControl={canControl} onUnfocus={onUnfocus} />;
  if (activity.kind === 'telephone')
    return (
      <TelephoneStage
        activity={activity}
        prompt={data.private?.kind === 'telephone' ? data.private.prompt : null}
        focused={focused}
        canControl={canControl}
        personOf={personOf}
        onUnfocus={onUnfocus}
      />
    );
  if (activity.kind === 'words')
    return (
      <WordsStage
        activity={activity}
        rack={data.private?.kind === 'words' ? data.private.hand : null}
        focused={focused}
        canControl={canControl}
        personOf={personOf}
        onUnfocus={onUnfocus}
      />
    );
  if (activity.kind === 'okey')
    return (
      <OkeyStage
        activity={activity}
        hand={data.private?.kind === 'okey' ? data.private.hand : null}
        focused={focused}
        canControl={canControl}
        personOf={personOf}
        onUnfocus={onUnfocus}
      />
    );
  if (activity.kind === 'okey101')
    return (
      <Okey101Stage
        activity={activity}
        hand={data.private?.kind === 'okey101' ? data.private.hand : null}
        focused={focused}
        canControl={canControl}
        personOf={personOf}
        onUnfocus={onUnfocus}
      />
    );
  if (activity.kind === 'dama') return <DamaStage activity={activity} focused={focused} canControl={canControl} personOf={personOf} onUnfocus={onUnfocus} />;
  if (activity.kind === 'chess') return <ChessStage activity={activity} focused={focused} canControl={canControl} personOf={personOf} onUnfocus={onUnfocus} />;
  if (activity.kind === 'pisti')
    return (
      <PistiStage
        activity={activity}
        hand={data.private?.kind === 'pisti' ? data.private.hand : null}
        focused={focused}
        canControl={canControl}
        personOf={personOf}
        onUnfocus={onUnfocus}
      />
    );
  if (activity.kind === 'tavla') return <TavlaStage activity={activity} focused={focused} canControl={canControl} personOf={personOf} onUnfocus={onUnfocus} />;
  return <DrawStage activity={activity} focused={focused} canControl={canControl} personOf={personOf} onUnfocus={onUnfocus} />;
}

function RoundButton({ icon, label, onPress, size = 40, disabled }: { icon: IconName; label: string; onPress: () => void; size?: number; disabled?: boolean }) {
  const styles = useStyles();
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      hitSlop={6}
      style={({ pressed }) => [styles.round, { width: size, height: size, borderRadius: size / 2 }, pressed && { opacity: 0.7 }, disabled && { opacity: 0.4 }]}
    >
      <Icon name={icon} size={Math.round(size * 0.5)} color={colors.white} />
    </Pressable>
  );
}

type PlayerMessage = { type: 'ready' } | { type: 'error'; code: number } | { type: 'time'; current: number; duration: number };

// The package's merged iOS/Android/Windows prop type collapses to never with these React types; Android is the target.
const AndroidWebView = WebView as unknown as ComponentType<AndroidWebViewProps & { ref?: Ref<WebView> }>;

// YouTube's iframe player inside a WebView; the room's state is pushed in with sync() and this phone's
// own volume with volume(), and the player reports its time back so the controls can show progress.
const playerHtml = (videoId: string) => `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
<style>html,body,#p{margin:0;width:100%;height:100%;background:#000;overflow:hidden}</style></head><body><div id="p"></div>
<script>
var player, ready = false, want = null, sound = null;
function post(m){ window.ReactNativeWebView.postMessage(JSON.stringify(m)); }
function apply(){
  if (!ready || !want) return;
  if (player.getVideoData().video_id !== want.videoId) { player.loadVideoById(want.videoId, want.position); }
  else if (Math.abs(player.getCurrentTime() - want.position) > 2) player.seekTo(want.position, true);
  if (want.playing) player.playVideo(); else player.pauseVideo();
}
function applySound(){
  if (!ready || !sound) return;
  if (sound.muted) player.mute(); else { player.unMute(); player.setVolume(sound.volume); }
}
window.sync = function(videoId, playing, position){ want = { videoId: videoId, playing: playing, position: position }; apply(); };
window.volume = function(volume, muted){ sound = { volume: volume, muted: muted }; applySound(); };
function onYouTubeIframeAPIReady(){
  player = new YT.Player('p', { host: 'https://www.youtube-nocookie.com', videoId: ${JSON.stringify(videoId)}, playerVars: { controls: 0, playsinline: 1, rel: 0, disablekb: 1, fs: 0 },
    events: { onReady: function(){ ready = true; apply(); applySound(); post({ type: 'ready' }); }, onError: function(e){ post({ type: 'error', code: e.data }); } } });
  setInterval(function(){ if (ready) post({ type: 'time', current: player.getCurrentTime(), duration: player.getDuration() }); }, 1000);
}
</script><script src="https://www.youtube.com/iframe_api"></script></body></html>`;

// The room's player, following the shared state, at this phone's own volume.
function useWatchPlayer(activity: WatchActivity, at: number) {
  const styles = useStyles();
  const prefs = useVoicePrefs();
  const player = useRef<WebView>(null);
  const [ready, setReady] = useState(false);
  const [duration, setDuration] = useState(0);
  const [failed, setFailed] = useState(false);
  const [initialVideo] = useState(activity.videoId);

  useEffect(() => {
    if (!ready) return;
    const target = activity.position + (activity.playing ? Math.max(0, Date.now() - at) / 1000 : 0);
    player.current?.injectJavaScript(`window.sync(${JSON.stringify(activity.videoId)}, ${activity.playing}, ${target.toFixed(2)}); true;`);
  }, [ready, activity.videoId, activity.playing, activity.position, activity.updatedAt, at]);

  useEffect(() => {
    if (ready) player.current?.injectJavaScript(`window.volume(${Math.round(prefs.watchVolume * 100)}, ${prefs.watchMuted}); true;`);
  }, [ready, prefs.watchVolume, prefs.watchMuted]);

  const onMessage = (event: WebViewMessageEvent) => {
    // Only the player page's own script posts here.
    const message = JSON.parse(event.nativeEvent.data) as PlayerMessage;
    if (message.type === 'ready') setReady(true);
    else if (message.type === 'error') setFailed(true);
    else if (message.duration > 0) setDuration(message.duration);
  };

  const view = (
    <>
      <Image source={{ uri: `https://i.ytimg.com/vi/${activity.videoId}/hqdefault.jpg` }} contentFit="cover" style={StyleSheet.absoluteFill} />
      {!failed && (
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, !ready && { opacity: 0 }]}>
          <AndroidWebView
            ref={player}
            // Never Sisoda's origin: the WebView shares the app's cookies, and YouTube's scripts run in this page.
            source={{ html: playerHtml(initialVideo), baseUrl: 'https://www.youtube-nocookie.com/' }}
            onShouldStartLoadWithRequest={(request) => /^https:\/\/(www\.)?youtube(-nocookie)?\.com\//.test(request.url) || request.url === 'about:blank'}
            onMessage={onMessage}
            mediaPlaybackRequiresUserAction={false}
            setSupportMultipleWindows={false}
            style={styles.player}
          />
        </View>
      )}
    </>
  );
  return { view, duration, failed };
}

// While the voice screen shows the room's video, the mini player stays away so only one plays.
let stagePlayers = 0;
const stagePlayerListeners = new Set<() => void>();
function countStagePlayer(delta: number) {
  stagePlayers += delta;
  for (const listener of stagePlayerListeners) listener();
}
const useStagePlayers = () =>
  useSyncExternalStore(
    (listener) => {
      stagePlayerListeners.add(listener);
      return () => stagePlayerListeners.delete(listener);
    },
    () => stagePlayers,
  );

const toggleWatchSound = () => {
  const { watchMuted, watchVolume } = getPrefs();
  setPrefs(watchMuted || watchVolume === 0 ? { watchMuted: false, watchVolume: watchVolume || 1 } : { watchMuted: true });
};

// Mounted once in the signed-in layout: the room's video keeps playing in a corner after leaving the voice screen.
export function RoomWatchPlayer() {
  const voice = useVoice();
  const channel = useServer(voice.serverId).data?.channels.find((c) => c.id === voice.channelId);
  const data = useActivity(channel?.type === 'VOICE' ? channel.id : null).data;
  const onStage = useStagePlayers() > 0;
  const [closed, setClosed] = useState<string | null>(null);
  const activity = data?.activity?.kind === 'watch' ? data.activity : null;
  const key = activity && `${activity.channelId}:${activity.videoId}`;
  if (!data || !activity || onStage || closed === key) return null;
  return <MiniWatch key={key} activity={activity} at={data.at} onClose={() => setClosed(key)} />;
}

function MiniWatch({ activity, at, onClose }: { activity: WatchActivity; at: number; onClose: () => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const prefs = useVoicePrefs();
  const { view } = useWatchPlayer(activity, at);
  const silent = prefs.watchMuted || prefs.watchVolume === 0;
  return (
    <View style={[styles.mini, { top: insets.top + 60 }]}>
      {view}
      <Pressable accessibilityRole="button" accessibilityLabel={t('voiceExtras.activity.backToRoom')} onPress={() => router.push('/voice')} style={StyleSheet.absoluteFill} />
      <View style={styles.miniButtons}>
        <RoundButton icon={silent ? 'speakerOff' : 'speaker'} label={t(silent ? 'voiceExtras.activity.watchUnmute' : 'voiceExtras.activity.watchMute')} size={28} onPress={toggleWatchSound} />
        <RoundButton icon="close" label={t('voiceExtras.activity.closeMini')} size={28} onPress={onClose} />
      </View>
    </View>
  );
}

function WatchStage({
  activity,
  at,
  focused,
  canControl,
  personOf,
  onUnfocus,
}: {
  activity: WatchActivity;
  at: number;
  focused: boolean;
  canControl: boolean;
  personOf: PersonOf;
  onUnfocus: () => void;
}) {
  const styles = useStyles();
  const colors = useColors();
  const { t } = useTranslation();
  const { error, act } = useAct();
  const prefs = useVoicePrefs();
  const [controls, setControls] = useState(false);
  const [changing, setChanging] = useState(false);
  const [seekWidth, setSeekWidth] = useState(1);
  const { view, duration, failed } = useWatchPlayer(activity, at);
  const now = useTicker(activity.playing && (focused || controls));
  const position = activity.position + (activity.playing ? Math.max(0, now - at) / 1000 : 0);
  const send = (playing: boolean, seconds: number, videoId?: string) =>
    act({ channelId: activity.channelId, type: 'watch', playing, position: Math.min(24 * 3600, Math.max(0, seconds)), ...(videoId && { videoId }) });
  const silent = prefs.watchMuted || prefs.watchVolume === 0;

  useEffect(() => {
    countStagePlayer(1);
    return () => countStagePlayer(-1);
  }, []);

  useEffect(() => {
    if (!controls) return;
    const timer = setTimeout(() => setControls(false), 4000);
    return () => clearTimeout(timer);
  }, [controls, activity.updatedAt, prefs.watchVolume]);

  // The first tap brings up the controls; with them up, a tap on the picture plays or pauses for the room.
  function onPicture() {
    if (!controls) setControls(true);
    else if (canControl) void send(!activity.playing, position);
    else setControls(false);
  }

  const updatedBy = personOf(activity.updatedBy)?.name;
  return (
    <Pressable
      accessibilityRole={focused ? 'button' : undefined}
      accessibilityLabel={t('voiceExtras.activity.watchControls')}
      disabled={!focused}
      onPress={onPicture}
      style={styles.watch}
    >
      {view}
      {!activity.playing && !controls && (
        <View style={styles.watchBadge}>
          <Icon name="pause" size={14} color={colors.white} />
          <Text style={styles.scrimText}>{t('voiceExtras.activity.paused')}</Text>
        </View>
      )}
      {focused && controls && (
        <View style={styles.scrim}>
          <View style={styles.watchTop}>
            {canControl && <RoundButton icon="link" label={t('voiceExtras.activity.changeVideo')} size={36} onPress={() => setChanging(true)} />}
            <RoundButton
              icon="external"
              label={t('voiceExtras.activity.openYoutube')}
              size={36}
              onPress={() => void Linking.openURL(`https://www.youtube.com/watch?v=${activity.videoId}&t=${Math.floor(position)}s`)}
            />
            {canControl && <RoundButton icon="stop" label={t('voiceExtras.activity.stop')} size={36} onPress={() => void act({ channelId: activity.channelId, type: 'stop' })} />}
            <RoundButton icon="close" label={t('voice.unfocus')} size={36} onPress={onUnfocus} />
          </View>
          <View style={styles.watchMiddle}>
            <Pressable accessibilityRole="button" accessibilityLabel={t('voiceExtras.activity.back10')} disabled={!canControl} onPress={() => void send(activity.playing, position - 10)} style={styles.skip}>
              <Text style={styles.skipText}>-10</Text>
            </Pressable>
            <RoundButton
              icon={activity.playing ? 'pause' : 'play'}
              label={t(activity.playing ? 'voiceExtras.activity.pause' : 'voiceExtras.activity.play')}
              size={56}
              disabled={!canControl}
              onPress={() => void send(!activity.playing, position)}
            />
            <Pressable accessibilityRole="button" accessibilityLabel={t('voiceExtras.activity.forward10')} disabled={!canControl} onPress={() => void send(activity.playing, position + 10)} style={styles.skip}>
              <Text style={styles.skipText}>+10</Text>
            </Pressable>
          </View>
          <View style={styles.watchBottom}>
            <Text style={styles.watchTime}>{duration > 0 ? `${clock(Math.min(position, duration))} / ${clock(duration)}` : clock(position)}</Text>
            {duration > 0 && (
              <Pressable
                accessibilityRole="adjustable"
                accessibilityLabel={t('voiceExtras.activity.seek')}
                accessibilityValue={{ min: 0, max: Math.round(duration), now: Math.round(Math.min(position, duration)) }}
                disabled={!canControl}
                onPress={(e) => void send(activity.playing, (e.nativeEvent.locationX / seekWidth) * duration)}
                onLayout={(e) => setSeekWidth(e.nativeEvent.layout.width || 1)}
                style={styles.seek}
              >
                <View style={[styles.seekFill, { width: `${Math.min(100, (position / duration) * 100)}%` }]} />
              </Pressable>
            )}
            <View style={styles.watchSound}>
              <RoundButton
                icon={silent ? 'speakerOff' : 'speaker'}
                label={t(silent ? 'voiceExtras.activity.watchUnmute' : 'voiceExtras.activity.watchMute')}
                size={32}
                onPress={toggleWatchSound}
              />
              <View style={{ flex: 1 }}>
                <Slider
                  value={silent ? 0 : prefs.watchVolume}
                  min={0}
                  max={1}
                  step={0.05}
                  label={t('voiceExtras.activity.watchVolume')}
                  onChange={(value) => setPrefs({ watchVolume: value, watchMuted: false })}
                />
              </View>
            </View>
            {(updatedBy || failed) && (
              <Text numberOfLines={2} style={styles.watchNote}>
                {failed ? t('voiceExtras.activity.playerFailed') : t('voiceExtras.activity.lastBy', { name: updatedBy })}
              </Text>
            )}
            {error && <Text style={styles.watchError}>{error}</Text>}
          </View>
        </View>
      )}
      <VideoSheet visible={changing} onClose={() => setChanging(false)} onPick={(videoId) => send(true, 0, videoId)} />
    </Pressable>
  );
}

function VideoSheet({ visible, onClose, onPick }: { visible: boolean; onClose: () => void; onPick: (videoId: string) => Promise<string | null> }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [url, setUrl] = useState('');
  const [invalid, setInvalid] = useState(false);
  useEffect(() => {
    if (visible) setUrl('');
  }, [visible]);
  return (
    <Sheet visible={visible} onClose={onClose}>
      <SheetHeader title={t('voiceExtras.activity.changeVideo')} />
      <View style={styles.form}>
        <Field
          label={t('voiceExtras.activity.url')}
          value={url}
          onChangeText={(text) => {
            setUrl(text);
            setInvalid(false);
          }}
          placeholder="https://youtu.be/…"
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          autoFocus
          error={invalid ? t('voiceExtras.activity.badUrl') : undefined}
        />
        <Button
          title={t('voiceExtras.activity.play')}
          disabled={!url.trim()}
          onPress={() => {
            const videoId = youtubeIdOf(url);
            if (!videoId) return setInvalid(true);
            void onPick(videoId).then((code) => {
              if (!code) onClose();
            });
          }}
        />
      </View>
    </Sheet>
  );
}

const discColor = (colors: Palette, seat: 0 | 1) => (seat === 0 ? colors.danger : colors.accent);

function Disc({ seat, size, fall, faded }: { seat: 0 | 1; size: number; fall: number; faded: boolean }) {
  const styles = useStyles();
  const colors = useColors();
  const reduced = useReducedMotion();
  const y = useSharedValue(reduced ? 0 : -fall);
  useEffect(() => {
    if (reduced || fall === 0) return;
    const duration = Math.round(180 + Math.sqrt(fall) * 18);
    y.value = withSequence(
      withTiming(0, { duration, easing: Easing.in(Easing.quad) }),
      withTiming(-size * 0.12, { duration: 80, easing: Easing.out(Easing.quad) }),
      withTiming(0, { duration: 80, easing: Easing.in(Easing.quad) }),
    );
  }, [fall, reduced, size, y]);
  const style = useAnimatedStyle(() => ({ transform: [{ translateY: y.value }] }));
  return (
    <Animated.View style={[styles.disc, { width: size, height: size, borderRadius: size / 2, backgroundColor: discColor(colors, seat) }, faded && { opacity: 0.4 }, style]}>
      <View style={[styles.discInner, { borderRadius: size / 2 }]} />
    </Animated.View>
  );
}

function ConnectFourStage({
  activity,
  focused,
  canControl,
  personOf,
  onUnfocus,
}: {
  activity: ConnectFourActivity;
  focused: boolean;
  canControl: boolean;
  personOf: PersonOf;
  onUnfocus: () => void;
}) {
  const styles = useStyles();
  const colors = useColors();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const { error, act } = useAct();
  const [size, setSize] = useState({ width: 0, height: 0 });
  const { channelId, players, board, turn, winner, winLine, lastMove, score, round } = activity;
  const seat = players.indexOf(me.id);
  const full = !players.includes(null);
  const myTurn = canControl && seat === turn && winner === null && full;
  const nameOf = (id: string | null) => (id ? (personOf(id)?.name ?? t('voiceExtras.activity.someone')) : t('voiceExtras.activity.free'));
  const status =
    winner !== null
      ? winner === 'draw'
        ? t('voiceExtras.activity.draw4')
        : winner === seat
          ? t('voiceExtras.activity.youWon')
          : t('voiceExtras.activity.won', { name: nameOf(players[winner]) })
      : !full
        ? t('voiceExtras.activity.waiting')
        : myTurn
          ? t('voiceExtras.activity.yourTurn')
          : t('voiceExtras.activity.turn', { name: nameOf(players[turn]) });

  const wide = size.width > size.height * 1.25;
  const seatsWidth = wide ? Math.min(220, size.width * 0.36) : size.width;
  const boardSpace = wide
    ? { width: size.width - seatsWidth - space.md * 3, height: size.height - space.md * 2 }
    : { width: size.width - space.md * 2, height: size.height - (focused ? 176 : 120) };
  const pitch = Math.max(8, Math.floor(Math.min(boardSpace.width / CONNECT_FOUR_COLUMNS, boardSpace.height / CONNECT_FOUR_ROWS)));
  const hole = Math.round(pitch * 0.82);
  const pad = Math.round(pitch * 0.12);
  const wins = new Set(winLine ?? []);

  const seats = (
    <View style={wide && { width: seatsWidth }}>
      <SeatCards
        channelId={channelId}
        players={players}
        seats={([0, 1] as const).map((i) => ({
          color: discColor(colors, i),
          label: t(i === 0 ? 'voiceExtras.activity.red' : 'voiceExtras.activity.yellow'),
          mark: <View style={[styles.dot, { backgroundColor: discColor(colors, i) }]} />,
          score: score[i],
          scoreLabel: t('voiceExtras.activity.score', { count: score[i] }),
        }))}
        active={winner === null && full ? turn : null}
        focused={focused}
        canControl={canControl}
        personOf={personOf}
        act={act}
        column={wide}
      />
    </View>
  );

  return (
    <View style={styles.c4} onLayout={(e: LayoutChangeEvent) => setSize({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height })}>
      {focused && !wide && (
        <View style={styles.stageHead}>
          <Text style={styles.stageTitle}>{t('voiceExtras.activity.connect4')}</Text>
          <Text style={styles.stageMeta}>{t('voiceExtras.activity.round', { count: round })}</Text>
          <View style={{ flex: 1 }} />
          {canControl && <IconButton icon="stop" size={18} label={t('voiceExtras.activity.stop')} color={colors.muted} onPress={() => void act({ channelId, type: 'stop' })} />}
          <IconButton icon="close" size={18} label={t('voice.unfocus')} color={colors.muted} onPress={onUnfocus} />
        </View>
      )}
      <View style={[wide ? styles.c4Wide : styles.c4Tall]}>
        {!wide && seats}
        {size.width > 0 && (
          <View style={{ alignItems: 'center', gap: space.sm }}>
            {!wide && (
              <Text accessibilityLiveRegion="polite" style={[styles.c4Status, myTurn && { color: discColor(colors, seat as 0 | 1) }]}>
                {status}
              </Text>
            )}
            <View style={[styles.c4Board, { padding: pad, borderRadius: pitch * 0.3 }]}>
              {Array.from({ length: CONNECT_FOUR_COLUMNS }, (_, col) => {
                const open = board[col] === '-';
                return (
                  <Pressable
                    key={col}
                    accessibilityRole="button"
                    accessibilityLabel={t('voiceExtras.activity.column', { n: col + 1 })}
                    accessibilityState={{ disabled: !myTurn || !open }}
                    disabled={!focused || !myTurn || !open}
                    onPress={() => void act({ channelId, type: 'drop', column: col })}
                    style={({ pressed }) => [{ width: pitch, borderRadius: pitch * 0.2 }, pressed && { backgroundColor: colors.hover }]}
                  >
                    {Array.from({ length: CONNECT_FOUR_ROWS }, (_, row) => {
                      const index = row * CONNECT_FOUR_COLUMNS + col;
                      const cell = board[index];
                      const win = wins.has(index);
                      return (
                        <View key={row} style={{ width: pitch, height: pitch, alignItems: 'center', justifyContent: 'center' }}>
                          <View
                            style={[
                              styles.hole,
                              { width: hole, height: hole, borderRadius: hole / 2 },
                              win && { borderWidth: Math.max(2, Math.round(hole * 0.08)), borderColor: colors.text },
                            ]}
                          >
                            {cell !== '-' && (
                              <Disc
                                seat={cell === 'R' ? 0 : 1}
                                size={Math.round(hole * (win ? 0.74 : 0.92))}
                                fall={index === lastMove ? (row + 1) * pitch : 0}
                                faded={winLine !== null && !win}
                              />
                            )}
                          </View>
                        </View>
                      );
                    })}
                  </Pressable>
                );
              })}
            </View>
          </View>
        )}
        {wide && (
          <View style={{ gap: space.sm }}>
            {seats}
            <Text numberOfLines={2} style={styles.c4Status}>
              {status}
            </Text>
          </View>
        )}
      </View>
      {focused && winner !== null && (
        <View style={styles.result}>
          <Text style={styles.resultText}>{status}</Text>
          {canControl && seat !== -1 && <Button title={t('voiceExtras.activity.nextRound')} onPress={() => void act({ channelId, type: 'reset' })} />}
        </View>
      )}
      {focused && error && <ErrorText>{error}</ErrorText>}
    </View>
  );
}

// Every participant asks the API to move on at the deadlines; it ignores early calls.
function useDrawClock(activity: DrawActivity, canControl: boolean, act: (action: ActivityAction) => Promise<string | null>) {
  const { channelId, phase, phaseEndsAt, guessed, players, drawer } = activity;
  const latest = useRef(act);
  latest.current = act;
  useEffect(() => {
    if (!canControl || !phaseEndsAt) return;
    const end = Date.parse(phaseEndsAt);
    const hints = phase === 'drawing' ? [0.5, 0.75].map((share) => end - DRAW_TURN_SECONDS * 1000 * (1 - share)).filter((mark) => mark > serverNow()) : [];
    // A second call at the end covers a clock a little ahead of the API's.
    const timers = [...hints, end, end + 3000].map((mark) =>
      setTimeout(() => void latest.current({ channelId, type: 'advance' }), Math.max(0, mark - serverNow() + 250)),
    );
    return () => timers.forEach(clearTimeout);
  }, [canControl, channelId, phase, phaseEndsAt]);
  const everyone = phase === 'drawing' && guessed.length > 0 && players.filter((id) => id !== drawer).every((id) => guessed.includes(id));
  useEffect(() => {
    if (canControl && everyone) void latest.current({ channelId, type: 'advance' });
  }, [canControl, channelId, everyone]);
}

function DrawStage({
  activity,
  focused,
  canControl,
  personOf,
  onUnfocus,
}: {
  activity: DrawActivity;
  focused: boolean;
  canControl: boolean;
  personOf: PersonOf;
  onUnfocus: () => void;
}) {
  const styles = useStyles();
  const colors = useColors();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const { error, act, draw } = useAct();
  const local = useDrawLocal(activity.channelId);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const { channelId, phase, drawer, players, scores, guessed, round, rounds } = activity;
  const drawing = drawer === me.id && phase === 'drawing';
  const playing = players.includes(me.id);
  const now = useTicker(phase === 'choosing' || phase === 'drawing' || phase === 'reveal', 500);
  const left = activity.phaseEndsAt ? Math.max(0, Math.ceil((Date.parse(activity.phaseEndsAt) - serverNow(now)) / 1000)) : 0;
  const total = phase === 'drawing' ? DRAW_TURN_SECONDS : phase === 'choosing' ? DRAW_CHOOSE_SECONDS : DRAW_REVEAL_SECONDS;
  useDrawClock(activity, canControl, act);

  // Scores at the start of the turn, to show what each person gained when the word is revealed.
  const turnKey = `${round}:${drawer}`;
  const turnStart = useRef<{ key: string; scores: Record<string, number> } | null>(null);
  if (phase === 'drawing' && turnStart.current?.key !== turnKey) turnStart.current = { key: turnKey, scores };
  const gains =
    phase === 'reveal' && turnStart.current?.key === turnKey
      ? players
          .map((id) => ({ id, gain: (scores[id] ?? 0) - (turnStart.current!.scores[id] ?? 0) }))
          .filter((g) => g.gain > 0)
          .sort((a, b) => b.gain - a.gain)
      : [];

  const canvasWidth = focused
    ? Math.min(size.width, Math.max(160, ((size.height - (drawing ? 52 : 0) - 200) * 1000) / canvasHeight))
    : Math.min(size.width, (size.height * 1000) / canvasHeight);
  const pen = useDrawing({
    width: canvasWidth,
    enabled: focused && drawing,
    turn: `${round}:${drawer}`,
    onOp: (op) => {
      patchDraw(channelId, ({ strokes }) => ({ strokes: op.op === 'stroke' ? [...strokes, op.stroke] : op.op === 'undo' ? strokes.slice(0, -1) : [] }));
      void draw({ channelId, ...op });
    },
  });
  const { gesture, live } = pen;
  const nameOf = (id: string | null) => (id ? (personOf(id)?.name ?? t('voiceExtras.activity.someone')) : '');
  const word = drawer === me.id && phase === 'drawing' ? local.secret?.word : null;
  const ranked = [...players].sort((a, b) => (scores[b] ?? 0) - (scores[a] ?? 0));

  const overlay = (() => {
    if (phase === 'lobby') {
      return (
        <View style={styles.panel}>
          <Text style={styles.panelTitle}>{t('voiceExtras.activity.draw')}</Text>
          <Text style={styles.panelText}>
            {t('voiceExtras.activity.players', { count: players.length })} · {t(`voiceExtras.activity.words.${activity.language}`)}
          </Text>
          {focused && (
            <>
              <ScrollView showsVerticalScrollIndicator={false} style={{ flexGrow: 0, maxHeight: '45%' }} contentContainerStyle={styles.chips}>
                {players.map((id) => {
                  const person = personOf(id);
                  return (
                    <View key={id} style={styles.chip}>
                      {person && <Avatar user={person.user} size={20} />}
                      <Text numberOfLines={1} style={styles.chipText}>
                        {nameOf(id)}
                      </Text>
                    </View>
                  );
                })}
              </ScrollView>
              {canControl && (
                <View style={styles.panelButtons}>
                  <Button
                    title={t(playing ? 'voiceExtras.activity.leaveGame' : 'voiceExtras.activity.joinGame')}
                    variant="secondary"
                    onPress={() => void act({ channelId, type: 'seat', take: !playing })}
                  />
                  <Button title={t('voiceExtras.activity.begin')} disabled={players.length < 2} onPress={() => void act({ channelId, type: 'begin' })} />
                </View>
              )}
              {players.length < 2 && <Text style={styles.panelText}>{t('voiceExtras.activity.needTwo')}</Text>}
            </>
          )}
        </View>
      );
    }
    if (phase === 'choosing') {
      const choices = drawer === me.id ? local.secret?.choices : null;
      return (
        <View style={styles.panel}>
          {choices ? (
            <>
              <Text style={styles.panelTitle}>{t('voiceExtras.activity.pickWord')}</Text>
              {focused && (
                <View style={styles.choices}>
                  {choices.map((choice, index) => (
                    <Pressable
                      key={choice}
                      accessibilityRole="button"
                      onPress={() => void act({ channelId, type: 'choose', index })}
                      style={({ pressed }) => [styles.choice, pressed && { backgroundColor: colors.hover }]}
                    >
                      <Text style={styles.choiceText}>{choice}</Text>
                    </Pressable>
                  ))}
                </View>
              )}
            </>
          ) : (
            <>
              {drawer && personOf(drawer) && <Avatar user={personOf(drawer)!.user} size={36} />}
              <Text style={styles.panelTitle}>{t('voiceExtras.activity.choosing', { name: nameOf(drawer) })}</Text>
            </>
          )}
          <Text style={styles.panelText}>{t('voiceExtras.activity.seconds', { count: left })}</Text>
        </View>
      );
    }
    if (phase === 'reveal') {
      return (
        <View style={styles.reveal}>
          <Text style={styles.revealLabel}>{t('voiceExtras.activity.wordWas')}</Text>
          <Text style={styles.revealWord}>{activity.word}</Text>
          {focused && (
            <View style={styles.chips}>
              {gains.length === 0 ? (
                <Text style={styles.panelText}>{t('voiceExtras.activity.nobodyGuessed')}</Text>
              ) : (
                gains.map(({ id, gain }) => (
                  <View key={id} style={styles.chip}>
                    <Text style={styles.gain}>+{gain}</Text>
                    <Text numberOfLines={1} style={styles.chipText}>
                      {nameOf(id)}
                    </Text>
                  </View>
                ))
              )}
            </View>
          )}
        </View>
      );
    }
    if (phase === 'over') {
      return (
        <View style={styles.panel}>
          <Text style={styles.panelTitle}>{t('voiceExtras.activity.gameOver')}</Text>
          <ScrollView showsVerticalScrollIndicator={false} style={{ flexGrow: 0, alignSelf: 'stretch' }} contentContainerStyle={{ gap: 2 }}>
            {ranked.slice(0, focused ? undefined : 3).map((id, i) => {
              const person = personOf(id);
              const top = i < 3;
              return (
                <View key={id} style={[styles.rank, top && styles.rankTop]}>
                  <View style={[styles.rankBadge, i === 0 && { backgroundColor: colors.accent }]}>
                    <Text style={[styles.rankNumber, i === 0 && { color: colors.accentFg }]}>{i + 1}</Text>
                  </View>
                  {person && <Avatar user={person.user} size={top ? 28 : 22} />}
                  <Text numberOfLines={1} style={[styles.rankName, top && styles.rankNameTop]}>
                    {nameOf(id)}
                  </Text>
                  <Text style={[styles.rankScore, top && { color: colors.text }]}>{scores[id] ?? 0}</Text>
                </View>
              );
            })}
          </ScrollView>
          {focused && canControl && <Button title={t('voiceExtras.activity.playAgain')} onPress={() => void act({ channelId, type: 'begin' })} />}
        </View>
      );
    }
    return null;
  })();

  const paper = (
    <Paper strokes={local.strokes} live={live} width={canvasWidth}>
      {overlay}
    </Paper>
  );

  if (!focused) {
    return (
      <View style={styles.drawPreview} onLayout={(e) => setSize({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height })}>
        {size.width > 0 && paper}
      </View>
    );
  }

  return (
    <View style={styles.draw} onLayout={(e) => setSize({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height })}>
      {size.width > 0 && (
        <>
          <View style={{ alignItems: 'center' }}>
            {drawing ? <GestureDetector gesture={gesture}>{paper}</GestureDetector> : paper}
          </View>
          {drawing && <DrawToolbar pen={pen} />}
          <View style={styles.hintBar}>
            <Text style={styles.stageMeta}>{phase === 'lobby' || phase === 'over' ? t('voiceExtras.activity.draw') : t('voiceExtras.activity.roundOf', { round, rounds })}</Text>
            <View style={{ flex: 1, alignItems: 'center', minWidth: 0 }}>
              {phase === 'drawing' && (
                <Text numberOfLines={1} adjustsFontSizeToFit accessibilityLabel={word ?? t('voiceExtras.activity.hintLabel', { count: activity.hint.replace(/ /g, '').length })} style={styles.hint}>
                  {word ?? [...activity.hint].join(' ')}
                </Text>
              )}
              {phase === 'drawing' && !word && <Text style={styles.stageMeta}>{activity.hint.split(' ').map((part) => part.length).join(' ')}</Text>}
            </View>
            {(phase === 'drawing' || phase === 'choosing') && (
              <Text style={[styles.timer, left <= 10 && { color: colors.danger }]} accessibilityLabel={t('voiceExtras.activity.seconds', { count: left })}>
                {left}
              </Text>
            )}
            {canControl && <IconButton icon="stop" size={18} label={t('voiceExtras.activity.stop')} color={colors.muted} onPress={() => void act({ channelId, type: 'stop' })} />}
            <IconButton icon="close" size={18} label={t('voice.unfocus')} color={colors.muted} onPress={onUnfocus} />
          </View>
          {(phase === 'drawing' || phase === 'choosing' || phase === 'reveal') && (
            <View style={styles.timerTrack}>
              <View style={[styles.timerFill, { width: `${Math.min(1, left / total) * 100}%` }, left <= 10 && { backgroundColor: colors.danger }]} />
            </View>
          )}
          <View style={styles.drawBottom}>
            <ScrollView showsVerticalScrollIndicator={false} style={styles.scores} contentContainerStyle={{ gap: 2 }}>
              {ranked.map((id) => {
                const person = personOf(id);
                return (
                  <View key={id} style={[styles.scoreRow, id === drawer && phase !== 'lobby' && phase !== 'over' && { backgroundColor: colors.raised }]}>
                    {person && <Avatar user={person.user} size={20} />}
                    <Text numberOfLines={1} style={[styles.scoreName, guessed.includes(id) && { color: colors.success }]}>
                      {nameOf(id)}
                    </Text>
                    {id === drawer && phase === 'drawing' ? (
                      <Icon name="pencil" size={12} color={colors.muted} />
                    ) : guessed.includes(id) ? (
                      <Icon name="check" size={12} color={colors.success} />
                    ) : null}
                    <Text style={styles.scoreValue}>{scores[id] ?? 0}</Text>
                  </View>
                );
              })}
            </ScrollView>
            <GameChat lines={local.chat} nameOf={nameOf} />
          </View>
          <GuessBox activity={activity} canControl={canControl} act={act} />
          {error && <ErrorText>{error}</ErrorText>}
        </>
      )}
    </View>
  );
}

function GameChat({ lines, nameOf }: { lines: ChatLine[]; nameOf: (id: string) => string }) {
  const styles = useStyles();
  const colors = useColors();
  const { t } = useTranslation();
  const scroll = useRef<ScrollViewInstance>(null);
  return (
    <ScrollView
      showsVerticalScrollIndicator={false}
      ref={scroll}
      style={styles.chat}
      contentContainerStyle={{ gap: 2, paddingVertical: space.xs }}
      onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}
      accessibilityLiveRegion="polite"
    >
      {lines.length === 0 && <Text style={styles.chatEmpty}>{t('voiceExtras.activity.chatEmpty')}</Text>}
      {lines.map((line) =>
        line.text === null ? (
          <Text key={line.key} style={[styles.chatLine, { color: colors.success, fontFamily: fonts.semibold }]}>
            {t('voiceExtras.activity.guessedIt', { name: nameOf(line.userId) })}
          </Text>
        ) : (
          <Text key={line.key} style={styles.chatLine}>
            <Text style={styles.chatName}>{nameOf(line.userId)}</Text> {line.text}
          </Text>
        ),
      )}
    </ScrollView>
  );
}

function GuessBox({ activity, canControl, act }: { activity: DrawActivity; canControl: boolean; act: (action: ActivityAction) => Promise<string | null> }) {
  const styles = useStyles();
  const colors = useColors();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const [text, setText] = useState('');
  const { channelId, players, drawer, phase, guessed } = activity;
  if (!canControl) return null;
  if (!players.includes(me.id)) {
    return phase === 'over' ? null : <Button title={t('voiceExtras.activity.joinGame')} variant="secondary" onPress={() => void act({ channelId, type: 'seat', take: true })} />;
  }
  const note =
    phase !== 'drawing'
      ? null
      : drawer === me.id
        ? t('voiceExtras.activity.youDraw')
        : guessed.includes(me.id)
          ? t('voiceExtras.activity.youGuessed')
          : null;
  if (note) return <Text style={styles.guessNote}>{note}</Text>;
  const open = phase === 'drawing';
  const send = () => {
    const guess = text.trim();
    if (!guess) return;
    setText('');
    void act({ channelId, type: 'guess', text: guess });
  };
  return (
    <View style={styles.guess}>
      <TextInput
        accessibilityLabel={t('voiceExtras.activity.guess')}
        value={text}
        onChangeText={setText}
        editable={open}
        maxLength={DRAW_GUESS_MAX_LENGTH}
        placeholder={t(open ? 'voiceExtras.activity.guess' : 'voiceExtras.activity.guessLater')}
        placeholderTextColor={colors.faint}
        selectionColor={colors.accent}
        cursorColor={colors.accent}
        autoCorrect={false}
        returnKeyType="send"
        submitBehavior="submit"
        onSubmitEditing={send}
        style={[styles.guessInput, !open && { opacity: 0.6 }]}
      />
      <IconButton icon="send" label={t('voiceExtras.activity.send')} color={text.trim() ? colors.accent : colors.faint} disabled={!open || !text.trim()} onPress={send} />
    </View>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  form: { paddingHorizontal: space.lg, paddingTop: space.sm, gap: space.md },
  label: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5 },
  optionGroup: { backgroundColor: colors.base, borderRadius: radius.xl, overflow: 'hidden' },
  pickList: { flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: space.md - space.xs / 2, paddingBottom: space.sm },
  pickCell: { width: '33.333%', padding: space.xs / 2 },
  pick: { flexGrow: 1, alignItems: 'center', gap: space.xs, paddingVertical: space.sm, paddingHorizontal: space.xs, borderRadius: radius.xl, backgroundColor: colors.raised },
  pickTitle: { color: colors.text, fontSize: font.sm, fontFamily: fonts.semibold, textAlign: 'center' },
  round: { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.scrim },
  watch: { flex: 1, backgroundColor: colors.sunken, overflow: 'hidden' },
  watchBadge: {
    position: 'absolute',
    top: space.sm,
    left: space.sm,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.scrim,
    borderRadius: radius.md,
    paddingHorizontal: space.sm,
    paddingVertical: 3,
  },
  scrimText: { color: colors.white, fontSize: font.xs, fontFamily: fonts.semibold },
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: colors.scrim, justifyContent: 'space-between', padding: space.sm },
  watchTop: { flexDirection: 'row', justifyContent: 'flex-end', gap: space.sm },
  watchMiddle: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.xl },
  skip: { minWidth: 48, height: 40, alignItems: 'center', justifyContent: 'center' },
  skipText: { color: colors.white, fontSize: font.base, fontFamily: fonts.bold, fontVariant: ['tabular-nums'] },
  watchSound: { alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', gap: space.sm },
  mini: { position: 'absolute', right: space.md, width: 176, height: 99, borderRadius: radius.md, overflow: 'hidden', backgroundColor: colors.sunken },
  miniButtons: { position: 'absolute', top: 4, right: 4, flexDirection: 'row', gap: 4 },
  watchBottom: { alignSelf: 'stretch', alignItems: 'center', gap: 6, paddingBottom: space.xs, paddingHorizontal: space.md },
  player: { flex: 1, backgroundColor: 'transparent' },
  seek: { alignSelf: 'stretch', height: 18, justifyContent: 'center' },
  seekFill: { height: 4, borderRadius: 2, backgroundColor: colors.white },
  watchTime: { color: colors.white, fontSize: font.lg, fontFamily: fonts.semibold, fontVariant: ['tabular-nums'] },
  watchNote: { color: colors.white, opacity: 0.8, fontSize: font.xs, fontFamily: fonts.regular, textAlign: 'center' },
  watchError: { color: colors.white, fontSize: font.xs, fontFamily: fonts.semibold, textAlign: 'center' },
  c4: { flex: 1, backgroundColor: colors.surface, padding: space.md, gap: space.sm },
  stageHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginTop: -space.xs },
  stageTitle: { color: colors.text, fontSize: font.base, fontFamily: fonts.bold },
  stageMeta: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.medium, fontVariant: ['tabular-nums'] },
  c4Wide: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.md },
  c4Tall: { flex: 1, gap: space.md },
  c4Status: { color: colors.text, fontSize: font.sm, fontFamily: fonts.semibold, textAlign: 'center' },
  c4Board: { flexDirection: 'row', backgroundColor: colors.raised },
  dot: { width: 8, height: 8, borderRadius: 4 },
  hole: { backgroundColor: colors.sunken, alignItems: 'center', justifyContent: 'center', overflow: 'visible' },
  disc: { alignItems: 'center', justifyContent: 'center' },
  discInner: { width: '68%', height: '68%', borderWidth: 2, borderColor: colors.sunken, opacity: 0.18 },
  result: { flexDirection: 'row', alignItems: 'center', gap: space.md, justifyContent: 'space-between' },
  resultText: { flex: 1, color: colors.text, fontSize: font.base, fontFamily: fonts.bold },
  drawPreview: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface },
  draw: { flex: 1, gap: space.sm },
  panel: { ...StyleSheet.absoluteFill, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center', gap: space.sm, padding: space.md },
  panelTitle: { color: colors.text, fontSize: font.lg, fontFamily: fonts.bold, textAlign: 'center' },
  panelText: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, textAlign: 'center' },
  panelButtons: { flexDirection: 'row', gap: space.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: space.xs },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: 160, backgroundColor: colors.raised, borderRadius: radius.lg, paddingHorizontal: space.sm, paddingVertical: 4 },
  chipText: { flexShrink: 1, color: colors.text, fontSize: font.sm, fontFamily: fonts.medium },
  choices: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: space.sm },
  choice: { paddingHorizontal: space.lg, paddingVertical: space.sm, borderRadius: radius.lg, backgroundColor: colors.raised, borderWidth: 1, borderColor: colors.border },
  choiceText: { color: colors.text, fontSize: font.base, fontFamily: fonts.semibold },
  reveal: { position: 'absolute', left: 0, right: 0, bottom: 0, backgroundColor: colors.surface, alignItems: 'center', gap: 4, padding: space.sm },
  revealLabel: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.medium },
  revealWord: { color: colors.text, fontSize: font.xl, fontFamily: fonts.bold, letterSpacing: 1 },
  gain: { color: colors.success, fontSize: font.sm, fontFamily: fonts.bold, fontVariant: ['tabular-nums'] },
  rank: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.sm, paddingVertical: 4, borderRadius: radius.md },
  rankTop: { backgroundColor: colors.base, paddingVertical: 6 },
  rankBadge: { width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.raised },
  rankNumber: { color: colors.text, fontSize: font.xs, fontFamily: fonts.bold },
  rankName: { flex: 1, color: colors.muted, fontSize: font.sm, fontFamily: fonts.medium },
  rankNameTop: { color: colors.text, fontSize: font.base, fontFamily: fonts.semibold },
  rankScore: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.bold, fontVariant: ['tabular-nums'] },
  hintBar: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingLeft: space.sm, minHeight: 40 },
  hint: { color: colors.text, fontSize: font.lg, fontFamily: fonts.mono, letterSpacing: 1 },
  timer: { minWidth: 28, color: colors.text, fontSize: font.lg, fontFamily: fonts.bold, fontVariant: ['tabular-nums'], textAlign: 'right' },
  timerTrack: { height: 3, borderRadius: 2, backgroundColor: colors.raised, overflow: 'hidden', marginTop: -space.xs },
  timerFill: { height: 3, backgroundColor: colors.muted },
  drawBottom: { flex: 1, flexDirection: 'row', gap: space.sm, minHeight: 80 },
  scores: { width: '40%', flexGrow: 0 },
  scoreRow: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 6, paddingVertical: 4, borderRadius: radius.md },
  scoreName: { flex: 1, color: colors.text, fontSize: font.sm, fontFamily: fonts.medium },
  scoreValue: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.bold, fontVariant: ['tabular-nums'] },
  chat: { flex: 1, backgroundColor: colors.surface, borderRadius: radius.lg, paddingHorizontal: space.sm },
  chatEmpty: { color: colors.faint, fontSize: font.sm, fontFamily: fonts.regular, paddingVertical: space.xs },
  chatLine: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 18 },
  chatName: { color: colors.text, fontFamily: fonts.semibold },
  guess: { flexDirection: 'row', alignItems: 'center', gap: space.xs, backgroundColor: colors.field, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, paddingLeft: space.md },
  guessInput: { flex: 1, minHeight: 44, color: colors.text, fontSize: font.base, fontFamily: fonts.regular },
  guessNote: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.medium, textAlign: 'center', paddingVertical: space.sm },
}));
