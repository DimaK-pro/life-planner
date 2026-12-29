const express = require('express');
const request = require('supertest');
const {
    requireLifePlannerMcpMedia,
    authenticateLifePlannerMcp,
    createLifePlannerMcpLimiters,
} = require('../../../../modules/mcp/lifePlannerMiddleware');
const {
    createLifePlannerMcpRouter,
} = require('../../../../modules/mcp/routes');

const RAW = `tt_${'a'.repeat(64)}`;
const READY = Object.freeze({
    ownerUserId: 7,
    ownerUid: '00000000-0000-4000-8000-000000000972',
    sqliteVersion: '3.45.0',
});

function appFor(token) {
    const app = express();
    const findToken = jest.fn(async () => token);
    app.get(
        '/probe',
        authenticateLifePlannerMcp({ getReadiness: () => READY, findToken }),
        (req, res) => res.json(req.plannerActor)
    );
    return { app, findToken };
}

test.each([
    [
        'active exact token',
        {
            id: 9,
            user_id: 7,
            owner_uid: READY.ownerUid,
            owner_timezone: 'Europe/Moscow',
            abilities: ['life-planner:mcp'],
        },
        `Bearer ${RAW}`,
        200,
    ],
    ['expired/revoked lookup miss', null, `Bearer ${RAW}`, 401],
    [
        'abilities null',
        {
            id: 9,
            user_id: 7,
            owner_uid: READY.ownerUid,
            owner_timezone: 'Europe/Moscow',
            abilities: null,
        },
        `Bearer ${RAW}`,
        403,
    ],
    [
        'other ability',
        {
            id: 9,
            user_id: 7,
            owner_uid: READY.ownerUid,
            owner_timezone: 'Europe/Moscow',
            abilities: ['tasks:write'],
        },
        `Bearer ${RAW}`,
        403,
    ],
    [
        'two abilities',
        {
            id: 9,
            user_id: 7,
            owner_uid: READY.ownerUid,
            owner_timezone: 'Europe/Moscow',
            abilities: ['life-planner:mcp', 'tasks:read'],
        },
        `Bearer ${RAW}`,
        403,
    ],
    [
        'wrong owner',
        {
            id: 9,
            user_id: 8,
            owner_uid: '00000000-0000-4000-8000-000000000973',
            owner_timezone: 'Europe/Moscow',
            abilities: ['life-planner:mcp'],
        },
        `Bearer ${RAW}`,
        403,
    ],
    [
        'wrong owner UID',
        {
            id: 9,
            user_id: 7,
            owner_uid: '00000000-0000-4000-8000-000000000973',
            owner_timezone: 'Europe/Moscow',
            abilities: ['life-planner:mcp'],
        },
        `Bearer ${RAW}`,
        403,
    ],
    [
        'invalid token id',
        {
            id: '9',
            user_id: 7,
            owner_uid: READY.ownerUid,
            owner_timezone: 'Europe/Moscow',
            abilities: ['life-planner:mcp'],
        },
        `Bearer ${RAW}`,
        403,
    ],
    [
        'missing owner timezone',
        {
            id: 9,
            user_id: 7,
            owner_uid: READY.ownerUid,
            owner_timezone: null,
            abilities: ['life-planner:mcp'],
        },
        `Bearer ${RAW}`,
        403,
    ],
    ['OIDC bearer', null, 'Bearer eyJhbGciOiJIUzI1NiJ9.payload.signature', 403],
    ['session/anonymous', null, null, 401],
])(
    '%s has exact principal result',
    async (_label, token, authorization, status) => {
        const { app, findToken } = appFor(token);
        const call = request(app).get('/probe');
        if (authorization) call.set('Authorization', authorization);
        const response = await call;
        expect(response.status).toBe(status);
        if (status === 200) {
            // eslint-disable-next-line jest/no-conditional-expect
            expect(response.body).toEqual({
                kind: 'hermes',
                userId: 7,
                ownerUid: READY.ownerUid,
                ownerTimeZone: 'Europe/Moscow',
                apiTokenId: 9,
            });
        }
        expect(findToken).toHaveBeenCalledTimes(
            authorization?.startsWith('Bearer tt_') ? 1 : 0
        );
    }
);

test('missing readiness fails before token lookup', async () => {
    const findToken = jest.fn();
    const app = express();
    app.get(
        '/probe',
        authenticateLifePlannerMcp({ getReadiness: () => null, findToken }),
        (_req, res) => res.sendStatus(204)
    );
    expect(
        (await request(app).get('/probe').set('Authorization', `Bearer ${RAW}`))
            .status
    ).toBe(503);
    expect(findToken).not.toHaveBeenCalled();
});

test.each([
    ['text/plain', null, 415],
    ['application/x-www-form-urlencoded', null, 415],
    ['text/plain; application/json', null, 415],
    ['application/jsonx', null, 415],
    ['application/json;', null, 415],
    ['application/json; charset=utf-8;', null, 415],
    ['application/json; charset=utf-8; charset=utf-8', null, 415],
    ['application/json, text/plain', null, 415],
    ['application/json; charset="utf-8"', null, 415],
    ['application/json; boundary=x', null, 415],
    [
        'application/json; charset=utf-8, application/vnd.life-planner+json',
        null,
        415,
    ],
    ['application/json', '?debug=1', 404],
])(
    '%s%s is rejected before readiness, auth, parser, or service',
    async (contentType, query, status) => {
        const app = express();
        const readiness = jest.fn();
        const authenticate = jest.fn();
        const parse = jest.fn();
        const service = jest.fn();
        app.post(
            '/api/mcp/life-planner',
            requireLifePlannerMcpMedia,
            (_req, _res, next) => {
                readiness();
                next();
            },
            (_req, _res, next) => {
                authenticate();
                next();
            },
            (_req, _res, next) => {
                parse();
                next();
            },
            (_req, res) => {
                service();
                res.sendStatus(204);
            }
        );
        const response = await request(app)
            .post(`/api/mcp/life-planner${query || ''}`)
            .set('Content-Type', contentType)
            .send('{}');
        expect(response.status).toBe(status);
        expect(readiness).not.toHaveBeenCalled();
        expect(authenticate).not.toHaveBeenCalled();
        expect(parse).not.toHaveBeenCalled();
        expect(service).not.toHaveBeenCalled();
    }
);

test.each([
    'application/json',
    'application/json;charset=utf-8',
    'application/json; charset=utf-8',
    'Application/JSON; Charset=UTF-8',
    'application/vnd.life-planner+json',
    'application/vnd.life-planner+json;charset=utf-8',
])('%s passes the closed media gate', async (contentType) => {
    const app = express();
    app.post('/api/mcp/life-planner', requireLifePlannerMcpMedia, (_req, res) =>
        res.sendStatus(204)
    );
    expect(
        (
            await request(app)
                .post('/api/mcp/life-planner')
                .set('Content-Type', contentType)
                .send('{}')
        ).status
    ).toBe(204);
});

function rateLimitedApp({ preAuthLimit, authenticatedLimit }) {
    const app = express();
    const ready = jest.fn((_req, _res, next) => next());
    const authenticate = jest.fn((req, _res, next) => {
        req.plannerActor = Object.freeze({
            kind: 'hermes',
            userId: 7,
            ownerUid: READY.ownerUid,
            ownerTimeZone: 'Europe/Moscow',
            apiTokenId: Number(req.get('X-Test-Token-Id')),
        });
        next();
    });
    const parser = express.json();
    const parseJson = jest.fn((req, res, next) => parser(req, res, next));
    const handleRequest = jest.fn((_req, res) => res.sendStatus(204));
    const limits = createLifePlannerMcpLimiters({
        enabled: true,
        preAuthWindowMs: 60_000,
        preAuthLimit,
        authenticatedWindowMs: 60_000,
        authenticatedLimit,
    });
    app.use(
        '/api/mcp/life-planner',
        createLifePlannerMcpRouter({
            mediaGate: requireLifePlannerMcpMedia,
            ...limits,
            requireReady: ready,
            authenticate,
            parseJson,
            handleRequest,
        })
    );
    return { app, ready, authenticate, parseJson, handleRequest };
}

function limitedPost(app, tokenId) {
    return request(app)
        .post('/api/mcp/life-planner')
        .set('X-Test-Token-Id', String(tokenId))
        .set('Content-Type', 'application/json')
        .send('{}');
}

test('production-enabled pre-auth IP limiter stops work before readiness and token lookup', async () => {
    const fixture = rateLimitedApp({
        preAuthLimit: 1,
        authenticatedLimit: 100,
    });
    expect((await limitedPost(fixture.app, 9)).status).toBe(204);
    expect(await limitedPost(fixture.app, 9)).toMatchObject({
        status: 429,
        body: { code: 'RATE_LIMITED' },
    });
    for (const spy of [
        fixture.ready,
        fixture.authenticate,
        fixture.parseJson,
        fixture.handleRequest,
    ])
        expect(spy).toHaveBeenCalledTimes(1);
});

test('production-enabled post-auth limiter is isolated by authenticated token ID', async () => {
    const fixture = rateLimitedApp({
        preAuthLimit: 100,
        authenticatedLimit: 1,
    });
    expect((await limitedPost(fixture.app, 9)).status).toBe(204);
    expect(await limitedPost(fixture.app, 9)).toMatchObject({
        status: 429,
        body: { code: 'RATE_LIMITED' },
    });
    expect((await limitedPost(fixture.app, 10)).status).toBe(204);
    expect(fixture.ready).toHaveBeenCalledTimes(3);
    expect(fixture.authenticate).toHaveBeenCalledTimes(3);
    expect(fixture.parseJson).toHaveBeenCalledTimes(2);
    expect(fixture.handleRequest).toHaveBeenCalledTimes(2);
});
