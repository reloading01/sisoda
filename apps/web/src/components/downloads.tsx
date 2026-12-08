import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog, primaryButton, secondaryButton } from '../ui';

export const bigPrimary =
  'inline-flex h-12 items-center justify-center rounded-xl bg-accent px-7 text-base font-semibold text-accent-fg hover:bg-accent-hover';
export const bigSecondary =
  'inline-flex h-12 items-center justify-center rounded-xl border border-field-border/50 bg-raised px-7 text-base font-semibold text-text hover:bg-hover';

type Platform = 'windows' | 'mac' | 'linux' | 'android' | 'ios' | 'other';

function detectPlatform(): Platform {
  const ua = navigator.userAgent;
  if (/android/i.test(ua)) return 'android';
  if (/iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';
  if (/windows/i.test(ua)) return 'windows';
  if (/macintosh|mac os x/i.test(ua)) return 'mac';
  if (/linux|x11/i.test(ua)) return 'linux';
  return 'other';
}

// The desktop builds' version comes from the auto-update feed, so the page never names a stale file.
function useDesktopVersion(feed: 'latest.yml' | 'latest-mac.yml' | 'latest-linux.yml') {
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    fetch(`/desktop/${feed}`)
      .then((res) => (res.ok ? res.text() : ''))
      .then((text) => setVersion(/^version:\s*(\S+)/m.exec(text)?.[1] ?? null))
      .catch((err: unknown) => console.error('Reading the desktop version failed', err));
  }, [feed]);
  return version;
}

function DownloadCard({
  compact,
  platform,
  current,
  title,
  body,
  children,
}: {
  compact: boolean;
  platform: Platform;
  current: Platform;
  title: string;
  body: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const mine = platform === current;
  return (
    <li className={`flex flex-col ${compact ? 'gap-3 rounded-lg border border-border p-4' : 'gap-4 rounded-[1.5rem] bg-surface p-6 sm:p-7'} ${mine ? 'ring-2 ring-accent' : ''}`}>
      <div>
        <h3 className={`flex items-center gap-2 font-bold tracking-tight ${compact ? 'text-base' : 'text-xl'}`}>
          {title}
          {mine && <span className="rounded-full bg-accent-soft px-2 py-0.5 text-xs font-semibold text-accent">{t('landing.download.yours')}</span>}
        </h3>
        <p className={`mt-2 text-muted ${compact ? 'text-sm' : ''}`}>{body}</p>
      </div>
      <div className="mt-auto flex flex-wrap gap-2">{children}</div>
    </li>
  );
}

const APP_STORE_URL = 'https://apps.apple.com/tr/app/sisoda/id6835062689';
const PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=app.sisoda';

// The installers for each platform, the visitor's own first marked; `compact` sizes them for a dialog.
export function DownloadOptions({ compact = false }: { compact?: boolean }) {
  const { t } = useTranslation();
  const version = useDesktopVersion('latest.yml');
  const macVersion = useDesktopVersion('latest-mac.yml');
  const linuxVersion = useDesktopVersion('latest-linux.yml');
  const [platform] = useState(detectPlatform);
  const secondary = compact ? secondaryButton : bigSecondary;
  const button = (current: boolean) => (current ? (compact ? primaryButton : bigPrimary) : secondary);
  const preparing = <p className="text-sm text-faint">{t('landing.download.preparing')}</p>;
  const file = (name: string) => `/desktop/${name}`;
  return (
    <>
      <ul className={compact ? 'grid gap-3 sm:grid-cols-2' : 'mt-10 grid gap-4 md:grid-cols-2'}>
        <DownloadCard compact={compact} platform="windows" current={platform} title="Windows" body={t('landing.download.windows')}>
          {!version && preparing}
          {version && (
            <a href={file(`Sisoda-Setup-${version}.exe`)} className={button(platform === 'windows')} download>
              {t('landing.download.get', { version })}
            </a>
          )}
        </DownloadCard>
        <DownloadCard compact={compact} platform="mac" current={platform} title="macOS" body={t('landing.download.mac')}>
          {!macVersion && preparing}
          {macVersion && (
            <>
              <a href={file(`Sisoda-${macVersion}-arm64.dmg`)} className={button(platform === 'mac')} download>
                {t('landing.download.appleSilicon')}
              </a>
              <a href={file(`Sisoda-${macVersion}-x64.dmg`)} className={secondary} download>
                {t('landing.download.intel')}
              </a>
            </>
          )}
        </DownloadCard>
        <DownloadCard compact={compact} platform="linux" current={platform} title="Linux" body={t('landing.download.linux')}>
          {!linuxVersion && preparing}
          {linuxVersion && (
            <a href={file(`Sisoda-${linuxVersion}-x86_64.AppImage`)} className={button(platform === 'linux')} download>
              {t('landing.download.get', { version: linuxVersion })}
            </a>
          )}
        </DownloadCard>
        <DownloadCard compact={compact} platform="android" current={platform} title="Android" body={t('landing.download.android')}>
          <a href={PLAY_STORE_URL} className={button(platform === 'android')} target="_blank" rel="noreferrer">
            {t('landing.download.playStore')}
          </a>
        </DownloadCard>
        <DownloadCard compact={compact} platform="ios" current={platform} title={t('landing.download.iosTitle')} body={t('landing.download.ios')}>
          <a href={APP_STORE_URL} className={button(platform === 'ios')} target="_blank" rel="noreferrer">
            {t('landing.download.appStore')}
          </a>
        </DownloadCard>
      </ul>
      <p className={compact ? 'text-xs text-muted' : 'mt-6 max-w-3xl text-sm text-muted'}>{t('landing.download.unsigned')}</p>
    </>
  );
}

export function DownloadDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <Dialog title={t('landing.download.title')} onClose={onClose} wide>
      <div className="flex flex-col gap-3">
        <DownloadOptions compact />
      </div>
    </Dialog>
  );
}
