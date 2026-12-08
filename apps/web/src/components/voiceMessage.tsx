import { VOICE_MESSAGE_MAX_SECONDS, type Attachment, type AttachmentResponse, type Channel } from '@sisoda/shared';
import i18next from 'i18next';
import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { upload, useCurrentUser } from '../api';
import { deliver, upsertMessage, type ChatMessage } from '../chat';
import { useNow } from '../format';
import { escapeHandledElsewhere, secondaryButton } from '../ui';
import { captureOptions, getPrefs, mediaFailure } from '../voice/audio';
import { MicIcon } from '../voice/icons';

// Chrome and Firefox record Opus in WebM; Safari only records AAC in MP4.
const mimeTypes = ['audio/webm;codecs=opus', 'audio/mp4'];
const maxMs = VOICE_MESSAGE_MAX_SECONDS * 1000;
const minMs = 1000;
// A touch release is followed by a synthetic click that must not start a second recording.
const touchClickWindowMs = 800;

interface Recording {
  hold: boolean;
  outcome: 'send' | 'cancel' | null;
  recorder: MediaRecorder | null;
  startedAt: number;
  maxTimer?: ReturnType<typeof setTimeout>;
  controller?: AbortController;
}

interface Take {
  blob: Blob;
  durationMs: number;
}

type Phase =
  | { kind: 'idle' }
  | { kind: 'starting'; hold: boolean }
  | { kind: 'recording'; hold: boolean; startedAt: number }
  | { kind: 'uploading'; progress: number }
  | { kind: 'error'; message: string; take?: Take };

function clock(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

const toolButton =
  'flex size-8 shrink-0 touch-none items-center justify-center rounded-md select-none transition-colors duration-(--sis-duration-fast) ease-sis hover:text-text disabled:opacity-60 pointer-coarse:size-10';

export function VoiceMessageButton({ channel }: { channel: Pick<Channel, 'id'> }) {
  const { t } = useTranslation(['community', 'voice']);
  const me = useCurrentUser();
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [slideCancel, setSlideCancel] = useState(false);
  const session = useRef<Recording | null>(null);
  const lastTouchUp = useRef(-Infinity);
  const now = useNow(phase.kind === 'recording');
  const busy = phase.kind === 'starting' || phase.kind === 'recording' || phase.kind === 'uploading';

  useEffect(
    () => () => {
      const rec = session.current;
      session.current = null;
      rec?.controller?.abort();
      if (rec?.recorder?.state === 'recording') rec.recorder.stop();
    },
    [],
  );

  useEffect(() => {
    if (!busy) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Escape' || escapeHandledElsewhere(e)) return;
      e.preventDefault();
      cancel();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy]);

  async function start(hold: boolean) {
    if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices) {
      setPhase({ kind: 'error', message: t('voiceMessage.unsupported') });
      return;
    }
    const rec: Recording = { hold, outcome: null, recorder: null, startedAt: 0 };
    session.current = rec;
    setSlideCancel(false);
    setPhase({ kind: 'starting', hold });
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: captureOptions(getPrefs()) });
    } catch (err) {
      if (session.current !== rec) return;
      session.current = null;
      const reason = mediaFailure(err);
      if (reason !== 'denied') console.error('Microphone for a voice message failed', err);
      setPhase({ kind: 'error', message: t(`voice:errors.mic.${reason}`) });
      return;
    }
    if (session.current !== rec) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    const mimeType = mimeTypes.find((type) => MediaRecorder.isTypeSupported(type));
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };
    recorder.onerror = (e) => {
      console.error('Voice message recording failed', e);
      if (session.current !== rec) return;
      rec.outcome = 'cancel';
      session.current = null;
      setPhase({ kind: 'error', message: t('voiceMessage.recordFailed') });
    };
    recorder.onstop = () => {
      stream.getTracks().forEach((track) => track.stop());
      clearTimeout(rec.maxTimer);
      if (session.current !== rec) return;
      const durationMs = Math.min(Date.now() - rec.startedAt, maxMs);
      if (rec.outcome !== 'send') {
        session.current = null;
        setPhase({ kind: 'idle' });
      } else if (durationMs < minMs) {
        session.current = null;
        setPhase({ kind: 'error', message: rec.hold ? t('voiceMessage.holdToRecord') : t('voiceMessage.tooShort') });
      } else {
        void send(rec, { blob: new Blob(chunks, { type: recorder.mimeType }), durationMs });
      }
    };
    rec.recorder = recorder;
    recorder.start();
    rec.startedAt = Date.now();
    rec.maxTimer = setTimeout(() => finish('send'), maxMs);
    setPhase({ kind: 'recording', hold, startedAt: rec.startedAt });
  }

  function finish(outcome: 'send' | 'cancel') {
    const rec = session.current;
    if (!rec || rec.outcome) return;
    rec.outcome = outcome;
    if (rec.recorder?.state === 'recording') {
      rec.recorder.stop();
      return;
    }
    // Released before the microphone was ready (often while the permission prompt was open).
    session.current = null;
    setPhase(outcome === 'send' ? { kind: 'error', message: t('voiceMessage.holdToRecord') } : { kind: 'idle' });
  }

  function cancel() {
    const rec = session.current;
    if (rec?.controller) {
      rec.controller.abort();
      session.current = null;
      setPhase({ kind: 'idle' });
    } else {
      finish('cancel');
    }
  }

  async function send(rec: Recording, take: Take) {
    const controller = new AbortController();
    rec.controller = controller;
    session.current = rec;
    setPhase({ kind: 'uploading', progress: 0 });
    const type = take.blob.type.split(';')[0] || 'audio/webm';
    const extension = type === 'audio/mp4' ? 'm4a' : type.split('/')[1];
    const body = new FormData();
    body.append('file', new File([take.blob], `${t('voiceMessage.filename')}.${extension}`, { type }));
    try {
      const { attachment } = await upload<AttachmentResponse>(
        `/api/channels/${channel.id}/attachments?voice=1&durationMs=${take.durationMs}`,
        body,
        {
          onProgress: (progress) => {
            if (session.current === rec) setPhase({ kind: 'uploading', progress });
          },
          signal: controller.signal,
        },
      );
      if (session.current !== rec) return;
      session.current = null;
      setPhase({ kind: 'idle' });
      const nonce = crypto.randomUUID();
      const message: ChatMessage = {
        id: `local:${nonce}`,
        channelId: channel.id,
        author: { id: me.id, username: me.username, displayName: me.displayName, avatarUrl: me.avatarUrl, bot: me.bot, tag: me.tag },
        content: '',
        createdAt: new Date().toISOString(),
        editedAt: null,
        pinnedAt: null,
        replyTo: null,
        attachments: [attachment],
        reactions: [],
        mentionIds: [],
        mentionRoleIds: [],
        everyoneMention: null,
        embeds: [],
        poll: null,
        thread: null,
        webhook: null,
        richEmbeds: [],
        components: [],
        interaction: null,
        forward: null,
        publishedAt: null,
        crosspost: null,
        sticker: null,
        silent: false,
        suppressEmbeds: false,
        system: null,
        tts: false,
        nonce,
        localState: 'sending',
      };
      upsertMessage(message);
      void deliver(message);
    } catch (err) {
      if (session.current !== rec || (err instanceof DOMException && err.name === 'AbortError')) return;
      session.current = null;
      setPhase({ kind: 'error', message: err instanceof Error ? err.message : String(err), take });
    }
  }

  function retry(take: Take) {
    void send({ hold: false, outcome: 'send', recorder: null, startedAt: 0 }, take);
  }

  function onPointerDown(e: PointerEvent<HTMLButtonElement>) {
    if (e.pointerType === 'mouse' || busy) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    void start(true);
  }

  function releasedOutside(e: PointerEvent<HTMLButtonElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    const slack = rect.width;
    return (
      e.clientX < rect.left - slack ||
      e.clientX > rect.right + slack ||
      e.clientY < rect.top - slack ||
      e.clientY > rect.bottom + slack
    );
  }

  function onPointerUp(e: PointerEvent<HTMLButtonElement>) {
    if (e.pointerType === 'mouse') return;
    lastTouchUp.current = performance.now();
    finish(releasedOutside(e) ? 'cancel' : 'send');
  }

  function onClick() {
    if (performance.now() - lastTouchUp.current < touchClickWindowMs) return;
    if (phase.kind === 'recording' && !phase.hold) finish('send');
    else if (phase.kind === 'idle' || phase.kind === 'error') void start(false);
  }

  const recording = phase.kind === 'recording';
  const hold = (phase.kind === 'recording' || phase.kind === 'starting') && phase.hold;
  const failedTake = phase.kind === 'error' ? phase.take : undefined;

  return (
    <span className="relative flex shrink-0">
      <button
        type="button"
        className={`${toolButton} ${recording ? 'text-danger' : 'text-muted'}`}
        aria-label={t('voiceMessage.record')}
        title={t('voiceMessage.record')}
        aria-pressed={recording}
        disabled={phase.kind === 'uploading'}
        onPointerDown={onPointerDown}
        onPointerMove={(e) => {
          if (hold) setSlideCancel(releasedOutside(e));
        }}
        onPointerUp={onPointerUp}
        onPointerCancel={() => finish('cancel')}
        onContextMenu={(e) => e.preventDefault()}
        onClick={onClick}
      >
        <MicIcon />
      </button>
      {phase.kind !== 'idle' && (
        <div
          role="group"
          aria-label={t('voiceMessage.recorder')}
          className="sis-pop-in fixed inset-x-2 bottom-24 z-30 flex flex-col gap-2 rounded-lg border border-border bg-raised p-3 text-sm shadow-pop [--sis-pop-origin:bottom] sm:absolute sm:inset-x-auto sm:left-0 sm:bottom-full sm:mb-2 sm:w-80"
        >
          {phase.kind === 'starting' && <p role="status">{t('voiceMessage.starting')}</p>}
          {phase.kind === 'recording' && (
            <>
              <div className="flex items-center gap-2">
                <span aria-hidden className="size-2.5 shrink-0 rounded-full bg-danger" />
                <span role="status">{t('voiceMessage.recording')}</span>
                <span className="ml-auto text-text tabular-nums">
                  <span>{clock(now - phase.startedAt)}</span>
                  <span className="text-faint"> / {clock(maxMs)}</span>
                </span>
              </div>
              {phase.hold && (
                <p className={slideCancel ? 'text-danger' : 'text-muted'}>
                  {slideCancel ? t('voiceMessage.releaseToCancel') : t('voiceMessage.holdHint')}
                </p>
              )}
            </>
          )}
          {phase.kind === 'uploading' && (
            <>
              <p role="status">{t('voiceMessage.uploading', { percent: Math.round(phase.progress * 100) })}</p>
              <div
                role="progressbar"
                aria-label={t('voiceMessage.uploadProgress')}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(phase.progress * 100)}
                className="h-1 overflow-hidden rounded-full bg-hover"
              >
                <div className="h-full bg-accent" style={{ width: `${phase.progress * 100}%` }} />
              </div>
            </>
          )}
          {phase.kind === 'error' && (
            <p role="alert" className="text-danger">
              {phase.message}
            </p>
          )}
          {!hold && (
            <div className="flex justify-end gap-2">
              {phase.kind === 'error' ? (
                <>
                  {failedTake && (
                    <button type="button" className={secondaryButton} onClick={() => retry(failedTake)}>
                      {t('voiceMessage.retry')}
                    </button>
                  )}
                  <button type="button" className={secondaryButton} onClick={() => setPhase({ kind: 'idle' })}>
                    {t('voiceMessage.close')}
                  </button>
                </>
              ) : (
                <>
                  <button type="button" className={secondaryButton} onClick={cancel}>
                    {t('voiceMessage.cancel')}
                  </button>
                  {phase.kind === 'recording' && (
                    <button
                      type="button"
                      className="inline-flex h-8 items-center justify-center rounded-md bg-accent px-3 text-sm font-medium text-accent-fg hover:bg-accent-hover"
                      onClick={() => finish('send')}
                    >
                      {t('voiceMessage.send')}
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      )}
    </span>
  );
}

function PlayIcon() {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M7 4.5v15a1 1 0 0 0 1.52.85l12-7.5a1 1 0 0 0 0-1.7l-12-7.5A1 1 0 0 0 7 4.5Z" />
    </svg>
  );
}

function PauseIcon() {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <rect x="5" y="4" width="5" height="16" rx="1" />
      <rect x="14" y="4" width="5" height="16" rx="1" />
    </svg>
  );
}

const rates = [1, 1.5, 2];
// One voice message plays at a time.
let playingAudio: HTMLAudioElement | null = null;

export function VoiceMessagePlayer({ attachment }: { attachment: Attachment }) {
  const { t } = useTranslation('community');
  const audio = useRef<HTMLAudioElement>(null);
  const [paused, setPaused] = useState(true);
  const [position, setPosition] = useState(0);
  const [mediaDuration, setMediaDuration] = useState(0);
  const [rate, setRate] = useState(1);
  const [failed, setFailed] = useState(false);
  // MediaRecorder WebM files report an infinite duration, so the recorded length wins.
  const duration = attachment.durationMs ? attachment.durationMs / 1000 : mediaDuration;
  const rateLabel = `${new Intl.NumberFormat(i18next.language).format(rate)}x`;

  function toggle() {
    const el = audio.current;
    if (!el) return;
    if (!el.paused) return el.pause();
    if (playingAudio && playingAudio !== el) playingAudio.pause();
    playingAudio = el;
    el.play().catch((err: unknown) => {
      console.error('Voice message playback failed', err);
      setFailed(true);
    });
  }

  function cycleRate() {
    const next = rates[(rates.indexOf(rate) + 1) % rates.length]!;
    setRate(next);
    if (audio.current) audio.current.playbackRate = next;
  }

  return (
    <div className="mt-1 flex w-full max-w-sm flex-col gap-1">
      <div
        role="group"
        aria-label={t('voiceMessage.player')}
        className="flex h-12 items-center gap-2 rounded-full bg-text/7 pr-1.5 pl-1.5"
      >
        <button
          type="button"
          aria-label={paused ? t('voiceMessage.play') : t('voiceMessage.pause')}
          title={paused ? t('voiceMessage.play') : t('voiceMessage.pause')}
          onClick={toggle}
          className="flex size-9 shrink-0 items-center justify-center rounded-full bg-accent text-accent-fg transition-colors duration-(--sis-duration-fast) ease-sis hover:bg-accent-hover motion:active:scale-[0.97]"
        >
          {paused ? <PlayIcon /> : <PauseIcon />}
        </button>
        <input
          type="range"
          min={0}
          max={duration || 0}
          step={0.1}
          value={Math.min(position, duration || 0)}
          aria-label={t('voiceMessage.position')}
          aria-valuetext={`${clock(position * 1000)} / ${clock(duration * 1000)}`}
          onChange={(e) => {
            const value = Number(e.target.value);
            setPosition(value);
            if (audio.current) audio.current.currentTime = value;
          }}
          className="h-6 min-w-0 flex-1 accent-accent"
        />
        <span className="shrink-0 text-xs text-muted tabular-nums">
          {clock(position * 1000)} / {clock(duration * 1000)}
        </span>
        <button
          type="button"
          aria-label={t('voiceMessage.speed', { rate: rateLabel })}
          title={t('voiceMessage.speed', { rate: rateLabel })}
          onClick={cycleRate}
          className="h-7 w-10 shrink-0 rounded-full bg-text/7 text-xs font-semibold text-muted tabular-nums transition-colors duration-(--sis-duration-fast) ease-sis hover:bg-text/12 hover:text-text pointer-coarse:h-9"
        >
          {rateLabel}
        </button>
        <audio
          ref={audio}
          src={attachment.url}
          preload="metadata"
          onPlay={() => setPaused(false)}
          onPause={() => setPaused(true)}
          onTimeUpdate={(e) => setPosition(e.currentTarget.currentTime)}
          onLoadedMetadata={(e) => {
            const value = e.currentTarget.duration;
            if (Number.isFinite(value)) setMediaDuration(value);
            e.currentTarget.playbackRate = rate;
          }}
          onEnded={(e) => {
            e.currentTarget.currentTime = 0;
            setPosition(0);
          }}
          onError={() => setFailed(true)}
        />
      </div>
      {failed && (
        <p role="alert" className="text-sm text-danger">
          {t('voiceMessage.loadFailed')}
        </p>
      )}
    </div>
  );
}
