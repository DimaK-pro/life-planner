import { enablePlannerPush, reconcilePlannerPush } from '../pushService';

jest.mock('../csrfService', () => ({ getCsrfToken: async () => 'csrf' }));

const unsubscribe = jest.fn(async () => true);
const subscription = {
    endpoint: 'https://push.example.test/a',
    toJSON: () => ({
        endpoint: 'https://push.example.test/a',
        expirationTime: null,
        keys: { auth: 'a', p256dh: 'p' },
    }),
    unsubscribe,
} as unknown as PushSubscription;
const registration = {
    pushManager: {
        getSubscription: jest.fn(async () => null),
        subscribe: jest.fn(async () => subscription),
    },
} as unknown as ServiceWorkerRegistration;
const nativeResponse = (global as typeof globalThis & { Response?: unknown })
    .Response;

beforeEach(() => {
    jest.clearAllMocks();
    Object.defineProperty(global, 'Response', {
        configurable: true,
        value: class {
            ok: boolean;
            status: number;
            headers: { get: (name: string) => string | null };
            private body: unknown;

            constructor(body: string, init: ResponseInit = {}) {
                this.body = JSON.parse(body);
                this.status = init.status ?? 200;
                this.ok = this.status >= 200 && this.status < 300;
                const headers = init.headers as
                    | Record<string, string>
                    | undefined;
                this.headers = {
                    get: (name: string) =>
                        headers?.[name] ??
                        headers?.[name.toLowerCase()] ??
                        headers?.ETag ??
                        null,
                };
            }

            async json(): Promise<unknown> {
                return this.body;
            }
        },
    });
    Object.defineProperty(global, 'Notification', {
        configurable: true,
        value: {
            permission: 'granted',
            requestPermission: jest.fn(async () => 'granted'),
        },
    });
    Object.defineProperty(global, 'crypto', {
        configurable: true,
        value: {
            subtle: {
                digest: jest.fn(async () => new Uint8Array(32).fill(7).buffer),
            },
            randomUUID: jest
                .fn()
                .mockReturnValueOnce('00000000-0000-4000-8000-0000000000f1')
                .mockReturnValueOnce('00000000-0000-4000-8000-0000000000f2')
                .mockReturnValueOnce('00000000-0000-4000-8000-0000000000f3')
                .mockReturnValueOnce('00000000-0000-4000-8000-0000000000f4'),
        },
    });
});

afterAll(() => {
    if (nativeResponse === undefined) {
        delete (global as typeof globalThis & { Response?: unknown }).Response;
        return;
    }
    Object.defineProperty(global, 'Response', {
        configurable: true,
        value: nativeResponse,
    });
});

it('uses UUID-v4/preconditions and succeeds only after accepted visible test', async () => {
    global.fetch = jest
        .fn()
        .mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    public_key:
                        'BAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
                }),
                { status: 200 }
            )
        )
        .mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    uid: '00000000-0000-4000-8000-0000000000f2',
                    version: 1,
                }),
                { status: 201, headers: { ETag: 'set-1' } }
            )
        )
        .mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    attempted: 1,
                    accepted: 1,
                    failed: 0,
                    visible: {
                        title: 'Life Planner reminders are enabled',
                        deep_link:
                            '/calendar?block=00000000-0000-4000-8000-0000000000f3',
                        local_start: '2026-09-01T09:00:00Z',
                    },
                }),
                { status: 200 }
            )
        );

    await expect(enablePlannerPush(registration)).resolves.toMatchObject({
        version: 1,
        subscriptionSetEtag: 'set-1',
        testEvidence: { title: 'Life Planner reminders are enabled' },
    });
    expect((global.fetch as jest.Mock).mock.calls[1][1].headers).toMatchObject({
        'If-None-Match': '*',
        'Idempotency-Key': '00000000-0000-4000-8000-0000000000f1',
    });
});

it('server-revokes a stored row before browser unsubscribe when test enrollment fails', async () => {
    global.fetch = jest
        .fn()
        .mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    public_key:
                        'BAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
                }),
                { status: 200 }
            )
        )
        .mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    uid: '00000000-0000-4000-8000-0000000000f2',
                    version: 1,
                }),
                { status: 201, headers: { ETag: 'set-1' } }
            )
        )
        .mockResolvedValueOnce(
            new Response(
                JSON.stringify({ attempted: 1, accepted: 0, failed: 1 }),
                { status: 200 }
            )
        )
        .mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    subscriptions: [
                        {
                            uid: '00000000-0000-4000-8000-0000000000f2',
                            version: 2,
                            endpoint_hash: '07'.repeat(32),
                        },
                    ],
                }),
                { status: 200, headers: { ETag: 'set-2' } }
            )
        )
        .mockResolvedValueOnce(
            new Response(JSON.stringify({ revoked: true }), { status: 200 })
        );

    await expect(enablePlannerPush(registration)).rejects.toThrow(
        'PUSH_TEST_NOT_ACCEPTED'
    );
    const revoke = (global.fetch as jest.Mock).mock.calls[4];
    expect(revoke[1].headers).toMatchObject({
        'If-Match': '"push:00000000-0000-4000-8000-0000000000f2:2"',
        'If-Subscription-Set-Match': 'set-2',
        'Idempotency-Key': '00000000-0000-4000-8000-0000000000f4',
    });
    expect(unsubscribe).toHaveBeenCalled();
});

it('does not unsubscribe locally when server cleanup fails', async () => {
    global.fetch = jest
        .fn()
        .mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    public_key:
                        'BAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
                }),
                { status: 200 }
            )
        )
        .mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    uid: '00000000-0000-4000-8000-0000000000f2',
                    version: 1,
                }),
                { status: 201, headers: { ETag: 'set-1' } }
            )
        )
        .mockResolvedValueOnce(
            new Response(
                JSON.stringify({ attempted: 1, accepted: 0, failed: 1 }),
                { status: 200 }
            )
        )
        .mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    subscriptions: [
                        {
                            uid: '00000000-0000-4000-8000-0000000000f2',
                            version: 2,
                            endpoint_hash: '07'.repeat(32),
                        },
                    ],
                }),
                { status: 200, headers: { ETag: 'set-2' } }
            )
        )
        .mockResolvedValueOnce(
            new Response(JSON.stringify({ code: 'STALE_SUBSCRIPTION_SET' }), {
                status: 412,
            })
        );

    await expect(enablePlannerPush(registration)).rejects.toThrow(
        'STALE_SUBSCRIPTION_SET'
    );
    expect(unsubscribe).not.toHaveBeenCalled();
});

it('does not promote this browser when another subscription alone accepts the test and locally cleans up a server-revoked row', async () => {
    global.fetch = jest
        .fn()
        .mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    public_key:
                        'BAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
                }),
                { status: 200 }
            )
        )
        .mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    uid: '00000000-0000-4000-8000-0000000000f2',
                    version: 1,
                }),
                { status: 201, headers: { ETag: 'set-1' } }
            )
        )
        .mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    attempted: 2,
                    accepted: 1,
                    failed: 1,
                    visible: {
                        title: 'Life Planner reminders are enabled',
                        deep_link:
                            '/calendar?block=00000000-0000-4000-8000-0000000000f3',
                        local_start: '2026-09-01T09:00:00Z',
                    },
                }),
                { status: 200 }
            )
        )
        .mockResolvedValueOnce(
            new Response(JSON.stringify({ subscriptions: [] }), {
                status: 200,
                headers: { ETag: 'set-2' },
            })
        );

    await expect(enablePlannerPush(registration)).rejects.toThrow(
        'PUSH_TEST_NOT_ACCEPTED'
    );
    expect(global.fetch).toHaveBeenCalledTimes(4);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
});

it('uses refreshed server CAS before local cleanup when the failed-test row still exists', async () => {
    global.fetch = jest
        .fn()
        .mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    public_key:
                        'BAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
                }),
                { status: 200 }
            )
        )
        .mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    uid: '00000000-0000-4000-8000-0000000000f2',
                    version: 1,
                }),
                { status: 201, headers: { ETag: 'set-1' } }
            )
        )
        .mockResolvedValueOnce(
            new Response(
                JSON.stringify({ attempted: 1, accepted: 0, failed: 1 }),
                { status: 410 }
            )
        )
        .mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    subscriptions: [
                        {
                            uid: '00000000-0000-4000-8000-0000000000f2',
                            version: 7,
                            endpoint_hash: '07'.repeat(32),
                        },
                    ],
                }),
                { status: 200, headers: { ETag: 'set-7' } }
            )
        )
        .mockResolvedValueOnce(
            new Response(JSON.stringify({ revoked: true }), { status: 200 })
        );

    await expect(enablePlannerPush(registration)).rejects.toThrow(
        'PUSH_REQUEST_FAILED'
    );
    const revoke = (global.fetch as jest.Mock).mock.calls[4];
    expect(revoke[1].headers).toMatchObject({
        'If-Match': '"push:00000000-0000-4000-8000-0000000000f2:7"',
        'If-Subscription-Set-Match': 'set-7',
    });
    expect(unsubscribe).toHaveBeenCalledTimes(1);
});

it('recovers a lost create response or endpoint collision without unsubscribing an active encrypted row', async () => {
    global.fetch = jest
        .fn()
        .mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    public_key:
                        'BAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
                }),
                { status: 200 }
            )
        )
        .mockResolvedValueOnce(
            new Response(
                JSON.stringify({ code: 'SUBSCRIPTION_KEY_COLLISION' }),
                { status: 409 }
            )
        )
        .mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    subscriptions: [
                        {
                            uid: '00000000-0000-4000-8000-0000000000f2',
                            version: 3,
                            endpoint_hash: '07'.repeat(32),
                        },
                    ],
                }),
                { status: 200, headers: { ETag: 'set-3' } }
            )
        )
        .mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    attempted: 1,
                    accepted: 1,
                    failed: 0,
                    visible: {
                        title: 'Life Planner reminders are enabled',
                        deep_link:
                            '/calendar?block=00000000-0000-4000-8000-0000000000f3',
                        local_start: '2026-09-01T09:00:00Z',
                    },
                }),
                { status: 200 }
            )
        );

    await expect(enablePlannerPush(registration)).resolves.toMatchObject({
        uid: '00000000-0000-4000-8000-0000000000f2',
        version: 3,
        subscriptionSetEtag: 'set-3',
    });
    expect(unsubscribe).not.toHaveBeenCalled();
});

it('reopening settings reads this device without sending another test', async () => {
    const activeRegistration = {
        pushManager: { getSubscription: jest.fn(async () => subscription) },
    } as unknown as ServiceWorkerRegistration;
    (crypto.subtle.digest as jest.Mock).mockResolvedValue(
        new Uint8Array(32).fill(7).buffer
    );
    global.fetch = jest
        .fn()
        .mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    subscriptions: [
                        {
                            uid: '00000000-0000-4000-8000-0000000000f2',
                            version: 3,
                            endpoint_hash: '07'.repeat(32),
                        },
                    ],
                }),
                { status: 200, headers: { ETag: 'set-3' } }
            )
        )
        .mockResolvedValueOnce(
            new Response(
                JSON.stringify({ attempted: 1, accepted: 0, failed: 1 }),
                { status: 200 }
            )
        );

    const active = await reconcilePlannerPush(activeRegistration);
    expect(active).toMatchObject({ subscription, version: 3 });
    expect(active?.testEvidence).toBeUndefined();
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect((global.fetch as jest.Mock).mock.calls[0][0]).toMatch(
        /push-subscriptions$/
    );
    expect(unsubscribe).not.toHaveBeenCalled();
});
