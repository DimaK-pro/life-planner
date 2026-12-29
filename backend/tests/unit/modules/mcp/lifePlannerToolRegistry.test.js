const {
    createLifePlannerTools,
} = require('../../../../modules/mcp/lifePlannerToolRegistry');

const actor = Object.freeze({
    kind: 'hermes',
    userId: 7,
    ownerUid: '00000000-0000-4000-8000-000000000972',
    ownerTimeZone: 'Europe/Moscow',
    apiTokenId: 9,
});
const services = {
    readPlannerContext: jest.fn(async (input) => ({ kind: 'context', input })),
    previewPlannerChanges: jest.fn(async (input) => ({
        kind: 'preview',
        input,
    })),
    applyPlannerChanges: jest.fn(async (input) => ({ kind: 'apply', input })),
};
let tools;
beforeEach(() => {
    jest.clearAllMocks();
    tools = createLifePlannerTools(services);
});
const mcpContext = Object.freeze({
    context_from: '2026-09-01',
    context_to: '2026-09-08',
    context_etag: 'c'.repeat(64),
});

test('constructs exactly three tools and maps the canonical actor/context', async () => {
    expect(tools.map(({ name }) => name)).toEqual([
        'get_planner_context',
        'preview_planner_changes',
        'apply_planner_changes',
    ]);
    const contextTool = tools[0];
    await contextTool.handler(
        {
            from: '2026-09-01',
            to: '2026-09-08',
            query: 'focus',
            include_archived: false,
        },
        { actor }
    );
    expect(services.readPlannerContext).toHaveBeenCalledWith({
        actor,
        from: '2026-09-01',
        to: '2026-09-08',
        query: 'focus',
        includeArchived: false,
    });
    expect(contextTool.inputSchema.additionalProperties).toBe(false);
});

test.each([
    [
        {
            contract_version: 1,
            operations: [
                {
                    type: 'task_delete',
                    uid: '00000000-0000-4000-8000-000000001101',
                },
            ],
        },
        'UNKNOWN_OPERATION',
    ],
    [
        {
            contract_version: 1,
            operations: [
                {
                    type: 'block_lock_change',
                    uid: '00000000-0000-4000-8000-000000001102',
                    expected_version: 1,
                    lock_policy: 'protected',
                    manual_unlock_confirmed: true,
                },
            ],
        },
        'LOCKED_BY_POLICY',
    ],
    [
        {
            contract_version: 1,
            operations: [
                {
                    type: 'block_create',
                    uid: '00000000-0000-4000-8000-000000001103',
                    task_uid: '00000000-0000-4000-8000-000000001104',
                    kind: 'task',
                    start_at: '2026-09-02T08:00:00.000Z',
                    end_at: '2026-09-02T08:30:00.000Z',
                    lock_policy: 'locked',
                    expected_absent: true,
                },
            ],
        },
        'LOCKED_BY_POLICY',
    ],
    [
        {
            contract_version: 1,
            context_etag: null,
            operations: [
                {
                    type: 'task_create',
                    uid: '00000000-0000-4000-8000-000000001107',
                    name: 'Plan',
                    expected_absent: true,
                },
            ],
        },
        'INVALID_CONTEXT_ETAG',
    ],
    [{ contract_version: 1, owner_id: 7, operations: [] }, 'UNKNOWN_FIELD'],
])('preview rejects closed-schema payload %j', async (argumentsValue, code) => {
    await expect(
        tools[1].handler({ ...mcpContext, ...argumentsValue }, { actor })
    ).rejects.toMatchObject({ code });
    expect(services.previewPlannerChanges).not.toHaveBeenCalled();
});

test('apply forwards request ID and choices only in the apply envelope', async () => {
    const envelope = {
        contract_version: 1,
        ...mcpContext,
        request_id: '00000000-0000-4000-8000-000000001105',
        operations: [
            {
                type: 'task_create',
                uid: '00000000-0000-4000-8000-000000001106',
                name: 'Plan',
                expected_absent: true,
            },
        ],
        preview_hash: 'a'.repeat(64),
        impact_hash: null,
        protected_choices: {},
    };
    await tools[2].handler(envelope, { actor });
    expect(services.applyPlannerChanges).toHaveBeenCalledWith({
        actor,
        envelope,
    });
});

test('apply rejects a missing or non-hash context ETag before the service', async () => {
    const base = {
        contract_version: 1,
        request_id: '00000000-0000-4000-8000-000000001108',
        context_from: '2026-09-01',
        context_to: '2026-09-08',
        operations: [
            {
                type: 'task_create',
                uid: '00000000-0000-4000-8000-000000001109',
                name: 'Plan',
                expected_absent: true,
            },
        ],
        preview_hash: 'a'.repeat(64),
        impact_hash: null,
        protected_choices: {},
    };
    for (const context_etag of [undefined, null, 'not-a-hash']) {
        await expect(
            tools[2].handler({ ...base, context_etag }, { actor })
        ).rejects.toMatchObject({ code: 'INVALID_CONTEXT_ETAG' });
    }
    expect(services.applyPlannerChanges).not.toHaveBeenCalled();
});
