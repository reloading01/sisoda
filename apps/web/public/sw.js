// Bump on every release that changes this file's caching; activate drops the other versions.
const CACHE = 'sisoda-shell-2026-11-21';
const SHELL = '/';
const STATIC = ['/favicon.png', '/logo.png', '/logo-mark.png'];
const NETWORK_ONLY = ['/api/', '/socket.io/', '/livekit/', '/files/'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll([new Request(SHELL, { cache: 'reload' }), ...STATIC])),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith('sisoda-shell-') && key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'skipWaiting') self.skipWaiting();
});

// Navigations: network first so a deploy shows up at once; offline falls back to the cached shell.
async function navigate(request) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    if (response.ok && !response.redirected) await cache.put(SHELL, response.clone());
    return response;
  } catch (err) {
    const shell = await cache.match(SHELL);
    if (shell) return shell;
    throw err;
  }
}

// Hashed build files never change under the same name.
async function cacheFirst(request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  // Never store an HTML fallback under a script or image URL.
  if (response.ok && !response.headers.get('content-type')?.includes('text/html')) {
    await cache.put(request, response.clone());
  }
  return response;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (NETWORK_ONLY.some((prefix) => url.pathname.startsWith(prefix))) return;
  if (request.mode === 'navigate') event.respondWith(navigate(request));
  else if (url.pathname.startsWith('/assets/') || STATIC.includes(url.pathname)) event.respondWith(cacheFirst(request));
});

// Payloads come from the API's push.ts. Calls stay on screen until handled.
self.addEventListener('push', (event) => {
  const data = event.data?.json();
  if (!data) return;
  const call = data.type === 'call';
  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      tag: data.tag,
      icon: '/icon-192.png',
      badge: '/logo-mark.png',
      data: { url: data.url },
      renotify: call,
      requireInteraction: call,
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url ?? '/app', self.location.origin);
  if (url.origin !== self.location.origin) return;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (windows) => {
      if (windows.length === 0) return self.clients.openWindow(url.href);
      const focused = await windows[0].focus();
      return focused.navigate(url.href).catch(() => self.clients.openWindow(url.href));
    }),
  );
});
