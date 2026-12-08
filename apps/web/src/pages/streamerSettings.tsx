import { useTranslation } from 'react-i18next';
import { isDesktop } from '../desktop';
import { setStreamerPrefs, streamerMode, useStreamerMode } from '../streamer';
import { groupCard, secondaryButton, Switch } from '../ui';
import { Section, switchRow } from './settings';

export function StreamerSettings() {
  const { t } = useTranslation();
  const mode = useStreamerMode();
  return (
    <Section title={t('streamer.title')} description={t('streamer.description')}>
      <div className={groupCard}>
        <div className={switchRow}>
          <Switch label={t('streamer.enabled')} checked={mode.enabled} onChange={(e) => setStreamerPrefs({ enabled: e.target.checked })} />
        </div>
        {isDesktop && (
          <div className={switchRow}>
            <Switch
              label={t('streamer.auto')}
              description={mode.streamingApp ? t('streamer.autoRunning') : t('streamer.autoHint')}
              checked={mode.auto}
              onChange={(e) => setStreamerPrefs({ auto: e.target.checked })}
            />
          </div>
        )}
      </div>
      {!isDesktop && <p className="-mt-3 text-xs text-faint">{t('streamer.autoDesktopOnly')}</p>}
      <Section title={t('streamer.options')} sub>
        <div className={groupCard}>
          <div className={switchRow}>
            <Switch
              label={t('streamer.hidePersonal')}
              description={t('streamer.hidePersonalHint')}
              checked={mode.hidePersonal}
              onChange={(e) => setStreamerPrefs({ hidePersonal: e.target.checked })}
            />
          </div>
          <div className={switchRow}>
            <Switch
              label={t('streamer.hideInvites')}
              description={t('streamer.hideInvitesHint')}
              checked={mode.hideInvites}
              onChange={(e) => setStreamerPrefs({ hideInvites: e.target.checked })}
            />
          </div>
          <div className={switchRow}>
            <Switch
              label={t('streamer.muteSounds')}
              description={t('streamer.muteSoundsHint')}
              checked={mode.muteSounds}
              onChange={(e) => setStreamerPrefs({ muteSounds: e.target.checked })}
            />
          </div>
          <div className={switchRow}>
            <Switch
              label={t('streamer.muteNotifications')}
              description={t('streamer.muteNotificationsHint')}
              checked={mode.muteNotifications}
              onChange={(e) => setStreamerPrefs({ muteNotifications: e.target.checked })}
            />
          </div>
        </div>
      </Section>
    </Section>
  );
}

// Turning it off while a streaming app keeps it on also stops the automatic switch, or it would stay on.
function turnOffStreamerMode() {
  const mode = streamerMode();
  setStreamerPrefs({ enabled: false, ...(mode.auto && mode.streamingApp ? { auto: false } : {}) });
}

// A slim bar over the app while streamer mode is on, so it is never on by surprise.
export function StreamerModeBar() {
  const { t } = useTranslation();
  const mode = useStreamerMode();
  if (!mode.active) return null;
  return (
    <p role="status" className="flex shrink-0 items-center justify-center gap-3 bg-raised px-4 py-1 text-sm text-muted">
      <span className="truncate">{mode.enabled ? t('streamer.bar') : t('streamer.barAuto')}</span>
      <button type="button" className={`${secondaryButton} h-6 px-2 text-xs`} onClick={turnOffStreamerMode}>
        {t('streamer.turnOff')}
      </button>
    </p>
  );
}
