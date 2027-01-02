const CACHE = 'hsk-v291';
const SHELL = ['./', './index.html', './app-v290.js', './style.css', './manifest.webmanifest', './icon-192.png', './icon-512.png', './icon-512-maskable.png', './icon-180.png'];

self.addEventListener('install', (event) => {
    event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
    event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

// Network first, so a new deploy shows up on the next load; the cache is only the offline fallback.
self.addEventListener('fetch', (event) => {
    const request = event.request;
    if (request.method !== 'GET') return;
    const url = new URL(request.url);
    if (url.origin !== location.origin) return; // books, videos, Drive: leave them to the network

    // فهرس الصوت بيتغيّر مع كل دفعة جديدة — نجرّبه من الشبكة الأول وبنخزنه للطوارئ.
    if (/\/audio[-.]index3?\.json$/.test(url.pathname)) {
        event.respondWith(
            fetch(new Request(url.href, { cache: "no-store" })).then((response) => {
                if (response.status === 200) {
                    const copy = response.clone();
                    caches.open(CACHE).then((c) => c.put(url.pathname, copy)).catch(() => {});
                }
                return response;
            }).catch(() => caches.match(url.pathname, { ignoreVary: true }))
        );
        return;
    }

    // الحزم ثابتة ومش بتتغير — نخدمها من الكاش، وأول تشغيل بيحمّلها ويخزنها.
    // بنتجاهل الـRange عشان الكاش بيخزن الرد الكامل (206 مش بينفع يتخزن).
    if (/\/audio-\d+\.pack$/.test(url.pathname)) {
        event.respondWith(
            caches.match(url.pathname, { ignoreVary: true }).then((hit) => hit || fetch(new Request(url.href, { cache: "no-store" })).then((response) => {
                if (response.status === 200) {
                    const copy = response.clone();
                    caches.open(CACHE).then((c) => c.put(url.pathname, copy)).catch(() => {});
                }
                return response;
            }))
        );
        return;
    }
    event.respondWith(
        fetch(request).then((response) => {
            const copy = response.clone();
            caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => {});
            return response;
        }).catch(() => caches.match(request).then((hit) => hit || caches.match('./index.html')))
    );
});
