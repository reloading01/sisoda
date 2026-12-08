import { startTransition, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { desktop, type DesktopSettings as Settings, type DesktopSettingsChange, type PushToTalkState, type PushToTalkStatus, type UpdateState } from '../desktop';
import { FormError, groupCard, groupRow, primaryButton, secondaryButton, Switch } from '../ui';
import { ChevronIcon } from '../icons';
import { onPrefsChange, usePrefs } from '../voice/audio';
import { OpenSettings, Section, SettingsLink, switchRow } from './settings';

function useUpdateState() {
  const [state, setState] = useState<UpdateState | null>(null);
  useEffect(() => {
    if (!desktop) return;
    void desktop.getUpdateState().then(setState);
    return desktop.onUpdateState(setState);
  }, []);
  return state;
}

// Re-read when the voice prefs change the key and when the user comes back from System Settings.
function usePushToTalkState() {
  const [state, setState] = useState<PushToTalkState | null>(null);
  useEffect(() => {
    if (!desktop) return;
    const refresh = () => void desktop!.getPushToTalkState().then(setState);
    refresh();
    window.addEventListener('focus', refresh);
    // voice/connection.ts subscribed first, so its new key reaches the desktop app before this read.
    const unsubscribe = onPrefsChange(refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      unsubscribe();
    };
  }, []);
  return state;
}

const statusDot: Record<PushToTalkStatus, string> = {
  on: 'bg-success',
  off: 'bg-field-border',
  'needs-permission': 'bg-warning',
  'unsupported-key': 'bg-warning',
  unavailable: 'bg-danger',
};

function PushToTalkSection() {
  const { t } = useTranslation();
  const { t: tv } = useTranslation('voice');
  const state = usePushToTalkState();
  const prefs = usePrefs();
  if (!state) return null;
  return (
    <Section title={t('desktop.ptt')} description={t('desktop.pttHint')} sub>
      <dl className="grid max-w-md grid-cols-[auto_1fr] items-center gap-x-6 gap-y-3 text-sm">
        <dt className="text-muted">{t('desktop.pttKey')}</dt>
        <dd>
          <kbd className="rounded-sm border border-border bg-raised px-1.5 py-0.5 font-mono text-xs">
            {prefs.pttKey.label || tv('settings.backquote')}
          </kbd>
        </dd>
        {state.accessibility !== null && (
          <>
            <dt className="text-muted">{t('desktop.accessibility')}</dt>
            <dd className="flex items-center gap-2">
              <span aria-hidden className={`size-2 rounded-full ${state.accessibility ? 'bg-success' : 'bg-warning'}`} />
              {state.accessibility ? t('desktop.accessibilityGranted') : t('desktop.accessibilityMissing')}
            </dd>
          </>
        )}
      </dl>
      <p className="flex max-w-md items-start gap-2 text-sm" role="status">
        <span aria-hidden className={`mt-1.5 size-2 shrink-0 rounded-full ${statusDot[state.status]}`} />
        {t(`desktop.pttStatus.${state.status}`)}
      </p>
      <div className="flex flex-wrap gap-2">
        {state.accessibility === false && (
          <button type="button" className={primaryButton} onClick={() => desktop?.openAccessibilitySettings()}>
            {t('desktop.openAccessibility')}
          </button>
        )}
        <SettingsLink section="voice" className={secondaryButton}>
          {t('desktop.voiceSettings')}
        </SettingsLink>
      </div>
    </Section>
  );
}

function UpdateSection() {
  const { t } = useTranslation();
  const state = useUpdateState();
  if (!desktop || !state) return null;
  const values = 'version' in state ? { version: state.version, percent: 'percent' in state ? state.percent : 0 } : {};
  return (
    <Section title={t('desktop.about')} sub>
      <div className="flex max-w-md flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium">{t('desktop.version', { version: desktop.version })}</p>
          {state.state !== 'idle' && (
            <p role="status" className="mt-0.5 text-xs text-faint">
              {t(`desktop.update.${state.state}`, values)}
            </p>
          )}
        </div>
        {state.state === 'ready' || state.state === 'available' ? (
          <button type="button" className={primaryButton} onClick={() => desktop?.installUpdate()}>
            {state.state === 'ready' ? t('desktop.installReady') : t('desktop.installAvailable')}
          </button>
        ) : (
          <button
            type="button"
            className={secondaryButton}
            disabled={state.state === 'unsupported' || state.state === 'checking' || state.state === 'downloading'}
            onClick={() => void desktop?.checkForUpdates()}
          >
            {t('desktop.checkUpdates')}
          </button>
        )}
      </div>
    </Section>
  );
}

export function DesktopSettings() {
  const { t } = useTranslation();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void desktop?.getSettings().then(setSettings);
  }, []);

  if (!desktop) return <OpenSettings section="profile" />;
  if (!settings) return null;
  const platform = desktop.platform === 'darwin' ? 'darwin' : 'other';

  function change(patch: DesktopSettingsChange) {
    setError(null);
    desktop!.updateSettings(patch).then(setSettings, (err: unknown) => {
      console.error('Changing desktop settings failed', err);
      setError(err instanceof Error ? err.message : String(err));
    });
  }

  return (
    <Section title={t('desktop.title')} description={t('desktop.description')}>
      <Section title={t('desktop.startup')} sub>
        <div className={groupCard}>
          {settings.launchAtLogin !== null && (
            <>
              <div className={switchRow}>
                <Switch
                  label={t('desktop.launchAtLogin')}
                  description={t('desktop.launchAtLoginHint')}
                  checked={settings.launchAtLogin}
                  onChange={(e) => change({ launchAtLogin: e.target.checked })}
                />
              </div>
              <div className={switchRow}>
                <Switch
                  label={t('desktop.startHidden')}
                  description={t(`desktop.startHiddenHint_${platform}`)}
                  checked={settings.startHidden}
                  disabled={!settings.launchAtLogin}
                  onChange={(e) => change({ startHidden: e.target.checked })}
                />
              </div>
            </>
          )}
          <div className={switchRow}>
            <Switch
              label={t('desktop.closeToTray')}
              description={t(`desktop.closeToTrayHint_${platform}`)}
              checked={settings.closeToTray}
              onChange={(e) => change({ closeToTray: e.target.checked })}
            />
          </div>
        </div>
        <FormError message={error} />
      </Section>
      <PushToTalkSection />
      <Section title={t('desktop.overlay')} description={t('desktop.overlayHint')} sub>
        <div className={groupCard}>
          <div className={switchRow}>
            <Switch
              label={t('desktop.overlayEnabled')}
              description={t('desktop.overlayKey', { key: hotkeyLabel(settings.overlayHotkey, desktop.platform) })}
              checked={settings.overlay}
              onChange={(e) => change({ overlay: e.target.checked })}
            />
          </div>
        </div>
        <p className="text-xs text-faint">{t('desktop.overlayLimit')}</p>
      </Section>
      <Section title={t('desktop.performance')} sub>
        <div className={groupCard}>
          <div className={switchRow}>
            <Switch
              label={t('desktop.hardwareAcceleration')}
              description={t('desktop.hardwareAccelerationHint')}
              checked={settings.hardwareAcceleration}
              onChange={(e) => change({ hardwareAcceleration: e.target.checked })}
            />
          </div>
          {settings.hardwareAcceleration !== settings.hardwareAccelerationActive && (
            <div role="status" className={`${groupRow} flex-wrap justify-between`}>
              <span className="text-muted">{t('desktop.restartNeeded')}</span>
              <button type="button" className={`${primaryButton} h-8 px-3`} onClick={() => desktop?.relaunch()}>
                {t('desktop.restartNow')}
              </button>
            </div>
          )}
        </div>
      </Section>
      <UpdateSection />
    </Section>
  );
}

// Electron's accelerator, written the way the keyboard labels it.
function hotkeyLabel(accelerator: string, platform: string) {
  return accelerator.replace('CommandOrControl', platform === 'darwin' ? '⌘' : 'Ctrl').replaceAll('+', ' + ');
}

interface NavigationLike extends EventTarget {
  canGoBack: boolean;
  canGoForward: boolean;
}

// The window has no browser buttons, so the title bar gets back and forward (they follow the app's history).
export function DesktopNavButtons() {
  const { t } = useTranslation();
  const navigation = (window as { navigation?: NavigationLike }).navigation;
  const [state, setState] = useState({ back: false, forward: false });
  useEffect(() => {
    if (!desktop || !navigation) return;
    // A transition: an urgent render here would run before the router has taken the new location.
    const sync = () => startTransition(() => setState({ back: navigation.canGoBack, forward: navigation.canGoForward }));
    sync();
    navigation.addEventListener('currententrychange', sync);
    return () => navigation.removeEventListener('currententrychange', sync);
  }, [navigation]);
  if (!desktop) return null;
  const button = 'flex size-6 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-text disabled:opacity-40 disabled:hover:bg-transparent';
  return (
    <div className="absolute top-1 left-13 flex gap-0.5 in-data-[platform=darwin]:left-20">
      <button type="button" className={button} aria-label={t('desktop.back')} title={t('desktop.back')} disabled={!state.back} onClick={() => history.back()}>
        <span className="flex rotate-90">
          <ChevronIcon open />
        </span>
      </button>
      <button type="button" className={button} aria-label={t('desktop.forward')} title={t('desktop.forward')} disabled={!state.forward} onClick={() => history.forward()}>
        <span className="flex -rotate-90">
          <ChevronIcon open />
        </span>
      </button>
    </div>
  );
}

// Shown over the app once an update is waiting; the settings page offers the same button.
export function DesktopUpdateNotice() {
  const { t } = useTranslation();
  const state = useUpdateState();
  const [dismissed, setDismissed] = useState<string | null>(null);
  if (!state || (state.state !== 'ready' && state.state !== 'available') || dismissed === state.version) return null;
  return (
    <div
      role="status"
      className="fixed inset-x-2 bottom-2 z-50 flex items-center gap-3 rounded-lg border border-border bg-raised px-3 py-2 text-sm shadow-pop sm:inset-x-auto sm:bottom-4 sm:left-4"
    >
      <span>{t(state.state === 'ready' ? 'desktop.noticeReady' : 'desktop.noticeAvailable', { version: state.version })}</span>
      <button type="button" className={`${secondaryButton} h-8 px-3 text-sm`} onClick={() => setDismissed(state.version)}>
        {t('desktop.later')}
      </button>
      <button type="button" className={`${primaryButton} h-8 px-3 text-sm`} onClick={() => desktop?.installUpdate()}>
        {state.state === 'ready' ? t('desktop.installReady') : t('desktop.installAvailable')}
      </button>
    </div>
  );
}
