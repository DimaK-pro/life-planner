const {
    createPushTestService,
} = require('../../../../../modules/planner/push/pushTestService');

const REQUEST = '00000000-0000-4000-8000-0000000000c1';

function deferred() {
    let resolve;
    const promise = new Promise((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

function fixture(send = jest.fn(async () => ({ statusCode: 201 }))) {
    let receipt;
    const revoked = [];
    let transactionId = 0;
    const order = [];
    const sequelize = {
        transaction: jest.fn(async (options, work) => {
            const callback = typeof options === 'function' ? options : work;
            const transaction = { id: ++transactionId };
            order.push(`tx${transactionId}:begin`);
            const value = await callback(transaction);
            order.push(`tx${transactionId}:commit`);
            return value;
        }),
    };
    const receipts = {
        findExternalReceipt: jest.fn(async () => receipt),
        assertExternalReplayOrConflict: jest.fn(
            ({ receipt: row, requestHash }) => {
                if (row.requestHash !== requestHash)
                    throw new Error('IDEMPOTENCY_KEY_REUSED');
                if (row.response?.error)
                    throw Object.assign(new Error(row.response.code), {
                        status: row.response.http_status,
                    });
                return (
                    row.response || {
                        status: 'ambiguous',
                        attempted: 0,
                        accepted: 0,
                        failed: 0,
                        status_codes: [],
                    }
                );
            }
        ),
        reserveExternalAttempt: jest.fn(async ({ requestHash }) => {
            order.push('reserve');
            if (receipt) return { created: false, response: receipt.response };
            receipt = { state: 'reserved', requestHash };
            return { created: true };
        }),
        finishExternalAttempt: jest.fn(async ({ response }) => {
            order.push('finish');
            if (receipt.state !== 'reserved')
                throw new Error('PUSH_RECEIPT_FINALIZE_FAILED');
            receipt = { ...receipt, state: 'terminal', response };
        }),
        recoverExternalAttempts: jest.fn(async () => {
            if (receipt?.state === 'reserved')
                receipt = {
                    ...receipt,
                    state: 'ambiguous',
                    response: {
                        status: 'ambiguous',
                        attempted: 0,
                        accepted: 0,
                        failed: 0,
                        status_codes: [],
                    },
                };
        }),
    };
    const subscriptions = {
        sealedActiveSnapshot: jest.fn(async (_owner, _etag, transaction) => {
            order.push(`snapshot:${transaction.id}`);
            return [
                {
                    uid: '00000000-0000-4000-8000-0000000000d1',
                    version: 4,
                    subscription: {
                        endpoint: 'https://push.example.test/a',
                    },
                },
            ];
        }),
        revokeIfVersion: jest.fn(async (ownerId, uid, version, transaction) =>
            revoked.push([ownerId, uid, version, transaction.id])
        ),
    };
    const provider = {
        send: jest.fn(async (...args) => {
            order.push('provider');
            return send(...args);
        }),
    };
    return {
        sendPushTest: createPushTestService({
            sequelize,
            receipts,
            subscriptions,
            provider,
            transactionNow: () => 1000,
        }),
        sequelize,
        send: provider.send,
        receipts,
        subscriptions,
        revoked,
        getReceipt: () => receipt,
        order,
    };
}

test('receipt commit precedes snapshot/DNS/provider and replay reads only the receipt', async () => {
    const context = fixture();
    const input = {
        ownerId: 1,
        requestId: REQUEST,
        expectedSetEtag: 'set-1',
        title: 'test',
    };
    await expect(context.sendPushTest(input)).resolves.toMatchObject({
        status: 'terminal',
        attempted: 1,
        accepted: 1,
    });
    expect(context.order).toEqual([
        'tx1:begin',
        'reserve',
        'tx1:commit',
        'tx2:begin',
        'snapshot:2',
        'tx2:commit',
        'provider',
        'tx3:begin',
        'finish',
        'tx3:commit',
    ]);
    expect(context.send.mock.calls[0][1]).toEqual({
        block_uid: REQUEST,
        title: 'test',
        local_start: '1970-01-01T00:10:01.000Z',
        deep_link: `/calendar?block=${REQUEST}`,
        reminder_for_start_at: '1970-01-01T00:10:01.000Z',
    });
    context.order.length = 0;
    context.subscriptions.sealedActiveSnapshot.mockClear();
    await expect(context.sendPushTest(input)).resolves.toMatchObject({
        status: 'terminal',
    });
    expect(context.send).toHaveBeenCalledTimes(1);
    expect(context.subscriptions.sealedActiveSnapshot).not.toHaveBeenCalled();
    expect(context.order).toEqual(['tx4:begin', 'tx4:commit']);
});

test('concurrent same-hash follower returns the leader durable terminal replay exactly', async () => {
    const context = fixture();
    const input = {
        ownerId: 1,
        requestId: REQUEST,
        expectedSetEtag: 'set-1',
        title: 'test',
    };
    const durableResponse = await context.sendPushTest(input);
    const replayGate = deferred();
    context.receipts.findExternalReceipt.mockImplementationOnce(async () => {
        await replayGate.promise;
        return context.getReceipt();
    });

    const leader = context.sendPushTest(input);
    await new Promise(setImmediate);
    const follower = context.sendPushTest(input);
    replayGate.resolve();

    await expect(Promise.all([leader, follower])).resolves.toEqual([
        durableResponse,
        durableResponse,
    ]);
    expect(context.send).toHaveBeenCalledTimes(1);
});

test('concurrent same-hash follower returns the leader durable replay error exactly', async () => {
    const context = fixture();
    context.subscriptions.sealedActiveSnapshot.mockRejectedValueOnce(
        new Error('PUSH_SUBSCRIPTION_DECRYPT_FAILED')
    );
    const input = {
        ownerId: 1,
        requestId: REQUEST,
        expectedSetEtag: 'set-1',
        title: 'test',
    };
    await expect(context.sendPushTest(input)).rejects.toMatchObject({
        code: 'PUSH_SUBSCRIPTION_DECRYPT_FAILED',
        status: 422,
    });
    const replayGate = deferred();
    context.receipts.findExternalReceipt.mockImplementationOnce(async () => {
        await replayGate.promise;
        return context.getReceipt();
    });

    const leader = context.sendPushTest(input);
    await new Promise(setImmediate);
    const follower = context.sendPushTest(input);
    replayGate.resolve();
    const results = await Promise.allSettled([leader, follower]);

    expect(results).toHaveLength(2);
    for (const result of results) {
        expect(result).toMatchObject({
            status: 'rejected',
            reason: {
                message: 'PUSH_SUBSCRIPTION_DECRYPT_FAILED',
                code: 'PUSH_SUBSCRIPTION_DECRYPT_FAILED',
                status: 422,
            },
        });
    }
    expect(context.subscriptions.sealedActiveSnapshot).toHaveBeenCalledTimes(1);
    expect(context.send).not.toHaveBeenCalled();
});

test('concurrent same-hash follower remains ambiguous for a newly created reservation', async () => {
    const providerGate = deferred();
    const context = fixture(
        jest.fn(async () => {
            await providerGate.promise;
            return { statusCode: 201 };
        })
    );
    const input = {
        ownerId: 1,
        requestId: REQUEST,
        expectedSetEtag: 'set-1',
        title: 'test',
    };

    const leader = context.sendPushTest(input);
    await new Promise(setImmediate);
    const follower = context.sendPushTest(input);
    providerGate.resolve();

    const results = await Promise.all([leader, follower]);
    expect(context.send).toHaveBeenCalledTimes(1);
    expect(results.map(({ status }) => status).sort()).toEqual([
        'ambiguous',
        'terminal',
    ]);
});

test('failed local validation does not revoke a subscription or retry a test', async () => {
    const context = fixture(
        jest.fn().mockRejectedValue({ code: 'INVALID_PUSH_ENDPOINT' })
    );
    const result = await context.sendPushTest({
        ownerId: 1,
        requestId: REQUEST,
        expectedSetEtag: 'set-1',
        title: 'test',
    });
    expect(result).toMatchObject({ attempted: 1, accepted: 0, failed: 1 });
    expect(context.revoked).toEqual([]);
    expect(context.send).toHaveBeenCalledTimes(1);
});

test.each([404, 410])(
    'conditionally revokes status %i and returns no endpoint material',
    async (statusCode) => {
        const context = fixture(jest.fn(async () => ({ statusCode })));
        const result = await context.sendPushTest({
            ownerId: 1,
            requestId: REQUEST,
            expectedSetEtag: 'set-1',
            title: 'test',
        });
        expect(context.revoked).toEqual([
            [1, '00000000-0000-4000-8000-0000000000d1', 4, 3],
        ]);
        expect(context.sequelize.transaction.mock.calls[2][0]).toEqual({
            type: 'IMMEDIATE',
        });
        expect(JSON.stringify(result)).not.toMatch(/endpoint|p256dh|auth/i);
    }
);

test('reserved crash is recovered ambiguous and never resent', async () => {
    const context = fixture(
        jest.fn(async () => {
            throw Object.assign(new Error('socket lost'), { ambiguous: true });
        })
    );
    await expect(
        context.sendPushTest({
            ownerId: 1,
            requestId: REQUEST,
            expectedSetEtag: 'set-1',
            title: 'test',
        })
    ).rejects.toThrow('socket lost');
    await context.receipts.recoverExternalAttempts();
    await expect(
        context.sendPushTest({
            ownerId: 1,
            requestId: REQUEST,
            expectedSetEtag: 'set-1',
            title: 'test',
        })
    ).resolves.toMatchObject({ status: 'ambiguous' });
    expect(context.send).toHaveBeenCalledTimes(1);
});

test.each([
    ['STALE_SUBSCRIPTION_SET', 412],
    ['PUSH_SUBSCRIPTION_DECRYPT_FAILED', 422],
    ['SUBSCRIPTION_KEY_COLLISION', 409],
])(
    '%s terminalizes the committed receipt and replay performs zero snapshot/provider calls',
    async (code, status) => {
        const context = fixture();
        context.subscriptions.sealedActiveSnapshot.mockRejectedValueOnce(
            Object.assign(new Error(code), { code, status })
        );
        const input = {
            ownerId: 1,
            requestId: REQUEST,
            expectedSetEtag: 'set-1',
            title: 'test',
        };
        await expect(context.sendPushTest(input)).rejects.toThrow(code);
        expect(context.getReceipt()).toMatchObject({
            state: 'terminal',
            response: { error: true, code, http_status: status },
        });
        context.subscriptions.sealedActiveSnapshot.mockClear();
        await expect(context.sendPushTest(input)).rejects.toThrow(code);
        expect(
            context.subscriptions.sealedActiveSnapshot
        ).not.toHaveBeenCalled();
        expect(context.send).not.toHaveBeenCalled();
    }
);

test('status-less decrypt failure returns the same canonical 422 error on first attempt and replay', async () => {
    const context = fixture();
    context.subscriptions.sealedActiveSnapshot.mockRejectedValueOnce(
        new Error('PUSH_SUBSCRIPTION_DECRYPT_FAILED')
    );
    const input = {
        ownerId: 1,
        requestId: REQUEST,
        expectedSetEtag: 'set-1',
        title: 'test',
    };

    await expect(context.sendPushTest(input)).rejects.toMatchObject({
        message: 'PUSH_SUBSCRIPTION_DECRYPT_FAILED',
        code: 'PUSH_SUBSCRIPTION_DECRYPT_FAILED',
        status: 422,
    });
    context.subscriptions.sealedActiveSnapshot.mockClear();
    await expect(context.sendPushTest(input)).rejects.toMatchObject({
        message: 'PUSH_SUBSCRIPTION_DECRYPT_FAILED',
        code: 'PUSH_SUBSCRIPTION_DECRYPT_FAILED',
        status: 422,
    });
    expect(context.subscriptions.sealedActiveSnapshot).not.toHaveBeenCalled();
    expect(context.send).not.toHaveBeenCalled();
});
