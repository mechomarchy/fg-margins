const CACHE_NAME = 'fg-margins-v15';
const CORE_ASSETS = [
  './',
  './index.html',
  './styles.css?v=15',
  './app.js?v=15',
  './engine.js',
  './dispersion-chart.js',
  './explore-studio.js',
  './data.js',
  './sync.js',
  './bridge.js',
  './manifest.json?v=15',
  './icons/icon.svg?v=15',
  './icons/icon-192.png?v=15',
  './icons/icon-512.png?v=15',
  './icons/icon-maskable-512.png?v=15',
  './icons/apple-touch-icon.png?v=15',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(CORE_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.status === 200 && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req).then((c) => c || caches.match('./index.html')))
  );
});
