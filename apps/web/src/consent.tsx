import { useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { isDesktop } from './desktop';
import { secondaryButton, Switch } from './ui';

// Caddy fills these from GOOGLE_ADS_ID / GOOGLE_ADS_SIGNUP_LABEL; outside Caddy (vite dev) they stay as template text.
// The desktop app is not a site visit: no ads tag, so no consent banner either.
function meta(name: string, pattern: RegExp) {
  if (isDesktop) return '';
  const value = document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content.trim() ?? '';
  return pattern.test(value) ? value : '';
}
const adsId = meta('sisoda-ads-id', /^AW-\d+$/);
const signupLabel = meta('sisoda-ads-signup', /^[\w-]+$/);

const storageKey = 'sisoda-consent';
// Asked again after this long, as the KVKK cookie guide expects for a lasting choice.
const choiceMaxAgeMs = 365 * 24 * 60 * 60 * 1000;

interface Choice {
  ads: boolean;
  at: number;
}

function readChoice(): Choice | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(storageKey) ?? 'null') as Partial<Choice> | null;
    if (typeof parsed?.ads !== 'boolean' || typeof parsed.at !== 'number' || Date.now() - parsed.at > choiceMaxAgeMs) return null;
    return { ads: parsed.ads, at: parsed.at };
  } catch (err) {
    console.warn('Ignoring a stored consent choice that could not be read', err);
    return null;
  }
}

let choice = readChoice();
let panelOpen = false;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

declare global {
  interface Window {
    dataLayer?: unknown[];
  }
}

let tagLoaded = false;

// Basic consent mode: Google's script is only fetched once ads consent is given, so nothing reaches Google before.
function loadGoogleTag() {
  if (tagLoaded || !adsId) return;
  tagLoaded = true;
  window.dataLayer ??= [];
  gtag('consent', 'default', { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', analytics_storage: 'denied' });
  gtag('consent', 'update', { ad_storage: 'granted', ad_user_data: 'granted', ad_personalization: 'denied', analytics_storage: 'denied' });
  gtag('js', new Date());
  gtag('config', adsId);
  const script = document.createElement('script');
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(adsId)}`;
  document.head.append(script);
}

// gtag.js reads the arguments object itself, not an array copy.
function gtag(...args: unknown[]): void;
function gtag() {
  window.dataLayer?.push(arguments);
}

function save(ads: boolean) {
  const withdrawn = choice?.ads === true && !ads;
  choice = { ads, at: Date.now() };
  localStorage.setItem(storageKey, JSON.stringify(choice));
  panelOpen = false;
  notify();
  if (ads) loadGoogleTag();
  if (withdrawn) {
    // The tag can't be unloaded; drop its cookies and start the page fresh without it.
    for (const cookie of document.cookie.split(';')) {
      const name = cookie.split('=')[0]!.trim();
      if (name.startsWith('_gcl')) {
        for (const domain of ['', location.hostname, `.${location.hostname.split('.').slice(-2).join('.')}`]) {
          document.cookie = `${name}=; Max-Age=0; path=/${domain ? `; domain=${domain}` : ''}`;
        }
      }
    }
    location.reload();
  }
}

if (choice?.ads) loadGoogleTag();

export function openCookiePreferences() {
  panelOpen = true;
  notify();
}

export const adsMeasured = adsId !== '';

// After a successful sign-up; transaction_id keeps a retried call from counting twice.
export function trackSignup(userId: string) {
  if (!tagLoaded || !signupLabel) return;
  gtag('event', 'conversion', { send_to: `${adsId}/${signupLabel}`, transaction_id: userId });
}

function useConsentState() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => (adsId && (choice === null || panelOpen) ? (choice ?? 'unset') : null),
  );
}

// Accept, reject and preferences carry equal weight, as the KVKK cookie guide asks.
export function CookieConsent() {
  const { t } = useTranslation();
  const state = useConsentState();
  const [details, setDetails] = useState(false);
  const [ads, setAds] = useState(false);
  if (state === null) return null;
  const button = `${secondaryButton} flex-1 sm:flex-none`;
  return (
    <section
      aria-label={t('cookies.title')}
      className="fixed inset-x-2 bottom-2 z-50 flex max-w-xl flex-col gap-3 rounded-lg border border-border bg-raised p-4 text-sm shadow-pop sm:inset-x-auto sm:bottom-4 sm:left-4"
    >
      <h2 className="font-semibold">{t('cookies.title')}</h2>
      <p className="text-muted">
        {t('cookies.summary')}{' '}
        <a href="/cookies" className="text-text underline underline-offset-2">
          {t('cookies.policy')}
        </a>
      </p>
      {details && (
        <div className="flex flex-col gap-3 border-t border-border pt-3">
          <Switch label={t('cookies.necessary')} description={t('cookies.necessaryHint')} checked disabled readOnly />
          <Switch
            label={t('cookies.ads')}
            description={t('cookies.adsHint')}
            checked={ads}
            onChange={(e) => setAds(e.target.checked)}
          />
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} onClick={() => save(true)}>
          {t('cookies.acceptAll')}
        </button>
        <button type="button" className={button} onClick={() => save(false)}>
          {t('cookies.rejectAll')}
        </button>
        {details ? (
          <button type="button" className={button} onClick={() => save(ads)}>
            {t('cookies.save')}
          </button>
        ) : (
          <button
            type="button"
            className={button}
            onClick={() => {
              setAds(state !== 'unset' && state.ads);
              setDetails(true);
            }}
          >
            {t('cookies.preferences')}
          </button>
        )}
      </div>
    </section>
  );
}
