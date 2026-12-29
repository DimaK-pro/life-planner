const express = require('express');
const http = require('node:http');
const request = require('supertest');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const {
    StreamableHTTPClientTransport,
} = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const {
    createLifePlannerMcpRouter,
} = require('../../../../modules/mcp/routes');
const {
    createLifePlannerMcpLimiters,
    requireLifePlannerMcpMedia,
} = require('../../../../modules/mcp/lifePlannerMiddleware');
const {
    handleLifePlannerMcpHttpRequest,
    getActiveLifePlannerMcpConnectionCount,
} = require('../../../../modules/mcp/lifePlannerHttpTransport');
const { PlannerError } = require('../../../../modules/planner/domain/errors');

function parseMcpResponse(response) {
    if (response.body?.jsonrpc === '2.0') return response.body;
    for (const line of String(response.text || '').split('\n')) {
        if (line.startsWith('data: ')) return JSON.parse(line.slice(6));
    }
    throw new Error(
        `INVALID_MCP_RESPONSE:${String(response.text || '').slice(0, 80)}`
    );
}

const actor = Object.freeze({
    kind: 'hermes',
    userId: 7,
    ownerUid: '00000000-0000-4000-8000-000000000972',
    ownerTimeZone: 'Europe/Moscow',
    apiTokenId: 9,
});
const handler = jest.fn();
const schema = { type: 'object', properties: {}, additionalProperties: false };
const tools = [
    {
        name: 'get_planner_context',
        description: 'context',
        inputSchema: schema,
        handler,
    },
    {
        name: 'preview_planner_changes',
        description: 'preview',
        inputSchema: schema,
        handler: jest.fn(),
    },
    {
        name: 'apply_planner_changes',
        description: 'apply',
        inputSchema: schema,
        handler: jest.fn(),
    },
];

beforeEach(() => {
    handler.mockImplementation(async (args, context) => ({
        content: [
            {
                type: 'text',
                text: JSON.stringify({ args, actor: context.actor }),
            },
        ],
    }));
});

function testApp() {
    const app = express();
    const limits = createLifePlannerMcpLimiters({ enabled: false });
    app.use(
        '/api/mcp/life-planner',
        createLifePlannerMcpRouter({
            mediaGate: requireLifePlannerMcpMedia,
            ...limits,
            requireReady: (_req, _res, next) => next(),
            authenticate: (req, _res, next) => {
                req.plannerActor = actor;
                next();
            },
            parseJson: express.json({
                limit: 262144,
                inflate: true,
                strict: true,
                type: ['application/json', 'application/*+json'],
            }),
            handleRequest: handleLifePlannerMcpHttpRequest({ tools }),
        })
    );
    return app;
}

test('tools/list exposes only supplied definitions', async () => {
    const response = await request(testApp())
        .post('/api/mcp/life-planner')
        .set('Accept', 'application/json, text/event-stream')
        .send({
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
});

test('tools/call forwards canonical actor; unknown tool is -32602 with no invocation', async () => {
    const ok = await request(testApp())
        .post('/api/mcp/life-planner')
        .set('Accept', 'application/json, text/event-stream')
        .send({
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: { name: 'get_planner_context', arguments: {} },
        });
    expect(ok.status).toBe(200);
    expect(handler).toHaveBeenCalledWith({}, { actor });
    handler.mockClear();
    const missing = await request(testApp())
        .post('/api/mcp/life-planner')
        .set('Accept', 'application/json, text/event-stream')
        .send({
            jsonrpc: '2.0',
            id: 3,
            method: 'tools/call',
            params: { name: 'delete_task', arguments: {} },
        });
    expect(parseMcpResponse(missing).error.code).toBe(-32602);
    expect(handler).not.toHaveBeenCalled();
});

test('preserves only exact PlannerError code/details and masks an arbitrary lookalike', async () => {
    handler.mockRejectedValueOnce(
        new PlannerError(403, 'LOCKED_BY_POLICY', {
            uid: '00000000-0000-4000-8000-000000001110',
        })
    );
    const safe = await request(testApp())
        .post('/api/mcp/life-planner')
        .set('Accept', 'application/json, text/event-stream')
        .send({
            jsonrpc: '2.0',
            id: 4,
            method: 'tools/call',
            params: { name: 'get_planner_context', arguments: {} },
        });
    expect(parseMcpResponse(safe).result).toMatchObject({
        isError: true,
        structuredContent: {
            error: {
                code: 'LOCKED_BY_POLICY',
                details: { uid: '00000000-0000-4000-8000-000000001110' },
            },
        },
    });
    handler.mockRejectedValueOnce(
        Object.assign(new Error('database token leaked'), {
            code: 'LOCKED_BY_POLICY',
            details: { uid: 'forged' },
        })
    );
    const masked = await request(testApp())
        .post('/api/mcp/life-planner')
        .set('Accept', 'application/json, text/event-stream')
        .send({
            jsonrpc: '2.0',
            id: 5,
            method: 'tools/call',
            params: { name: 'get_planner_context', arguments: {} },
        });
    expect(parseMcpResponse(masked).result).toMatchObject({
        isError: true,
        structuredContent: {
            error: {
                code: 'INTERNAL_ERROR',
                message: 'Planner request failed',
                details: {},
            },
        },
    });
    expect(JSON.stringify(parseMcpResponse(masked))).not.toContain(
        'database token leaked'
    );
});

test('SDK 1.29 completes initialize/initialized, SSE calls, and disconnect cleanup', async () => {
    const httpServer = http.createServer(testApp());
    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const { port } = httpServer.address();
    const client = new Client(
        { name: 'planner-contract-test', version: '1.0.0' },
        { capabilities: {} }
    );
    try {
        const transport = new StreamableHTTPClientTransport(
            new URL(`http://127.0.0.1:${port}/api/mcp/life-planner`)
        );
        await client.connect(transport);
        expect(
            (await client.listTools()).tools.map(({ name }) => name)
        ).toEqual([
            'get_planner_context',
            'preview_planner_changes',
            'apply_planner_changes',
        ]);
        const called = await client.callTool({
            name: 'get_planner_context',
            arguments: {},
        });
        expect(called.isError).not.toBe(true);
    } finally {
        await client.close();
        await new Promise((resolve, reject) =>
            httpServer.close((error) => (error ? reject(error) : resolve()))
        );
    }
    await new Promise((resolve) => setImmediate(resolve));
    expect(getActiveLifePlannerMcpConnectionCount()).toBe(0);
});
