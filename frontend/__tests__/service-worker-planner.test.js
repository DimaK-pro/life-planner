/** @jest-environment node */
/* eslint-disable @typescript-eslint/no-require-imports */
/* global require, __dirname, jest, test, expect */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ORIGIN = 'https://planner.example';
const PLANNER_URL = `${ORIGIN}/api/planner/changes/apply`;
const ORDINARY_URL = `${ORIGIN}/api/tasks`;

function fakeIndexedDb(initialEntries, trace) {
    let entries = initialEntries.slice();
    let nextId =
        Math.max(0, ...entries.map((entry) => Number(entry.id) || 0)) + 1;
    const deletedIds = [];

    const db = {
        objectStoreNames: {
            contains: (name) => name === 'tududi-sync-queue',
        },
        createObjectStore: jest.fn(),
        transaction: jest.fn((_name, mode) => {
            trace.push(`queue-transaction:${mode}`);
            const tx = {
                oncomplete: null,
                onerror: null,
                error: null,
                pending: 0,
                closed: false,
            };
            const finish = () =>
                setTimeout(() => {
                    if (tx.pending !== 0 || tx.closed) return;
                    tx.closed = true;
                    if (tx.oncomplete) tx.oncomplete();
                }, 0);
            const request = (producer) => {
                tx.pending += 1;
                const req = {
                    onsuccess: null,
                    onerror: null,
                    result: undefined,
                    error: null,
                };
                setTimeout(() => {
                    try {
                        req.result = producer();
                        if (req.onsuccess) req.onsuccess({ target: req });
                    } catch (error) {
                        req.error = error;
                        tx.error = error;
                        if (req.onerror) req.onerror();
                        if (tx.onerror) tx.onerror();
                    } finally {
                        tx.pending -= 1;
                        finish();
                    }
                }, 0);
                return req;
            };
            const store = {
                getAll: () => request(() => entries.slice()),
                delete: (id) =>
                    request(() => {
                        entries = entries.filter((entry) => entry.id !== id);
                        deletedIds.push(id);
                        trace.push(`queue-delete:${id}`);
                        return undefined;
                    }),
                add: (entry) =>
                    request(() => {
                        const stored = { ...entry, id: nextId++ };
                        entries.push(stored);
                        trace.push(`queue-add:${stored.id}`);
                        return stored.id;
                    }),
                clear: () =>
                    request(() => {
                        entries = [];
                        trace.push('queue-clear');
                    }),
            };
            tx.objectStore = jest.fn(() => store);
            finish();
            return tx;
        }),
    };

    const indexedDB = {
        open: jest.fn(() => {
            trace.push('queue-open');
            const req = {
                onsuccess: null,
                onerror: null,
                onupgradeneeded: null,
                error: null,
            };
            setTimeout(() => {
                if (req.onsuccess) {
                    req.onsuccess({ target: { result: db } });
                }
            }, 0);
            return req;
        }),
    };

    return {
        indexedDB,
        entries: () => entries.map((entry) => ({ ...entry })),
        deletedIds,
    };
}

function fakeCaches(seed, trace) {
    const stores = new Map();
    const deletedNames = new Set();

    for (const [name, rows] of Object.entries(seed)) {
        stores.set(
            name,
            new Map(
                rows.map(([url, body]) => [
                    url,
                    new Response(body, {
                        status: 200,
                        headers: { 'Content-Type': 'application/json' },
                    }),
                ])
            )
        );
    }

    const cacheFor = (name) => ({
        keys: jest.fn(async () =>
            [...stores.get(name).keys()].map((url) => new Request(url))
        ),
        delete: jest.fn(async (request) => {
            const url = typeof request === 'string' ? request : request.url;
            trace.push(`cache-entry-delete:${name}:${url}`);
            return stores.get(name).delete(url);
        }),
        put: jest.fn(async (request, response) => {
            const url = typeof request === 'string' ? request : request.url;
            stores.get(name).set(url, response.clone());
        }),
        addAll: jest.fn(async () => undefined),
    });
    const opened = new Map();
    const caches = {
        keys: jest.fn(async () => [...stores.keys()]),
        open: jest.fn(async (name) => {
            trace.push(`cache-open:${name}`);
            if (deletedNames.has(name)) {
                throw new Error(`OPENED_DELETED_CACHE:${name}`);
            }
            if (!stores.has(name)) stores.set(name, new Map());
            if (!opened.has(name)) opened.set(name, cacheFor(name));
            return opened.get(name);
        }),
        delete: jest.fn(async (name) => {
            trace.push(`cache-delete-start:${name}`);
            await new Promise((resolve) => setTimeout(resolve, 1));
            deletedNames.add(name);
            const deleted = stores.delete(name);
            trace.push(`cache-delete-end:${name}`);
            return deleted;
        }),
        match: jest.fn(async (request) => {
            const url =
                typeof request === 'string'
                    ? new URL(request, ORIGIN).href
                    : request.url;
            for (const store of stores.values()) {
                if (store.has(url)) return store.get(url).clone();
            }
            return undefined;
        }),
    };

    return {
        caches,
        has: (name, url) => stores.get(name)?.has(url) || false,
        names: () => [...stores.keys()],
    };
}

function createPlannerWorkerHarness({
    listeners,
    fetchImpl,
    trace,
    cacheHarness,
    idbHarness,
}) {
    const shownNotifications = [];
    const openWindow = jest.fn().mockResolvedValue(undefined);
    const self = {
        location: { origin: ORIGIN },
        registration: {
            sync: { register: jest.fn().mockResolvedValue(undefined) },
            showNotification: jest.fn(async (title, options) => {
                shownNotifications.push({ title, ...options });
            }),
        },
        clients: {
            claim: jest.fn(async () => {
                trace.push('clients-claim-start');
                await new Promise((resolve) => setTimeout(resolve, 5));
                trace.push('clients-claim-end');
            }),
            matchAll: jest.fn().mockResolvedValue([]),
            openWindow,
        },
        skipWaiting: jest.fn(),
        addEventListener: jest.fn((type, listener) =>
            listeners.set(type, listener)
        ),
    };
    return {
        listeners,
        self,
        fetchImpl,
        trace,
        shownNotifications,
        openWindow,
        ...cacheHarness,
        ...idbHarness,
    };
}

function loadWorker({
    fetchImpl = jest.fn(),
    queueEntries = [],
    cacheSeed = {},
} = {}) {
    const listeners = new Map();
    const trace = [];
    const cacheHarness = fakeCaches(
        {
            'tududi-v1': [],
            'tududi-api-v1': [],
            ...cacheSeed,
        },
        trace
    );
    const idbHarness = fakeIndexedDb(queueEntries, trace);
    const worker = createPlannerWorkerHarness({
        listeners,
        fetchImpl,
        trace,
        cacheHarness,
        idbHarness,
    });
    const { self } = worker;
    const filename = path.resolve(__dirname, '../../public/sw.js');

    vm.runInNewContext(
        fs.readFileSync(filename, 'utf8'),
        {
            self,
            caches: cacheHarness.caches,
            fetch: fetchImpl,
            indexedDB: idbHarness.indexedDB,
            URL,
            Request,
            Response,
            Headers,
            Promise,
            JSON,
            Date,
            setTimeout,
            clearTimeout,
            console,
        },
        { filename }
    );

    return worker;
}

async function dispatchFetch(listener, request) {
    let responsePromise;
    listener({
        request,
        respondWith(value) {
            responsePromise = Promise.resolve(value);
        },
    });
    if (!responsePromise) throw new Error('FETCH_NOT_HANDLED');
    return responsePromise;
}

async function dispatchWait(listener, event = {}) {
    const waits = [];
    listener({
        ...event,
        waitUntil(value) {
            waits.push(Promise.resolve(value));
        },
    });
    await Promise.all(waits);
}

async function dispatchPush(listener, payload) {
    await dispatchWait(listener, { data: { json: () => payload } });
}

async function dispatchNotificationClick(listener, deepLink) {
    const close = jest.fn();
    await dispatchWait(listener, {
        notification: { data: { deep_link: deepLink }, close },
    });
    return close;
}

const queueRow = (id, url, overrides = {}) => ({
    id,
    url,
    method: 'POST',
    headers: {},
    body: '',
    sessionId: null,
    timestamp: 1,
    ...overrides,
});

test('registers the fetch, sync, and activate entry points', () => {
    const harness = loadWorker();
    for (const type of ['fetch', 'sync', 'activate']) {
        expect(typeof harness.listeners.get(type)).toBe('function');
    }
});

test('final worker registers exactly one fetch and activate path plus push/click', () => {
    const harness = loadWorker();
    for (const type of [
        'fetch',
        'sync',
        'activate',
        'push',
        'notificationclick',
    ]) {
        expect(typeof harness.listeners.get(type)).toBe('function');
    }
    expect(
        harness.self.addEventListener.mock.calls.filter(
            ([type]) => type === 'fetch'
        )
    ).toHaveLength(1);
    expect(
        harness.self.addEventListener.mock.calls.filter(
            ([type]) => type === 'activate'
        )
    ).toHaveLength(1);
});

test('ordinary push only shows the title and start time, and invalid payload is inert', async () => {
    const harness = loadWorker();
    const uid = '00000000-0000-4000-8000-0000000000f5';
    const payload = {
        block_uid: uid,
        title: 'Focus',
        local_start: '2026-09-01T09:00:00+03:00',
        deep_link: `/calendar?block=${uid}`,
        reminder_for_start_at: '2026-09-01T09:00:00+03:00',
    };

    const now = jest.spyOn(Date, 'now').mockReturnValue(
        Date.parse('2026-09-01T05:50:00Z')
    );
    try {
        await dispatchPush(harness.listeners.get('push'), payload);
    } finally {
        now.mockRestore();
    }
    expect(harness.shownNotifications).toEqual([
        {
            title: 'Focus',
            body: '09:00',
            tag: `life-planner:${uid}:2026-09-01T09:00:00+03:00`,
            data: { deep_link: `/calendar?block=${uid}` },
        },
    ]);
    await dispatchPush(harness.listeners.get('push'), {
        ...payload,
        secret: 'forbidden',
    });
    expect(harness.shownNotifications).toHaveLength(1);
});

test.each([
    ['2026-12-30T14:00:00Z', '2026-12-30T19:00:00+03:00', 'Через 2 часа в 19:00'],
    ['2026-12-30T14:03:20Z', '2026-12-30T19:00:00+03:00', 'Через 2 часа в 19:00'],
    ['2026-12-30T14:30:00Z', '2026-12-30T19:00:00+03:00', 'Через 1 ч 30 мин в 19:00'],
    ['2026-12-30T15:39:00Z', '2026-12-30T19:00:00+03:00', 'Через 21 минуту в 19:00'],
    ['2026-12-30T16:00:00Z', '2026-12-31T19:00:00+03:00', 'Завтра в 19:00'],
    ['2026-12-30T20:55:00Z', '2026-12-30T21:05:00Z', '21:05'],
    ['2026-12-30T20:55:00Z', '2026-12-31T00:05:00+03:00', 'Завтра в 00:05'],
    ['2026-12-31T03:30:00Z', '2026-12-31T00:30:00-04:00', 'Завтра в 00:30'],
    ['2026-12-31T16:00:00Z', '2027-01-02T19:00:00+03:00', 'Через 2 дня в 19:00'],
    ['2026-12-31T16:00:00Z', '2027-01-05T19:00:00+03:00', 'Через 5 дней в 19:00'],
    ['2026-12-31T16:02:00Z', '2026-12-31T19:00:00+03:00', '19:00'],
    ['2026-12-30T14:00:00Z', '2026-12-30T19:00:00+03:00', 'In 2 hours at 19:00', 'en-US'],
])('push received at %s for %s shows %s', async (received, start, body, language = 'ru-RU') => {
    const harness = loadWorker();
    harness.self.navigator = { language };
    const uid = '00000000-0000-4000-8000-0000000000f5';
    const now = jest.spyOn(Date, 'now').mockReturnValue(Date.parse(received));
    try {
        await dispatchPush(harness.listeners.get('push'), {
            block_uid: uid,
            title: 'Focus',
            local_start: start,
            deep_link: `/calendar?block=${uid}`,
            reminder_for_start_at: new Date(start).toISOString(),
        });
        expect(harness.shownNotifications).toHaveLength(1);
        expect(harness.shownNotifications[0]).toMatchObject({ title: 'Focus', body });
    } finally {
        now.mockRestore();
    }
});

test('notificationclick still navigates exactly once when native client focus is denied', async () => {
    const uid = '00000000-0000-4000-8000-0000000000f5';
    const harness = loadWorker();
    const focus = jest
        .fn()
        .mockRejectedValue(new Error('Not allowed to focus a window.'));
    const navigate = jest.fn().mockResolvedValue(undefined);
    harness.self.clients.matchAll.mockResolvedValue([
        { url: `${ORIGIN}/today`, focus, navigate },
    ]);
    const close = await dispatchNotificationClick(
        harness.listeners.get('notificationclick'),
        `/calendar?block=${uid}`
    );
    expect(focus).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith(`${ORIGIN}/calendar?block=${uid}`);
    expect(focus.mock.invocationCallOrder[0]).toBeLessThan(
        navigate.mock.invocationCallOrder[0]
    );
    expect(close).toHaveBeenCalledTimes(1);
    expect(harness.openWindow).not.toHaveBeenCalled();
    expect(harness.fetchImpl).not.toHaveBeenCalled();
    expect(harness.caches.open).not.toHaveBeenCalled();
    expect(harness.indexedDB.open).not.toHaveBeenCalled();
});

test('notificationclick waits for successful focus before navigating the exact target', async () => {
    const uid = '00000000-0000-4000-8000-0000000000f5';
    const harness = loadWorker();
    const order = [];
    const focus = jest.fn(async () => {
        order.push('focus');
        await Promise.resolve();
        order.push('focused');
    });
    const navigate = jest.fn(async () => order.push('navigate'));
    harness.self.clients.matchAll.mockResolvedValue([
        { url: `${ORIGIN}/today`, focus, navigate },
    ]);
    await dispatchNotificationClick(
        harness.listeners.get('notificationclick'),
        `/calendar?block=${uid}`
    );
    expect(order).toEqual(['focus', 'focused', 'navigate']);
    expect(focus).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith(`${ORIGIN}/calendar?block=${uid}`);
    expect(harness.openWindow).not.toHaveBeenCalled();
});

test.each([false, true])(
    'notificationclick does not swallow navigation rejection when focus is denied=%p',
    async (denied) => {
        const uid = '00000000-0000-4000-8000-0000000000f5';
        const harness = loadWorker();
        const error = new Error('Navigation failed');
        const focus = denied
            ? jest.fn().mockRejectedValue(new Error('Focus denied'))
            : jest.fn().mockResolvedValue(undefined);
        const navigate = jest.fn().mockRejectedValue(error);
        harness.self.clients.matchAll.mockResolvedValue([
            { url: `${ORIGIN}/today`, focus, navigate },
        ]);
        await expect(
            dispatchNotificationClick(
                harness.listeners.get('notificationclick'),
                `/calendar?block=${uid}`
            )
        ).rejects.toBe(error);
        expect(focus).toHaveBeenCalledTimes(1);
        expect(navigate).toHaveBeenCalledTimes(1);
        expect(harness.openWindow).not.toHaveBeenCalled();
    }
);

test.each([
    undefined,
    null,
    '/calendar?block=not-a-uuid',
    '/calendar?block=00000000-0000-1000-8000-0000000000f5',
    '/calendar?block=00000000-0000-4000-8000-0000000000f5&outcome=done',
    '/calendar?block=00000000-0000-4000-8000-0000000000f5#extra',
    '/tasks?block=00000000-0000-4000-8000-0000000000f5',
    `${ORIGIN}/calendar?block=00000000-0000-4000-8000-0000000000f5`,
    'https://evil.test/calendar?block=00000000-0000-4000-8000-0000000000f5',
    '//evil.test/calendar?block=00000000-0000-4000-8000-0000000000f5',
])(
    'invalid notification target %p never focuses or navigates a window',
    async (link) => {
        const harness = loadWorker();
        const focus = jest.fn();
        const navigate = jest.fn();
        harness.self.clients.matchAll.mockResolvedValue([
            { url: `${ORIGIN}/today`, focus, navigate },
        ]);
        await dispatchNotificationClick(
            harness.listeners.get('notificationclick'),
            link
        );
        expect(focus).not.toHaveBeenCalled();
        expect(navigate).not.toHaveBeenCalled();
        expect(harness.openWindow).not.toHaveBeenCalled();
        expect(harness.fetchImpl).not.toHaveBeenCalled();
        expect(harness.caches.open).not.toHaveBeenCalled();
        expect(harness.indexedDB.open).not.toHaveBeenCalled();
    }
);

test('actual notificationclick opens exact same-origin Calendar and performs zero network/cache/queue writes', async () => {
    const harness = loadWorker();
    const uid = '00000000-0000-4000-8000-0000000000f5';
    const link = `/calendar?block=${uid}`;
    const close = await dispatchNotificationClick(
        harness.listeners.get('notificationclick'),
        link
    );

    expect(close).toHaveBeenCalledTimes(1);
    expect(harness.openWindow).toHaveBeenCalledWith(`${ORIGIN}${link}`);
    expect(harness.fetchImpl).not.toHaveBeenCalled();
    expect(harness.indexedDB.open).not.toHaveBeenCalled();
    expect(harness.caches.open).not.toHaveBeenCalled();
    await dispatchNotificationClick(
        harness.listeners.get('notificationclick'),
        'https://evil.test/calendar'
    );
    expect(harness.openWindow).toHaveBeenCalledTimes(1);
});

test('manifest never declares notification permission', () => {
    const manifest = JSON.parse(
        fs.readFileSync(
            path.resolve(__dirname, '../../public/manifest.json'),
            'utf8'
        )
    );
    expect(manifest.permissions ?? []).not.toContain('notifications');
    expect(manifest.optional_permissions ?? []).not.toContain('notifications');
});

test.each([
    ['GET', 'OFFLINE_READ_UNAVAILABLE'],
    ['HEAD', 'OFFLINE_READ_UNAVAILABLE'],
    ['POST', 'OFFLINE_WRITE_DISABLED'],
    ['PATCH', 'OFFLINE_WRITE_DISABLED'],
    ['DELETE', 'OFFLINE_WRITE_DISABLED'],
])(
    'planner %s is network-only and has an exact offline response',
    async (method, code) => {
        const harness = loadWorker({
            fetchImpl: jest.fn().mockRejectedValue(new Error('offline')),
        });
        const response = await dispatchFetch(
            harness.listeners.get('fetch'),
            new Request(`${ORIGIN}/api/planner/context`, { method })
        );

        expect(response.status).toBe(503);
        expect(await response.json()).toEqual({ code });
        expect(harness.fetchImpl).toHaveBeenCalledWith(expect.any(Request), {
            cache: 'no-store',
        });
        expect(harness.caches.match).not.toHaveBeenCalled();
        expect(harness.caches.open).not.toHaveBeenCalled();
        expect(harness.indexedDB.open).not.toHaveBeenCalled();
        expect(harness.self.registration.sync.register).not.toHaveBeenCalled();
    }
);

test.each([
    '/api/planner',
    '/api/planner/',
    '/api/planner/context?from=2026-09-01',
    '/API/PLANNER/CHANGES/APPLY',
])('planner namespace variant %s remains network-only', async (pathname) => {
    const harness = loadWorker({
        fetchImpl: jest.fn().mockRejectedValue(new Error('offline')),
    });
    const response = await dispatchFetch(
        harness.listeners.get('fetch'),
        new Request(`${ORIGIN}${pathname}`)
    );

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
        code: 'OFFLINE_READ_UNAVAILABLE',
    });
    expect(harness.fetchImpl).toHaveBeenCalledWith(expect.any(Request), {
        cache: 'no-store',
    });
    expect(harness.caches.match).not.toHaveBeenCalled();
    expect(harness.indexedDB.open).not.toHaveBeenCalled();
});

test('an online planner response is returned without touching storage', async () => {
    const upstream = new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
    });
    const harness = loadWorker({
        fetchImpl: jest.fn().mockResolvedValue(upstream),
    });

    const response = await dispatchFetch(
        harness.listeners.get('fetch'),
        new Request(`${ORIGIN}/api/planner/context`)
    );

    expect(response).toBe(upstream);
    expect(harness.caches.match).not.toHaveBeenCalled();
    expect(harness.caches.open).not.toHaveBeenCalled();
    expect(harness.indexedDB.open).not.toHaveBeenCalled();
});

test.each(['/api/plannerish', '/api/v1/planner/context'])(
    'non-planner namespace %s keeps ordinary API handling',
    async (pathname) => {
        const harness = loadWorker({
            fetchImpl: jest.fn().mockRejectedValue(new Error('offline')),
        });
        const response = await dispatchFetch(
            harness.listeners.get('fetch'),
            new Request(`${ORIGIN}${pathname}`)
        );

        expect(response.status).toBe(503);
        expect(await response.json()).toEqual({
            error: 'Offline',
            offline: true,
        });
        expect(harness.caches.match).toHaveBeenCalled();
    }
);

test('a cross-origin planner-shaped request is not intercepted', () => {
    const harness = loadWorker();
    const respondWith = jest.fn();

    harness.listeners.get('fetch')({
        request: new Request('https://other.example/api/planner/context'),
        respondWith,
    });

    expect(respondWith).not.toHaveBeenCalled();
    expect(harness.fetchImpl).not.toHaveBeenCalled();
});

test('sync drops planner entries before fetch and replays/deletes an ordinary success', async () => {
    const fetchImpl = jest
        .fn()
        .mockResolvedValue(new Response('{}', { status: 200 }));
    const uppercasePlannerUrl = `${ORIGIN}/API/PLANNER/CONTEXT`;
    const harness = loadWorker({
        fetchImpl,
        queueEntries: [
            queueRow(1, PLANNER_URL),
            queueRow(2, uppercasePlannerUrl),
            queueRow(3, ORDINARY_URL),
        ],
    });

    await dispatchWait(harness.listeners.get('sync'), {
        tag: 'tududi-sync',
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][0]).toBe(ORDINARY_URL);
    expect(harness.entries()).toEqual([]);
    expect(harness.deletedIds).toEqual([1, 2, 3]);
});

test('sync durably drops planner entries and preserves an ordinary failed replay', async () => {
    const fetchImpl = jest.fn().mockRejectedValue(new Error('offline'));
    const harness = loadWorker({
        fetchImpl,
        queueEntries: [queueRow(4, PLANNER_URL), queueRow(5, ORDINARY_URL)],
    });

    await dispatchWait(harness.listeners.get('sync'), {
        tag: 'tududi-sync',
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][0]).toBe(ORDINARY_URL);
    expect(harness.entries()).toEqual([queueRow(5, ORDINARY_URL)]);
    expect(harness.deletedIds).toEqual([4]);
});

test('sync identifies planner rows before reading their principal', async () => {
    const toxicPlannerRow = queueRow(6, PLANNER_URL);
    Object.defineProperty(toxicPlannerRow, 'sessionId', {
        enumerable: true,
        get() {
            throw new Error('SESSION_ID_WAS_READ');
        },
    });
    const harness = loadWorker({ queueEntries: [toxicPlannerRow] });

    await dispatchWait(harness.listeners.get('sync'), {
        tag: 'tududi-sync',
    });

    expect(harness.fetchImpl).not.toHaveBeenCalled();
    expect(harness.deletedIds).toEqual([6]);
    expect(harness.entries()).toEqual([]);
});

test('a malformed queued URL does not abort later ordinary replay', async () => {
    const fetchImpl = jest.fn(async (url) => {
        if (url === 'http://[') throw new Error('malformed');
        return new Response('{}', { status: 200 });
    });
    const malformed = queueRow(7, 'http://[');
    const ordinary = queueRow(8, ORDINARY_URL);
    const harness = loadWorker({
        fetchImpl,
        queueEntries: [malformed, ordinary],
    });

    await dispatchWait(harness.listeners.get('sync'), {
        tag: 'tududi-sync',
    });

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(harness.entries()).toEqual([malformed]);
    expect(harness.deletedIds).toEqual([8]);
});

test('activation sequentially purges planner cache and queue rows, then claims clients', async () => {
    const plannerGet = `${ORIGIN}/api/planner/context`;
    const uppercasePlannerGet = `${ORIGIN}/API/PLANNER/CONTEXT`;
    const malformed = queueRow(11, 'http://[');
    const ordinary = queueRow(12, ORDINARY_URL);
    const harness = loadWorker({
        fetchImpl: jest.fn().mockRejectedValue(new Error('offline')),
        queueEntries: [
            queueRow(9, PLANNER_URL),
            queueRow(10, uppercasePlannerGet),
            malformed,
            ordinary,
        ],
        cacheSeed: {
            'tududi-v1': [
                [plannerGet, '{"stale":true}'],
                [uppercasePlannerGet, '{"uppercase":true}'],
                [ORDINARY_URL, '{"ordinary":true}'],
            ],
            'tududi-api-v1': [
                [plannerGet, '{"staleApi":true}'],
                [ORDINARY_URL, '{"ordinaryApi":true}'],
            ],
            'tududi-old': [[plannerGet, '{"old":true}']],
        },
    });

    await dispatchWait(harness.listeners.get('activate'));

    expect(harness.names()).not.toContain('tududi-old');
    expect(harness.has('tududi-v1', plannerGet)).toBe(false);
    expect(harness.has('tududi-v1', uppercasePlannerGet)).toBe(false);
    expect(harness.has('tududi-api-v1', plannerGet)).toBe(false);
    expect(harness.has('tududi-v1', ORDINARY_URL)).toBe(true);
    expect(harness.has('tududi-api-v1', ORDINARY_URL)).toBe(true);
    expect(harness.entries()).toEqual([malformed, ordinary]);
    expect(harness.caches.open.mock.calls.map(([name]) => name)).not.toContain(
        'tududi-old'
    );
    expect(harness.trace.indexOf('cache-delete-end:tududi-old')).toBeLessThan(
        harness.trace.indexOf('cache-open:tududi-v1')
    );
    expect(harness.trace.indexOf('queue-delete:10')).toBeLessThan(
        harness.trace.indexOf('clients-claim-start')
    );
    expect(harness.trace.at(-1)).toBe('clients-claim-end');
    expect(harness.deletedIds).toEqual([9, 10]);

    const response = await dispatchFetch(
        harness.listeners.get('fetch'),
        new Request(plannerGet)
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
        code: 'OFFLINE_READ_UNAVAILABLE',
    });
    expect(harness.caches.match).not.toHaveBeenCalled();
});

test('ordinary API cache fallback and offline mutation queue behavior remain intact', async () => {
    const harness = loadWorker({
        fetchImpl: jest.fn().mockRejectedValue(new Error('offline')),
        cacheSeed: {
            'tududi-api-v1': [[ORDINARY_URL, '{"ordinary":true}']],
        },
    });

    const read = await dispatchFetch(
        harness.listeners.get('fetch'),
        new Request(ORDINARY_URL)
    );
    expect(await read.json()).toEqual({ ordinary: true });
    expect(harness.caches.match).toHaveBeenCalled();

    const write = await dispatchFetch(
        harness.listeners.get('fetch'),
        new Request(ORDINARY_URL, { method: 'POST' })
    );
    expect(write.status).toBe(202);
    expect(await write.json()).toEqual({ queued: true, offline: true });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(harness.entries()).toHaveLength(1);
    expect(harness.entries()[0]).toMatchObject({
        url: ORDINARY_URL,
        method: 'POST',
    });
    expect(harness.self.registration.sync.register).toHaveBeenCalledWith(
        'tududi-sync'
    );
});


test('locale updates bypass stale cached dictionaries', async () => {
    const url = `${ORIGIN}/locales/ru/planner.json`;
    const harness = loadWorker({
        cacheSeed: { 'tududi-v1': [[url, '{"Month":"Month"}']] },
        fetchImpl: jest.fn().mockResolvedValue(new Response('{"Month":"Месяц"}', {
            headers: { 'Content-Type': 'application/json' },
        })),
    });
    const response = await dispatchFetch(harness.listeners.get('fetch'), new Request(url));
    expect(await response.json()).toEqual({ Month: 'Месяц' });
    expect(harness.fetchImpl).toHaveBeenCalledWith(expect.any(Request), { cache: 'no-store' });
    expect(harness.caches.match).not.toHaveBeenCalled();
});
