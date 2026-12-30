process.env.LIFE_PLANNER_ENABLED = 'true';
const http = require('node:http');
const bcrypt = require('bcrypt');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const {
    StreamableHTTPClientTransport,
} = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const app = require('../../../app');
const {
    sequelize,
    ApiToken,
    Action,
    Task,
    TaskEvent,
} = require('../../../models');
const { createPlannerOwner } = require('../../helpers/plannerTestUtils');

const RAW = `tt_${'e'.repeat(64)}`;
const FROM = '2026-09-01';
const TO = '2026-09-08';
let owner;
let httpServer;
let client;

function toolValue(result) {
    return result.structuredContent || JSON.parse(result.content[0].text);
}

async function expectToolCode(promise, code) {
    const result = await promise;
    expect(result.isError).toBe(true);
    expect(toolValue(result)).toMatchObject({ error: { code } });
    return result;
}

async function connect(raw, name = 'planner-e2e') {
    const { port } = httpServer.address();
    const instance = new Client(
        { name, version: '1.0.0' },
        { capabilities: {} }
    );
    const transport = new StreamableHTTPClientTransport(
        new URL(`http://127.0.0.1:${port}/api/mcp/life-planner`),
        {
            requestInit: { headers: { Authorization: `Bearer ${raw}` } },
        }
    );
    await instance.connect(transport);
    return instance;
}

async function readContext(target = client) {
    const result = await target.callTool({
        name: 'get_planner_context',
        arguments: {
            from: FROM,
            to: TO,
            query: null,
            include_archived: false,
        },
    });
    expect(result.isError).not.toBe(true);
    return toolValue(result);
}

async function previewOperation(operation, previewRequestId, target = client) {
    const context = await readContext(target);
    const envelope = {
        contract_version: 1,
        request_id: previewRequestId,
        context_from: FROM,
        context_to: TO,
        context_etag: context.context_etag,
        operations: [operation],
    };
    const result = await target.callTool({
        name: 'preview_planner_changes',
        arguments: envelope,
    });
    expect(result.isError).not.toBe(true);
    return { envelope, preview: toolValue(result) };
}

function applyEnvelope(previewed, requestId) {
    return {
        ...previewed.envelope,
        request_id: requestId,
        preview_hash: previewed.preview.preview_hash,
        impact_hash: previewed.preview.impact_hash,
        protected_choices: {},
    };
}

beforeEach(async () => {
    owner = await createPlannerOwner({
        email: 'mcp-e2e@example.com',
        uid: '00000000-0000-4000-8000-000000001201',
        timezone: 'Europe/Moscow',
    });
    await ApiToken.create({
        user_id: owner.id,
        name: 'Hermes E2E',
        token_hash: await bcrypt.hash(RAW, 4),
        token_prefix: RAW.slice(0, 12),
        abilities: ['life-planner:mcp'],
        expires_at: null,
        revoked_at: null,
    });
    global.seedLifePlannerReadinessForOwner(owner);
    httpServer = http.createServer(app);
    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    client = await connect(RAW);
});

afterEach(async () => {
    jest.restoreAllMocks();
    if (client) await client.close().catch(() => {});
    if (httpServer?.listening)
        await new Promise((resolve, reject) =>
            httpServer.close((error) => (error ? reject(error) : resolve()))
        );
});

test('real SDK owns a read transaction and exposes exactly the ready owner context', async () => {
    expect((await client.listTools()).tools.map(({ name }) => name)).toEqual([
        'get_planner_context',
        'preview_planner_changes',
        'apply_planner_changes',
    ]);
    const transactionSpy = jest.spyOn(sequelize, 'transaction');
    const context = await readContext();
    expect(context).toMatchObject({
        contract_version: 1,
        from: FROM,
        to: TO,
        context_etag: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(transactionSpy).toHaveBeenCalledWith(
        expect.objectContaining({
            readOnly: true,
        }),
        expect.any(Function)
    );
    expect(
        (await ApiToken.findOne({ where: { user_id: owner.id } })).last_used_at
    ).toBeNull();
});

test('MCP schedules, moves and replaces one advance notification, with verified replay', async () => {
    const { randomUUID } = require('node:crypto');
    const { createPlannerTask } = require('../../helpers/plannerTestUtils');
    const task = await createPlannerTask(owner, { uid: randomUUID() });
    const uid = randomUUID();
    const pin = process.env.LIFE_PLANNER_TEST_NOW;
    process.env.LIFE_PLANNER_TEST_NOW = '2026-09-01T04:00:00.000Z';
    const change = async (op, lead, due) => {
        const prepared = await previewOperation({ ...op, uid }, randomUUID());
        const apply = {
            name: 'apply_planner_changes',
            arguments: applyEnvelope(prepared, randomUUID()),
        };
        const applied = await client.callTool(apply);
        expect(applied.isError).not.toBe(true);
        expect(toolValue(await client.callTool(apply))).toEqual(
            toolValue(applied)
        );
        const { blocks } = await readContext();
        expect(blocks).toHaveLength(1);
        expect(blocks[0]).toMatchObject({
            uid,
            notification_lead_minutes: lead,
            notification_at: due,
        });
        return blocks[0].version;
    };
    try {
        let version = await change(
            {
                type: 'block_create',
                task_uid: task.uid,
                expected_absent: true,
                kind: 'fixed_event',
                lock_policy: 'flexible',
                start_at: '2026-09-05T16:00:00.000Z',
                end_at: '2026-09-05T17:00:00.000Z',
                notification_lead_minutes: 120,
            },
            120,
            '2026-09-05T14:00:00.000Z'
        );
        version = await change(
            {
                type: 'block_move',
                expected_version: version,
                start_at: '2026-09-06T16:00:00.000Z',
                end_at: '2026-09-06T17:00:00.000Z',
            },
            120,
            '2026-09-06T14:00:00.000Z'
        );
        version = await change(
            {
                type: 'block_notification',
                expected_version: version,
                notification_mode: 'default',
                notification_lead_minutes: 1440,
            },
            1440,
            '2026-09-05T16:00:00.000Z'
        );
        await change(
            {
                type: 'block_resize',
                expected_version: version,
                start_at: '2026-09-06T16:00:00.000Z',
                end_at: '2026-09-06T16:30:00.000Z',
                notification_lead_minutes: 2880,
            },
            2880,
            '2026-09-04T16:00:00.000Z'
        );
    } finally {
        if (pin === undefined) delete process.env.LIFE_PLANNER_TEST_NOW;
        else process.env.LIFE_PLANNER_TEST_NOW = pin;
    }
});

test('MCP closes one reminder date idempotently and keeps the recurring task open', async () => {
    const { randomUUID } = require('node:crypto');
    const { Tag, RecurringCompletion } = require('../../../models');
    const { createPlannerTask } = require('../../helpers/plannerTestUtils');
    const task = await createPlannerTask(owner, {
        uid: randomUUID(),
        due_date: '2026-09-06T21:00:00.000Z',
        recurrence_type: 'monthly',
        recurrence_interval: 1,
        recurrence_month_day: 7,
    });
    await task.addTag(
        await Tag.create({ name: 'lp-show-7d', user_id: owner.id })
    );
    const initial = await readContext();
    expect(initial.due_reminders).toEqual([
        {
            task_uid: task.uid,
            local_date: '2026-09-07',
            recurring: true,
            payment: false,
            lead_days: 7,
        },
    ]);
    const prepared = await previewOperation(
        {
            type: 'occurrence_complete',
            occurrence_local_date: '2026-09-07',
            task_uid: task.uid,
            expected_revision: task.planner_revision,
        },
        randomUUID()
    );
    expect(prepared.preview.preview_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(await RecurringCompletion.count()).toBe(0);
    const apply = {
        name: 'apply_planner_changes',
        arguments: applyEnvelope(prepared, randomUUID()),
    };
    const applied = await client.callTool(apply);
    expect(applied.isError).not.toBe(true);
    expect(toolValue(await client.callTool(apply))).toEqual(toolValue(applied));
    expect(await RecurringCompletion.count()).toBe(1);
    const current = await readContext();
    expect(current.tasks[0].state).toBe('open');
    expect(current.context_etag).not.toBe(initial.context_etag);
    expect(current.due_reminders).toEqual([]);
});

test('real registry preserves locked, invalid-context, validation, and stale domain errors', async () => {
    const context = await readContext();
    await expectToolCode(
        client.callTool({
            name: 'preview_planner_changes',
            arguments: {
                contract_version: 1,
                context_from: FROM,
                context_to: TO,
                context_etag: 'not-a-hash',
                operations: [
                    {
                        type: 'task_create',
                        uid: '00000000-0000-4000-8000-000000001202',
                        name: 'Bad context',
                        expected_absent: true,
                    },
                ],
            },
        }),
        'INVALID_CONTEXT_ETAG'
    );
    await expectToolCode(
        client.callTool({
            name: 'preview_planner_changes',
            arguments: {
                contract_version: 1,
                context_from: FROM,
                context_to: TO,
                context_etag: context.context_etag,
                operations: [
                    {
                        type: 'block_create',
                        uid: '00000000-0000-4000-8000-000000001203',
                        task_uid: '00000000-0000-4000-8000-000000001202',
                        kind: 'task',
                        start_at: '2026-09-02T08:00:00.000Z',
                        end_at: '2026-09-02T08:30:00.000Z',
                        lock_policy: 'locked',
                        expected_absent: true,
                    },
                ],
            },
        }),
        'LOCKED_BY_POLICY'
    );
    await expectToolCode(
        client.callTool({
            name: 'preview_planner_changes',
            arguments: {
                contract_version: 1,
                context_from: FROM,
                context_to: TO,
                context_etag: context.context_etag,
                owner_id: owner.id,
                operations: [
                    {
                        type: 'task_create',
                        uid: '00000000-0000-4000-8000-000000001204',
                        name: 'Unknown root',
                        expected_absent: true,
                    },
                ],
            },
        }),
        'UNKNOWN_FIELD'
    );

    const created = await previewOperation(
        {
            type: 'task_create',
            uid: '00000000-0000-4000-8000-000000001205',
            name: 'Stale target',
            expected_absent: true,
        },
        '00000000-0000-4000-8000-000000001206'
    );
    const createdApply = applyEnvelope(
        created,
        '00000000-0000-4000-8000-000000001207'
    );
    expect(
        (
            await client.callTool({
                name: 'apply_planner_changes',
                arguments: createdApply,
            })
        ).isError
    ).not.toBe(true);
    const task = await Task.findOne({
        where: {
            uid: '00000000-0000-4000-8000-000000001205',
            user_id: owner.id,
        },
    });
    const freshContext = await readContext();
    await expectToolCode(
        client.callTool({
            name: 'preview_planner_changes',
            arguments: {
                contract_version: 1,
                context_from: FROM,
                context_to: TO,
                context_etag: freshContext.context_etag,
                operations: [
                    {
                        type: 'task_update',
                        uid: task.uid,
                        expected_revision: task.planner_revision + 1,
                        name: 'Never written',
                    },
                ],
            },
        }),
        'STALE_VERSION'
    );
});

test('real apply is hash-neutral to preview correlation and exact/divergent replay is durable', async () => {
    const operation = {
        type: 'task_create',
        uid: '00000000-0000-4000-8000-000000001208',
        name: 'Durable replay',
        expected_absent: true,
    };
    const firstPreview = await previewOperation(
        operation,
        '00000000-0000-4000-8000-000000001209'
    );
    const secondPreviewResult = await client.callTool({
        name: 'preview_planner_changes',
        arguments: {
            ...firstPreview.envelope,
            request_id: '00000000-0000-4000-8000-000000001210',
        },
    });
    expect(secondPreviewResult.isError).not.toBe(true);
    expect(toolValue(secondPreviewResult).preview_hash).toBe(
        firstPreview.preview.preview_hash
    );
    const requestId = '00000000-0000-4000-8000-000000001211';
    const envelope = applyEnvelope(firstPreview, requestId);
    const first = await client.callTool({
        name: 'apply_planner_changes',
        arguments: envelope,
    });
    const replay = await client.callTool({
        name: 'apply_planner_changes',
        arguments: envelope,
    });
    expect(replay).toEqual(first);
    const task = await Task.findOne({
        where: { uid: operation.uid, user_id: owner.id },
    });
    expect(task).not.toBeNull();
    expect(
        await Action.count({
            where: {
                actor_user_id: owner.id,
                resource_type: 'life_planner_receipt',
                resource_uid: requestId,
            },
        })
    ).toBe(1);
    expect(
        await TaskEvent.count({
            where: {
                task_id: task.id,
                user_id: owner.id,
                event_type: 'created',
            },
        })
    ).toBe(1);
    await expectToolCode(
        client.callTool({
            name: 'apply_planner_changes',
            arguments: {
                ...envelope,
                operations: [{ ...operation, name: 'Divergent replay' }],
            },
        }),
        'IDEMPOTENCY_CONFLICT'
    );
    expect((await task.reload()).name).toBe('Durable replay');
});

test('two real SDK clients converge on one receipt, one Task, and one audit row', async () => {
    const operation = {
        type: 'task_create',
        uid: '00000000-0000-4000-8000-000000001212',
        name: 'Concurrent retry',
        expected_absent: true,
    };
    const previewed = await previewOperation(
        operation,
        '00000000-0000-4000-8000-000000001213'
    );
    const requestId = '00000000-0000-4000-8000-000000001214';
    const envelope = applyEnvelope(previewed, requestId);
    const secondClient = await connect(RAW, 'planner-e2e-second');
    try {
        const [left, right] = await Promise.all([
            client.callTool({
                name: 'apply_planner_changes',
                arguments: envelope,
            }),
            secondClient.callTool({
                name: 'apply_planner_changes',
                arguments: envelope,
            }),
        ]);
        expect(left).toEqual(right);
    } finally {
        await secondClient.close();
    }
    const task = await Task.findOne({
        where: { uid: operation.uid, user_id: owner.id },
    });
    expect(
        await Task.count({ where: { uid: operation.uid, user_id: owner.id } })
    ).toBe(1);
    expect(
        await Action.count({
            where: {
                actor_user_id: owner.id,
                resource_type: 'life_planner_receipt',
                resource_uid: requestId,
            },
        })
    ).toBe(1);
    expect(
        await TaskEvent.count({
            where: {
                task_id: task.id,
                user_id: owner.id,
                event_type: 'created',
            },
        })
    ).toBe(1);
});

test('unknown audit failure rolls back and a non-owner SDK credential cannot initialize', async () => {
    const operation = {
        type: 'task_create',
        uid: '00000000-0000-4000-8000-000000001215',
        name: 'Rollback',
        expected_absent: true,
    };
    const previewed = await previewOperation(
        operation,
        '00000000-0000-4000-8000-000000001216'
    );
    const requestId = '00000000-0000-4000-8000-000000001217';
    jest.spyOn(TaskEvent, 'create').mockRejectedValueOnce(
        new Error('private db failure')
    );
    const internal = await expectToolCode(
        client.callTool({
            name: 'apply_planner_changes',
            arguments: applyEnvelope(previewed, requestId),
        }),
        'INTERNAL_ERROR'
    );
    expect(JSON.stringify(internal)).not.toContain('private db failure');
    expect(await Task.count({ where: { uid: operation.uid } })).toBe(0);
    expect(
        await Action.count({
            where: {
                resource_type: 'life_planner_receipt',
                resource_uid: requestId,
            },
        })
    ).toBe(0);

    const other = await createPlannerOwner({
        email: 'mcp-e2e-other@example.com',
        uid: '00000000-0000-4000-8000-000000001218',
        timezone: 'Europe/Moscow',
    });
    const otherRaw = `tt_${'f'.repeat(64)}`;
    await ApiToken.create({
        user_id: other.id,
        name: 'Wrong owner',
        token_hash: await bcrypt.hash(otherRaw, 4),
        token_prefix: otherRaw.slice(0, 12),
        abilities: ['life-planner:mcp'],
        expires_at: null,
        revoked_at: null,
    });
    const otherClient = new Client(
        { name: 'wrong-owner', version: '1.0.0' },
        { capabilities: {} }
    );
    const { port } = httpServer.address();
    const otherTransport = new StreamableHTTPClientTransport(
        new URL(`http://127.0.0.1:${port}/api/mcp/life-planner`),
        {
            requestInit: { headers: { Authorization: `Bearer ${otherRaw}` } },
        }
    );
    await expect(otherClient.connect(otherTransport)).rejects.toThrow();
    await otherClient.close().catch(() => {});
});
