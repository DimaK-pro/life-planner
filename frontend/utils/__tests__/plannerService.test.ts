/** @jest-environment node */
import {
    PlannerHttpError,
    applyPlannerChanges,
    applyPreparedPlannerAttempt,
    getPlannerContext,
    preparePlannerAttempt,
    previewPlannerChanges,
    type PlannerOperation,
} from '../plannerService';

jest.mock('../csrfService', () => ({
    getCsrfToken: jest.fn(async () => 'csrf'),
}));

Object.defineProperty(global, 'window', {
    configurable: true,
    value: { location: { origin: 'http://localhost' } },
});
const fetchMock = jest.fn();
Object.defineProperty(global, 'fetch', {
    configurable: true,
    value: fetchMock,
});

beforeEach(() => fetchMock.mockReset());

const contextSeal = {
    from: '2026-08-31',
    to: '2026-09-15',
    context_etag: 'a'.repeat(64),
} as const;
const changes = [
    {
        type: 'task_update' as const,
        uid: '00000000-0000-4000-8000-000000000101',
        expected_revision: 3,
        estimated_minutes: 45,
    },
];

it('captures ETag and never puts the HTTP apply id in the body', async () => {
    fetchMock
        .mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    contract_version: 1,
                    from: contextSeal.from,
                    to: contextSeal.to,
                    context_etag: contextSeal.context_etag,
                    blocks: [],
                    virtual_containers: [],
                    tasks: [],
                    areas: [],
                    goals: [],
                    projects: [],
                    settings: {
                        timezone: 'UTC',
                        life_planner: {
                            agreements_note_uid: null,
                            weekly_availability: {},
                            default_max_load_minutes: 0,
                            area_balance_targets: {},
                            goal_cadences: {},
                            weekly_rhythm: [],
                            active_mode: null,
                            today_override: null,
                        },
                        etag: 'd'.repeat(64),
                    },
                    agreement: null,
                    balance: { weeks: [] },
                    warnings: [],
                }),
                { headers: { ETag: `"context:${contextSeal.context_etag}"` } }
            )
        )
        .mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    summary: { operation_count: 1, effect_count: 1 },
                    preview_hash: 'b'.repeat(64),
                    impact_hash: null,
                    protected_options: {},
                    normalized_effects: [],
                })
            )
        )
        .mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    contract_version: 1,
                    request_id: '00000000-0000-4000-8000-000000000001',
                    effects: [],
                    context_etag: null,
                })
            )
        );
    const loaded = await getPlannerContext({
        from: contextSeal.from,
        to: contextSeal.to,
    });
    expect(loaded.etag).toBe(`"context:${contextSeal.context_etag}"`);
    const preview = await previewPlannerChanges({ changes, context: loaded });
    await applyPlannerChanges({
        changes,
        context: loaded,
        previewHash: preview.preview_hash,
        impactHash: preview.impact_hash,
        protectedChoices: {},
        idempotencyKey: '00000000-0000-4000-8000-000000000001',
    });
    const [, init] = fetchMock.mock.calls[2];
    expect(init.headers['Idempotency-Key']).toBe(
        '00000000-0000-4000-8000-000000000001'
    );
    expect(JSON.parse(init.body)).toEqual({
        contract_version: 1,
        operations: changes,
        context_from: contextSeal.from,
        context_to: contextSeal.to,
        context_etag: loaded.context_etag,
        preview_hash: 'b'.repeat(64),
        impact_hash: null,
        protected_choices: {},
    });
    expect(JSON.parse(init.body).context_etag).not.toBe(loaded.etag);
    expect(JSON.parse(init.body)).not.toHaveProperty('request_id');
});

it('refuses a multi-operation request without a real context seal before transport', async () => {
    await expect(
        previewPlannerChanges({
            changes: [
                changes[0],
                { ...changes[0], uid: '00000000-0000-4000-8000-000000000106' },
            ],
        })
    ).rejects.toThrow('PLANNER_CONTEXT_REQUIRED_FOR_MULTI_OPERATION');
    expect(fetchMock).not.toHaveBeenCalled();
});

it.each([
    ['fractional Task revision', 'expected_revision', 1.5, 'task_update'],
    [
        'terminal Task revision',
        'expected_revision',
        Number.MAX_SAFE_INTEGER,
        'task_update',
    ],
    [
        'unsafe Task revision',
        'expected_revision',
        Number.MAX_SAFE_INTEGER + 1,
        'task_update',
    ],
    ['fractional block version', 'expected_version', 1.5, 'block_cancel'],
    [
        'terminal block version',
        'expected_version',
        Number.MAX_SAFE_INTEGER,
        'block_cancel',
    ],
    [
        'unsafe block version',
        'expected_version',
        Number.MAX_SAFE_INTEGER + 1,
        'block_cancel',
    ],
] as const)(
    'rejects %s before preview transport',
    async (_label, field, value, type) => {
        const change = {
            type,
            uid: '00000000-0000-4000-8000-000000000107',
            [field]: value,
        } as PlannerOperation;
        const preview = jest.fn();
        await expect(
            preparePlannerAttempt(
                { changes: [change] },
                {
                    preview,
                    newRequestId: () => '00000000-0000-4000-8000-000000000108',
                }
            )
        ).rejects.toThrow('PLANNER_CAS_INVALID');
        expect(preview).not.toHaveBeenCalled();
        await expect(
            previewPlannerChanges({ changes: [change] })
        ).rejects.toThrow('PLANNER_CAS_INVALID');
        expect(fetchMock).not.toHaveBeenCalled();
    }
);

it.each([
    [409, 'CONTEXT_CHANGED'],
    [412, 'STALE_VERSION'],
])('surfaces %i once', async (status, code) => {
    fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify({ code, details: { current: 4 } }), {
            status,
            headers: { 'content-type': 'application/json' },
        })
    );
    await expect(
        applyPlannerChanges({
            changes,
            context: contextSeal,
            previewHash: 'b'.repeat(64),
            impactHash: null,
            protectedChoices: {},
            idempotencyKey: '00000000-0000-4000-8000-000000000102',
        })
    ).rejects.toEqual(new PlannerHttpError(status, code, code, { current: 4 }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('rejects a context header/body mismatch', async () => {
    fetchMock.mockResolvedValueOnce(
        new Response(
            JSON.stringify({
                contract_version: 1,
                from: contextSeal.from,
                to: contextSeal.to,
                context_etag: contextSeal.context_etag,
                blocks: [],
                virtual_containers: [],
                tasks: [],
                areas: [],
                goals: [],
                projects: [],
                settings: {
                    timezone: 'UTC',
                    life_planner: {
                        agreements_note_uid: null,
                        weekly_availability: {},
                        default_max_load_minutes: 0,
                        area_balance_targets: {},
                        goal_cadences: {},
                        weekly_rhythm: [],
                        active_mode: null,
                        today_override: null,
                    },
                    etag: 'd'.repeat(64),
                },
                agreement: null,
                balance: { weeks: [] },
                warnings: [],
            }),
            { headers: { ETag: `"context:${'c'.repeat(64)}"` } }
        )
    );
    await expect(
        getPlannerContext({ from: contextSeal.from, to: contextSeal.to })
    ).rejects.toMatchObject({ code: 'CONTEXT_ETAG_MISMATCH' });
});

it.each([
    '00000000-0000-4000-8000-000000000105',
    'AbC_dEfGhIjKlMn',
    ' imported/Scope% UID ',
])(
    'preserves exact persisted scope UID %s in the indivisible query pair',
    async (uid) => {
        fetchMock.mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    contract_version: 1,
                    from: contextSeal.from,
                    to: contextSeal.to,
                    context_etag: contextSeal.context_etag,
                    blocks: [],
                    virtual_containers: [],
                    tasks: [],
                    areas: [],
                    goals: [],
                    projects: [],
                    agreement: null,
                    balance: { weeks: [] },
                    warnings: [],
                    settings: {
                        timezone: 'UTC',
                        etag: 'd'.repeat(64),
                        life_planner: {
                            agreements_note_uid: null,
                            weekly_availability: {},
                            default_max_load_minutes: 0,
                            area_balance_targets: {},
                            goal_cadences: {},
                            weekly_rhythm: [],
                            active_mode: null,
                            today_override: null,
                        },
                    },
                }),
                { headers: { ETag: `"context:${contextSeal.context_etag}"` } }
            )
        );
        await getPlannerContext({
            from: contextSeal.from,
            to: contextSeal.to,
            scope: { type: 'area', uid, archived: true },
        });
        const url = new URL(
            String(fetchMock.mock.calls[0][0]),
            'http://planner.test'
        );
        expect(Object.fromEntries(url.searchParams)).toEqual({
            from: contextSeal.from,
            to: contextSeal.to,
            scope_type: 'area',
            scope_uid: uid,
            include_archived: 'true',
        });
        expect(url.searchParams.has('query')).toBe(false);
        await expect(
            getPlannerContext({
                from: contextSeal.from,
                to: contextSeal.to,
                scope: { type: 'area', uid: '', archived: true },
            })
        ).rejects.toThrow('PLANNER_SCOPE_UID_REQUIRED');
        expect(fetchMock).toHaveBeenCalledTimes(1);
    }
);

it('freezes operation bytes and reuses one request id across an explicit retry', async () => {
    const operation = { ...changes[0] },
        preview = {
            summary: { operation_count: 1, effect_count: 1 },
            preview_hash: 'b'.repeat(64),
            impact_hash: null,
            protected_options: {},
            normalized_effects: [],
        };
    const previewFn = jest.fn().mockResolvedValue(preview),
        applyFn = jest
            .fn()
            .mockRejectedValueOnce(new Error('timeout'))
            .mockResolvedValueOnce({
                contract_version: 1,
                request_id: '00000000-0000-4000-8000-000000000103',
                effects: [],
                context_etag: null,
            });
    const attempt = await preparePlannerAttempt(
        { changes: [operation], context: contextSeal },
        {
            preview: previewFn,
            newRequestId: () => '00000000-0000-4000-8000-000000000103',
        }
    );
    operation.estimated_minutes = 90;
    await expect(
        applyPreparedPlannerAttempt(attempt, {}, { apply: applyFn })
    ).rejects.toThrow('timeout');
    await applyPreparedPlannerAttempt(attempt, {}, { apply: applyFn });
    expect(Object.isFrozen(attempt)).toBe(true);
    expect(Object.isFrozen(attempt.changes[0])).toBe(true);
    expect(applyFn.mock.calls).toEqual([expect.anything(), expect.anything()]);
    for (const [call] of applyFn.mock.calls)
        expect(call).toMatchObject({
            changes: [{ estimated_minutes: 45 }],
            idempotencyKey: '00000000-0000-4000-8000-000000000103',
        });
});
it('seals protected choices on the first Apply and ignores later UI mutation on retry', async () => {
    const preview = {
        summary: { operation_count: 1, effect_count: 1 },
        preview_hash: 'b'.repeat(64),
        impact_hash: 'c'.repeat(64),
        protected_options: {
            block: {
                expected_version: 2,
                choices: ['keep', 'cancel'] as const,
            },
        },
        normalized_effects: [],
    };
    const applyFn = jest
        .fn()
        .mockRejectedValueOnce(new TypeError('network lost'))
        .mockResolvedValueOnce({
            contract_version: 1,
            request_id: '00000000-0000-4000-8000-000000000104',
            effects: [],
            context_etag: null,
        });
    const attempt = await preparePlannerAttempt(
            { changes },
            {
                preview: jest.fn().mockResolvedValue(preview),
                newRequestId: () => '00000000-0000-4000-8000-000000000104',
            }
        ),
        choices = { block: 'keep' as const };
    await expect(
        applyPreparedPlannerAttempt(attempt, choices, { apply: applyFn })
    ).rejects.toThrow('network lost');
    (choices as { block: 'keep' | 'cancel' }).block = 'cancel';
    await applyPreparedPlannerAttempt(attempt, choices, { apply: applyFn });
    expect(applyFn.mock.calls.map(([call]) => call.protectedChoices)).toEqual([
        { block: 'keep' },
        { block: 'keep' },
    ]);
    expect(Object.isFrozen(applyFn.mock.calls[0][0].protectedChoices)).toBe(
        true
    );
});
