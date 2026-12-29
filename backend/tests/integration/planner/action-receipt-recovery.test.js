const crypto = require('node:crypto');
const { sequelize, Action, WebPushSubscription } = require('../../../models');
const { createPlannerOwner } = require('../../helpers/plannerTestUtils');
const receipts = require('../../../modules/planner/repositories/pushExternalReceiptRepository');
const {
    createPushTestService,
} = require('../../../modules/planner/push/pushTestService');
const {
    createSubscriptionService,
} = require('../../../modules/planner/push/subscriptionService');

const REQUEST = '00000000-0000-4000-8000-0000000000c7';
const HASH = 'a'.repeat(64);
let owner;

beforeEach(async () => {
    await Action.destroy({
        where: { resource_type: 'life_planner_external_receipt' },
    });
    await WebPushSubscription.destroy({ where: {} });
    owner = await createPlannerOwner({
        email: `push-receipt-${crypto.randomUUID()}@example.test`,
        uid: crypto.randomUUID(),
        timezone: 'Europe/Moscow',
    });
});

test('replay lookup occurs before subscription snapshot, DNS, or provider', async () => {
    await sequelize.transaction({ type: 'IMMEDIATE' }, (transaction) =>
        receipts.reserveExternalAttempt({
            actorUserId: owner.id,
            requestId: REQUEST,
            requestHash: HASH,
            transactionNowMs: 1,
            transaction,
        })
    );
    const snapshot = jest.fn();
    const dns = jest.fn();
    const provider = jest.fn();
    const replay = await sequelize.transaction(
        { type: 'IMMEDIATE' },
        async (transaction) => {
            const found = await receipts.findExternalReceipt({
                actorUserId: owner.id,
                requestId: REQUEST,
                transaction,
            });
            if (found)
                return receipts.assertExternalReplayOrConflict({
                    receipt: found,
                    requestHash: HASH,
                });
            await dns();
            await provider();
            return snapshot();
        }
    );
    expect(snapshot).not.toHaveBeenCalled();
    expect(dns).not.toHaveBeenCalled();
    expect(provider).not.toHaveBeenCalled();
    expect(replay.status).toBe('ambiguous');
});

test('canonical endpoint collision terminalizes once and DB replay performs zero DNS/provider reads', async () => {
    const dns = jest.fn(async (endpoint) => ({
        endpoint: new URL(endpoint).toString(),
        addresses: ['203.0.113.9'],
    }));
    const provider = jest.fn();
    const service = createSubscriptionService({
        sequelize,
        WebPushSubscription,
        key: Buffer.alloc(32, 7),
        validateEndpoint: dns,
        receipts,
        now: () => new Date('2026-09-01T12:00:00.000Z'),
    });
    const first = {
        endpoint: 'https://PUSH.EXAMPLE.TEST:443/same',
        expirationTime: null,
        keys: { auth: 'a', p256dh: 'p' },
    };
    const equivalent = {
        ...first,
        endpoint: 'https://push.example.test/same',
    };
    await service.create({
        ownerId: owner.id,
        uid: '00000000-0000-4000-8000-0000000000c8',
        subscription: first,
        requestId: '00000000-0000-4000-8000-0000000000c9',
        expectedAbsent: '*',
    });
    dns.mockClear();
    const input = {
        ownerId: owner.id,
        uid: '00000000-0000-4000-8000-0000000000ca',
        subscription: equivalent,
        requestId: '00000000-0000-4000-8000-0000000000cb',
        expectedAbsent: '*',
    };
    await expect(service.create(input)).rejects.toThrow(
        'SUBSCRIPTION_KEY_COLLISION'
    );
    expect(dns).toHaveBeenCalledTimes(1);
    dns.mockClear();
    await expect(service.create(input)).rejects.toThrow(
        'SUBSCRIPTION_KEY_COLLISION'
    );
    expect(dns).not.toHaveBeenCalled();
    expect(provider).not.toHaveBeenCalled();
    const row = await receipts.findExternalReceipt({
        actorUserId: owner.id,
        requestId: input.requestId,
    });
    expect(row.metadata).toMatchObject({
        state: 'terminal',
        response: {
            error: true,
            code: 'SUBSCRIPTION_KEY_COLLISION',
            http_status: 409,
        },
    });
});

test('known revoke precondition failure is terminal and receipt-first replay performs no subscription query', async () => {
    const dns = jest.fn(async (endpoint) => ({
        endpoint: new URL(endpoint).toString(),
        addresses: ['203.0.113.9'],
    }));
    const service = createSubscriptionService({
        sequelize,
        WebPushSubscription,
        key: Buffer.alloc(32, 7),
        validateEndpoint: dns,
        receipts,
        now: () => new Date('2026-09-01T12:00:00.000Z'),
    });
    const uid = '00000000-0000-4000-8000-0000000000ce';
    await service.create({
        ownerId: owner.id,
        uid,
        subscription: {
            endpoint: 'https://push.example.test/revoke',
            expirationTime: null,
            keys: { auth: 'a', p256dh: 'p' },
        },
        requestId: '00000000-0000-4000-8000-0000000000cf',
        expectedAbsent: '*',
    });
    const input = {
        ownerId: owner.id,
        uid,
        expectedVersion: 1,
        expectedSetEtag: 'wrong-set',
        requestId: '00000000-0000-4000-8000-0000000000d0',
    };
    const findSpy = jest.spyOn(WebPushSubscription, 'findAll');
    await expect(service.revoke(input)).rejects.toThrow(
        'STALE_SUBSCRIPTION_SET'
    );
    findSpy.mockClear();
    await expect(service.revoke(input)).rejects.toThrow(
        'STALE_SUBSCRIPTION_SET'
    );
    expect(findSpy).not.toHaveBeenCalled();
    expect(
        (
            await receipts.findExternalReceipt({
                actorUserId: owner.id,
                requestId: input.requestId,
            })
        ).metadata
    ).toMatchObject({
        state: 'terminal',
        response: {
            error: true,
            code: 'STALE_SUBSCRIPTION_SET',
            http_status: 412,
        },
    });
});

test('create then revoke advances the row version and returns the active-set ETag', async () => {
    let tick = Date.parse('2026-09-01T12:00:00.000Z');
    const service = createSubscriptionService({
        sequelize,
        WebPushSubscription,
        key: Buffer.alloc(32, 7),
        validateEndpoint: async (endpoint) => ({
            endpoint: new URL(endpoint).toString(),
            addresses: ['203.0.113.9'],
        }),
        receipts,
        now: () => new Date(tick++),
    });
    const uid = '00000000-0000-4000-8000-0000000000d1';
    const created = await service.create({
        ownerId: owner.id,
        uid,
        subscription: {
            endpoint: 'https://push.example.test/revoke-success',
            expirationTime: null,
            keys: { auth: 'a', p256dh: 'p' },
        },
        requestId: '00000000-0000-4000-8000-0000000000d2',
        expectedAbsent: '*',
    });
    const revoked = await service.revoke({
        ownerId: owner.id,
        uid,
        expectedVersion: 1,
        expectedSetEtag: created.subscription_set_etag,
        requestId: '00000000-0000-4000-8000-0000000000d3',
    });
    expect(revoked).toMatchObject({ uid, version: 2, revoked: true });
    expect(revoked.subscription_set_etag).not.toBe(
        created.subscription_set_etag
    );
    await expect(service.readActiveStatus(owner.id)).resolves.toEqual({
        subscriptions: [],
        subscription_set_etag: revoked.subscription_set_etag,
    });
});

test('recovery wins updated_at CAS and late finalize cannot overwrite ambiguous', async () => {
    await sequelize.transaction({ type: 'IMMEDIATE' }, (transaction) =>
        receipts.reserveExternalAttempt({
            actorUserId: owner.id,
            requestId: REQUEST,
            requestHash: HASH,
            transactionNowMs: 1,
            transaction,
        })
    );
    await sequelize.transaction({ type: 'IMMEDIATE' }, (transaction) =>
        receipts.recoverExternalAttempts({
            beforeMs: 2,
            transactionNowMs: 3,
            transaction,
        })
    );
    await expect(
        sequelize.transaction({ type: 'IMMEDIATE' }, (transaction) =>
            receipts.finishExternalAttempt({
                actorUserId: owner.id,
                requestId: REQUEST,
                response: { status: 'terminal' },
                transaction,
            })
        )
    ).rejects.toThrow('PUSH_RECEIPT_FINALIZE_FAILED');
    expect(
        (
            await receipts.findExternalReceipt({
                actorUserId: owner.id,
                requestId: REQUEST,
            })
        ).metadata.state
    ).toBe('ambiguous');
});

test('two finalizers yield exactly one terminal CAS', async () => {
    await sequelize.transaction({ type: 'IMMEDIATE' }, (transaction) =>
        receipts.reserveExternalAttempt({
            actorUserId: owner.id,
            requestId: REQUEST,
            requestHash: HASH,
            transactionNowMs: 1,
            transaction,
        })
    );
    const results = await Promise.allSettled(
        [1, 2].map((value) =>
            sequelize.transaction({ type: 'IMMEDIATE' }, (transaction) =>
                receipts.finishExternalAttempt({
                    actorUserId: owner.id,
                    requestId: REQUEST,
                    response: { status: 'terminal', value },
                    transaction,
                })
            )
        )
    );
    expect(
        results.filter((result) => result.status === 'fulfilled')
    ).toHaveLength(1);
});

test('DB-backed exact replay bypasses real DNS-calling provider after one terminal send', async () => {
    const dns = jest.fn(async () => ['203.0.113.10']);
    const provider = jest.fn(async () => {
        await dns();
        return { statusCode: 201 };
    });
    const snapshot = jest.fn(async () => [
        {
            uid: '00000000-0000-4000-8000-0000000000cc',
            version: 1,
            subscription: { endpoint: 'https://push.example.test/x' },
        },
    ]);
    const service = createPushTestService({
        sequelize,
        receipts,
        subscriptions: {
            sealedActiveSnapshot: snapshot,
            revokeIfVersion: jest.fn(),
        },
        provider: { send: provider },
        transactionNow: () => Date.now(),
    });
    const input = {
        ownerId: owner.id,
        requestId: REQUEST,
        expectedSetEtag: 'set-1',
        title: 'Test',
    };
    await expect(service(input)).resolves.toMatchObject({
        status: 'terminal',
        attempted: 1,
        accepted: 1,
    });
    expect(snapshot).toHaveBeenCalledTimes(1);
    expect(dns).toHaveBeenCalledTimes(1);
    expect(provider).toHaveBeenCalledTimes(1);
    snapshot.mockClear();
    dns.mockClear();
    provider.mockClear();
    await expect(service(input)).resolves.toMatchObject({
        status: 'terminal',
        attempted: 1,
        accepted: 1,
    });
    expect(snapshot).not.toHaveBeenCalled();
    expect(dns).not.toHaveBeenCalled();
    expect(provider).not.toHaveBeenCalled();
});

test('independent services race through DB receipt and perform at most one provider attempt', async () => {
    let release;
    const gate = new Promise((resolve) => {
        release = resolve;
    });
    const provider = jest.fn(async () => {
        await gate;
        return { statusCode: 201 };
    });
    const subscriptions = {
        sealedActiveSnapshot: jest.fn(async () => [
            {
                uid: '00000000-0000-4000-8000-0000000000cd',
                version: 1,
                subscription: { endpoint: 'https://push.example.test/x' },
            },
        ]),
        revokeIfVersion: jest.fn(),
    };
    const createService = () =>
        createPushTestService({
            sequelize,
            receipts,
            subscriptions,
            provider: { send: provider },
            transactionNow: () => Date.now(),
        });
    const firstService = createService();
    const secondService = createService();
    const input = {
        ownerId: owner.id,
        requestId: REQUEST,
        expectedSetEtag: 'set-1',
        title: 'Test',
    };
    const first = firstService(input);
    while (provider.mock.calls.length === 0) await new Promise(setImmediate);
    const secondResult = await secondService(input);
    expect(secondResult).toMatchObject({ status: 'ambiguous' });
    release();
    const firstResult = await first;
    expect(provider).toHaveBeenCalledTimes(1);
    expect([firstResult.status, secondResult.status].sort()).toEqual([
        'ambiguous',
        'terminal',
    ]);
});
