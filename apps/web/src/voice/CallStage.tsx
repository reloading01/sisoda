import {
  useEffect,
  useId,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { useTranslation } from 'react-i18next';
import { useCurrentUser } from '../api';
import { useProfile } from '../profile';
import { useDisplayName } from '../servers';
import { Avatar, Menu, tintOf, useContextMenu } from '../ui';
import { MoreIcon, SpeakerIcon } from '../icons';
import { useUserMenu } from '../components/userMenu';
import { storedVolume } from './audio';
import { setUserVolume, setWatchedFeed, useVoice, type VideoFeed } from './connection';
import { FocusIcon, FullscreenIcon, PipIcon, PopOutIcon, ZoomInIcon, ZoomOutIcon } from './icons';
import { StateIcons, type ParticipantView } from './VoiceParticipants';

export const tileButton =
  'flex size-7 items-center justify-center rounded-md bg-sunken/75 text-muted transition-colors duration-(--sis-duration-fast) hover:bg-sunken hover:text-text aria-expanded:bg-sunken aria-expanded:text-text pointer-coarse:size-8';

// A person's voice, or with `screen` the sound of their screen share, set apart from each other.
function VolumeControl({ userId, screen }: { userId: string; screen: boolean }) {
  const { t } = useTranslation('voice');
  const label = t(screen ? 'streamVolume' : 'volume');
  const [open, setOpen] = useState(false);
  const [percent, setPercent] = useState(() => Math.round(storedVolume(userId, screen) * 100));
  const panelId = useId();
  return (
    <div
      className="contents"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.stopPropagation();
          setOpen(false);
        }
      }}
    >
      <button
        type="button"
        aria-label={label}
        title={label}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen((o) => !o)}
        className={tileButton}
      >
        <SpeakerIcon />
      </button>
      {open && (
        <label
          id={panelId}
          className="sis-pop-in absolute top-8 right-0 z-10 flex w-40 items-center gap-2 rounded-md border border-border bg-raised px-2 py-1.5 text-xs text-muted shadow-pop"
        >
          <span className="sr-only">{label}</span>
          <input
            type="range"
            min={0}
            max={200}
            step={5}
            value={percent}
            autoFocus
            onChange={(e) => {
              const value = Number(e.target.value);
              setPercent(value);
              setUserVolume(userId, value / 100, screen);
            }}
            className="min-w-0 flex-1 accent-muted"
          />
          <span className="w-9 shrink-0 text-right font-mono">{percent}%</span>
        </label>
      )}
    </div>
  );
}

interface Zoom {
  scale: number;
  x: number;
  y: number;
}
const noZoom: Zoom = { scale: 1, x: 0, y: 0 };
const maxZoom = 6;

// Keeps the zoomed picture covering the tile: it can't be dragged past its own edges.
function clampZoom(zoom: Zoom, box: DOMRect): Zoom {
  const scale = Math.min(maxZoom, Math.max(1, zoom.scale));
  const maxX = ((scale - 1) * box.width) / 2;
  const maxY = ((scale - 1) * box.height) / 2;
  return { scale, x: Math.min(maxX, Math.max(-maxX, zoom.x)), y: Math.min(maxY, Math.max(-maxY, zoom.y)) };
}

// Zoom toward a point given relative to the tile's center.
function zoomAt(zoom: Zoom, factor: number, px: number, py: number, box: DOMRect) {
  const scale = Math.min(maxZoom, Math.max(1, zoom.scale * factor));
  const ratio = scale / zoom.scale;
  return clampZoom({ scale, x: px - (px - zoom.x) * ratio, y: py - (py - zoom.y) * ratio }, box);
}

function VideoView({ feed, zoom, videoRef }: { feed: VideoFeed; zoom?: Zoom; videoRef?: RefObject<HTMLVideoElement | null> }) {
  const own = useRef<HTMLVideoElement>(null);
  const ref = videoRef ?? own;
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    feed.track.attach(element);
    return () => {
      feed.track.detach(element);
    };
  }, [feed.track, ref]);
  const fit = feed.source === 'screen' ? 'object-contain' : 'object-cover';
  const mirror = feed.local && feed.source === 'camera' ? '-scale-x-100' : '';
  return (
    <video
      ref={ref}
      autoPlay
      playsInline
      muted
      style={zoom && zoom.scale > 1 ? { transform: `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})` } : undefined}
      className={`absolute inset-0 size-full bg-sunken ${fit} ${mirror}`}
    />
  );
}

// Pop-out windows by feed key; an about:blank popup shares this page, so the track plays there directly.
const popups = new Map<string, { win: Window; track: MediaStreamTrack }>();

function openPopup(feed: VideoFeed, title: string) {
  const existing = popups.get(feed.key);
  if (existing && !existing.win.closed) return existing.win.focus();
  const win = window.open('', `sisoda-stream-${feed.key.replace(/[^\w-]/g, '')}`, 'popup,width=960,height=540');
  if (!win) return false;
  const doc = win.document;
  doc.title = title;
  Object.assign(doc.body.style, { margin: '0', background: '#000', overflow: 'hidden' });
  const video = doc.createElement('video');
  video.autoplay = true;
  video.muted = true;
  video.playsInline = true;
  Object.assign(video.style, { width: '100vw', height: '100vh', objectFit: 'contain', display: 'block' });
  video.srcObject = new MediaStream([feed.track.mediaStreamTrack]);
  doc.body.replaceChildren(video);
  popups.set(feed.key, { win, track: feed.track.mediaStreamTrack });
  return true;
}

// Popups follow the feeds: a stream that ended or left the room closes its window.
function syncPopups(feeds: VideoFeed[]) {
  for (const [key, popup] of popups) {
    const feed = feeds.find((f) => f.key === key);
    if (popup.win.closed) popups.delete(key);
    else if (!feed) {
      popup.win.close();
      popups.delete(key);
    } else if (feed.track.mediaStreamTrack !== popup.track) {
      const video = popup.win.document.querySelector('video');
      if (video) video.srcObject = new MediaStream([feed.track.mediaStreamTrack]);
      popup.track = feed.track.mediaStreamTrack;
    }
  }
}

window.addEventListener('pagehide', () => {
  for (const popup of popups.values()) popup.win.close();
});

const pipSupported = typeof document !== 'undefined' && document.pictureInPictureEnabled;

// An avatar-only tile is filled with a muted version of the person's profile color.
function useTileColor(user: ParticipantView['user'], serverId: string | null) {
  const me = useCurrentUser();
  const profile = useProfile(user.id, serverId ?? undefined).data;
  const source = user.id === me.id ? me : profile;
  const accent = source?.bannerColor ?? source?.theme?.primary ?? null;
  return `color-mix(in srgb, ${accent ?? tintOf(user.username)} 45%, var(--sis-sunken))`;
}

interface StageItem {
  key: string;
  participant: ParticipantView;
  screen: boolean;
  feed: VideoFeed | undefined;
}

export type Layout = 'grid' | 'spotlight' | 'strip';

// A voice channel activity, shown as one more tile on the stage.
export interface StageActivity {
  key: string;
  label: string;
  // Fills the tile and overlays its own controls (a video); otherwise the label and buttons get a strip at the bottom.
  fill: boolean;
  render: (layout: Layout) => ReactNode;
  actions: ReactNode;
  error: string | null;
}

const tileLabel = 'absolute flex min-w-0 items-center gap-1.5 rounded-md bg-sunken/75 text-text';

const layoutClass: Record<Layout, string> = {
  grid: 'aspect-video',
  spotlight: 'size-full min-h-48',
  strip: 'h-24 w-40 shrink-0',
};

function Tile({
  serverId,
  item,
  layout,
  wide,
  focused,
  showVolume,
  onFocus,
}: {
  serverId: string | null;
  item: StageItem;
  layout: Layout;
  // Screen shares take a whole grid row.
  wide: boolean;
  focused: boolean;
  showVolume: boolean;
  onFocus: () => void;
}) {
  const { t } = useTranslation('voice');
  const ref = useRef<HTMLLIElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const { participant, feed, screen } = item;
  const zoomable = layout === 'spotlight' && !!feed;
  const [zoom, setZoom] = useState<Zoom>(noZoom);
  const drag = useRef<{ x: number; y: number; zoom: Zoom; moved: boolean } | null>(null);
  const [blocked, setBlocked] = useState(false);

  useEffect(() => {
    if (!zoomable) setZoom(noZoom);
  }, [zoomable]);

  // Native and not passive, so the wheel zooms the picture instead of scrolling the page.
  useEffect(() => {
    const element = ref.current;
    if (!element || !zoomable) return;
    function onWheel(e: WheelEvent) {
      e.preventDefault();
      const box = element!.getBoundingClientRect();
      const px = e.clientX - box.left - box.width / 2;
      const py = e.clientY - box.top - box.height / 2;
      setZoom((current) => zoomAt(current, Math.exp(-e.deltaY * 0.002), px, py, box));
    }
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, [zoomable]);

  const stepZoom = (factor: number) => {
    const box = ref.current?.getBoundingClientRect();
    if (box) setZoom((current) => zoomAt(current, factor, 0, 0, box));
  };

  function onPointerDown(e: ReactPointerEvent) {
    if (!zoomable || zoom.scale === 1 || (e.target instanceof Element && e.target.closest('button, label, input'))) return;
    drag.current = { x: e.clientX, y: e.clientY, zoom, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function onPointerMove(e: ReactPointerEvent) {
    const start = drag.current;
    const box = ref.current?.getBoundingClientRect();
    if (!start || !box) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) start.moved = true;
    setZoom(clampZoom({ ...start.zoom, x: start.zoom.x + dx, y: start.zoom.y + dy }, box));
  }
  const displayName = useDisplayName(serverId, participant.user);
  const name = screen ? t('stage.screen', { name: displayName }) : displayName;
  const speaking = participant.speaking && !screen;
  const focusLabel = focused ? t('stage.unfocus') : t('stage.focus');
  const color = useTileColor(participant.user, serverId);
  const rounded = layout === 'strip' ? 'rounded-md' : 'rounded-lg';
  const menu = useUserMenu(participant.user, serverId ?? undefined);
  const menuLabel = t('friends.personMenu', { ns: 'common' });
  const contextMenu = useContextMenu(menuLabel, menu.items);

  // A drag that panned the picture is not a click on the tile.
  function onClick(e: MouseEvent) {
    const dragged = drag.current?.moved;
    drag.current = null;
    if (dragged) return;
    if (!(e.target instanceof Element && e.target.closest('button, label, input'))) onFocus();
  }

  return (
    <li
      ref={ref}
      aria-label={name}
      onClick={onClick}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={() => {
        if (drag.current && !drag.current.moved) drag.current = null;
      }}
      onDoubleClick={() => zoomable && setZoom(noZoom)}
      {...contextMenu.handlers}
      style={feed ? undefined : { backgroundColor: color }}
      className={`@container group relative flex min-w-0 items-center justify-center overflow-hidden bg-surface ${rounded} ${
        layoutClass[layout]
      } ${wide ? 'col-span-full' : ''} ${zoomable && zoom.scale > 1 ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'}`}
    >
      {feed ? (
        <VideoView feed={feed} zoom={zoomable ? zoom : undefined} videoRef={video} />
      ) : (
        <span
          className={`flex rounded-full ${layout === 'strip' ? '' : '@max-[15rem]:scale-60'} ${
            participant.ringing ? 'opacity-60 motion:animate-pulse' : ''
          }`}
        >
          <Avatar user={participant.user} size={layout === 'strip' ? 'chat' : 'lg'} />
        </span>
      )}
      <span
        aria-hidden
        className={`pointer-events-none absolute inset-0 ring-2 ring-inset transition-shadow duration-(--sis-duration-fast) ${rounded} ${
          speaking ? 'ring-success' : 'ring-transparent'
        }`}
      />
      <div
        className={`${tileLabel} ${
          layout === 'strip' ? 'bottom-1 left-1 max-w-[calc(100%-0.5rem)] px-1.5 py-0.5' : 'bottom-2 left-2 max-w-[calc(100%-3.5rem)] px-2 py-1'
        }`}
      >
        <span className={`min-w-0 truncate font-medium ${layout === 'strip' ? 'text-xs' : 'text-sm'}`}>{name}</span>
        {participant.ringing ? (
          <span className="shrink-0 text-xs text-muted">{t('call.ringingTile')}</span>
        ) : (
          !screen && <StateIcons participant={participant} />
        )}
      </div>
      <div className="absolute top-2 right-2 flex gap-1 opacity-0 transition-opacity duration-(--sis-duration-fast) group-focus-within:opacity-100 group-hover:opacity-100 has-[[aria-expanded=true]]:opacity-100 pointer-coarse:opacity-100">
        {showVolume && layout !== 'strip' && <VolumeControl userId={participant.user.id} screen={screen} />}
        {!screen && zoomable && (
          <Menu label={menuLabel} items={menu.items} buttonClassName={tileButton}>
            <MoreIcon />
          </Menu>
        )}
        {feed && layout !== 'strip' && (
          <button
            type="button"
            className={tileButton}
            aria-label={t('view.popout')}
            title={t('view.popout')}
            onClick={() => setBlocked(openPopup(feed, name) === false)}
          >
            <PopOutIcon />
          </button>
        )}
        {feed && pipSupported && layout !== 'strip' && (
          <button
            type="button"
            className={tileButton}
            aria-label={t('view.pip')}
            title={t('view.pip')}
            onClick={() => video.current?.requestPictureInPicture().catch((err: unknown) => console.error('Picture in picture failed', err))}
          >
            <PipIcon />
          </button>
        )}
        {screen && feed && layout !== 'strip' && (
          <button
            type="button"
            className={tileButton}
            aria-label={t('stage.fullscreen')}
            title={t('stage.fullscreen')}
            onClick={() => ref.current?.requestFullscreen().catch((err: unknown) => console.error('Fullscreen failed', err))}
          >
            <FullscreenIcon />
          </button>
        )}
        <button type="button" className={tileButton} aria-label={focusLabel} title={focusLabel} onClick={onFocus}>
          <FocusIcon focused={focused} />
        </button>
      </div>
      {!screen && layout !== 'strip' && !zoomable && (
        <Menu
          label={menuLabel}
          items={menu.items}
          className="absolute right-2 bottom-2 flex opacity-0 transition-opacity duration-(--sis-duration-fast) group-focus-within:opacity-100 group-hover:opacity-100 has-[[aria-expanded=true]]:opacity-100 pointer-coarse:opacity-100"
          buttonClassName={tileButton}
        >
          <MoreIcon />
        </Menu>
      )}
      {zoomable && (
        <div
          role="group"
          aria-label={t('view.zoomHint')}
          title={t('view.zoomHint')}
          className="absolute right-2 bottom-2 flex items-center gap-1 rounded-full bg-sunken/80 p-0.5 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
        >
          <button type="button" className={tileButton} aria-label={t('view.zoomOut')} title={t('view.zoomOut')} disabled={zoom.scale === 1} onClick={() => stepZoom(1 / 1.5)}>
            <ZoomOutIcon />
          </button>
          <button
            type="button"
            className="h-7 min-w-11 rounded-full px-1.5 font-mono text-xs text-muted tabular-nums hover:bg-hover hover:text-text"
            aria-label={t('view.zoomReset')}
            title={t('view.zoomReset')}
            onClick={() => setZoom(noZoom)}
          >
            {Math.round(zoom.scale * 100)}%
          </button>
          <button type="button" className={tileButton} aria-label={t('view.zoomIn')} title={t('view.zoomIn')} disabled={zoom.scale >= maxZoom} onClick={() => stepZoom(1.5)}>
            <ZoomInIcon />
          </button>
        </div>
      )}
      {blocked && (
        <p role="alert" className="absolute top-11 right-2 rounded-md bg-sunken/90 px-2 py-1 text-xs text-danger">
          {t('view.popoutBlocked')}
        </p>
      )}
      {contextMenu.menu}
      {menu.dialogs}
    </li>
  );
}

function ActivityTile({
  activity,
  layout,
  wide,
  focused,
  onFocus,
}: {
  activity: StageActivity;
  layout: Layout;
  wide: boolean;
  focused: boolean;
  onFocus: () => void;
}) {
  const { t } = useTranslation('voice');
  const strip = layout === 'strip';
  const focusLabel = focused ? t('stage.unfocus') : t('stage.focus');
  // A video's controls take the label's place while they show.
  const labelHides = activity.fill && !strip ? 'pointer-events-none group-focus-within:opacity-0 group-hover:opacity-0 pointer-coarse:opacity-0' : '';
  return (
    <li
      aria-label={activity.label}
      onClick={strip ? onFocus : undefined}
      className={`@container group relative flex min-w-0 overflow-hidden bg-surface ${strip ? 'cursor-pointer rounded-md' : 'rounded-lg'} ${
        layoutClass[layout]
      } ${wide ? 'col-span-full' : ''}`}
    >
      {activity.render(layout)}
      <div
        className={`${tileLabel} ${strip ? 'bottom-1 left-1 max-w-[calc(100%-0.5rem)] px-2 py-0.5' : 'bottom-2 left-2 max-w-[calc(100%-1rem)] px-2.5 py-1'} ${labelHides}`}
      >
        <span className={`min-w-0 truncate font-medium ${strip ? 'text-xs' : 'text-sm'}`}>{activity.label}</span>
      </div>
      {!strip && (
        <div
          className={`absolute right-2 flex gap-1 ${
            activity.fill ? 'top-2 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100' : 'bottom-2'
          }`}
        >
          {activity.actions}
          <button type="button" className={tileButton} aria-label={focusLabel} title={focusLabel} onClick={onFocus}>
            <FocusIcon focused={focused} />
          </button>
        </div>
      )}
      {activity.error && !strip && (
        <p role="alert" className="absolute top-2 left-2 max-w-[calc(100%-6rem)] rounded-md bg-sunken/90 px-2 py-1 text-xs text-danger">
          {activity.error}
        </p>
      )}
    </li>
  );
}

// Fewer people get bigger tiles; a phone stacks one or two and goes two-wide after that.
function gridClass(count: number) {
  if (count === 1) return 'mx-auto max-w-4xl grid-cols-1';
  if (count === 2) return 'mx-auto max-w-5xl grid-cols-1 sm:grid-cols-2';
  if (count <= 4) return 'mx-auto max-w-5xl grid-cols-2';
  return 'grid-cols-2 md:grid-cols-[repeat(auto-fill,minmax(14rem,1fr))]';
}

// Participant tiles (camera or avatar), one tile per screen share and the running activity; one tile can be focused.
// serverId is null in DM calls, which show usernames.
export function CallStage({
  serverId,
  participants,
  connected,
  activity = null,
  videoOnly = false,
}: {
  serverId: string | null;
  participants: ParticipantView[];
  connected: boolean;
  activity?: StageActivity | null;
  // Skip avatar-only tiles; a stage draws people without video as its own cards.
  videoOnly?: boolean;
}) {
  const voice = useVoice();
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const feeds = connected ? voice.videos : [];

  const items: StageItem[] = [];
  for (const participant of participants) {
    const own = feeds.filter((f) => f.userId === participant.user.id);
    const camera = own.find((f) => f.source === 'camera');
    if (camera || !videoOnly) items.push({ key: `${participant.user.id}:camera`, participant, screen: false, feed: camera });
    const screen = own.find((f) => f.source === 'screen');
    if (screen) items.push({ key: screen.key, participant, screen: true, feed: screen });
  }
  const focused = items.find((item) => item.key === focusKey);
  const activityFocused = !!activity && activity.key === focusKey;
  const watched = focused?.feed?.key ?? null;
  useEffect(() => {
    setWatchedFeed(watched);
    return () => setWatchedFeed(null);
  }, [watched]);
  useEffect(() => syncPopups(feeds), [feeds]);
  // A starting activity takes the stage.
  const activityKey = activity?.key ?? null;
  useEffect(() => {
    if (activityKey) setFocusKey(activityKey);
  }, [activityKey]);
  // Screen shares first, so the wide tiles lead the grid.
  const ordered = [...items.filter((item) => item.screen), ...items.filter((item) => !item.screen)];

  const tile = (item: StageItem, layout: Layout) => (
    <Tile
      serverId={serverId}
      key={item.key}
      item={item}
      layout={layout}
      wide={layout === 'grid' && item.screen && items.length > 1}
      focused={item === focused}
      showVolume={connected && !item.participant.self}
      onFocus={() => setFocusKey(item === focused ? null : item.key)}
    />
  );
  const activityTile = (layout: Layout) =>
    activity && (
      <ActivityTile
        key={activity.key}
        activity={activity}
        layout={layout}
        wide={layout === 'grid'}
        focused={activityFocused}
        onFocus={() => setFocusKey(activityFocused ? null : activity.key)}
      />
    );

  if (!focused && !activityFocused) {
    return (
      <ul className={`my-auto grid w-full gap-2 ${gridClass(items.length + (activity ? 1 : 0))}`}>
        {activityTile('grid')}
        {ordered.map((item) => tile(item, 'grid'))}
      </ul>
    );
  }
  return (
    <div data-spotlight className="flex h-full min-h-60 w-full flex-col gap-2">
      <ul className="flex min-h-0 flex-1">{focused ? tile(focused, 'spotlight') : activityTile('spotlight')}</ul>
      <ul className="flex shrink-0 gap-2 overflow-x-auto pb-1">
        {!activityFocused && activityTile('strip')}
        {ordered.filter((item) => item !== focused).map((item) => tile(item, 'strip'))}
      </ul>
    </div>
  );
}
