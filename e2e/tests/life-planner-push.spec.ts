import { test, expect } from '@playwright/test';
import { appendFile, readFile } from 'node:fs/promises';
import {
    completeFirstDaySetup,
    login,
    seedExactPlannerBlock,
} from '../helpers/testHelpers';
// Persistent notifications need full Chromium, not chromium-headless-shell.
test.use({ channel: 'chromium' });
test('gesture enrollment real production notificationclick selects exact block with zero outcome writes', async ({
    page,
    context,
    baseURL,
}) => {
    test.setTimeout(120000);
    const origin = new URL(baseURL!).origin,
        uid = '00000000-0000-4000-8000-0000000000f5',
        taskUid = '00000000-0000-4000-8000-0000000000f6',
        title = 'Push-selected Focus block',
        start = '2026-09-07T10:10:00+03:00',
        end = '2026-09-07T10:55:00+03:00',
        reminderAt = '2026-09-07T07:10:00.000Z',
        tag = `life-planner:${uid}:${reminderAt}`;
    await context.grantPermissions(['notifications'], { origin });
    await page.addInitScript(() => {
        Object.defineProperty(Notification, 'permission', {
            configurable: true,
            get: () => 'granted',
        });
        Object.defineProperty(Notification, 'requestPermission', {
            configurable: true,
            value: async () => 'granted',
        });
        let current: PushSubscription | null = null;
        const b64 = (bytes: Uint8Array) =>
            btoa(String.fromCharCode(...bytes))
                .replace(/\+/g, '-')
                .replace(/\//g, '_')
                .replace(/=+$/, '');
        const manager = {
            getSubscription: async () => current,
            subscribe: async () => {
                if (current) return current;
                const pair = await crypto.subtle.generateKey(
                        { name: 'ECDH', namedCurve: 'P-256' },
                        true,
                        ['deriveBits']
                    ),
                    raw = new Uint8Array(
                        await crypto.subtle.exportKey('raw', pair.publicKey)
                    ),
                    auth = crypto.getRandomValues(new Uint8Array(16));
                const subscription = {
                    endpoint: 'https://push.example.test/subscription-1',
                    expirationTime: null,
                    toJSON: () => ({
                        endpoint: 'https://push.example.test/subscription-1',
                        expirationTime: null,
                        keys: { auth: b64(auth), p256dh: b64(raw) },
                    }),
                    unsubscribe: async () => {
                        current = null;
                        return true;
                    },
                } as unknown as PushSubscription;
                current = subscription;
                return subscription;
            },
        };
        Object.defineProperty(
            ServiceWorkerRegistration.prototype,
            'pushManager',
            { configurable: true, get: () => manager }
        );
    });
    const outcomeWrites: string[] = [];
    let pushTestRequestId = '';
    context.on('request', (request) => {
        const pathname = new URL(request.url()).pathname;
        if (
            request.method() === 'POST' &&
            pathname === '/api/planner/push-test'
        )
            pushTestRequestId = request.headers()['idempotency-key'] ?? '';
        if (
            request.method() !== 'POST' ||
            pathname !== '/api/planner/changes/apply'
        )
            return;
        const body = request.postDataJSON() as {
            operations?: Array<{ type?: unknown }>;
        };
        if (
            body.operations?.some(
                (operation) => operation.type === 'block_outcome'
            )
        )
            outcomeWrites.push(request.url());
    });
    await login(page, baseURL);
    await expect
        .poll(() =>
            page.evaluate(async () =>
                Boolean(
                    (
                        await navigator.serviceWorker.getRegistration('/')
                    )?.active?.scriptURL.endsWith('/sw.js')
                )
            )
        )
        .toBe(true);
    await completeFirstDaySetup(page, {
        timezone: 'Europe/Moscow',
        monday: ['09:00', '18:00'],
        maxLoad: 360,
        agreements: 'Open reminders without changing outcomes.',
    });
    await page.goto('/profile?section=life-planner-notifications');
    await expect(page.getByText('Not enabled')).toBeVisible();
    await page.getByRole('button', { name: 'Enable block reminders' }).click();
    await expect(page.getByText('Enabled and tested')).toBeVisible();
    await appendFile(
        process.env.LIFE_PLANNER_E2E_PUSH_SINK!,
        JSON.stringify({
            block_uid: '00000000-0000-4000-8000-000000000099',
            kind: 'unrelated-fixture',
        }) + '\n'
    );
    const records = (
        await readFile(process.env.LIFE_PLANNER_E2E_PUSH_SINK!, 'utf8')
    )
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((row) => JSON.parse(row));
    expect(pushTestRequestId).toMatch(/^[0-9a-f-]{36}$/);
    const enrollment = records.filter(
        (row) =>
            row.block_uid === pushTestRequestId ||
            row.data?.block_uid === pushTestRequestId
    );
    expect(enrollment).toHaveLength(1);
    expect(enrollment[0]).toMatchObject({
        block_uid: pushTestRequestId,
        deep_link: `/calendar?block=${pushTestRequestId}`,
    });
    expect(JSON.stringify(enrollment[0])).not.toMatch(
        /p256dh|auth|subscription-1/
    );
    await seedExactPlannerBlock(page, {
        taskUid,
        blockUid: uid,
        name: title,
        startAt: start,
        endAt: end,
    });
    await expect
        .poll(
            async () => {
                const rows = (
                    await readFile(
                        process.env.LIFE_PLANNER_E2E_PUSH_SINK!,
                        'utf8'
                    )
                )
                    .trim()
                    .split('\n')
                    .filter(Boolean)
                    .map((row) => JSON.parse(row));
                return rows.filter((row) => row.block_uid === uid).length;
            },
            { timeout: 70000, intervals: [250, 500, 1000] }
        )
        .toBe(1);
    const reminderRecords = (
            await readFile(process.env.LIFE_PLANNER_E2E_PUSH_SINK!, 'utf8')
        )
            .trim()
            .split('\n')
            .filter(Boolean)
            .map((row) => JSON.parse(row)),
        reminder = reminderRecords.find((row) => row.block_uid === uid);
    expect(reminder).toEqual({
        block_uid: uid,
        title: 'Scheduled block reminder',
        local_start: start,
        deep_link: `/calendar?block=${uid}`,
        reminder_for_start_at: reminderAt,
    });
    const cdp = await context.newCDPSession(page);
    await page.evaluate(async () => {
        const current = await navigator.serviceWorker.getRegistrations();
        await Promise.all(current.map((item) => item.unregister()));
        await Promise.all(
            current.map(async (item) => {
                for (
                    let index = 0;
                    index < 100 &&
                    (await navigator.serviceWorker.getRegistration(item.scope));
                    index += 1
                )
                    await new Promise((resolve) => setTimeout(resolve, 10));
            })
        );
    });
    const registrationId = new Promise<string>((resolve, reject) => {
        const registrations = new Map<string, any>(),
            versions = new Map<string, any>();
        const timer = setTimeout(
            () => reject(new Error('HARNESS_REGISTRATION_TIMEOUT')),
            10000
        );
        const correlate = () => {
            const match = [...versions.values()].find((version: any) => {
                const registration = registrations.get(version.registrationId);
                return (
                    version.scriptURL ===
                        `${origin}/__e2e__/sw-click-harness.js` &&
                    version.status === 'activated' &&
                    registration?.scopeURL === `${origin}/` &&
                    !registration.isDeleted
                );
            });
            if (match) {
                clearTimeout(timer);
                resolve(match.registrationId);
            }
        };
        cdp.on('ServiceWorker.workerRegistrationUpdated', (event: any) => {
            for (const item of event.registrations)
                registrations.set(item.registrationId, item);
            correlate();
        });
        cdp.on('ServiceWorker.workerVersionUpdated', (event: any) => {
            for (const item of event.versions)
                versions.set(item.versionId, item);
            correlate();
        });
    });
    const workerErrors: any[] = [],
        pushEvents: any[] = [];
    cdp.on('ServiceWorker.workerErrorReported', (event) =>
        workerErrors.push(event)
    );
    cdp.on('BackgroundService.backgroundServiceEventReceived', (event) =>
        pushEvents.push(event)
    );
    await cdp.send('ServiceWorker.enable');
    await cdp.send('BackgroundService.startObserving', {
        service: 'pushMessaging',
    });
    await cdp.send('BackgroundService.setRecording', {
        service: 'pushMessaging',
        shouldRecord: true,
    });
    const harness = await page.evaluate(async () => {
        const next = await navigator.serviceWorker.register(
                '/__e2e__/sw-click-harness.js',
                { scope: '/' }
            ),
            worker = next.installing ?? next.waiting ?? next.active;
        if (!worker) throw new Error('HARNESS_WORKER_MISSING');
        if (worker.state !== 'activated')
            await new Promise<void>((resolve, reject) => {
                const timer = setTimeout(
                    () => reject(new Error('HARNESS_ACTIVATION_TIMEOUT')),
                    10000
                );
                worker.addEventListener('statechange', () => {
                    if (worker.state === 'activated') {
                        clearTimeout(timer);
                        resolve();
                    }
                });
            });
        if (!next.active?.scriptURL.endsWith('/__e2e__/sw-click-harness.js'))
            throw new Error('HARNESS_NOT_ACTIVE');
        return { scope: next.scope, script: next.active.scriptURL };
    });
    expect(harness).toEqual({
        scope: `${origin}/`,
        script: `${origin}/__e2e__/sw-click-harness.js`,
    });
    const id = await registrationId;
    await cdp.send('ServiceWorker.deliverPushMessage', {
        origin,
        registrationId: id,
        data: JSON.stringify(reminder),
    });
    try {
        await expect
            .poll(async () =>
                page.evaluate(
                    async (expected) =>
                        (
                            await (await navigator.serviceWorker.getRegistration(
                                '/'
                            ))!.getNotifications({ tag: expected })
                        ).length,
                    tag
                )
            )
            .toBe(1);
    } finally {
        await test.info().attach('push-worker-identity', {
            body: JSON.stringify({
                registrationId: id,
                harness,
                workerErrors,
                pushEvents,
            }),
            contentType: 'application/json',
        });
    }
    const exactDestination = `${origin}/calendar?block=${uid}`;
    const nativeNavigations: string[] = [];
    page.on('framenavigated', (frame) => {
        if (frame === page.mainFrame()) nativeNavigations.push(frame.url());
    });
    // The native navigate() can destroy this caller's document before its
    // MessageChannel acknowledgment. Only that exact browser condition is
    // acceptable, and only when the independently observed navigation succeeds.
    await page
        .evaluate(async (expected) => {
            const registration =
                await navigator.serviceWorker.getRegistration('/');
            if (
                !registration?.active?.scriptURL.endsWith(
                    '/__e2e__/sw-click-harness.js'
                )
            )
                throw new Error('HARNESS_REGISTRATION_LOST');
            const channel = new MessageChannel(),
                done = new Promise<void>((resolve, reject) => {
                    const timer = setTimeout(
                        () => reject(new Error('CLICK_ACK_TIMEOUT')),
                        5000
                    );
                    channel.port1.onmessage = () => {
                        clearTimeout(timer);
                        resolve();
                    };
                });
            registration.active.postMessage(
                { type: 'TRIGGER_NOTIFICATION_CLICK', tag: expected },
                [channel.port2]
            );
            await done;
        }, tag)
        .catch(async (error) => {
            if (
                !(error instanceof Error) ||
                !error.message.includes('Execution context was destroyed')
            )
                throw error;
            await page.waitForURL(
                (url) =>
                    url.origin === origin &&
                    url.pathname === '/calendar' &&
                    url.searchParams.get('block') === uid,
                { timeout: 10_000 }
            );
        });
    expect(nativeNavigations).toContain(exactDestination);
    // Calendar adds its bounded read date/view after the exact native deep link.
    await expect(page).toHaveURL(
        `${exactDestination}&date=2026-09-01&view=month`
    );
    const event = page.getByTestId(`calendar-event-${uid}`);
    await expect(event).toBeVisible();
    await expect(event.getByText(title, { exact: true })).toBeVisible();
    const dialog = page.getByRole('dialog', { name: 'Edit schedule block' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('heading', { name: title })).toBeVisible();
    expect(outcomeWrites).toEqual([]);
});
