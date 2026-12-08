import type { LocalVideoTrack, Track } from 'livekit-client';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { formatPercent } from '../format';
import { Section } from '../pages/settings';
import { FormError, inputClass, optionCard, secondaryButton, SelectField, Switch } from '../ui';
import { SpeakerIcon } from '../icons';
import {
  cameraBackgrounds,
  cameraQualities,
  captureOptions,
  getPrefs,
  levelWithGain,
  mediaFailure,
  micProcessor,
  outputSelectable,
  screenQualities,
  setPrefs,
  startLevelMeter,
  usePrefs,
  usesDenoiser,
  voiceAudioContext,
  voiceEffects,
  type CameraBackground,
  type MediaFailure,
  type VoiceEffect,
  type VoicePrefs,
} from './audio';
import { applyBackground, backgroundImage, saveCustomBackground, useBackgroundsSupported, useCustomBackground } from './backgrounds';
import { clipsSupported } from './clips';
import { useMicLevel, useVoice } from './connection';
import { MicIcon } from './icons';

export function useDevices(refreshKey: unknown) {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  useEffect(() => {
    let current = true;
    const refresh = () =>
      navigator.mediaDevices
        .enumerateDevices()
        .then((list) => {
          // Chrome adds "default"/"communications" aliases; the empty-id option already stands for the default.
          if (current) setDevices(list.filter((d) => d.deviceId && !['default', 'communications'].includes(d.deviceId)));
        })
        .catch((err: unknown) => console.error('Listing audio devices failed', err));
    void refresh();
    navigator.mediaDevices.addEventListener('devicechange', refresh);
    return () => {
      current = false;
      navigator.mediaDevices.removeEventListener('devicechange', refresh);
    };
  }, [refreshKey]);
  return devices;
}

// The level includes the input gain, so the meter matches what the voice gate hears.
// `loopback` also plays the microphone back on the chosen output, as others would hear it.
export function useMicTest(prefs: VoicePrefs, enabled: boolean, loopback = false) {
  const [level, setLevel] = useState<number | null>(null);
  const [error, setError] = useState<MediaFailure | null>(null);
  const { inputDeviceId, noiseSuppression, autoGainControl, inputGain, outputDeviceId } = prefs;

  // The meter shows the processed signal, so the effect of Sis Perdesi is visible here too.
  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let stop = () => {};
    const ctx = voiceAudioContext();
    const capture = { inputDeviceId, noiseSuppression, autoGainControl };
    const processor = usesDenoiser(capture) ? micProcessor(true, 1) : null;
    navigator.mediaDevices
      .getUserMedia({ audio: captureOptions(capture) })
      .then(async (stream) => {
        const [track] = stream.getAudioTracks();
        if (stopped || !track) return stream.getTracks().forEach((t) => t.stop());
        let stopMeter: () => void;
        try {
          await processor?.init({ kind: 'audio' as Track.Kind.Audio, track, audioContext: ctx });
          stopMeter = await startLevelMeter(ctx, processor?.processedTrack ?? track, setLevel);
        } catch (err) {
          track.stop();
          throw err;
        }
        let playback: AudioNode | null = null;
        if (loopback) {
          if (outputSelectable && outputDeviceId) {
            // Not in TypeScript's DOM types yet; outputSelectable checks that the browser has it.
            await (ctx as AudioContext & { setSinkId(id: string): Promise<void> }).setSinkId(outputDeviceId);
          }
          const gain = ctx.createGain();
          gain.gain.value = inputGain;
          ctx.createMediaStreamSource(new MediaStream([processor?.processedTrack ?? track])).connect(gain).connect(ctx.destination);
          playback = gain;
        }
        stop = () => {
          playback?.disconnect();
          stopMeter();
          void processor?.destroy();
          track.stop();
        };
        if (stopped) stop();
        setError(null);
      })
      .catch((err: unknown) => {
        console.error('Microphone test failed', err);
        if (!stopped) setError(mediaFailure(err));
      });
    return () => {
      stopped = true;
      stop();
      setLevel(null);
      ctx.close().catch((err: unknown) => console.error('Closing the test audio context failed', err));
    };
  }, [enabled, loopback, inputDeviceId, noiseSuppression, autoGainControl, inputGain, outputDeviceId]);

  return { level: level === null ? null : levelWithGain(level, prefs.inputGain), error };
}

// Shows the camera with the chosen background, as others would see it.
export function CameraPreview({ deviceId, onError }: { deviceId: string; onError: (failure: MediaFailure | null) => void }) {
  const { t } = useTranslation('voice');
  const ref = useRef<HTMLVideoElement>(null);
  const track = useRef<LocalVideoTrack | null>(null);
  const { cameraBackground } = usePrefs();
  const custom = useCustomBackground();

  useEffect(() => {
    let stopped = false;
    import('livekit-client')
      .then(({ createLocalVideoTrack }) => createLocalVideoTrack({ deviceId: deviceId || undefined }))
      .then((created) => {
        if (stopped) return created.stop();
        track.current = created;
        if (ref.current) created.attach(ref.current);
        onError(null);
        applyBackground(created, getPrefs().cameraBackground).catch((err: unknown) => console.error('Previewing the background failed', err));
      })
      .catch((err: unknown) => {
        console.error('Camera preview failed', err);
        if (!stopped) onError(mediaFailure(err));
      });
    return () => {
      stopped = true;
      track.current?.stop();
      track.current = null;
    };
  }, [deviceId, onError]);

  useEffect(() => {
    const current = track.current;
    if (current) applyBackground(current, cameraBackground).catch((err: unknown) => console.error('Previewing the background failed', err));
  }, [cameraBackground, custom]);

  return (
    <video
      ref={ref}
      aria-label={t('settings.previewLabel')}
      autoPlay
      playsInline
      muted
      className="aspect-video w-full -scale-x-100 rounded-md border border-border bg-sunken object-cover"
    />
  );
}

const segmentCount = 40;

// The dBFS level, with the voice activity threshold marked when there is one.
export function LevelMeter({
  level,
  threshold,
  segmented,
}: {
  level: number | null;
  threshold: number | null;
  segmented?: boolean;
}) {
  const { t } = useTranslation('voice');
  const value = level ?? -100;
  const above = level !== null && (threshold === null || level >= threshold);
  return (
    <div
      role="meter"
      aria-label={t('settings.level')}
      aria-valuemin={-100}
      aria-valuemax={0}
      aria-valuenow={Math.round(value)}
      className={`relative ${segmented ? 'flex h-6 gap-0.5' : 'h-2 overflow-hidden rounded-sm bg-sunken'}`}
    >
      {segmented ? (
        Array.from({ length: segmentCount }, (_, i) => (
          <span
            key={i}
            className={`min-w-0 flex-1 rounded-xs ${
              value > (i / segmentCount) * 100 - 100 ? (above ? 'bg-success' : 'bg-faint') : 'bg-sunken'
            }`}
          />
        ))
      ) : (
        <div className={`h-full ${above ? 'bg-success' : 'bg-faint'}`} style={{ width: `${value + 100}%` }} />
      )}
      {threshold !== null && <div className="absolute inset-y-0 w-0.5 bg-text" style={{ left: `${threshold + 100}%` }} />}
    </div>
  );
}

// 1 = 100%, from 0 to 200% in 5% steps.
export function VolumeSlider({
  label,
  value,
  onChange,
  max = 2,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  max?: number;
}) {
  const id = useId();
  const percent = Math.round(value * 100);
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="text-sm font-medium text-muted">
          {label}
        </label>
        <span className="font-mono text-xs text-muted">{formatPercent(value)}</span>
      </div>
      <input
        id={id}
        type="range"
        min={0}
        max={max * 100}
        step={5}
        value={percent}
        onChange={(e) => onChange(Number(e.target.value) / 100)}
        className="w-full"
      />
    </div>
  );
}

// Plays the processed microphone back, so an effect can be heard before others hear it.
function useEffectPreview(prefs: VoicePrefs, enabled: boolean) {
  const [error, setError] = useState<MediaFailure | null>(null);
  const { inputDeviceId, noiseSuppression, autoGainControl, inputGain, voiceEffect } = prefs;
  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let stop = () => {};
    const ctx = voiceAudioContext();
    const capture = { inputDeviceId, noiseSuppression, autoGainControl };
    const processor = micProcessor(usesDenoiser(capture), inputGain, voiceEffect);
    navigator.mediaDevices
      .getUserMedia({ audio: captureOptions(capture) })
      .then(async (stream) => {
        const [track] = stream.getAudioTracks();
        if (stopped || !track) return stream.getTracks().forEach((t) => t.stop());
        await processor.init({ kind: 'audio' as Track.Kind.Audio, track, audioContext: ctx });
        const output = ctx.createMediaStreamSource(new MediaStream([processor.processedTrack!]));
        output.connect(ctx.destination);
        stop = () => {
          output.disconnect();
          void processor.destroy();
          track.stop();
        };
        if (stopped) stop();
        setError(null);
      })
      .catch((err: unknown) => {
        console.error('Voice effect preview failed', err);
        if (!stopped) setError(mediaFailure(err));
      });
    return () => {
      stopped = true;
      stop();
      ctx.close().catch((err: unknown) => console.error('Closing the preview audio context failed', err));
    };
  }, [enabled, inputDeviceId, noiseSuppression, autoGainControl, inputGain, voiceEffect]);
  return error;
}

function VoiceEffects({ prefs }: { prefs: VoicePrefs }) {
  const { t } = useTranslation('voice');
  const [listening, setListening] = useState(false);
  const error = useEffectPreview(prefs, listening);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-48 flex-1 sm:max-w-xs">
          <SelectField
            label={t('settings.effect')}
            value={prefs.voiceEffect}
            onChange={(e) => setPrefs({ voiceEffect: e.target.value as VoiceEffect })}
          >
            {voiceEffects.map((effect) => (
              <option key={effect} value={effect}>
                {t(`settings.effectOptions.${effect}`)}
              </option>
            ))}
          </SelectField>
        </div>
        <button type="button" className={secondaryButton} aria-pressed={listening} onClick={() => setListening((on) => !on)}>
          {listening ? t('settings.stopListen') : t('settings.listen')}
        </button>
      </div>
      <p className="text-xs text-faint">{t('settings.effectsHint')}</p>
      {error && <FormError message={t(`errors.mic.${error}`)} />}
    </div>
  );
}

function BackgroundPicker({ value }: { value: CameraBackground }) {
  const { t } = useTranslation('voice');
  const custom = useCustomBackground();
  const file = useRef<HTMLInputElement>(null);
  const [failed, setFailed] = useState(false);
  const supported = useBackgroundsSupported();
  if (supported === null) return <div aria-busy="true" />;
  if (!supported) return <p className="text-sm text-faint">{t('settings.backgroundUnsupported')}</p>;
  const thumbnail = (option: CameraBackground) =>
    option === 'custom'
      ? custom
      : option === 'blur'
        ? backgroundImage('mist')
        : option === 'none'
          ? null
          : backgroundImage(option);
  return (
    <div className="flex flex-col gap-2">
      <div role="radiogroup" aria-label={t('settings.background')} className="grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-7">
        {cameraBackgrounds.map((option) => {
          const image = thumbnail(option);
          const selected = value === option;
          const missing = option === 'custom' && !custom;
          return (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => (missing ? file.current?.click() : setPrefs({ cameraBackground: option }))}
              className={`flex flex-col gap-1 rounded-md p-1 text-left text-xs ${selected ? 'outline-2 outline-accent' : 'outline-1 outline-border hover:outline-muted'}`}
            >
              <span className="flex aspect-video w-full items-center justify-center overflow-hidden rounded-sm bg-sunken text-lg text-faint">
                {image ? <img src={image} alt="" className={`size-full object-cover ${option === 'blur' ? 'scale-110 blur-sm' : ''}`} /> : missing ? '+' : '–'}
              </span>
              <span className="truncate text-muted">{t(`settings.backgroundOptions.${option}`)}</span>
            </button>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={secondaryButton} onClick={() => file.current?.click()}>
          {t('settings.backgroundUpload')}
        </button>
        <span className="text-xs text-faint">{t('settings.backgroundUploadHint')}</span>
      </div>
      <input
        ref={file}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        onChange={(e) => {
          const picked = e.target.files?.[0];
          e.target.value = '';
          if (!picked) return;
          setFailed(false);
          saveCustomBackground(picked)
            .then(() => setPrefs({ cameraBackground: 'custom' }))
            .catch((err: unknown) => {
              console.error('Saving the camera background failed', err);
              setFailed(true);
            });
        }}
      />
      <p className="text-xs text-faint">{t('settings.backgroundHint')}</p>
      {failed && <FormError message={t('settings.backgroundUploadFailed')} />}
    </div>
  );
}

function ShortcutButton({ value, onChange }: { value: VoicePrefs['pttKey']; onChange: (key: VoicePrefs['pttKey']) => void }) {
  const { t } = useTranslation('voice');
  const [capturing, setCapturing] = useState(false);
  const id = useId();

  useEffect(() => {
    if (!capturing) return;
    // Capture phase so the key never reaches the push-to-talk handler or the focused button.
    function onKeyDown(e: KeyboardEvent) {
      e.preventDefault();
      e.stopPropagation();
      setCapturing(false);
      if (e.key === 'Escape') return;
      const label = e.code === 'Space' ? t('settings.space') : e.key.length === 1 ? e.key.toLocaleUpperCase('tr-TR') : e.key;
      onChange({ code: e.code, label });
    }
    const cancel = () => setCapturing(false);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', cancel);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('blur', cancel);
    };
  }, [capturing, onChange, t]);

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium text-muted">
        {t('settings.shortcut')}
      </label>
      <button
        id={id}
        type="button"
        className={`${secondaryButton} w-fit min-w-32 font-mono`}
        onClick={() => setCapturing(true)}
        onBlur={() => setCapturing(false)}
      >
        {capturing ? t('settings.pressKey') : value.label || t('settings.backquote')}
      </button>
      <p className="text-xs text-faint">{t('settings.shortcutHint')}</p>
    </div>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-4 border-t border-border pt-6 first:border-t-0 first:pt-0">
      <h3 className="font-semibold">{title}</h3>
      {children}
    </div>
  );
}

function DeviceSelect({
  icon,
  label,
  value,
  devices,
  unnamed,
  onChange,
}: {
  icon: ReactNode;
  label: string;
  value: string;
  devices: MediaDeviceInfo[];
  unnamed: (n: number) => string;
  onChange: (deviceId: string) => void;
}) {
  const { t } = useTranslation('voice');
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="flex items-center gap-1.5 text-sm font-medium text-muted">
        <span className="text-faint">{icon}</span>
        {label}
      </label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className={inputClass}>
        <option value="">{t('settings.defaultDevice')}</option>
        {devices.map((d, i) => (
          <option key={d.deviceId} value={d.deviceId}>
            {d.label || unnamed(i + 1)}
          </option>
        ))}
      </select>
    </div>
  );
}

export function VoiceSettings() {
  const { t } = useTranslation('voice');
  const prefs = usePrefs();
  const voice = useVoice();
  const liveLevel = useMicLevel();
  const [testing, setTesting] = useState(false);
  // Outside a call the meter runs whenever this page is open, like the sensitivity bar needs; in a call
  // the room's own meter is shown instead.
  const test = useMicTest(prefs, testing || voice.status === 'idle', testing);
  const [previewing, setPreviewing] = useState(false);
  const [cameraError, setCameraError] = useState<MediaFailure | null>(null);
  const devices = useDevices(`${test.level !== null}${previewing}${voice.status}`);
  const cameras = devices.filter((d) => d.kind === 'videoinput');
  const inputs = devices.filter((d) => d.kind === 'audioinput');
  const outputs = devices.filter((d) => d.kind === 'audiooutput');
  const threshold = prefs.mode === 'vad' && !prefs.autoThreshold ? prefs.threshold : null;

  return (
    <Section title={t('settings.title')}>
      <div className="flex flex-col gap-6">
        <Group title={t('settings.audio')}>
          <div className="grid gap-x-3 gap-y-4 sm:grid-cols-2">
            <DeviceSelect
              icon={<MicIcon size={16} />}
              label={t('settings.input')}
              value={prefs.inputDeviceId}
              devices={inputs}
              unnamed={(n) => t('settings.unnamedInput', { n })}
              onChange={(inputDeviceId) => setPrefs({ inputDeviceId })}
            />
            {outputSelectable ? (
              <DeviceSelect
                icon={<SpeakerIcon />}
                label={t('settings.output')}
                value={prefs.outputDeviceId}
                devices={outputs}
                unnamed={(n) => t('settings.unnamedOutput', { n })}
                onChange={(outputDeviceId) => setPrefs({ outputDeviceId })}
              />
            ) : (
              <div className="flex flex-col gap-1.5">
                <span className="flex items-center gap-1.5 text-sm font-medium text-muted">
                  <span className="text-faint">
                    <SpeakerIcon />
                  </span>
                  {t('settings.output')}
                </span>
                <p className="text-sm text-faint">{t('settings.outputUnsupported')}</p>
              </div>
            )}
            <VolumeSlider label={t('settings.inputVolume')} value={prefs.inputGain} onChange={(inputGain) => setPrefs({ inputGain })} />
            <VolumeSlider
              label={t('settings.outputVolume')}
              value={prefs.outputVolume}
              onChange={(outputVolume) => setPrefs({ outputVolume })}
            />
          </div>
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-3">
              <button type="button" className={`${secondaryButton} shrink-0 whitespace-nowrap`} onClick={() => setTesting((on) => !on)}>
                {testing ? t('settings.stopTest') : t('settings.test')}
              </button>
              <div className="min-w-0 flex-1">
                <LevelMeter level={test.level} threshold={threshold} segmented />
              </div>
            </div>
            {!testing && <p className="text-xs text-faint">{t('settings.testHint')}</p>}
            {test.error && <FormError message={t(`errors.mic.${test.error}`)} />}
          </div>
        </Group>

        <Group title={t('settings.mode')}>
          <div role="radiogroup" aria-label={t('settings.mode')} className="flex flex-col gap-2">
            {(['vad', 'ptt'] as const).map((mode) => (
              <label key={mode} className={optionCard}>
                <input
                  type="radio"
                  name="voice-mode"
                  checked={prefs.mode === mode}
                  onChange={() => setPrefs({ mode })}
                  className="shrink-0 accent-accent"
                />
                <span className="min-w-0">
                  <span className="block font-medium text-text">{t(`settings.${mode}`)}</span>
                  <span className="block text-xs text-faint">{t(`settings.${mode}Hint`)}</span>
                </span>
              </label>
            ))}
          </div>
          {prefs.mode === 'vad' ? (
            <div className="flex flex-col gap-1.5">
              <Switch
                label={t('settings.autoSensitivity')}
                description={t('settings.autoSensitivityHint')}
                checked={prefs.autoThreshold}
                onChange={(e) => setPrefs({ autoThreshold: e.target.checked })}
              />
              {prefs.autoThreshold ? (
                <LevelMeter level={test.level ?? liveLevel} threshold={null} />
              ) : (
                <>
                  <label htmlFor="voice-sensitivity" className="text-sm font-medium text-muted">
                    {t('settings.sensitivity')}
                  </label>
                  <div className="flex items-center gap-3">
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <LevelMeter level={test.level ?? liveLevel} threshold={threshold} />
                      <input
                        id="voice-sensitivity"
                        type="range"
                        min={-100}
                        max={0}
                        value={prefs.threshold}
                        onChange={(e) => setPrefs({ threshold: Number(e.target.value) })}
                        className="w-full"
                      />
                    </div>
                    <span className="w-14 shrink-0 text-right font-mono text-sm text-muted">{prefs.threshold} dB</span>
                  </div>
                  <p className="text-xs text-faint">{t('settings.sensitivityHint')}</p>
                </>
              )}
            </div>
          ) : (
            <ShortcutButton value={prefs.pttKey} onChange={(pttKey) => setPrefs({ pttKey })} />
          )}
        </Group>

        <Group title={t('settings.effects')}>
          <VoiceEffects prefs={prefs} />
        </Group>

        <Group title={t('settings.ducking')}>
          <p className="-mt-2 text-xs text-faint">{t('settings.duckingHint')}</p>
          <div className="max-w-sm">
            <VolumeSlider label={t('settings.duckAmount')} value={prefs.duckAmount} max={1} onChange={(duckAmount) => setPrefs({ duckAmount })} />
          </div>
          <Switch
            label={t('settings.duckWhenISpeak')}
            description={t('settings.duckWhenISpeakHint')}
            checked={prefs.duckWhenISpeak}
            onChange={(e) => setPrefs({ duckWhenISpeak: e.target.checked })}
          />
          <Switch
            label={t('settings.duckWhenOthersSpeak')}
            description={t('settings.duckWhenOthersSpeakHint')}
            checked={prefs.duckWhenOthersSpeak}
            onChange={(e) => setPrefs({ duckWhenOthersSpeak: e.target.checked })}
          />
        </Group>

        <Group title={t('settings.processing')}>
          <div className="flex flex-col gap-4">
            <Switch
              label={t('settings.denoiser')}
              description={t('settings.denoiserHint')}
              checked={prefs.noiseSuppression}
              onChange={(e) => setPrefs({ noiseSuppression: e.target.checked })}
            />
            <Switch
              label={t('settings.autoGainControl')}
              description={t('settings.autoGainControlHint')}
              checked={prefs.autoGainControl}
              onChange={(e) => setPrefs({ autoGainControl: e.target.checked })}
            />
          </div>
        </Group>

        <Group title={t('settings.video')}>
          <div className="grid gap-3 sm:grid-cols-2">
            <SelectField
              label={t('settings.camera')}
              value={prefs.videoDeviceId}
              onChange={(e) => setPrefs({ videoDeviceId: e.target.value })}
            >
              <option value="">{t('settings.defaultDevice')}</option>
              {cameras.map((d, i) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label || t('settings.unnamedCamera', { n: i + 1 })}
                </option>
              ))}
            </SelectField>
            <SelectField
              label={t('settings.cameraQuality')}
              value={prefs.cameraQuality}
              onChange={(e) => setPrefs({ cameraQuality: e.target.value as VoicePrefs['cameraQuality'] })}
            >
              {cameraQualities.map((quality) => (
                <option key={quality} value={quality}>
                  {t(`cameraQuality.${quality}`)}
                </option>
              ))}
            </SelectField>
          </div>
          <div className="flex flex-col items-start gap-2">
            <button
              type="button"
              className={secondaryButton}
              onClick={() => {
                setPreviewing((on) => !on);
                setCameraError(null);
              }}
            >
              {previewing ? t('settings.stopPreview') : t('settings.preview')}
            </button>
            {previewing && (
              <div className="max-w-80">
                <CameraPreview deviceId={prefs.videoDeviceId} onError={setCameraError} />
              </div>
            )}
            {cameraError && <FormError message={t(`errors.camera.${cameraError}`)} />}
          </div>
          <Switch
            label={t('settings.cameraPreview')}
            description={t('settings.cameraPreviewHint')}
            checked={prefs.cameraPreview}
            onChange={(e) => setPrefs({ cameraPreview: e.target.checked })}
          />
        </Group>

        <Group title={t('settings.background')}>
          <BackgroundPicker value={prefs.cameraBackground} />
        </Group>

        <Group title={t('settings.screen')}>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <SelectField
                label={t('settings.screenQuality')}
                value={prefs.screenQuality}
                onChange={(e) => setPrefs({ screenQuality: e.target.value as VoicePrefs['screenQuality'] })}
              >
                {screenQualities.map((quality) => (
                  <option key={quality} value={quality}>
                    {t(`screenQuality.${quality}`)}
                  </option>
                ))}
              </SelectField>
              <p className="text-xs text-faint">{t('settings.screenQualityHint')}</p>
            </div>
          </div>
          <p className="text-xs text-faint">{t('settings.screenAudioHint')}</p>
        </Group>

        <Group title={t('settings.clips')}>
          {clipsSupported ? (
            <Switch
              label={t('settings.clipsEnabled')}
              description={t('settings.clipsEnabledHint')}
              checked={prefs.clipsEnabled}
              onChange={(e) => setPrefs({ clipsEnabled: e.target.checked })}
            />
          ) : (
            <p className="text-sm text-faint">{t('settings.clipsUnsupported')}</p>
          )}
        </Group>

        <Group title={t('soundboard.title', { ns: 'expressions' })}>
          <Switch
            label={t('soundboard.mute', { ns: 'expressions' })}
            description={t('soundboard.muteHint', { ns: 'expressions' })}
            checked={prefs.soundboardMuted}
            onChange={(e) => setPrefs({ soundboardMuted: e.target.checked })}
          />
        </Group>
      </div>
    </Section>
  );
}
