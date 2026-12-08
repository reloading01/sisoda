import type { Attachment } from '@sisoda/shared';
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { DownloadIcon, FullscreenIcon, PauseIcon, PipIcon, PlayIcon, VolumeIcon, VolumeOffIcon } from '../voice/icons';

const speeds = [0.5, 1, 1.25, 1.5, 2] as const;

const clock = (seconds: number) => {
  if (!Number.isFinite(seconds)) return '0:00';
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60));
  const ss = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${mm.padStart(2, '0')}:${ss}` : `${mm}:${ss}`;
};

const control = 'flex size-8 shrink-0 items-center justify-center rounded-md text-white/90 hover:bg-white/15 hover:text-white';

// Video attachments with Sisoda's own controls instead of the browser's (which follow the OS language).
export function VideoPlayer({ attachment, preload }: { attachment: Attachment; preload: 'none' | 'metadata' }) {
  const { t } = useTranslation('messageView');
  const frame = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [started, setStarted] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [speed, setSpeed] = useState(1);
  const [speedOpen, setSpeedOpen] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [failure, setFailure] = useState<'play' | 'pip' | null>(null);

  useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement === frame.current);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  const el = () => video.current!;
  const fail = (kind: 'play' | 'pip') => (err: unknown) => {
    // A pause right after play() rejects that play(); nothing went wrong then.
    if (err instanceof DOMException && err.name === 'AbortError') return;
    console.error(kind === 'play' ? 'Video playback failed' : 'Picture in picture failed', err);
    setFailure(kind);
  };
  const toggle = () => {
    setFailure(null);
    if (el().paused) el().play().catch(fail('play'));
    else el().pause();
  };
  const seek = (to: number) => {
    el().currentTime = Math.min(Math.max(0, to), duration || 0);
  };
  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    // iPhone Safari can only put the video element itself in full screen.
    else if (frame.current?.requestFullscreen) void frame.current.requestFullscreen();
    else (el() as HTMLVideoElement & { webkitEnterFullscreen?: () => void }).webkitEnterFullscreen?.();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement) return;
    const handled = { ' ': toggle, k: toggle, f: toggleFullscreen, m: () => (el().muted = !el().muted), ArrowLeft: () => seek(time - 5), ArrowRight: () => seek(time + 5) }[e.key];
    if (!handled) return;
    e.preventDefault();
    handled();
  };

  const progress = duration ? (time / duration) * 100 : 0;
  return (
    <div
      ref={frame}
      tabIndex={0}
      onKeyDown={onKey}
      role="group"
      aria-label={attachment.filename}
      className={`group/video relative overflow-hidden bg-black focus-visible:outline-2 focus-visible:outline-focus ${
        fullscreen ? 'flex size-full items-center justify-center' : 'w-fit max-w-full min-w-[min(20rem,100%)] rounded-md border border-border'
      }`}
    >
      <video
        ref={video}
        src={attachment.url}
        preload={preload}
        playsInline
        onClick={toggle}
        onDoubleClick={toggleFullscreen}
        onPlay={() => {
          setPlaying(true);
          setStarted(true);
        }}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
        onDurationChange={(e) => setDuration(e.currentTarget.duration)}
        onVolumeChange={(e) => {
          setMuted(e.currentTarget.muted);
          setVolume(e.currentTarget.volume);
        }}
        className={`mx-auto block cursor-pointer ${fullscreen ? 'max-h-full max-w-full' : 'max-h-80 max-w-full'}`}
      />
      {failure && (
        <p role="alert" className="absolute inset-x-0 top-0 bg-black/65 px-2 py-1 text-xs text-white">
          {t(failure === 'play' ? 'video.playFailed' : 'video.pipFailed')}
        </p>
      )}
      {!playing && (
        <button
          type="button"
          onClick={toggle}
          aria-label={t('video.play')}
          className="absolute top-1/2 left-1/2 flex size-14 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-black/60 text-white hover:bg-black/75"
        >
          <span className="scale-150">
            <PlayIcon />
          </span>
        </button>
      )}
      <div
        className={`absolute inset-x-0 bottom-0 flex flex-col gap-1 bg-linear-to-t from-black/80 via-black/55 to-transparent px-2 pt-6 pb-1 [text-shadow:0_1px_2px_rgb(0_0_0/0.6)] transition-opacity motion-reduce:transition-none ${
          started && playing ? 'opacity-0 group-hover/video:opacity-100 group-focus-within/video:opacity-100' : 'opacity-100'
        }`}
      >
        <input
          type="range"
          min={0}
          max={duration || 0}
          step={0.1}
          value={time}
          onChange={(e) => seek(Number(e.target.value))}
          aria-label={t('video.seek')}
          aria-valuetext={`${clock(time)} / ${clock(duration)}`}
          style={{ '--progress': `${progress}%` } as CSSProperties}
          className="sis-video-seek w-full"
        />
        <div className="flex items-center gap-0.5 text-xs text-white/90">
          <button type="button" onClick={toggle} aria-label={t(playing ? 'video.pause' : 'video.play')} className={control}>
            {playing ? <PauseIcon /> : <PlayIcon />}
          </button>
          <div className="group/volume flex items-center">
          <button type="button" onClick={() => (el().muted = !muted)} aria-label={t(muted ? 'video.unmute' : 'video.mute')} className={control}>
            {muted || volume === 0 ? <VolumeOffIcon /> : <VolumeIcon />}
          </button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={muted ? 0 : volume}
            onChange={(e) => {
              el().volume = Number(e.target.value);
              el().muted = Number(e.target.value) === 0;
            }}
            aria-label={t('video.volume')}
            className="w-0 opacity-0 transition-[width,opacity] group-focus-within/volume:w-16 group-focus-within/volume:opacity-100 group-hover/volume:w-16 group-hover/volume:opacity-100 motion-reduce:transition-none"
          />
          </div>
          <span className="ml-1.5 whitespace-nowrap tabular-nums">
            {clock(time)} / {clock(duration)}
          </span>
          <span className="flex-1" />
          <div className="relative">
            <button
              type="button"
              onClick={() => setSpeedOpen((open) => !open)}
              aria-label={t('video.speed')}
              aria-expanded={speedOpen}
              className={`${control} w-auto px-1.5 font-semibold tabular-nums`}
            >
              {t('video.speedValue', { speed })}
            </button>
            {speedOpen && (
              <ul role="menu" aria-label={t('video.speed')} className="absolute right-0 bottom-full mb-1 min-w-24 rounded-md border border-border bg-raised py-1 shadow-pop">
                {speeds.map((value) => (
                  <li key={value} role="none">
                    <button
                      type="button"
                      role="menuitemradio"
                      aria-checked={speed === value}
                      onClick={() => {
                        el().playbackRate = value;
                        setSpeed(value);
                        setSpeedOpen(false);
                      }}
                      className={`w-full px-3 py-1 text-left text-sm hover:bg-hover ${speed === value ? 'text-accent' : 'text-text'}`}
                    >
                      {value === 1 ? t('video.normal') : t('video.speedValue', { speed: value })}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {document.pictureInPictureEnabled && (
            <button type="button" onClick={() => void el().requestPictureInPicture().catch(fail('pip'))} aria-label={t('video.pip')} className={control}>
              <PipIcon />
            </button>
          )}
          <a href={attachment.url} download={attachment.filename} aria-label={t('video.download')} className={control}>
            <DownloadIcon />
          </a>
          <button type="button" onClick={toggleFullscreen} aria-label={t(fullscreen ? 'video.exitFullscreen' : 'video.fullscreen')} className={control}>
            <FullscreenIcon />
          </button>
        </div>
      </div>
    </div>
  );
}
