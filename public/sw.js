const CACHE_VERSION = 'tududi-v1';
const API_CACHE = 'tududi-api-v1';
const SYNC_QUEUE = 'tududi-sync-queue';

// Set via SESSION_UPDATE message from the client after login.
// Used to tag queued mutations and detect cross-principal replays.
let sessionUserId = null;

const STATIC_ASSETS = [
    '/',
    '/manifest.json',
    '/favicon.ico',
    '/apple-touch-icon.png',
    '/icon-logo.png',
];

// ─── Install ────────────────────────────────────────────────────────────────

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_VERSION).then((cache) => cache.addAll(STATIC_ASSETS))
    );
    self.skipWaiting();
});

// ─── Activate ───────────────────────────────────────────────────────────────

self.addEventListener('activate', (event) => {
    event.waitUntil(activateWorker());
});

// ─── Message handler ─────────────────────────────────────────────────────────

self.addEventListener('message', (event) => {
    const { type, sessionId } = event.data || {};

    if (type === 'SKIP_WAITING') {
        self.skipWaiting();
        return;
    }
    if (type === 'SESSION_UPDATE') {
        sessionUserId = sessionId || null;
        return;
    }
    if (type === 'CLEAR_CACHE') {
        event.waitUntil(clearUserData());
        return;
    }
});

async function clearUserData() {
    sessionUserId = null;
    await caches.delete(API_CACHE);
    await purgeQueue();
}

async function purgeQueue() {
    const db = await openQueueDb();
    const tx = db.transaction(SYNC_QUEUE, 'readwrite');
    tx.objectStore(SYNC_QUEUE).clear();
    return new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
    });
}

function isPlannerRequestUrl(value) {
    try {
        const rawUrl = typeof value === 'string' ? value : value?.url;
        if (typeof rawUrl !== 'string') return false;
        const pathname = new URL(
            rawUrl,
            self.location.origin
        ).pathname.toLowerCase();
        return (
            pathname === '/api/planner' || pathname.startsWith('/api/planner/')
        );
    } catch {
        return false;
    }
}

function plannerOfflineResponse(method) {
    const isRead = method === 'GET' || method === 'HEAD';
    const code = isRead ? 'OFFLINE_READ_UNAVAILABLE' : 'OFFLINE_WRITE_DISABLED';
    return new Response(JSON.stringify({ code }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
    });
}

async function handlePlannerRequest(request) {
    try {
        return await fetch(request, { cache: 'no-store' });
    } catch {
        return plannerOfflineResponse(request.method);
    }
}

function transactionDone(tx) {
    return new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
    });
}

async function readQueuedEntries(db) {
    const tx = db.transaction(SYNC_QUEUE, 'readonly');
    const done = transactionDone(tx);
    const entries = await idbAll(tx.objectStore(SYNC_QUEUE));
    await done;
    return entries;
}

async function deleteQueuedEntry(db, id) {
    const tx = db.transaction(SYNC_QUEUE, 'readwrite');
    const done = transactionDone(tx);
    tx.objectStore(SYNC_QUEUE).delete(id);
    await done;
}

async function purgePlannerQueueEntries() {
    const db = await openQueueDb();
    const entries = await readQueuedEntries(db);
    for (const entry of entries) {
        if (isPlannerRequestUrl(entry.url)) {
            await deleteQueuedEntry(db, entry.id);
        }
    }
}

async function deleteCachedPlannerResponses(cacheNames) {
    for (const cacheName of cacheNames) {
        const cache = await caches.open(cacheName);
        const requests = await cache.keys();
        await Promise.all(
            requests
                .filter((request) => isPlannerRequestUrl(request))
                .map((request) => cache.delete(request))
        );
    }
}

async function activateWorker() {
    const initialNames = await caches.keys();
    const obsoleteNames = initialNames.filter(
        (key) => key !== CACHE_VERSION && key !== API_CACHE
    );
    await Promise.all(obsoleteNames.map((key) => caches.delete(key)));

    const retainedNames = await caches.keys();
    await deleteCachedPlannerResponses(retainedNames);
    await purgePlannerQueueEntries();
    await self.clients.claim();
}

// ─── Fetch ───────────────────────────────────────────────────────────────────

self.addEventListener('fetch', (event) => {
    const { request } = event;
    const url = new URL(request.url);

    if (url.origin !== self.location.origin) return;

    // Locale dictionaries must follow the running application version.
    // A cache-first response can retain English defaults after an update.
    if (request.method === 'GET' && /\/locales\/[^/]+\/[^/]+\.json$/.test(url.pathname)) {
        event.respondWith(
            fetch(request, { cache: 'no-store' }).catch(() => caches.match(request))
        );
        return;
    }

    if (url.pathname === '/api/notifications' || url.pathname.startsWith('/api/notifications/')) {
        event.respondWith(handlePlannerRequest(request));
        return;
    }
    if (isPlannerRequestUrl(request)) {
        event.respondWith(handlePlannerRequest(request));
        return;
    }

    if (url.pathname.startsWith('/api/')) {
        if (request.method === 'GET') {
            event.respondWith(handleApiGet(request));
        } else {
            event.respondWith(handleApiMutation(request));
        }
        return;
    }

    if (request.mode === 'navigate') {
        event.respondWith(
            fetch(request).catch(() =>
                caches.match('/').then((cached) => cached || fetch(request))
            )
        );
        return;
    }

    event.respondWith(
        caches.match(request).then(
            (cached) =>
                cached ||
                fetch(request).then((response) => {
                    if (response.ok && response.type !== 'opaque') {
                        const clone = response.clone();
                        caches
                            .open(CACHE_VERSION)
                            .then((cache) => cache.put(request, clone));
                    }
                    return response;
                })
        )
    );
});

// ─── API GET: network-first, stale cache fallback ────────────────────────────

async function handleApiGet(request) {
    try {
        const response = await fetch(request);

        // A 401 means the session expired or a different user is now active.
        // Clear cached data so the next user cannot see stale responses.
        if (response.status === 401 || response.status === 403) {
            clearUserData().then(() => {
                self.clients
                    .matchAll({ type: 'window' })
                    .then((clients) =>
                        clients.forEach((client) =>
                            client.postMessage({ type: 'AUTH_EXPIRED' })
                        )
                    );
            });
            return response;
        }

        if (response.ok) {
            const cache = await caches.open(API_CACHE);
            cache.put(request, response.clone());
        }
        return response;
    } catch {
        const cached = await caches.match(request, { cacheName: API_CACHE });
        if (cached) return cached;
        return new Response(
            JSON.stringify({ error: 'Offline', offline: true }),
            {
                status: 503,
                headers: { 'Content-Type': 'application/json' },
            }
        );
    }
}

// ─── API Mutations: queue when offline, replay on sync ───────────────────────

async function handleApiMutation(request) {
    try {
        return await fetch(request);
    } catch {
        await queueRequest(request);
        return new Response(JSON.stringify({ queued: true, offline: true }), {
            status: 202,
            headers: { 'Content-Type': 'application/json' },
        });
    }
}

// Sensitive headers that must not be persisted; the browser re-attaches
// session cookies automatically when replaying via fetch().
const SENSITIVE_HEADERS = new Set([
    'authorization',
    'cookie',
    'cookie2',
    'x-auth-token',
]);

async function queueRequest(request) {
    const body = await request.text().catch(() => '');

    const safeHeaders = {};
    for (const [k, v] of request.headers.entries()) {
        if (!SENSITIVE_HEADERS.has(k.toLowerCase())) {
            safeHeaders[k] = v;
        }
    }

    const entry = {
        url: request.url,
        method: request.method,
        headers: safeHeaders,
        body,
        sessionId: sessionUserId,
        timestamp: Date.now(),
    };

    const db = await openQueueDb();
    const tx = db.transaction(SYNC_QUEUE, 'readwrite');
    tx.objectStore(SYNC_QUEUE).add(entry);

    if ('sync' in self.registration) {
        await self.registration.sync.register('tududi-sync');
    }
}

// ─── Background Sync ─────────────────────────────────────────────────────────

self.addEventListener('sync', (event) => {
    if (event.tag === 'tududi-sync') {
        event.waitUntil(replayQueuedRequests());
    }
});

function reminderBody(localStart) {
    const time = localStart.slice(11, 16);
    const start = Date.parse(localStart);
    const now = Date.now();
    const minute = 60000;
    const day = 1440 * minute;

    // Compare calendar dates in the planner's clock, even when travelling.
    // When the device matches the event zone, account for a DST change too.
    const wallTime = Date.parse(localStart.replace(/[+-]\d\d:\d\d$/, 'Z'));
    const offset = wallTime - start;
    const nowOffset =
        -new Date(start).getTimezoneOffset() * minute === offset
            ? -new Date(now).getTimezoneOffset() * minute
            : offset;
    const days = Math.floor(wallTime / day) - Math.floor((now + nowOffset) / day);
    let remaining = Math.ceil((start - now) / minute);
    if (days <= 0 && remaining <= 10) return time;

    const ru = /^ru\b/i.test(self.navigator?.language || 'ru');
    const relative = new Intl.RelativeTimeFormat(ru ? 'ru' : 'en', {
        numeric: days === 1 ? 'auto' : 'always',
    });
    let when;
    if (days > 0) {
        when = relative.format(days, 'day');
    } else {
        // A short delivery delay should not turn two hours into 1 h 58 min.
        if (remaining % 60 >= 55) remaining += 60 - (remaining % 60);
        const hours = Math.floor(remaining / 60);
        const minutes = remaining % 60;
        if (!hours) when = relative.format(minutes, 'minute');
        else if (!minutes) when = relative.format(hours, 'hour');
        else when = ru
            ? `через ${hours} ч ${minutes} мин`
            : `in ${hours} h ${minutes} min`;
    }
    return when[0].toUpperCase() + when.slice(1) + (ru ? ' в ' : ' at ') + time;
}

self.addEventListener('push', (event) => {
    let payload;
    try {
        payload = event.data.json();
    } catch {
        return;
    }
    const allowed = [
        'block_uid',
        'title',
        'local_start',
        'deep_link',
        'reminder_for_start_at',
    ];
    const uuid =
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const instant =
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?(?:Z|[+-]\d{2}:\d{2})$/;
    const expectedLink =
        payload && uuid.test(payload.block_uid || '')
            ? `/calendar?block=${encodeURIComponent(payload.block_uid)}`
            : '';
    if (
        !payload ||
        typeof payload !== 'object' ||
        Array.isArray(payload) ||
        Object.keys(payload).sort().join(',') !== allowed.sort().join(',') ||
        !uuid.test(payload.block_uid) ||
        typeof payload.title !== 'string' ||
        payload.title.length < 1 ||
        payload.title.length > 120 ||
        typeof payload.local_start !== 'string' ||
        !instant.test(payload.local_start) ||
        !Number.isFinite(Date.parse(payload.local_start)) ||
        typeof payload.reminder_for_start_at !== 'string' ||
        !instant.test(payload.reminder_for_start_at) ||
        !Number.isFinite(Date.parse(payload.reminder_for_start_at)) ||
        payload.deep_link !== expectedLink
    )
        return;
    event.waitUntil(
        self.registration.showNotification(payload.title, {
            body: reminderBody(payload.local_start),
            tag: `life-planner:${payload.block_uid}:${payload.reminder_for_start_at}`,
            data: { deep_link: payload.deep_link },
        })
    );
});

self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    event.waitUntil(
        self.clients
            .matchAll({ type: 'window', includeUncontrolled: true })
            .then(async (windows) => {
                const deepLink = event.notification.data?.deep_link;
                if (
                    !/^\/calendar\?block=[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
                        deepLink || ''
                    )
                )
                    return;
                const target = new URL(deepLink, self.location.origin);
                if (target.origin !== self.location.origin) return;
                const targetUrl = target.toString();
                const existing = windows.find(
                    (client) =>
                        new URL(client.url).origin === self.location.origin
                );
                if (existing) {
                    try {
                        await existing.focus();
                    } catch {
                        // A denied focus must not prevent validated navigation.
                    }
                    return existing.navigate(targetUrl);
                }
                return self.clients.openWindow(targetUrl);
            })
    );
});

async function replayQueuedRequests() {
    const db = await openQueueDb();
    const entries = await readQueuedEntries(db);

    for (const entry of entries) {
        if (isPlannerRequestUrl(entry.url)) {
            await deleteQueuedEntry(db, entry.id);
            continue;
        }

        // Drop entries queued by a different user — never replay another
        // principal's mutations under the current session.
        if (
            entry.sessionId !== null &&
            sessionUserId !== null &&
            entry.sessionId !== sessionUserId
        ) {
            await deleteQueuedEntry(db, entry.id);
            continue;
        }

        try {
            const response = await fetch(entry.url, {
                method: entry.method,
                headers: entry.headers,
                body: entry.body || undefined,
            });
            if (response.ok) {
                await deleteQueuedEntry(db, entry.id);
            }
        } catch {
            // Ordinary mutations retain the v1.4.1 retry-on-next-sync behavior.
        }
    }

    const clients = await self.clients.matchAll({ type: 'window' });
    clients.forEach((client) => client.postMessage({ type: 'SYNC_COMPLETE' }));
}

// ─── IndexedDB helpers ───────────────────────────────────────────────────────

function openQueueDb() {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open('tududi-offline', 1);
        req.onupgradeneeded = (e) => {
            const db = e.target.result;
            if (!db.objectStoreNames.contains(SYNC_QUEUE)) {
                db.createObjectStore(SYNC_QUEUE, {
                    keyPath: 'id',
                    autoIncrement: true,
                });
            }
        };
        req.onsuccess = (e) => resolve(e.target.result);
        req.onerror = () => reject(req.error);
    });
}

function idbAll(store) {
    return new Promise((resolve, reject) => {
        const req = store.getAll();
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}
