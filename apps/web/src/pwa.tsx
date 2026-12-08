import { useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { primaryButton } from './ui';

let waiting: ServiceWorker | null = null;
const listeners = new Set<() => void>();

function setWaiting(worker: ServiceWorker | null) {
  waiting = worker;
  for (const listener of listeners) listener();
}

function watch(registration: ServiceWorkerRegistration) {
  // Without a controller this is the first install, not an update.
  if (registration.waiting && navigator.serviceWorker.controller) setWaiting(registration.waiting);
  registration.addEventListener('updatefound', () => {
    const worker = registration.installing;
    worker?.addEventListener('statechange', () => {
      if (worker.state === 'installed' && navigator.serviceWorker.controller) setWaiting(worker);
    });
  });
}

// Production only: the dev server's modules must never come from a cache. isSecureContext covers
// https and localhost, the only places browsers allow service workers anyway.
export function registerServiceWorker() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator) || !window.isSecureContext) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').then(watch, (err: unknown) => {
      console.error('Service worker registration failed', err);
    });
  });
}

function reload() {
  if (!waiting) return;
  navigator.serviceWorker.addEventListener('controllerchange', () => window.location.reload(), { once: true });
  waiting.postMessage({ type: 'skipWaiting' });
}

export function UpdateNotice() {
  const { t } = useTranslation();
  const worker = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => waiting,
  );
  if (!worker) return null;
  return (
    <div
      role="status"
      className="fixed inset-x-2 bottom-2 z-50 flex items-center gap-3 rounded-lg border border-border bg-raised px-3 py-2 text-sm sm:inset-x-auto sm:bottom-4 sm:left-4"
    >
      <span>{t('pwa.updateReady')}</span>
      <button type="button" className={`${primaryButton} h-8 px-3 text-sm`} onClick={reload}>
        {t('pwa.reload')}
      </button>
    </div>
  );
}
