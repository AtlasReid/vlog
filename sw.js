const base = new URL(self.registration.scope);
const cachePrefix = `atlas-reid-video-log:${encodeURIComponent(base.href)}:`;
// Keep the page's data-pwa-version in step with the cached assets.
const version = '43';
const cacheName = cachePrefix + version;
const files = [
  'index.html', 'styles.css', 'app.mjs', 'frame.mjs', 'capture.mjs', 'karaoke.mjs',
  'settings.mjs', 'welcome.mjs', 'pwa.mjs', 'harbour.webp',
  'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png',
];
const assetUrls = new Set(files.map(file => new URL(file, base).href));

function refreshShell(cache) {
  return cache.addAll([...assetUrls].map(url => new Request(url, { cache: 'reload' })));
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await refreshShell(cache);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith(cachePrefix) && name !== cacheName) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  const port = event.ports[0];
  const repair = event.data?.type === 'video-log:refresh-offline';
  if (!port || (!repair && event.data?.type !== 'video-log:check-offline')) return;
  event.waitUntil((async () => {
    let ready = false;
    try {
      if (repair || await caches.has(cacheName)) {
        const cache = await caches.open(cacheName);
        if (repair) await refreshShell(cache);
        const cached = new Set((await cache.keys()).map(request => request.url));
        if ([...assetUrls].every(url => cached.has(url))) {
          const page = await cache.match(new URL('index.html', base).href);
          ready = Boolean(page?.ok) && (await page.text()).includes(`data-pwa-version="${version}"`);
        }
      }
    } catch { /* An inaccessible cache cannot be used offline. */ }
    port.postMessage({ type: repair ? 'video-log:refresh-result' : 'video-log:offline-status', scope: base.href, version, ready });
    port.close();
  })());
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== base.origin) return;
  if (request.mode === 'navigate' && url.pathname === base.pathname) {
    url.pathname += 'index.html';
  }
  url.search = '';
  url.hash = '';
  if (!assetUrls.has(url.href)) return;

  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    try {
      const response = await fetch(request, { cache: 'no-cache' });
      if (!response.ok) return await cache.match(url.href) || response;
      if (response.status === 200 && response.type === 'basic' && !response.redirected) {
        event.waitUntil(cache.put(url.href, response.clone()).catch(() => {}));
      }
      return response;
    } catch (error) {
      const cached = await cache.match(url.href);
      if (cached) return cached;
      throw error;
    }
  })());
});
