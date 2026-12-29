process.env.LIFE_PLANNER_ENABLED = 'true';
const zlib = require('zlib');
const bcrypt = require('bcrypt');
const request = require('supertest');
const app = require('../../../app');
const { ApiToken } = require('../../../models');
const { createPlannerOwner } = require('../../helpers/plannerTestUtils');

const RAW = `tt_${'d'.repeat(64)}`;
let authorization;

function parseMcpResponse(response) {
    if (response.body?.jsonrpc === '2.0') return response.body;
    for (const line of String(response.text || '').split('\n')) {
        if (line.startsWith('data: ')) return JSON.parse(line.slice(6));
    }
    throw new Error(
        `INVALID_MCP_RESPONSE:${String(response.text || '').slice(0, 80)}`
    );
}

beforeEach(async () => {
    const owner = await createPlannerOwner({
        email: 'mcp-surface@example.com',
        uid: '00000000-0000-4000-8000-000000000973',
        timezone: 'Europe/Moscow',
    });
    await ApiToken.create({
        user_id: owner.id,
        name: 'Hermes',
        token_hash: await bcrypt.hash(RAW, 4),
        token_prefix: RAW.slice(0, 12),
        abilities: ['life-planner:mcp'],
        expires_at: null,
        revoked_at: null,
    });
    global.seedLifePlannerReadinessForOwner(owner);
    authorization = `Bearer ${RAW}`;
});

function post(path, body) {
    return request(app)
        .post(path)
        .set('Authorization', authorization)
        .set('Content-Type', 'application/json')
        .set('Accept', 'application/json, text/event-stream')
        .send(body);
}

function jsonBodyOfSize(bytes) {
    const prefix = '{"padding":"';
    const suffix = '"}';
    return (
        prefix +
        'x'.repeat(
            bytes - Buffer.byteLength(prefix) - Buffer.byteLength(suffix)
        ) +
        suffix
    );
}

test('real pre-auth mount exposes exactly three tools to one purpose credential', async () => {
    const response = await post('/api/mcp/life-planner', {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: {},
    });
    expect(response.status).toBe(200);
    expect(
        parseMcpResponse(response).result.tools.map(({ name }) => name)
    ).toEqual([
        'get_planner_context',
        'preview_planner_changes',
        'apply_planner_changes',
    ]);
    expect(
        (await ApiToken.findOne({ where: { token_prefix: RAW.slice(0, 12) } }))
            .last_used_at
    ).toBeNull();
    const context = await post('/api/mcp/life-planner', {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
            name: 'get_planner_context',
            arguments: {
                from: '2026-09-01',
                to: '2026-09-02',
                query: null,
                include_archived: false,
            },
        },
    });
    expect(context.status).toBe(200);
    expect(parseMcpResponse(context).result).not.toMatchObject({
        isError: true,
    });
    const unknown = await post('/api/mcp/life-planner', {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'delete_task', arguments: {} },
    });
    expect(parseMcpResponse(unknown).error.code).toBe(-32602);
});

test('purpose Bearer survives an ambient owner session in the production CSRF branch', async () => {
    const mixed = request.agent(app);
    await mixed
        .post('/api/login')
        .send({
            email: 'mcp-surface@example.com',
            password: 'password123',
        })
        .expect(200);
    const previousNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
        const ordinary = await mixed.post('/api/login').send({
            email: 'mcp-surface@example.com',
            password: 'password123',
        });
        expect(ordinary.status).toBe(403);
        const response = await mixed
            .post('/api/mcp/life-planner')
            .set('Authorization', authorization)
            .set('Content-Type', 'application/json')
            .set('Accept', 'application/json, text/event-stream')
            .send({ jsonrpc: '2.0', id: 30, method: 'tools/list', params: {} });
        expect(response.status).toBe(200);
        expect(parseMcpResponse(response).result.tools).toHaveLength(3);
    } finally {
        if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = previousNodeEnv;
    }
});

test.each([
    'application/json',
    'application/json;charset=utf-8',
    'application/json; charset=utf-8',
    'application/vnd.life-planner+json',
    'application/vnd.life-planner+json;charset=utf-8',
])('%s reaches the same strict JSON parser', async (contentType) => {
    const response = await request(app)
        .post('/api/mcp/life-planner')
        .set('Authorization', authorization)
        .set('Content-Type', contentType)
        .set('Accept', 'application/json, text/event-stream')
        .send({
            jsonrpc: '2.0',
            id: 31,
            method: 'tools/list',
            params: {},
        });
    expect(response.status).toBe(200);
    expect(parseMcpResponse(response).result.tools).toHaveLength(3);
});

test.each([
    'text/plain',
    'application/x-www-form-urlencoded',
    'text/plain; application/json',
    'application/jsonx',
    'application/json;',
    'application/json; charset=utf-8;',
    'application/json; charset=utf-8; charset=utf-8',
    'application/json, text/plain',
    'application/json; charset="utf-8"',
    'application/json; boundary=x',
])('%s is rejected by media gate', async (contentType) => {
    const response = await request(app)
        .post('/api/mcp/life-planner')
        .set('Authorization', authorization)
        .set('Content-Type', contentType)
        .send('{"jsonrpc":"2.0","id":32,"method":"tools/list","params":{}}');
    expect(response).toMatchObject({
        status: 415,
        body: { code: 'UNSUPPORTED_MEDIA_TYPE' },
    });
});

test('query-bearing exact path is rejected before authentication and transport', async () => {
    const response = await request(app)
        .post('/api/mcp/life-planner?debug=1')
        .set('Content-Type', 'application/json')
        .send({ jsonrpc: '2.0', id: 33, method: 'tools/list', params: {} });
    expect(response).toMatchObject({
        status: 404,
        body: { code: 'NOT_FOUND' },
    });
});

test.each([
    '/api/mcp/life-planner/',
    '/api/mcp/Life-planner',
    '/api/mcp/%6cife-planner',
    '/api/mcp%2Flife-planner',
])('%s is rejected as an alias before the global parser', async (path) => {
    const response = await post(path, {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/list',
        params: {},
    });
    expect(response).toMatchObject({
        status: 404,
        body: { code: 'NOT_FOUND' },
    });
});

test.each([
    ['get', '/api/mcp/status'],
    ['get', '/api/mcp/config'],
    ['get', '/api/mcp/tools'],
    ['get', '/api/v1/mcp/status'],
    ['get', '/api/v1/mcp/config'],
    ['get', '/api/v1/mcp/tools'],
    ['post', '/api/mcp'],
    ['post', '/api/v1/mcp'],
])(
    '%s %s remains behind the canonical default MCP denial',
    async (method, path) => {
        let call = request(app)
            [method](path)
            .set('Authorization', authorization);
        if (method === 'post')
            call = call.set('Content-Type', 'application/json').send({
                jsonrpc: '2.0',
                id: 5,
                method: 'tools/list',
                params: {},
            });
        expect(await call).toMatchObject({
            status: 403,
            body: { code: 'ABILITY_DENIED', capability: 'mcp.default' },
        });
    }
);

test('versioned Life Planner spelling cannot discover the strict endpoint', async () => {
    const response = await post('/api/v1/mcp/life-planner', {
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/list',
        params: {},
    });
    expect(response.status).not.toBe(200);
});

test('exact decompressed limit accepts 262144 and rejects 262145 bytes', async () => {
    const accepted = await post(
        '/api/mcp/life-planner',
        jsonBodyOfSize(262144)
    );
    expect(accepted.status).not.toBe(413);
    const rejected = await post(
        '/api/mcp/life-planner',
        jsonBodyOfSize(262145)
    );
    expect(rejected.status).toBe(413);
    const compressed = zlib.gzipSync(Buffer.from(jsonBodyOfSize(262145)));
    const encoded = await request(app)
        .post('/api/mcp/life-planner')
        .set('Authorization', authorization)
        .set('Content-Type', 'application/json')
        .set('Accept', 'application/json, text/event-stream')
        .set('Content-Encoding', 'gzip')
        .send(compressed);
    expect(encoded.status).toBe(413);
});
