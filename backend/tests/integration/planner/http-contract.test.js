'use strict';

const { spawnSync } = require('node:child_process');
const { rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { gzipSync } = require('node:zlib');
const request = require('supertest');
const app = require('../../../app');
const { Action, Task, TaskEvent, User } = require('../../../models');
const { computeTaskEtag } = require('../../../modules/planner/domain/etag');
const {
    createPlannerOwner,
    createPlannerTask,
    createPlannerArea,
} = require('../../helpers/plannerTestUtils');

const CONTEXT_RANGE = Object.freeze({
    from: '2026-09-01',
    to: '2026-09-07',
});
const TASK_UID = '00000000-0000-4000-8000-000000002301';
const APPLY_UID = '00000000-0000-4000-8000-000000002302';
const PREVIEW_UID = '00000000-0000-4000-8000-000000002303';
const PLANNER_JSON_LIMIT_BYTES = 262144;
const NOT_FOUND_BODY = Object.freeze({
    error: 'Not Found',
    message: 'The requested resource could not be found.',
});

let owner;
let task;
let agent;

function previewBody(overrides = {}) {
    return {
        contract_version: 1,
        context_from: null,
        context_to: null,
        context_etag: null,
        operations: [
            {
                type: 'task_update',
                uid: task.uid,
                expected_revision: 1,
                name: 'After HTTP apply',
            },
        ],
        ...overrides,
    };
}

function applyBody(preview, base = previewBody()) {
    return {
        ...base,
        preview_hash: preview.preview_hash,
        impact_hash: preview.impact_hash,
        protected_choices: {},
    };
}

function jsonBodyOfBytes(byteLength) {
    const prefix = Buffer.from('{"padding":"');
    const suffix = Buffer.from('"}');
    if (byteLength < prefix.length + suffix.length) {
        throw new Error('BODY_TOO_SMALL');
    }
    return Buffer.concat([
        prefix,
        Buffer.alloc(byteLength - prefix.length - suffix.length, 0x61),
        suffix,
    ]);
}

async function expectOriginalTaskAndNoPlannerWrites() {
    await task.reload();
    expect(task).toMatchObject({
        name: 'Before HTTP apply',
        planner_revision: 1,
    });
    expect(await TaskEvent.count()).toBe(0);
    expect(await Action.count()).toBe(0);
}

function removeSqliteFiles(databasePath) {
    for (const suffix of ['', '-journal', '-shm', '-wal']) {
        rmSync(`${databasePath}${suffix}`, { force: true });
    }
}

describe('owner-session planner HTTP contract', () => {
    beforeEach(async () => {
        owner = await createPlannerOwner({
            email: 'planner-http@example.com',
            uid: 'planner-http-owner',
        });
        task = await createPlannerTask(owner, {
            uid: TASK_UID,
            name: 'Before HTTP apply',
            status: Task.STATUS.NOT_STARTED,
            planner_revision: 1,
        });
        global.seedLifePlannerReadinessForOwner(owner);
        agent = request.agent(app);
        await agent
            .post('/api/login')
            .send({ email: owner.email, password: 'password123' })
            .expect(200);
    });

    test('owner context returns a strong context ETag and opaque per-Task ETag', async () => {
        const response = await agent
            .get('/api/planner/context')
            .query(CONTEXT_RANGE)
            .expect(200);

        expect(response.body).toMatchObject({
            contract_version: 1,
            from: CONTEXT_RANGE.from,
            to: CONTEXT_RANGE.to,
            context_etag: expect.stringMatching(/^[a-f0-9]{64}$/),
        });
        expect(response.headers.etag).toBe(
            `"context:${response.body.context_etag}"`
        );
        const projected = response.body.tasks.find(
            ({ uid }) => uid === task.uid
        );
        expect(projected.etag).toBe(
            computeTaskEtag({ uid: task.uid, planner_revision: 1 })
        );
    });

    test('planner context authenticates the owner exactly once', async () => {
        const userRead = jest.spyOn(User, 'findByPk');
        try {
            await agent
                .get('/api/planner/context')
                .query(CONTEXT_RANGE)
                .expect(200);
            expect(userRead).toHaveBeenCalledTimes(1);
            expect(userRead).toHaveBeenCalledWith(owner.id);
        } finally {
            userRead.mockRestore();
        }
    });

    test('readiness and owner-session failures happen before planner reads', async () => {
        const other = await createPlannerOwner({
            email: 'planner-http-other@example.com',
            uid: 'planner-http-other',
        });
        const otherAgent = request.agent(app);
        await otherAgent
            .post('/api/login')
            .send({ email: other.email, password: 'password123' })
            .expect(200);
        const taskRead = jest.spyOn(Task, 'findAll');

        try {
            await request(app)
                .get('/api/planner/context')
                .query(CONTEXT_RANGE)
                .expect(401, { code: 'AUTHENTICATION_REQUIRED' });
            await agent
                .get('/api/planner/context')
                .set('Authorization', 'Bearer tt_disallowed')
                .query(CONTEXT_RANGE)
                .expect(403, { code: 'ABILITY_DENIED' });
            await otherAgent
                .get('/api/planner/context')
                .query(CONTEXT_RANGE)
                .expect(403, { code: 'ABILITY_DENIED' });

            global.resetLifePlannerReadiness();
            await agent
                .get('/api/planner/context')
                .query(CONTEXT_RANGE)
                .expect(503, { code: 'NOT_READY' });

            expect(taskRead).not.toHaveBeenCalled();
        } finally {
            taskRead.mockRestore();
        }
    });

    test('context accepts only its four query fields and couples archived lookup to a nonempty query', async () => {
        const archived = await createPlannerTask(owner, {
            uid: '00000000-0000-4000-8000-000000002304',
            name: 'Archived lookup needle',
            status: Task.STATUS.NOT_STARTED,
            archived_at: new Date('2026-08-01T00:00:00.000Z'),
        });

        const activeOnly = await agent
            .get('/api/planner/context')
            .query({
                ...CONTEXT_RANGE,
                query: 'lookup needle',
                include_archived: 'false',
            })
            .expect(200);
        expect(activeOnly.body.tasks.map(({ uid }) => uid)).not.toContain(
            archived.uid
        );

        const withArchived = await agent
            .get('/api/planner/context')
            .query({
                ...CONTEXT_RANGE,
                query: 'lookup needle',
                include_archived: 'true',
            })
            .expect(200);
        expect(withArchived.body.tasks.map(({ uid }) => uid)).toContain(
            archived.uid
        );

        await agent
            .get('/api/planner/context')
            .query({ ...CONTEXT_RANGE, include_archived: 'false' })
            .expect(200);

        await agent
            .get('/api/planner/context')
            .query({ ...CONTEXT_RANGE, q: 'lookup needle' })
            .expect(422, {
                code: 'UNKNOWN_FIELD',
                details: { field: 'q' },
            });
        await agent
            .get('/api/planner/context')
            .query({ ...CONTEXT_RANGE, include_archived: 'true' })
            .expect(422, { code: 'INVALID_QUERY' });
        await agent
            .get('/api/planner/context')
            .query({
                ...CONTEXT_RANGE,
                query: ' \t ',
                include_archived: 'true',
            })
            .expect(422, { code: 'INVALID_QUERY' });

        for (const invalid of ['', 'TRUE', '1']) {
            await agent
                .get('/api/planner/context')
                .query({
                    ...CONTEXT_RANGE,
                    query: 'lookup needle',
                    include_archived: invalid,
                })
                .expect(422, {
                    code: 'INVALID_QUERY',
                    details: { field: 'include_archived' },
                });
        }

        await agent
            .get('/api/planner/context')
            .query({
                ...CONTEXT_RANGE,
                query: ['lookup needle', 'different query'],
            })
            .expect(422, { code: 'INVALID_QUERY' });
        await agent
            .get('/api/planner/context')
            .query({
                ...CONTEXT_RANGE,
                query: 'lookup needle',
                include_archived: ['true', 'false'],
            })
            .expect(422, {
                code: 'INVALID_QUERY',
                details: { field: 'include_archived' },
            });
    });

    test('context admits at most 366 local dates', async () => {
        const boundary = await agent
            .get('/api/planner/context')
            .query({ from: '2026-01-01', to: '2027-01-01' })
            .expect(200);
        expect(boundary.body).toMatchObject({
            from: '2026-01-01',
            to: '2027-01-01',
        });
        await agent
            .get('/api/planner/context')
            .query({ from: '2026-01-01', to: '2027-01-02' })
            .expect(422, {
                code: 'CONTEXT_RANGE_TOO_LARGE',
                details: { max_local_dates: 366 },
            });
        await agent
            .get('/api/planner/context')
            .query({ from: '2026-09-07', to: '2026-09-01' })
            .expect(422, { code: 'INVALID_CONTEXT_RANGE' });
        await agent
            .get('/api/planner/context')
            .query({ from: '2026-02-30', to: '2026-03-01' })
            .expect(422, { code: 'INVALID_CONTEXT_RANGE' });
    });

    test('context accepts one exact owner scope pair without widening the MCP query contract', async () => {
        const archived = await createPlannerArea(owner, {
            uid: '00000000-0000-4000-8000-000000002305',
            name: 'Archived exact Area',
            archived_at: new Date('2026-08-01T00:00:00.000Z'),
        });
        const accepted = await agent
            .get('/api/planner/context')
            .query({
                from: '2026-09-01',
                to: '2026-09-07',
                scope_type: 'area',
                scope_uid: archived.uid,
                include_archived: 'true',
            })
            .expect(200);
        expect(
            accepted.body.areas.filter((row) => row.uid === archived.uid)
        ).toEqual([
            expect.objectContaining({
                scope_etag: expect.stringMatching(/^[0-9a-f]{64}$/),
            }),
        ]);
        await agent
            .get('/api/planner/context')
            .query({ from: '2026-09-01', to: '2026-09-07', scope_type: 'area' })
            .expect(422, {
                code: 'INVALID_QUERY',
                details: { field: 'scope_type,scope_uid' },
            });
        await agent
            .get('/api/planner/context')
            .query({
                from: '2026-09-01',
                to: '2026-09-07',
                query: 'Archived',
                scope_type: 'area',
                scope_uid: archived.uid,
                include_archived: 'true',
            })
            .expect(422, { code: 'INVALID_QUERY' });
    });

    test('HTTP context enforces the exact 50-row query boundary', async () => {
        const matches = Array.from({ length: 50 }, (_value, index) => ({
            uid: `00000000-0000-4001-8000-${String(index).padStart(12, '0')}`,
            name: `HTTP bounded needle ${index}`,
            user_id: owner.id,
            status: Task.STATUS.NOT_STARTED,
            habit_mode: false,
            archived_at: null,
            planner_revision: 1,
        }));
        await Task.bulkCreate(matches);

        const accepted = await agent
            .get('/api/planner/context')
            .query({ ...CONTEXT_RANGE, query: 'HTTP bounded needle' })
            .expect(200);
        const acceptedUids = accepted.body.tasks.map(({ uid }) => uid);
        expect(acceptedUids).toHaveLength(50);
        expect(acceptedUids).toEqual([...acceptedUids].sort());

        await createPlannerTask(owner, {
            uid: '00000000-0000-4001-8000-000000000050',
            name: 'HTTP bounded needle overflow',
        });
        await agent
            .get('/api/planner/context')
            .query({ ...CONTEXT_RANGE, query: 'HTTP bounded needle' })
            .expect(413, {
                code: 'CONTEXT_QUERY_TOO_LARGE',
                details: { limit: 50 },
            });
    });

    test('preview is stateless, accepts a correlation ID, and rejects a stale revision', async () => {
        const plain = await agent
            .post('/api/planner/changes/preview')
            .send(previewBody())
            .expect(200);
        const correlated = await agent
            .post('/api/planner/changes/preview')
            .send(previewBody({ request_id: PREVIEW_UID }))
            .expect(200);

        expect(correlated.body.preview_hash).toBe(plain.body.preview_hash);
        expect(correlated.body.impact_hash).toBe(plain.body.impact_hash);
        await expectOriginalTaskAndNoPlannerWrites();

        const stale = await agent
            .post('/api/planner/changes/preview')
            .send(
                previewBody({
                    operations: [
                        {
                            type: 'task_update',
                            uid: task.uid,
                            expected_revision: 99,
                            name: 'Stale',
                        },
                    ],
                })
            )
            .expect(412);
        expect(stale.body.code).toBe('STALE_VERSION');
        await expectOriginalTaskAndNoPlannerWrites();
    });

    test('apply requires the Idempotency-Key header, rejects a body channel, and validates UUID-v4', async () => {
        const base = previewBody();
        const preview = (
            await agent
                .post('/api/planner/changes/preview')
                .send(base)
                .expect(200)
        ).body;
        const body = applyBody(preview, base);

        await agent
            .post('/api/planner/changes/apply')
            .send(body)
            .expect(428, { code: 'IDEMPOTENCY_KEY_REQUIRED' });
        await agent
            .post('/api/planner/changes/apply')
            .set('Idempotency-Key', APPLY_UID)
            .send({ ...body, request_id: APPLY_UID })
            .expect(422, {
                code: 'UNKNOWN_FIELD',
                details: { field: 'request_id' },
            });
        const invalid = await agent
            .post('/api/planner/changes/apply')
            .set('Idempotency-Key', 'not-a-uuid')
            .send(body)
            .expect(422);
        expect(invalid.body).toEqual({
            code: 'INVALID_UUID',
            details: { field: 'Idempotency-Key' },
        });
        await expectOriginalTaskAndNoPlannerWrites();
    });

    test('a changed context rejects the old preview with zero writes', async () => {
        const context = (
            await agent
                .get('/api/planner/context')
                .query(CONTEXT_RANGE)
                .expect(200)
        ).body;
        const base = previewBody({
            context_from: context.from,
            context_to: context.to,
            context_etag: context.context_etag,
        });
        const preview = (
            await agent
                .post('/api/planner/changes/preview')
                .send(base)
                .expect(200)
        ).body;
        await createPlannerTask(owner, {
            uid: '00000000-0000-4000-8000-000000002305',
            name: 'Changed context',
        });

        const response = await agent
            .post('/api/planner/changes/apply')
            .set('Idempotency-Key', APPLY_UID)
            .send(applyBody(preview, base))
            .expect(409);
        expect(response.body).toEqual({ code: 'PREVIEW_CHANGED' });
        await expectOriginalTaskAndNoPlannerWrites();
    });

    test('apply persists one immutable receipt, replays it, and conflicts on a changed body', async () => {
        const base = previewBody();
        const preview = (
            await agent
                .post('/api/planner/changes/preview')
                .send(base)
                .expect(200)
        ).body;
        const body = applyBody(preview, base);

        const first = await agent
            .post('/api/planner/changes/apply')
            .set('Idempotency-Key', APPLY_UID)
            .send(body)
            .expect(200);
        expect(first.body).toMatchObject({
            contract_version: 1,
            request_id: APPLY_UID,
            effects: expect.any(Array),
            context_etag: null,
        });

        const replay = await agent
            .post('/api/planner/changes/apply')
            .set('Idempotency-Key', APPLY_UID)
            .send(body)
            .expect(200);
        expect(replay.body).toEqual(first.body);

        const conflict = await agent
            .post('/api/planner/changes/apply')
            .set('Idempotency-Key', APPLY_UID)
            .send(
                applyBody(preview, {
                    ...base,
                    operations: [
                        {
                            ...base.operations[0],
                            name: 'Different request body',
                        },
                    ],
                })
            )
            .expect(409);
        expect(conflict.body).toEqual({ code: 'IDEMPOTENCY_CONFLICT' });

        expect(
            await Action.count({
                where: {
                    resource_type: 'life_planner_receipt',
                    resource_uid: APPLY_UID,
                    actor_user_id: owner.id,
                },
            })
        ).toBe(1);
        expect(
            await Action.findOne({
                where: {
                    resource_type: 'life_planner_receipt',
                    resource_uid: APPLY_UID,
                    actor_user_id: owner.id,
                },
            })
        ).not.toBeNull();
        await task.reload();
        expect(task).toMatchObject({
            name: 'After HTTP apply',
            planner_revision: 2,
        });
    });

    test.each([
        [
            'form',
            (builder) => builder.type('form').send({ contract_version: 1 }),
        ],
        [
            'text',
            (builder) => builder.type('text').send('{"contract_version":1}'),
        ],
        [
            'octet-stream',
            (builder) =>
                builder
                    .set('Content-Type', 'application/octet-stream')
                    .send(Buffer.from('{"contract_version":1}')),
        ],
        [
            'structured +json',
            (builder) =>
                builder
                    .set('Content-Type', 'application/merge-patch+json')
                    .send(JSON.stringify(previewBody())),
        ],
        ['missing Content-Type', (builder) => builder.unset('Content-Type')],
    ])(
        'planner mutations reject %s before parsing or writing',
        async (_label, sendUnsupported) => {
            const response = await sendUnsupported(
                agent.post('/api/planner/changes/preview')
            ).expect(415);

            expect(response.body).toEqual({
                code: 'UNSUPPORTED_MEDIA_TYPE',
                allowed: 'application/json',
            });
            await expectOriginalTaskAndNoPlannerWrites();
        }
    );

    test('application/json accepts charset parameters but malformed JSON delegates to the application error path', async () => {
        await agent
            .post('/api/planner/changes/preview')
            .set('Content-Type', 'application/json; charset=utf-8')
            .send(previewBody())
            .expect(200);
        await expectOriginalTaskAndNoPlannerWrites();

        const malformed = await agent
            .post('/api/planner/changes/preview')
            .set('Content-Type', 'application/json')
            .send('{"contract_version":')
            .expect(400);
        expect(malformed.body.code).toBe('INTERNAL_ERROR');
        await expectOriginalTaskAndNoPlannerWrites();
    });

    test.each([
        ['identity', (body) => body, null],
        ['gzip', (body) => gzipSync(body), 'gzip'],
    ])(
        'planner JSON limit counts decompressed bytes for %s',
        async (_label, encode, contentEncoding) => {
            const sendRaw = (body) => {
                const encodedBody = encode(body);
                let builder = agent
                    .post('/api/planner/changes/preview')
                    .set('Content-Type', 'application/json')
                    .set('Content-Length', String(encodedBody.length))
                    .serialize((value) => value);
                if (contentEncoding !== null) {
                    builder = builder.set('Content-Encoding', contentEncoding);
                }
                return builder.send(encodedBody);
            };

            const exact = jsonBodyOfBytes(PLANNER_JSON_LIMIT_BYTES);
            expect(exact).toHaveLength(PLANNER_JSON_LIMIT_BYTES);
            const accepted = await sendRaw(exact).expect(422);
            expect(accepted.body).toEqual({
                code: 'UNKNOWN_FIELD',
                details: { field: 'padding' },
            });

            const over = jsonBodyOfBytes(PLANNER_JSON_LIMIT_BYTES + 1);
            expect(over).toHaveLength(PLANNER_JSON_LIMIT_BYTES + 1);
            const rejected = await sendRaw(over).expect(413);
            expect(rejected.body).toEqual({
                code: 'PAYLOAD_TOO_LARGE',
                limit_bytes: PLANNER_JSON_LIMIT_BYTES,
            });
            await expectOriginalTaskAndNoPlannerWrites();
        }
    );

    test.each([
        ['POST', '/api/planner/context'],
        ['GET', '/api/planner/changes/preview'],
        ['GET', '/api/planner/changes/apply'],
        ['PUT', '/api/planner/changes/preview'],
        ['PATCH', '/api/planner/changes/apply'],
        ['DELETE', '/api/planner/changes/apply'],
        ['GET', '/api/planner/not-a-route'],
        ['GET', '/api/plannerish/context'],
    ])('%s %s is not an admitted planner endpoint', async (method, url) => {
        let builder = agent[method.toLowerCase()](url);
        if (['POST', 'PUT', 'PATCH'].includes(method)) {
            builder = builder.set('Content-Type', 'application/json').send({});
        }
        const response = await builder.expect(404);
        expect(response.body).toEqual(NOT_FOUND_BODY);
    });

    test('an unknown planner POST remains a 404 regardless of its media type', async () => {
        const response = await agent
            .post('/api/planner/not-a-route')
            .type('form')
            .send({ unexpected: 'body' })
            .expect(404);
        expect(response.body).toEqual(NOT_FOUND_BODY);
        await expectOriginalTaskAndNoPlannerWrites();
    });

    test('namespace spellings and HTTP aliases fail before authentication while an exact path with a query remains admitted', async () => {
        for (const url of [
            '/api/planner',
            '/api/planner/',
            '/API/PLANNER/context',
            '/api/planner/context/',
        ]) {
            const response = await request(app).get(url).expect(404);
            expect(response.body).toEqual(NOT_FOUND_BODY);
        }

        await request(app).head('/api/planner/context').expect(404);
        await request(app)
            .get('/api/planner/context')
            .query(CONTEXT_RANGE)
            .expect(401, { code: 'AUTHENTICATION_REQUIRED' });
    });

    test('the versioned planner alias is absent for an authenticated owner', async () => {
        for (const url of [
            '/api/v1/planner/context',
            '/api/v1/planner/changes/preview',
            '/api/v1/planner/changes/apply',
        ]) {
            const response = await agent.get(url).expect(404);
            expect(response.body).toEqual(NOT_FOUND_BODY);
        }
    });

    test('unauthenticated CORS preflight admits JSON and Idempotency-Key', async () => {
        const origin = 'http://localhost:8080';
        const response = await request(app)
            .options('/api/planner/changes/apply')
            .set('Origin', origin)
            .set('Access-Control-Request-Method', 'POST')
            .set(
                'Access-Control-Request-Headers',
                'content-type,idempotency-key'
            )
            .expect(204);

        expect(response.headers['access-control-allow-origin']).toBe(origin);
        expect(response.headers['access-control-allow-credentials']).toBe(
            'true'
        );
        const allowedHeaders = response.headers['access-control-allow-headers']
            .split(',')
            .map((value) => value.trim().toLowerCase());
        expect(allowedHeaders).toEqual(
            expect.arrayContaining(['content-type', 'idempotency-key'])
        );
        await expectOriginalTaskAndNoPlannerWrites();
    });

    test('session planner mutations remain CSRF protected outside test mode', async () => {
        const savedNodeEnv = process.env.NODE_ENV;
        process.env.NODE_ENV = 'production';
        try {
            const denied = await agent
                .post('/api/planner/changes/preview')
                .send(previewBody());
            expect(denied.status).toBe(403);
            await expectOriginalTaskAndNoPlannerWrites();

            const token = await agent.get('/api/csrf-token').expect(200);
            expect(token.body.csrfToken).toEqual(expect.any(String));
            expect(token.body.csrfToken).not.toBe('');
            await agent
                .post('/api/planner/changes/preview')
                .set('x-csrf-token', token.body.csrfToken)
                .send(previewBody())
                .expect(200);
            await expectOriginalTaskAndNoPlannerWrites();
        } finally {
            process.env.NODE_ENV = savedNodeEnv;
        }
    });
});

describe('disabled-mode topology', () => {
    test('a fresh false-mode process leaves the planner HTTP slice absent', () => {
        const databasePath = path.join(
            tmpdir(),
            `planner-http-off-${process.pid}-${Date.now()}.sqlite3`
        );
        const childScript = String.raw`
                'use strict';
                const assert = require('node:assert/strict');
                const request = require('supertest');
                const app = require('./app');
                const { sequelize, User } = require('./models');
                const notFound = {
                    error: 'Not Found',
                    message: 'The requested resource could not be found.',
                };
                (async () => {
                    await sequelize.sync({ force: true });
                    const owner = await User.create({
                        email: 'planner-http-off@example.com',
                        uid: 'planner-http-off-owner',
                        timezone: 'Europe/Moscow',
                        email_verified: true,
                        password_digest: '$2b$10$DPcA0XSvK9FT04mLyKGza.uHb8d.bESwP.XdQfQ47.sKVT4fYzbP.',
                    });
                    const agent = request.agent(app);
                    await agent.post('/api/login').send({
                        email: owner.email,
                        password: 'password123',
                    }).expect(200);
                    const context = await agent.get('/api/planner/context');
                    assert.equal(context.status, 404);
                    assert.deepEqual(context.body, notFound);
                    const preview = await agent
                        .post('/api/planner/changes/preview')
                        .set('Content-Type', 'application/json')
                        .send({});
                    assert.equal(preview.status, 404);
                    assert.match(
                        preview.text,
                        /Cannot POST \/api\/planner\/changes\/preview/
                    );
                    process.env.NODE_ENV = 'production';
                    const legacyCsrf = await agent
                        .post('/api/tasks')
                        .send({ name: 'Baseline CSRF probe' });
                    assert.equal(legacyCsrf.status, 500);
                    assert.deepEqual(legacyCsrf.body, {
                        error: 'Internal server error',
                        code: 'INTERNAL_ERROR',
                    });
                })()
                    .catch((error) => {
                        console.error(error);
                        process.exitCode = 1;
                    })
                    .finally(async () => {
                        await sequelize.close();
                    });
            `;

        let result;
        try {
            result = spawnSync(process.execPath, ['-e', childScript], {
                cwd: path.resolve(__dirname, '../../..'),
                env: {
                    ...process.env,
                    LIFE_PLANNER_ENABLED: 'false',
                    NODE_ENV: 'test',
                    DB_FILE: databasePath,
                    RATE_LIMITING_ENABLED: 'false',
                    COOKIE_SECURE: 'false',
                },
                encoding: 'utf8',
                timeout: 30000,
            });
        } finally {
            removeSqliteFiles(databasePath);
        }

        if (result.status !== 0) {
            throw new Error(
                `FALSE_MODE_CHILD_FAILED\n${result.stdout}\n${result.stderr}`
            );
        }
        expect(result.error).toBeUndefined();
        expect(result.signal).toBeNull();
    }, 35000);
});
