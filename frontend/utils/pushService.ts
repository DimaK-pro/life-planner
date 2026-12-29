import { getApiPath } from '../config/paths';
import { getCsrfToken } from './csrfService';

export type PushEnableResult = {
    subscription: PushSubscription;
    uid: string;
    version: number;
    subscriptionSetEtag: string;
    testEvidence?: { title: string; deep_link: string; local_start: string };
};
export type PushTestResult = {
    attempted: number;
    accepted: number;
    failed: number;
    visible?: { title: string; deep_link: string; local_start: string };
};
export type PushServerStatus = {
    subscriptions: Array<{
        uid: string;
        version: number;
        endpoint_hash: string;
    }>;
    subscriptionSetEtag: string;
};

const uuid = (): string => crypto.randomUUID();

function decodeVapid(value: string): Uint8Array {
    const padded = `${value}${'='.repeat((4 - (value.length % 4)) % 4)}`
        .replace(/-/g, '+')
        .replace(/_/g, '/');
    return Uint8Array.from(atob(padded), (character) =>
        character.charCodeAt(0)
    );
}

async function json(response: Response): Promise<any> {
    const body = await response.json();
    if (!response.ok) {
        throw Object.assign(new Error(body.code || 'PUSH_REQUEST_FAILED'), {
            status: response.status,
            code: body.code,
        });
    }
    return body;
}

async function endpointHash(endpoint: string): Promise<string> {
    const bytes = new TextEncoder().encode(endpoint);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(digest)]
        .map((value) => value.toString(16).padStart(2, '0'))
        .join('');
}

export async function readPlannerPushStatus(): Promise<PushServerStatus> {
    const response = await fetch(getApiPath('planner/push-subscriptions'), {
        credentials: 'include',
    });
    const body = await json(response);
    const subscriptionSetEtag = response.headers.get('ETag');
    if (!subscriptionSetEtag || !Array.isArray(body.subscriptions)) {
        throw new Error('PUSH_STATUS_INVALID');
    }
    return { subscriptions: body.subscriptions, subscriptionSetEtag };
}

export async function sendPlannerPushTest(
    subscriptionSetEtag: string
): Promise<PushTestResult> {
    return json(
        await fetch(getApiPath('planner/push-test'), {
            method: 'POST',
            credentials: 'include',
            headers: {
                'content-type': 'application/json',
                'x-csrf-token': await getCsrfToken(),
                'If-Match': subscriptionSetEtag,
                'Idempotency-Key': uuid(),
            },
            body: JSON.stringify({
                title: 'Life Planner reminders are enabled',
            }),
        })
    );
}

function acceptedVisiblePushTest(
    tested: PushTestResult
): tested is PushTestResult & {
    visible: { title: string; deep_link: string; local_start: string };
} {
    return (
        Boolean(tested.visible) &&
        tested.attempted >= 1 &&
        tested.accepted === tested.attempted &&
        tested.failed === 0
    );
}

async function cleanupFailedEnrollment(
    subscription: PushSubscription
): Promise<void> {
    const status = await readPlannerPushStatus();
    const hash = await endpointHash(subscription.endpoint);
    const current = status.subscriptions.find(
        (row) => row.endpoint_hash === hash
    );

    if (current) {
        await json(
            await fetch(
                getApiPath(`planner/push-subscriptions/${current.uid}`),
                {
                    method: 'DELETE',
                    credentials: 'include',
                    headers: {
                        'x-csrf-token': await getCsrfToken(),
                        'If-Match': `"push:${current.uid}:${current.version}"`,
                        'If-Subscription-Set-Match': status.subscriptionSetEtag,
                        'Idempotency-Key': uuid(),
                    },
                }
            )
        );
    }

    await subscription.unsubscribe();
}

export async function reconcilePlannerPush(
    registration: ServiceWorkerRegistration
): Promise<PushEnableResult | null> {
    const [browser, status] = await Promise.all([
        registration.pushManager.getSubscription(),
        readPlannerPushStatus(),
    ]);
    if (!browser) return null;

    const hash = await endpointHash(browser.endpoint);
    const row = status.subscriptions.find(
        (value) => value.endpoint_hash === hash
    );
    if (!row) return null;

    const tested = await sendPlannerPushTest(status.subscriptionSetEtag);
    if (!acceptedVisiblePushTest(tested)) {
        throw new Error('PUSH_TEST_NOT_ACCEPTED');
    }
    return {
        subscription: browser,
        uid: row.uid,
        version: row.version,
        subscriptionSetEtag: status.subscriptionSetEtag,
        testEvidence: tested.visible,
    };
}

export async function enablePlannerPush(
    registration: ServiceWorkerRegistration
): Promise<PushEnableResult> {
    if (Notification.permission === 'denied') {
        throw new Error('PUSH_PERMISSION_DENIED');
    }
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
        throw new Error('PUSH_PERMISSION_NOT_GRANTED');
    }

    const key = await json(
        await fetch(getApiPath('planner/push-key'), { credentials: 'include' })
    );
    const existing = await registration.pushManager.getSubscription();
    const subscription =
        existing ??
        (await registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: decodeVapid(key.public_key) as BufferSource,
        }));
    const createdBrowserSubscription = existing === null;
    let stored: { uid: string; version: number } | null = null;
    let subscriptionSetEtag: string | null = null;

    try {
        const response = await fetch(getApiPath('planner/push-subscriptions'), {
            method: 'POST',
            credentials: 'include',
            headers: {
                'content-type': 'application/json',
                'x-csrf-token': await getCsrfToken(),
                'If-None-Match': '*',
                'Idempotency-Key': uuid(),
            },
            body: JSON.stringify({ uid: uuid(), ...subscription.toJSON() }),
        });
        stored = await json(response);
        subscriptionSetEtag = response.headers.get('ETag');
        if (!subscriptionSetEtag) throw new Error('PUSH_ETAG_MISSING');
    } catch (error) {
        let status: PushServerStatus;
        try {
            status = await readPlannerPushStatus();
        } catch (reconcileError) {
            throw Object.assign(new Error('PUSH_RECONCILIATION_REQUIRED'), {
                cause: reconcileError,
            });
        }
        const hash = await endpointHash(subscription.endpoint);
        const active = status.subscriptions.find(
            (row) => row.endpoint_hash === hash
        );
        if (active) {
            stored = active;
            subscriptionSetEtag = status.subscriptionSetEtag;
        } else {
            if (createdBrowserSubscription) await subscription.unsubscribe();
            throw error;
        }
    }

    if (!stored || !subscriptionSetEtag) {
        throw new Error('PUSH_RECONCILIATION_REQUIRED');
    }

    try {
        const tested = await sendPlannerPushTest(subscriptionSetEtag);
        if (!acceptedVisiblePushTest(tested)) {
            throw new Error('PUSH_TEST_NOT_ACCEPTED');
        }
        return {
            subscription,
            uid: stored.uid,
            version: stored.version,
            subscriptionSetEtag,
            testEvidence: tested.visible,
        };
    } catch (error) {
        await cleanupFailedEnrollment(subscription);
        throw error;
    }
}

export async function disablePlannerPush(
    subscription: PushSubscription,
    uid: string,
    version: number,
    subscriptionSetEtag: string
): Promise<void> {
    await json(
        await fetch(getApiPath(`planner/push-subscriptions/${uid}`), {
            method: 'DELETE',
            credentials: 'include',
            headers: {
                'x-csrf-token': await getCsrfToken(),
                'If-Match': `"push:${uid}:${version}"`,
                'If-Subscription-Set-Match': subscriptionSetEtag,
                'Idempotency-Key': uuid(),
            },
        })
    );
    await subscription.unsubscribe();
}
