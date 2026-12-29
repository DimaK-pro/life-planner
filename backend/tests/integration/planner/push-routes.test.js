const express = require('express');
const request = require('supertest');
const zlib = require('node:zlib');
const {
    createPushController,
} = require('../../../modules/planner/push/controller');
const {
    createPushRoutes,
    installPushBodyParsers,
} = require('../../../modules/planner/push/routes');
const {
    createPushTestService,
} = require('../../../modules/planner/push/pushTestService');
const {
    createPushDependencies,
} = require('../../../modules/planner/push/runtime');

const ISSUE_ID = '00000000-0000-4000-8000-0000000000a1';
const AUTH = Buffer.alloc(16, 1).toString('base64url');
const P256DH = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 2)]).toString(
    'base64url'
);

function createFixture() {
    const globalErrorLog = jest.fn();
    const provider = { send: jest.fn(async () => ({ statusCode: 201 })) };
    let reserved = false;
    const receipts = {
        findExternalReceipt: jest.fn(async () =>
            reserved
                ? {
                      metadata: {
                          request_hash: 'fixture',
                          state: 'terminal',
                          response: {
                              status: 'terminal',
                              attempted: 1,
                              accepted: 1,
                              failed: 0,
                              status_codes: [201],
                          },
                      },
                  }
                : null
        ),
        assertExternalReplayOrConflict: jest.fn(
            ({ receipt }) => receipt.metadata.response
        ),
        reserveExternalAttempt: jest.fn(async () =>
            reserved
                ? {
                      created: false,
                      response: {
                          status: 'terminal',
                          attempted: 1,
                          accepted: 1,
                          failed: 0,
                          status_codes: [201],
                      },
                  }
                : ((reserved = true), { created: true })
        ),
        finishExternalAttempt: jest.fn(async () => undefined),
    };
    const subscriptions = {
        create: jest.fn(async ({ uid }) => ({
            uid,
            version: 1,
            subscription_set_etag: 'set-1',
        })),
        revoke: jest.fn(async ({ uid }) => ({
            uid,
            version: 2,
            revoked: true,
            subscription_set_etag: 'set-2',
        })),
        sealedActiveSnapshot: jest.fn(async () => [
            {
                uid: '00000000-0000-4000-8000-0000000000b1',
                version: 1,
                subscription: {
                    endpoint: 'https://push.example.test/x',
                    keys: { auth: AUTH, p256dh: P256DH },
                },
            },
        ]),
        revokeIfVersion: jest.fn(async () => true),
        readActiveStatus: jest.fn(async () => ({
            subscriptions: [
                {
                    uid: '00000000-0000-4000-8000-0000000000b1',
                    version: 1,
                    endpoint_hash: 'e'.repeat(64),
                },
            ],
            subscription_set_etag: 'set-1',
        })),
    };
    const sequelize = {
        transaction: (options, work) =>
            (typeof options === 'function' ? options : work)({ id: 'tx' }),
    };
    const sendPushTest = createPushTestService({
        sequelize,
        receipts,
        subscriptions,
        provider,
        transactionNow: () => 1,
    });
    const controller = createPushController({
        publicKey: 'public-test-key',
        subscriptions,
        sendPushTest,
    });
    const app = express();
    const requireOwner = (req, res, next) => {
        if (req.get('Authorization'))
            return res.status(403).json({ code: 'ABILITY_DENIED' });
        req.currentUser = {
            id: 1,
            uid: 'owner-1',
            timezone: 'Europe/Moscow',
        };
        return next();
    };
    const requireCsrf = (req, res, next) =>
        req.get('x-csrf-token') === 'csrf'
            ? next()
            : res.status(403).json({ code: 'CSRF' });
    installPushBodyParsers(app);
    app.use(express.json({ limit: '10mb' }));
    app.use(
        '/api/planner',
        createPushRoutes({ requireOwner, requireCsrf, controller })
    );
    app.use((error, _req, res, _next) => {
        globalErrorLog(error);
        return res.status(599).json({ code: 'GLOBAL_ERROR_HANDLER' });
    });
    const ownerHeaders = (extra = {}) => ({
        Cookie: 'session=owner',
        'x-csrf-token': 'csrf',
        ...extra,
    });
    return {
        app,
        ownerHeaders,
        provider,
        subscriptions,
        globalErrorLog,
    };
}

test('subscription create accepts only the closed DTO and all mutation preconditions', async () => {
    const fixture = createFixture();
    const body = {
        uid: '00000000-0000-4000-8000-0000000000a2',
        endpoint: 'https://push.example.test/sub',
        expirationTime: null,
        keys: { p256dh: P256DH, auth: AUTH },
    };
    const headers = fixture.ownerHeaders({
        'Idempotency-Key': ISSUE_ID,
        'If-None-Match': '*',
    });
    await request(fixture.app)
        .post('/api/planner/push-subscriptions')
        .set(headers)
        .send(body)
        .expect(201)
        .expect('ETag', 'set-1');
    expect(fixture.subscriptions.create).toHaveBeenCalledWith({
        ownerId: 1,
        uid: body.uid,
        subscription: body,
        requestId: ISSUE_ID,
        expectedAbsent: '*',
    });
    await request(fixture.app)
        .post('/api/planner/push-subscriptions')
        .set(fixture.ownerHeaders())
        .send({ ...body, endpoint_hash: 'forged' })
        .expect(422);
    await request(fixture.app)
        .post('/api/planner/push-subscriptions')
        .set(headers)
        .send({ uid: body.uid, endpoint: body.endpoint, expirationTime: null })
        .expect(422);
    await request(fixture.app)
        .post('/api/planner/push-subscriptions')
        .set(
            fixture.ownerHeaders({
                'Idempotency-Key': 'not-a-uuid',
                'If-None-Match': '*',
            })
        )
        .send(body)
        .expect(422);
    await request(fixture.app)
        .post('/api/planner/push-subscriptions')
        .set(fixture.ownerHeaders({ 'Idempotency-Key': ISSUE_ID }))
        .send(body)
        .expect(428);
});

test.each([
    [{ auth: AUTH.slice(1), p256dh: P256DH }, null],
    [{ auth: AUTH, p256dh: Buffer.alloc(65, 2).toString('base64url') }, null],
    [{ auth: `${AUTH}=`, p256dh: P256DH }, null],
    [{ auth: AUTH, p256dh: P256DH }, -1],
    [{ auth: AUTH, p256dh: P256DH }, 1.5],
    [{ auth: AUTH, p256dh: P256DH }, Number.MAX_SAFE_INTEGER + 1],
])(
    'subscription rejects noncanonical keys or expiration %#',
    async (keys, expirationTime) => {
        const fixture = createFixture();
        const body = {
            uid: '00000000-0000-4000-8000-0000000000a2',
            endpoint: 'https://push.example.test/sub',
            expirationTime,
            keys,
        };
        const headers = fixture.ownerHeaders({
            'Idempotency-Key': ISSUE_ID,
            'If-None-Match': '*',
        });
        await request(fixture.app)
            .post('/api/planner/push-subscriptions')
            .set(headers)
            .send(body)
            .expect(422);
        expect(fixture.subscriptions.create).not.toHaveBeenCalled();
    }
);

test('pre-global literal parsers reject oversized decompressed bodies before controller', async () => {
    const fixture = createFixture();
    const headers = fixture.ownerHeaders({
        'Idempotency-Key': ISSUE_ID,
        'If-None-Match': '*',
        'Content-Encoding': 'identity',
    });
    const body = {
        uid: '00000000-0000-4000-8000-0000000000a2',
        endpoint: 'https://push.example.test/sub',
        expirationTime: null,
        keys: { auth: AUTH, p256dh: P256DH },
        padding: 'x'.repeat(17000),
    };
    await request(fixture.app)
        .post('/api/planner/push-subscriptions')
        .set(headers)
        .send(body)
        .expect(413);
    await request(fixture.app)
        .post('/api/planner/push-test')
        .set(
            fixture.ownerHeaders({
                'Idempotency-Key': ISSUE_ID,
                'If-Match': 'set-1',
            })
        )
        .send({ title: 'x'.repeat(5000) })
        .expect(413);
    expect(fixture.subscriptions.create).not.toHaveBeenCalled();
    expect(fixture.provider.send).not.toHaveBeenCalled();
});

test('compressed input is limited by decompressed bytes at the pre-global parser', async () => {
    const fixture = createFixture();
    const payload = Buffer.from(JSON.stringify({ title: 'x'.repeat(5000) }));
    await request(fixture.app)
        .post('/api/planner/push-test')
        .set(
            fixture.ownerHeaders({
                'Idempotency-Key': ISSUE_ID,
                'If-Match': 'set-1',
                'Content-Encoding': 'gzip',
                'Content-Type': 'application/json',
            })
        )
        .send(zlib.gzipSync(payload))
        .expect(413);
    expect(fixture.provider.send).not.toHaveBeenCalled();
});

test.each([
    [
        '/api/planner/push-subscriptions',
        {
            'Idempotency-Key': ISSUE_ID,
            'If-None-Match': '*',
        },
        'INVALID_PUSH_SUBSCRIPTION',
    ],
    [
        '/api/planner/push-test',
        {
            'Idempotency-Key': ISSUE_ID,
            'If-Match': 'set-1',
        },
        'INVALID_PUSH_TEST',
    ],
])(
    '%s contains malformed JSON locally without logging its body',
    async (path, extraHeaders, code) => {
        const fixture = createFixture();
        const secret = 'push-secret-must-not-escape';
        const response = await request(fixture.app)
            .post(path)
            .set(fixture.ownerHeaders(extraHeaders))
            .set('Content-Type', 'application/json')
            .send(`{"title":"${secret}"`)
            .expect(422);

        expect(response.body).toEqual({ code });
        expect(response.text).not.toContain(secret);
        expect(response.text).not.toMatch(/Unexpected|JSON|parse/i);
        expect(fixture.globalErrorLog).not.toHaveBeenCalled();
        expect(fixture.provider.send).not.toHaveBeenCalled();
        expect(fixture.subscriptions.create).not.toHaveBeenCalled();
    }
);

test('push parser contains unsupported encodings without forwarding raw errors', async () => {
    const fixture = createFixture();
    const secret = 'encoded-push-secret-must-not-escape';
    const response = await request(fixture.app)
        .post('/api/planner/push-test')
        .set(
            fixture.ownerHeaders({
                'Idempotency-Key': ISSUE_ID,
                'If-Match': 'set-1',
                'Content-Encoding': 'compress',
            })
        )
        .set('Content-Type', 'application/json')
        .send(`{"title":"${secret}"}`)
        .expect(415);

    expect(response.body).toEqual({ code: 'UNSUPPORTED_MEDIA_TYPE' });
    expect(response.text).not.toContain(secret);
    expect(fixture.globalErrorLog).not.toHaveBeenCalled();
    expect(fixture.provider.send).not.toHaveBeenCalled();
});

test('revoke requires row and set CAS plus a UUID-v4 request id', async () => {
    const fixture = createFixture();
    const headers = fixture.ownerHeaders({
        'Idempotency-Key': ISSUE_ID,
        'If-Match': '"push:00000000-0000-4000-8000-0000000000b1:1"',
        'If-Subscription-Set-Match': 'set-1',
    });
    await request(fixture.app)
        .delete(
            '/api/planner/push-subscriptions/00000000-0000-4000-8000-0000000000b1'
        )
        .set(headers)
        .expect(200);
    expect(fixture.subscriptions.revoke).toHaveBeenCalledWith({
        ownerId: 1,
        uid: '00000000-0000-4000-8000-0000000000b1',
        expectedVersion: 1,
        expectedSetEtag: 'set-1',
        requestId: ISSUE_ID,
    });
});

test.each(['0', '9007199254740992', '999999999999999999999999999999'])(
    'revoke rejects unsafe version %s before service',
    async (version) => {
        const fixture = createFixture();
        const headers = fixture.ownerHeaders({
            'Idempotency-Key': ISSUE_ID,
            'If-Match': `"push:00000000-0000-4000-8000-0000000000b1:${version}"`,
            'If-Subscription-Set-Match': 'set-1',
        });
        await request(fixture.app)
            .delete(
                '/api/planner/push-subscriptions/00000000-0000-4000-8000-0000000000b1'
            )
            .set(headers)
            .expect(428);
        expect(fixture.subscriptions.revoke).not.toHaveBeenCalled();
    }
);

test('same UUID-v4 push-test key replays without resend', async () => {
    const fixture = createFixture();
    const headers = fixture.ownerHeaders({
        'Idempotency-Key': ISSUE_ID,
        'If-Match': 'set-1',
    });
    await request(fixture.app)
        .post('/api/planner/push-test')
        .set(headers)
        .send({ title: 'Test reminder' })
        .expect(200);
    await request(fixture.app)
        .post('/api/planner/push-test')
        .set(headers)
        .send({ title: 'Test reminder' })
        .expect(200);
    expect(fixture.provider.send).toHaveBeenCalledTimes(1);
});

test.each([
    null,
    [],
    {},
    { title: '' },
    { title: '   ' },
    { title: 'ok', extra: true },
])('push test rejects malformed closed body %p as 422', async (body) => {
    const fixture = createFixture();
    const headers = fixture.ownerHeaders({
        'Idempotency-Key': ISSUE_ID,
        'If-Match': 'set-1',
    });
    await request(fixture.app)
        .post('/api/planner/push-test')
        .set(headers)
        .send(body)
        .expect(422);
    expect(fixture.provider.send).not.toHaveBeenCalled();
});

test('requires an idempotency header before service', async () => {
    const fixture = createFixture();
    await request(fixture.app)
        .post('/api/planner/push-test')
        .set(fixture.ownerHeaders({ 'If-Match': 'set-1' }))
        .send({ title: 'Test reminder' })
        .expect(422);
    expect(fixture.provider.send).not.toHaveBeenCalled();
});

test('Hermes bearer is denied before controller', async () => {
    const fixture = createFixture();
    await request(fixture.app)
        .get('/api/planner/push-key')
        .set('Authorization', 'Bearer tt_test')
        .expect(403);
    expect(fixture.subscriptions.create).not.toHaveBeenCalled();
});

test('read-only key is owner-gated but does not require CSRF', async () => {
    const fixture = createFixture();
    const response = await request(fixture.app)
        .get('/api/planner/push-key')
        .set('Cookie', 'session=owner')
        .expect(200);
    expect(response.body).toEqual({ public_key: 'public-test-key' });
});

test('active status is owner-only, secret-free, and needs no CSRF', async () => {
    const fixture = createFixture();
    const response = await request(fixture.app)
        .get('/api/planner/push-subscriptions')
        .set('Cookie', 'session=owner')
        .expect(200)
        .expect('ETag', 'set-1');
    expect(response.body).toEqual({
        subscriptions: [
            {
                uid: '00000000-0000-4000-8000-0000000000b1',
                version: 1,
                endpoint_hash: 'e'.repeat(64),
            },
        ],
    });
    expect(JSON.stringify(response.body)).not.toMatch(
        /cipher|auth|p256dh|endpoint(?:"|:)/i
    );
});

test('disabled browser push fails closed while canonical notification snapshots stay available', async () => {
    const dependencies = createPushDependencies({
        config: { enabled: false },
        sequelize: {},
        models: {},
        receipts: {},
        webPush: {},
        now: () => 1,
    });
    expect(dependencies.enabled).toBe(false);
    expect(dependencies.provider).toBeNull();
    for (const operation of [
        dependencies.subscriptions.create,
        dependencies.subscriptions.revoke,
        dependencies.subscriptions.readActiveStatus,
        dependencies.subscriptions.sealedActiveSnapshot,
        dependencies.sendPushTest,
    ]) {
        let error;
        try {
            operation();
        } catch (caught) {
            error = caught;
        }
        expect(error).toMatchObject({
            message: 'WEB_PUSH_DISABLED',
            code: 'WEB_PUSH_DISABLED',
            status: 503,
        });
    }
    await expect(
        dependencies.subscriptions.sealedCurrentActiveSnapshot()
    ).resolves.toEqual([]);
});
