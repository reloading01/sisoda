import { hasPermission, Permission, playableEmbedOf, type Channel, type WatchActivity } from '@sisoda/shared';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useServer } from '../servers';
import { inputClass, primaryButton } from '../ui';
import { act, useActivity, useActivityError, usePeople, type Run } from './activity';
import { getPrefs, setPrefs, usePrefs } from './audio';
import type { Layout } from './CallStage';
import { streamDuckFactor, useVoice } from './connection';
import { FullscreenIcon, PauseIcon, PlayIcon, VolumeIcon, VolumeOffIcon } from './icons';

export const youtubeIdOf = (url: string) => {
  const embed = playableEmbedOf(url.trim(), location.hostname);
  return embed?.provider === 'youtube' ? (/\/embed\/([\w-]{11})/.exec(embed.src)?.[1] ?? null) : null;
};

export const youtubePlaceholder = 'https://www.youtube.com/watch?v=…';

const youtubeOrigin = 'https://www.youtube-nocookie.com';
const driftSeconds = 2;

const clock = (seconds: number) => {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor(s / 60) % 60).padStart(h ? 2 : 1, '0');
  return `${h ? `${h}:` : ''}${mm}:${String(s % 60).padStart(2, '0')}`;
};

const overlayButton = 'flex size-8 shrink-0 items-center justify-center rounded-full text-text hover:bg-hover disabled:opacity-50 disabled:hover:bg-transparent';

type PlayerLayout = Layout | 'mini';

// The player of the room we are connected to lives in one element for the whole visit, so it keeps
// playing while other pages show. The room's stage lends it a slot; otherwise it sits in the mini player.
const playerHost = document.createElement('div');
playerHost.className = 'absolute inset-0';
type Slot = { element: HTMLElement; layout: Layout };
// Every mounted stage; the newest holds the player, and the one before takes it back when that leaves.
let slots: Slot[] = [];
const currentSlot = () => slots.at(-1) ?? null;
let miniHost: HTMLElement | null = null;
const slotListeners = new Set<() => void>();

// moveBefore keeps the iframe's document; any other move reloads it (it then resyncs to the room's position).
function dock() {
  const parent = currentSlot()?.element ?? miniHost;
  if (!parent || playerHost.parentNode === parent) return;
  if (playerHost.isConnected && parent.isConnected && 'moveBefore' in parent) {
    try {
      parent.moveBefore(playerHost, null);
      return;
    } catch (err) {
      console.warn('Moving the watch together player reloads it', err);
    }
  }
  parent.appendChild(playerHost);
}

function setSlots(next: Slot[]) {
  slots = next;
  dock();
  for (const listener of slotListeners) listener();
}

function useSlotLayout() {
  return useSyncExternalStore(
    (listener) => {
      slotListeners.add(listener);
      return () => slotListeners.delete(listener);
    },
    () => currentSlot()?.layout ?? null,
  );
}

// Where the stage shows the connected room's video; the player moves in before this element leaves the page.
export function WatchSlot({ layout }: { layout: Layout }) {
  const ref = useRef<HTMLDivElement>(null);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  useLayoutEffect(() => {
    const element = ref.current!;
    setSlots([...slots, { element, layout: layoutRef.current }]);
    return () => setSlots(slots.filter((s) => s.element !== element));
  }, []);
  useLayoutEffect(() => {
    const own = slots.find((s) => s.element === ref.current);
    if (own && own.layout !== layout) setSlots(slots.map((s) => (s === own ? { ...s, layout } : s)));
  }, [layout]);
  return <div ref={ref} className="absolute inset-0" />;
}

// Mounted once in the app shell: the watch together player of the voice channel we are in.
export function RoomWatchPlayer() {
  const voice = useVoice();
  const channel = useServer(voice.serverId ?? '', !!voice.serverId).data?.channels.find((c) => c.id === voice.channelId);
  if (!voice.serverId || channel?.type !== 'VOICE') return null;
  return <RoomActivity serverId={voice.serverId} channel={channel} />;
}

function RoomActivity({ serverId, channel }: { serverId: string; channel: Channel }) {
  const data = useActivity(channel.id).data;
  if (data?.activity?.kind !== 'watch') return null;
  return <DockedPlayer serverId={serverId} channel={channel} activity={data.activity} at={data.at} />;
}

function DockedPlayer({ serverId, channel, activity, at }: { serverId: string; channel: Channel; activity: WatchActivity; at: number }) {
  const { t } = useTranslation('voice');
  const voice = useVoice();
  const prefs = usePrefs();
  const { error, run } = useActivityError();
  const layout = useSlotLayout();
  const mini = useRef<HTMLDivElement>(null);
  const person = usePeople(serverId, channel.id);
  const canControl = voice.status !== 'connecting' && hasPermission(channel.permissions, Permission.USE_ACTIVITIES);
  const label = t('activity.watchLabel', { name: person(activity.startedBy)?.name ?? t('activity.someone') });
  const silent = prefs.watchMuted || prefs.watchVolume === 0;

  useLayoutEffect(() => {
    miniHost = mini.current;
    dock();
    return () => {
      miniHost = null;
      playerHost.remove();
    };
  }, []);

  return (
    <>
      <div
        ref={mini}
        role="region"
        aria-label={label}
        hidden={layout !== null}
        className="group absolute top-14 right-3 z-5 aspect-video w-44 overflow-hidden rounded-lg border border-border bg-sunken sm:w-64"
      >
        <Link
          to={`/app/servers/${serverId}/${channel.id}`}
          aria-label={t('activity.backToChannel')}
          title={t('activity.backToChannel')}
          className="absolute inset-0 z-10"
        />
        <div className="absolute inset-x-0 bottom-0 z-10 flex items-center gap-1 bg-sunken/85 px-2 py-1 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100">
          <span className="min-w-0 flex-1 truncate text-xs font-medium">{label}</span>
          <MuteButton silent={silent} />
        </div>
      </div>
      {createPortal(<WatchTogether activity={activity} at={at} canControl={canControl} run={run} error={error} layout={layout ?? 'mini'} />, playerHost)}
    </>
  );
}

function MuteButton({ silent }: { silent: boolean }) {
  const { t } = useTranslation('voice');
  const label = silent ? t('activity.watchUnmute') : t('activity.watchMute');
  return (
    <button
      type="button"
      className={overlayButton}
      aria-label={label}
      title={label}
      onClick={() => {
        const { watchMuted, watchVolume } = getPrefs();
        setPrefs(watchMuted || watchVolume === 0 ? { watchMuted: false, watchVolume: watchVolume || 1 } : { watchMuted: true });
      }}
    >
      {silent ? <VolumeOffIcon /> : <VolumeIcon />}
    </button>
  );
}

function toggleFullscreen(element: Element) {
  const request = document.fullscreenElement ? document.exitFullscreen() : element.requestFullscreen();
  request.catch((err: unknown) => console.error('Fullscreen failed', err));
}

// The player is driven over the embed's postMessage API (no extra script), with its own controls
// hidden: everyone follows the shared state, and only allowed people change it.
export function WatchTogether({
  activity,
  at,
  canControl,
  run,
  error = null,
  layout,
}: {
  activity: WatchActivity;
  at: number;
  canControl: boolean;
  run: Run;
  error?: string | null;
  layout: PlayerLayout;
}) {
  const { t } = useTranslation('voice');
  const frame = useRef<HTMLIFrameElement>(null);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(0);
  const [dragging, setDragging] = useState<number | null>(null);
  const [changing, setChanging] = useState(false);
  const [url, setUrl] = useState('');
  const clickTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const voice = useVoice();
  const prefs = usePrefs();
  const expected = () => activity.position + (activity.playing ? (Date.now() - at) / 1000 : 0);

  function command(func: string, args: unknown[] = []) {
    frame.current?.contentWindow?.postMessage(JSON.stringify({ event: 'command', func, args }), youtubeOrigin);
  }

  function applyVolume() {
    const { watchMuted, watchVolume } = getPrefs();
    if (watchMuted) return command('mute');
    command('unMute');
    command('setVolume', [Math.round(100 * watchVolume * streamDuckFactor())]);
  }

  useEffect(() => {
    let playerState = -1;
    function onMessage(e: MessageEvent) {
      if (e.origin !== youtubeOrigin || e.source !== frame.current?.contentWindow || typeof e.data !== 'string') return;
      let data: { event?: string; info?: { currentTime?: number; duration?: number; playerState?: number } | number };
      try {
        data = JSON.parse(e.data) as typeof data;
      } catch {
        return;
      }
      if (data.event === 'onReady') {
        applyVolume();
        command('seekTo', [expected(), true]);
        command(activity.playing ? 'playVideo' : 'pauseVideo');
      }
      const info = typeof data.info === 'object' ? data.info : null;
      if (!info) return;
      if (typeof info.duration === 'number' && info.duration > 0) setDuration(info.duration);
      if (typeof info.playerState === 'number') playerState = info.playerState;
      if (typeof info.currentTime === 'number') {
        setCurrent(info.currentTime);
        if (Math.abs(info.currentTime - expected()) > driftSeconds) command('seekTo', [expected(), true]);
      }
      // 1 playing, 3 buffering; anything else while the room plays (paused, cued, ended) is corrected.
      if (activity.playing && playerState !== 1 && playerState !== 3 && expected() < duration - 1) command('playVideo');
      if (!activity.playing && playerState === 1) command('pauseVideo');
    }
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  });

  // A state change from someone else lands right away rather than at the next drift check.
  useEffect(() => {
    command('seekTo', [expected(), true]);
    command(activity.playing ? 'playVideo' : 'pauseVideo');
  }, [activity.updatedAt, activity.playing]);

  useEffect(applyVolume, [voice.ducked, prefs.watchVolume, prefs.watchMuted]);

  useEffect(() => () => clearTimeout(clickTimer.current), []);

  function listen() {
    frame.current?.contentWindow?.postMessage(JSON.stringify({ event: 'listening', id: activity.channelId, channel: 'widget' }), youtubeOrigin);
  }

  const send = (playing: boolean, position: number, videoId?: string) =>
    act({ channelId: activity.channelId, type: 'watch', playing, position, ...(videoId && { videoId }) }, run);

  function seekEnd() {
    if (dragging !== null) void send(activity.playing, dragging);
    setDragging(null);
  }

  // A click on the picture plays or pauses for the room, like YouTube; a double click goes full screen instead.
  function onPictureClick(e: MouseEvent) {
    clearTimeout(clickTimer.current);
    if (e.detail > 1 || !canControl) return;
    clickTimer.current = setTimeout(() => void send(!activity.playing, current), 250);
  }

  function onPictureDoubleClick(e: MouseEvent<HTMLElement>) {
    clearTimeout(clickTimer.current);
    toggleFullscreen(e.currentTarget.closest('li') ?? e.currentTarget);
  }

  const src = `${youtubeOrigin}/embed/${activity.videoId}?enablejsapi=1&controls=0&disablekb=1&rel=0&playsinline=1&origin=${encodeURIComponent(location.origin)}`;
  const shown = dragging ?? current;
  const playLabel = activity.playing ? t('activity.pause') : t('activity.play');
  const silent = prefs.watchMuted || prefs.watchVolume === 0;
  const controlled = layout === 'grid' || layout === 'spotlight';
  return (
    <>
      <iframe
        ref={frame}
        key={activity.videoId}
        src={src}
        title={t('activity.watch')}
        allow="autoplay; encrypted-media; picture-in-picture"
        referrerPolicy="strict-origin-when-cross-origin"
        sandbox="allow-scripts allow-same-origin allow-presentation"
        onLoad={listen}
        className="pointer-events-none absolute inset-0 size-full border-0 bg-sunken"
      />
      {controlled && (
        <div
          aria-hidden
          data-watch-picture
          onClick={onPictureClick}
          onDoubleClick={onPictureDoubleClick}
          className={`absolute inset-0 ${canControl ? 'cursor-pointer' : ''}`}
        />
      )}
      {controlled && error && (
        <p role="alert" className="absolute top-2 left-2 max-w-[calc(100%-6rem)] rounded-md bg-sunken/90 px-2 py-1 text-xs text-danger">
          {error}
        </p>
      )}
      {controlled && (
        <div
          role="group"
          aria-label={t('activity.watchControls')}
          className={`absolute inset-x-2 bottom-2 flex flex-col gap-2 rounded-lg bg-sunken/85 p-1.5 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100 ${
            changing ? 'opacity-100' : 'opacity-0'
          }`}
        >
          {changing && (
            <form
              className="flex gap-2 px-1 pt-1"
              onSubmit={(e) => {
                e.preventDefault();
                const videoId = youtubeIdOf(url);
                if (!videoId) return;
                void send(true, 0, videoId).then((code) => {
                  if (!code) {
                    setChanging(false);
                    setUrl('');
                  }
                });
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation();
                  setChanging(false);
                }
              }}
            >
              <input
                type="url"
                required
                autoFocus
                aria-label={t('activity.watchUrl')}
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder={youtubePlaceholder}
                className={`${inputClass} h-8 min-w-0 flex-1`}
              />
              <button type="submit" className={`${primaryButton} h-8 px-3`} disabled={!youtubeIdOf(url)}>
                {t('activity.load')}
              </button>
            </form>
          )}
          <div className="flex items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              className={overlayButton}
              aria-label={playLabel}
              title={playLabel}
              disabled={!canControl}
              onClick={() => void send(!activity.playing, current)}
            >
              {activity.playing ? <PauseIcon /> : <PlayIcon />}
            </button>
            <input
              type="range"
              aria-label={t('activity.seek')}
              aria-valuetext={`${clock(shown)} / ${clock(duration)}`}
              min={0}
              max={Math.max(1, Math.floor(duration))}
              step={1}
              value={Math.floor(shown)}
              disabled={!canControl || duration === 0}
              onChange={(e) => setDragging(Number(e.target.value))}
              onPointerUp={seekEnd}
              onKeyUp={seekEnd}
              className="min-w-0 flex-1 accent-accent"
            />
            <span className="shrink-0 font-mono text-xs text-muted tabular-nums @max-[22rem]:hidden">
              {clock(shown)} / {clock(duration)}
            </span>
            <MuteButton silent={silent} />
            <input
              type="range"
              aria-label={t('activity.watchVolume')}
              aria-valuetext={`${silent ? 0 : Math.round(prefs.watchVolume * 100)}%`}
              min={0}
              max={100}
              step={5}
              value={silent ? 0 : Math.round(prefs.watchVolume * 100)}
              onChange={(e) => setPrefs({ watchVolume: Number(e.target.value) / 100, watchMuted: false })}
              className="w-14 shrink-0 accent-muted sm:w-20"
            />
            <button
              type="button"
              className={`${overlayButton} pointer-coarse:hidden`}
              aria-label={t('stage.fullscreen')}
              title={t('stage.fullscreen')}
              onClick={(e) => toggleFullscreen(e.currentTarget.closest('li') ?? e.currentTarget)}
            >
              <FullscreenIcon />
            </button>
            {canControl && (
              <button
                type="button"
                className={`${overlayButton} w-auto px-2.5 text-xs font-medium`}
                aria-expanded={changing}
                onClick={() => setChanging((open) => !open)}
              >
                {t('activity.changeVideo')}
              </button>
            )}
          </div>
        </div>
      )}
    </>
  );
}
