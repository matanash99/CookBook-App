const CACHE_NAME = 'cookbook-shell-v2';
const PRECACHE_URLS = [
    '/views/offline.html',
    '/style.css',
    '/assets/favicon.png',
    '/assets/icon_192.png'
];

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then((cache) => cache.addAll(PRECACHE_URLS))
            .catch(() => {})
            .then(() => self.skipWaiting())
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys()
            .then((keys) => Promise.all(
                keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))
            ))
            .then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (req.method !== 'GET') return;

    const url = new URL(req.url);
    if (url.origin !== self.location.origin) return;

    // Never cache live API responses
    if (url.pathname.startsWith('/api/')) {
        return;
    }

    // Page navigations: network-first, falling back to branded Hebrew offline page
    if (req.mode === 'navigate') {
        event.respondWith(
            fetch(req).catch(() => caches.match('/views/offline.html'))
        );
        return;
    }

    // Immutable media/font assets: cache-first for fast repeat loads
    if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/uploads/')) {
        event.respondWith(
            caches.match(req).then((cached) => {
                if (cached) return cached;
                return fetch(req).then((resp) => {
                    if (resp && resp.ok) {
                        const clone = resp.clone();
                        caches.open(CACHE_NAME).then((cache) => cache.put(req, clone));
                    }
                    return resp;
                });
            })
        );
        return;
    }

    // JS / CSS: network-first so updates land immediately, with cache fallback if offline
    event.respondWith(
        fetch(req)
            .then((resp) => {
                if (resp && resp.ok) {
                    const clone = resp.clone();
                    caches.open(CACHE_NAME).then((cache) => cache.put(req, clone));
                }
                return resp;
            })
            .catch(() => caches.match(req))
    );
});
