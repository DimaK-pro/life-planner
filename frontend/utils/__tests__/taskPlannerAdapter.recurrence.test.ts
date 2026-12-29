import { serialize, deserialize } from 'node:v8';
Object.defineProperty(globalThis, 'structuredClone', {
    configurable: true,
    value: (value: unknown) => deserialize(serialize(value)),
});
import {
    prepareTaskRecurrence,
    applyPreparedTaskRecurrence,
    TaskStatePostCommitError,
    applyPreparedTaskCreate,
    prepareTaskCreateWithRecurrence,
    reconcileTaskStateOwnerFailure,
    recurrenceDraftFor,
    recurrenceDraftFromTask,
    recurrenceSetOperation,
    submitTaskCreateWithRecurrence,
    taskCreateWithRecurrenceOperations,
} from '../taskPlannerAdapter';
import { PlannerHttpError } from '../plannerService';
import type { Task } from '../../entities/Task';
jest.mock('../csrfService', () => ({ getCsrfToken: async () => 'test-csrf' }));
const TASK_UID = '00000000-0000-4000-8000-000000001101';
const CONTEXT = {
    from: '2026-09-01',
    to: '2026-09-01',
    context_etag: 'e'.repeat(64),
};
const plannerTask = (value: Partial<Task>): Task => ({
    uid: TASK_UID,
    name: 'Recurring task',
    status: 'open',
    completed_at: null,
    planner_revision: 4,
    ...value,
});
it('rejects recurrence without a due-date anchor', () => {
    expect(() =>
        recurrenceSetOperation(plannerTask({ due_date: null }), {
            recurrence_type: 'weekly',
            recurrence_interval: 1,
            recurrence_weekdays: [1],
        })
    ).toThrow('RECURRENCE_DUE_DATE_REQUIRED');
});
it('derives new selectors from the owner-local due date instead of Monday or day one defaults', () => {
    expect(
        recurrenceDraftFromTask(
            plannerTask({
                due_date: '2026-09-06T21:00:00.000Z',
                recurrence_type: 'weekly',
                recurrence_weekdays: undefined,
            }),
            'Europe/Moscow'
        )
    ).toMatchObject({ recurrence_weekdays: [1] });
    expect(
        recurrenceDraftFromTask(
            plannerTask({
                due_date: '2026-09-06T21:00:00.000Z',
                recurrence_type: 'monthly',
                recurrence_month_day: undefined,
            }),
            'Europe/Moscow'
        )
    ).toMatchObject({ recurrence_month_day: 7 });
    expect(
        recurrenceDraftFromTask(
            plannerTask({
                due_date: '2026-09-06T21:00:00.000Z',
                recurrence_type: 'monthly_weekday',
                recurrence_weekday: undefined,
                recurrence_week_of_month: undefined,
            }),
            'Europe/Moscow'
        )
    ).toMatchObject({ recurrence_weekday: 1, recurrence_week_of_month: 1 });
});
it('replays a lost recurring-create response with the same uid operations, context, and idempotency key', async () => {
    const draft = {
            uid: TASK_UID,
            owner_timezone: 'UTC',
            name: 'Series',
            due_date: '2026-09-07',
        },
        apply = jest
            .fn()
            .mockRejectedValueOnce(new Error('timeout'))
            .mockResolvedValueOnce({
                contract_version: 1,
                request_id: '00000000-0000-4000-8000-000000001109',
                context_etag: null,
                effects: [],
            }),
        preview = jest.fn().mockResolvedValue({
            summary: { operation_count: 2, effect_count: 2 },
            preview_hash: 'a'.repeat(64),
            impact_hash: null,
            protected_options: {},
            normalized_effects: [],
        }),
        deps: any = {
            preview,
            apply,
            newRequestId: () => '00000000-0000-4000-8000-000000001110',
            loadContextSeal: async () => CONTEXT,
            materializeTask: jest
                .fn()
                .mockResolvedValue({ uid: TASK_UID, planner_revision: 2 }),
        },
        prepared = await prepareTaskCreateWithRecurrence(
            draft,
            {
                recurrence_type: 'weekly',
                recurrence_interval: 1,
                recurrence_weekdays: [1],
            },
            deps
        );
    expect(preview).toHaveBeenCalledWith(
        expect.objectContaining({ context: CONTEXT })
    );
    await expect(applyPreparedTaskCreate(prepared, deps)).rejects.toThrow(
        'timeout'
    );
    await applyPreparedTaskCreate(prepared, deps);
    expect(apply.mock.calls[0][0]).toEqual(apply.mock.calls[1][0]);
    expect(apply.mock.calls[1][0]).toMatchObject({
        idempotencyKey: '00000000-0000-4000-8000-000000001110',
        context: CONTEXT,
        changes: [{ uid: TASK_UID }, { task_uid: TASK_UID }],
    });
});
it('keeps recurrence end as the contract local date', () => {
    const operation = recurrenceSetOperation(
        plannerTask({ due_date: '2026-09-06T21:00:00.000Z' }),
        {
            recurrence_type: 'weekly',
            recurrence_interval: 1,
            recurrence_weekdays: [1],
            recurrence_end_date: '2026-10-01',
        }
    );
    expect(operation.recurrence_end_date).toBe('2026-10-01');
});
it('edits recurrence with recurrence_change instead of task_update', () => {
    const operation = recurrenceSetOperation(
        plannerTask({
            planner_revision: 5,
            due_date: '2026-09-06T21:00:00.000Z',
            recurrence_type: 'weekly',
        }),
        {
            recurrence_type: 'monthly',
            recurrence_interval: 1,
            recurrence_month_day: 7,
        }
    );
    expect(operation).toEqual({
        type: 'recurrence_change',
        task_uid: TASK_UID,
        expected_revision: 5,
        action: 'set',
        recurrence_type: 'monthly',
        recurrence_interval: 1,
        recurrence_month_day: 7,
    });
    expect(JSON.stringify(operation)).not.toContain('task_update');
});
it.each([409, 412])(
    'destroys a recurrence preview rejected with %i, reloads both owners, and builds the next preview from the canonical revision',
    async (status) => {
        let displayed = plannerTask({
            planner_revision: 4,
            due_date: '2026-09-06T21:00:00.000Z',
        });
        const order: string[] = [];
        const canonical = plannerTask({
            planner_revision: 8,
            due_date: '2026-09-07T21:00:00.000Z',
        });
        await expect(
            reconcileTaskStateOwnerFailure(
                new PlannerHttpError(status, 'STALE', 'stale'),
                TASK_UID,
                {
                    fetchTask: async () => {
                        order.push('task');
                        return canonical;
                    },
                    reloadPlannerContext: async () => {
                        order.push('context');
                    },
                    publish: (value) => {
                        order.push('publish');
                        displayed = value;
                    },
                }
            )
        ).resolves.toBe(true);
        expect(order).toEqual(['task', 'context', 'publish']);
        expect(
            recurrenceSetOperation(displayed, {
                recurrence_type: 'weekly',
                recurrence_interval: 1,
                recurrence_weekdays: [2],
            })
        ).toMatchObject({ task_uid: TASK_UID, expected_revision: 8 });
    }
);
it('does not publish a recurrence owner when its planner-context recovery fails', async () => {
    const publish = jest.fn();
    await expect(
        reconcileTaskStateOwnerFailure(
            new PlannerHttpError(412, 'STALE_VERSION', 'stale'),
            TASK_UID,
            {
                fetchTask: async () =>
                    plannerTask({
                        planner_revision: 8,
                        due_date: '2026-09-07T21:00:00.000Z',
                    }),
                reloadPlannerContext: async () => {
                    throw new Error('context offline');
                },
                publish,
            }
        )
    ).rejects.toThrow('context offline');
    expect(publish).not.toHaveBeenCalled();
});
it.each([
    [{ recurrence_type: 'daily', recurrence_interval: 1 }, []],
    [
        {
            recurrence_type: 'weekly',
            recurrence_interval: 1,
            recurrence_weekdays: [1, 3],
        },
        ['recurrence_weekdays'],
    ],
    [
        {
            recurrence_type: 'monthly',
            recurrence_interval: 1,
            recurrence_month_day: 7,
        },
        ['recurrence_month_day'],
    ],
    [
        {
            recurrence_type: 'monthly_weekday',
            recurrence_interval: 1,
            recurrence_weekday: 2,
            recurrence_week_of_month: -1,
        },
        ['recurrence_weekday', 'recurrence_week_of_month'],
    ],
    [{ recurrence_type: 'monthly_last_day', recurrence_interval: 1 }, []],
] as const)('emits only selector keys allowed for %s', (draft, selectors) => {
    const operation = recurrenceSetOperation(
        plannerTask({ due_date: '2026-09-06T21:00:00.000Z' }),
        draft as any
    );
    const present = Object.keys(operation).filter(
        (key) =>
            key.startsWith('recurrence_') &&
            ![
                'recurrence_type',
                'recurrence_interval',
                'recurrence_end_date',
            ].includes(key)
    );
    expect(present.sort()).toEqual([...selectors].sort());
});
it('creates then sets recurrence as one ordered batch', () => {
    const draft = {
        uid: TASK_UID,
        owner_timezone: 'Europe/Moscow',
        name: 'Series',
        due_date: '2026-09-07',
    };
    const operations = taskCreateWithRecurrenceOperations(draft, {
        recurrence_type: 'weekly',
        recurrence_interval: 1,
        recurrence_weekdays: [1],
    });
    expect(operations[0]).toMatchObject({
        type: 'task_create',
        due_date: '2026-09-06T21:00:00.000Z',
    });
    expect(operations[1]).toMatchObject({
        type: 'recurrence_change',
        task_uid: TASK_UID,
        action: 'set',
    });
    expect(JSON.stringify(operations)).not.toContain('completion_based');
});
it('materializes the progressive create at its exact terminal revision two', async () => {
    const draft = {
            uid: TASK_UID,
            owner_timezone: 'UTC',
            name: 'Series',
            due_date: '2026-09-07',
        },
        materializeTask = jest
            .fn()
            .mockResolvedValue({ uid: TASK_UID, planner_revision: 2 }),
        deps = {
            preview: jest.fn().mockResolvedValue({
                summary: { operation_count: 2, effect_count: 2 },
                preview_hash: 'a'.repeat(64),
                impact_hash: null,
                protected_options: {},
                normalized_effects: [],
            }),
            apply: jest.fn().mockResolvedValue({
                contract_version: 1,
                request_id: '00000000-0000-4000-8000-000000001109',
                context_etag: null,
                effects: [],
            }),
            newRequestId: () => '00000000-0000-4000-8000-000000001110',
            loadContextSeal: async () => CONTEXT,
            materializeTask,
        };
    await submitTaskCreateWithRecurrence(
        draft,
        {
            recurrence_type: 'weekly',
            recurrence_interval: 1,
            recurrence_weekdays: [1],
        },
        deps
    );
    expect(materializeTask).toHaveBeenCalledWith(
        expect.objectContaining({
            uid: TASK_UID,
            expectedRevision: null,
            expectedTerminalRevision: 2,
            current: [],
        })
    );
});

it.each([
    ['daily', {}],
    ['weekly', { recurrence_weekdays: [1, 3] }],
    ['monthly', { recurrence_month_day: 7 }],
    [
        'monthly_weekday',
        { recurrence_weekday: 1, recurrence_week_of_month: -1 },
    ],
    ['monthly_last_day', {}],
] as const)(
    'strips stale selectors and foreign mutation keys from %s draft operations',
    (type, selectors) => {
        const draft = {
            recurrence_type: type,
            recurrence_interval: 1,
            recurrence_weekdays: [1, 3],
            recurrence_month_day: 7,
            recurrence_weekday: 1,
            recurrence_week_of_month: -1,
            completion_based: true,
            type: 'task_update',
            task_uid: 'foreign',
            expected_revision: 900,
        };
        const expected = {
            type: 'recurrence_change',
            task_uid: TASK_UID,
            expected_revision: 4,
            action: 'set',
            recurrence_type: type,
            recurrence_interval: 1,
            ...selectors,
        };
        expect(
            recurrenceSetOperation(
                plannerTask({ due_date: '2026-09-07T00:00:00.000Z' }),
                draft as any
            )
        ).toEqual(expected);
        expect(
            taskCreateWithRecurrenceOperations(
                {
                    uid: TASK_UID,
                    owner_timezone: 'UTC',
                    name: 'Series',
                    due_date: '2026-09-07',
                },
                draft as any
            )[1]
        ).toEqual({ ...expected, expected_revision: 1 });
    }
);

it.each([
    ['daily', 30, {}],
    ['weekly', 52, { recurrence_weekdays: [1] }],
    ['monthly', 24, { recurrence_month_day: 7 }],
    [
        'monthly_weekday',
        24,
        { recurrence_weekday: 1, recurrence_week_of_month: 1 },
    ],
    ['monthly_last_day', 24, {}],
] as const)(
    'enforces the canonical %s interval maximum',
    (type, max, selectors) => {
        const task = plannerTask({ due_date: '2026-09-07T00:00:00.000Z' }),
            draft = {
                recurrence_type: type,
                recurrence_interval: max,
                ...selectors,
            };
        expect(() => recurrenceSetOperation(task, draft as any)).not.toThrow();
        expect(() =>
            recurrenceSetOperation(task, {
                ...draft,
                recurrence_interval: max + 1,
            } as any)
        ).toThrow('INVALID_RECURRENCE_INTERVAL');
        expect(() =>
            taskCreateWithRecurrenceOperations(
                {
                    uid: TASK_UID,
                    owner_timezone: 'UTC',
                    name: 'Series',
                    due_date: '2026-09-07',
                },
                { ...draft, recurrence_interval: max + 1 } as any
            )
        ).toThrow('INVALID_RECURRENCE_INTERVAL');
    }
);

it.each(['yearly', 'stop', '__proto__'])(
    'rejects unsupported recurrence type %s at draft and operation boundaries',
    (type) => {
        const task = plannerTask({
            due_date: '2026-09-07T00:00:00.000Z',
            recurrence_type: type as any,
        });
        expect(() => recurrenceDraftFromTask(task, 'UTC')).toThrow(
            'INVALID_RECURRENCE_TYPE'
        );
        expect(() =>
            recurrenceDraftFor(type as any, task.due_date!, 'UTC')
        ).toThrow('INVALID_RECURRENCE_TYPE');
        expect(() =>
            recurrenceSetOperation(task, {
                recurrence_type: type,
                recurrence_interval: 1,
            } as any)
        ).toThrow('INVALID_RECURRENCE_TYPE');
    }
);
it.each(['2026-02-30', '2026-13-01', '0000-01-01'])(
    'rejects impossible local recurrence end date %s in both create and edit',
    (end) => {
        const recurrence = {
            recurrence_type: 'daily',
            recurrence_interval: 1,
            recurrence_end_date: end,
        } as const;
        expect(() =>
            recurrenceSetOperation(
                plannerTask({ due_date: '2026-09-07T00:00:00.000Z' }),
                recurrence
            )
        ).toThrow('INVALID_RECURRENCE_END_DATE');
        expect(() =>
            taskCreateWithRecurrenceOperations(
                {
                    uid: TASK_UID,
                    owner_timezone: 'UTC',
                    name: 'Series',
                    due_date: '2026-09-07',
                },
                recurrence
            )
        ).toThrow('INVALID_RECURRENCE_END_DATE');
    }
);

const recurrencePreview = () => ({
    summary: { operation_count: 1, effect_count: 1 },
    preview_hash: 'a'.repeat(64),
    impact_hash: 'b'.repeat(64),
    protected_options: { 'block:held': ['keep', 'cancel'] },
    normalized_effects: [],
});
it('freezes the recurrence preimage before preview and replays only the first protected choice envelope', async () => {
    let release!: (value: any) => void;
    const task = plannerTask({
            name: 'Before',
            due_date: '2026-09-07T00:00:00.000Z',
        }),
        operation = recurrenceSetOperation(task, {
            recurrence_type: 'weekly',
            recurrence_interval: 1,
            recurrence_weekdays: [1],
        });
    const preview = jest.fn(
            () =>
                new Promise<any>((resolve) => {
                    release = resolve;
                })
        ),
        apply = jest
            .fn()
            .mockRejectedValueOnce(new Error('timeout'))
            .mockResolvedValueOnce({ effects: [] }),
        materializeTask = jest
            .fn()
            .mockResolvedValue({ ...task, planner_revision: 5 }),
        deps: any = {
            preview,
            apply,
            materializeTask,
            newRequestId: () => TASK_UID,
        };
    const pending = prepareTaskRecurrence(task, operation, deps);
    task.name = 'Later';
    task.planner_revision = 99;
    (operation as any).recurrence_weekdays.push(2);
    release(recurrencePreview());
    const prepared = await pending;
    expect(prepared.task).toMatchObject({
        name: 'Before',
        planner_revision: 4,
    });
    expect(prepared.changes[0]).toMatchObject({
        expected_revision: 4,
        recurrence_weekdays: [1],
    });
    expect(Object.isFrozen(prepared.changes[0])).toBe(true);
    const choices = { 'block:held': 'keep' } as const;
    await expect(
        applyPreparedTaskRecurrence(prepared, choices, deps)
    ).rejects.toThrow('timeout');
    await expect(
        applyPreparedTaskRecurrence(prepared, { 'block:held': 'cancel' }, deps)
    ).rejects.toThrow('PROTECTED_CHOICES_CHANGED');
    await applyPreparedTaskRecurrence(prepared, choices, deps);
    expect(apply).toHaveBeenCalledTimes(2);
    expect(apply.mock.calls[0][0]).toEqual(apply.mock.calls[1][0]);
    expect(materializeTask).toHaveBeenCalledWith(
        expect.objectContaining({
            uid: TASK_UID,
            types: ['recurrence_change'],
            expectedRevision: 4,
            current: [
                expect.objectContaining({
                    planner_revision: 4,
                    name: 'Before',
                }),
            ],
        })
    );
});

it.each([
    ['wrong type', { type: 'task_update' }],
    ['wrong action', { action: 'stop' }],
    ['different uid', { task_uid: '00000000-0000-4000-8000-000000001199' }],
    ['different revision', { expected_revision: 5 }],
    ['foreign mutation field', { state: 'done' }],
])('rejects %s before a recurrence preview', async (_label, mutation) => {
    const task = plannerTask({ due_date: '2026-09-07T00:00:00.000Z' }),
        operation = {
            ...recurrenceSetOperation(task, {
                recurrence_type: 'daily',
                recurrence_interval: 1,
            }),
            ...mutation,
        },
        preview = jest.fn().mockResolvedValue(recurrencePreview());
    await expect(
        prepareTaskRecurrence(task, operation as any, {
            preview,
            newRequestId: () => TASK_UID,
            apply: jest.fn(),
        })
    ).rejects.toThrow('TASK_RECURRENCE_OPERATION_MISMATCH');
    expect(preview).not.toHaveBeenCalled();
});
it('rejects invalid displayed CAS before a recurrence preview', async () => {
    const task = plannerTask({
            planner_revision: -1,
            due_date: '2026-09-07T00:00:00.000Z',
        }),
        operation = {
            type: 'recurrence_change',
            task_uid: TASK_UID,
            expected_revision: -1,
            action: 'set',
            recurrence_type: 'daily',
            recurrence_interval: 1,
        },
        preview = jest.fn().mockResolvedValue(recurrencePreview());
    await expect(
        prepareTaskRecurrence(task, operation as any, {
            preview,
            newRequestId: () => TASK_UID,
            apply: jest.fn(),
        })
    ).rejects.toThrow('TASK_REVISION_REQUIRED');
    expect(preview).not.toHaveBeenCalled();
});
it.each(['edit', 'create'] as const)(
    'retains the original owner in default recurring %s before Apply',
    async (kind) => {
        const original = global.fetch;
        Object.defineProperty(crypto, 'randomUUID', {
            configurable: true,
            value: () => TASK_UID,
        });
        const preview = {
            ...recurrencePreview(),
            impact_hash: null,
            protected_options: {},
        };
        const fetchMock = jest.fn().mockImplementation(async (url: string) => ({
            ok: true,
            status: 200,
            headers: { get: () => `"context:${CONTEXT.context_etag}"` },
            text: async () =>
                JSON.stringify(
                    url.includes('/context?')
                        ? {
                              ...CONTEXT,
                              settings: {
                                  timezone: 'UTC',
                                  life_planner: {},
                              },
                          }
                        : preview
                ),
        }));
        global.fetch = fetchMock;
        localStorage.setItem(
            'currentUser',
            JSON.stringify({ uid: 'owner-a', timezone: 'UTC' })
        );
        try {
            const task = plannerTask({ due_date: '2026-09-07T00:00:00.000Z' }),
                draft = {
                    recurrence_type: 'daily',
                    recurrence_interval: 1,
                } as const;
            const run =
                kind === 'edit'
                    ? (
                          (
                              prepared: Awaited<
                                  ReturnType<typeof prepareTaskRecurrence>
                              >
                          ) =>
                          () =>
                              applyPreparedTaskRecurrence(prepared, {})
                      )(
                          await prepareTaskRecurrence(
                              task,
                              recurrenceSetOperation(task, draft)
                          )
                      )
                    : (
                          (
                              prepared: Awaited<
                                  ReturnType<
                                      typeof prepareTaskCreateWithRecurrence
                                  >
                              >
                          ) =>
                          () =>
                              applyPreparedTaskCreate(prepared)
                      )(
                          await prepareTaskCreateWithRecurrence(
                              {
                                  uid: TASK_UID,
                                  owner_timezone: 'UTC',
                                  name: 'Series',
                                  due_date: '2026-09-07',
                              },
                              draft
                          )
                      );
            const reads = fetchMock.mock.calls.length;
            localStorage.setItem(
                'currentUser',
                JSON.stringify({ uid: 'owner-b', timezone: 'UTC' })
            );
            await expect(run()).rejects.toThrow('PLANNER_OWNER_CHANGED');
            expect(fetchMock).toHaveBeenCalledTimes(reads);
        } finally {
            global.fetch = original;
            localStorage.clear();
        }
    }
);

it('hydrates a native recurrence end instant as its owner-local contract date', () => {
    const draft = recurrenceDraftFromTask(
        plannerTask({
            due_date: '2026-09-06T21:00:00.000Z',
            recurrence_type: 'weekly',
            recurrence_weekdays: [1],
            recurrence_end_date: '2026-09-30T21:00:00.000Z',
        }),
        'Europe/Moscow'
    );
    expect(draft).toMatchObject({ recurrence_end_date: '2026-10-01' });
    expect(
        recurrenceSetOperation(
            plannerTask({ due_date: '2026-09-06T21:00:00.000Z' }),
            draft!
        )
    ).toMatchObject({ recurrence_end_date: '2026-10-01' });
});
it.each([
    { uid: TASK_UID, planner_revision: 6 },
    { uid: '00000000-0000-4000-8000-000000001199', planner_revision: 5 },
])(
    'keeps a committed recurrence reconciliation read-only and rejects wrong canonical identity/version %s',
    async (invalid) => {
        const task = plannerTask({ due_date: '2026-09-07T00:00:00.000Z' }),
            canonical = { ...task, planner_revision: 5 },
            apply = jest.fn().mockResolvedValue({ effects: [] }),
            fetchTask = jest
                .fn()
                .mockResolvedValueOnce({ ...task, ...invalid })
                .mockResolvedValueOnce(canonical),
            deps: any = {
                preview: jest.fn().mockResolvedValue({
                    ...recurrencePreview(),
                    protected_options: {},
                }),
                apply,
                newRequestId: () => TASK_UID,
                fetchTask,
                materializeTask: jest
                    .fn()
                    .mockRejectedValue(new Error('read offline')),
            };
        const prepared = await prepareTaskRecurrence(
            task,
            recurrenceSetOperation(task, {
                recurrence_type: 'daily',
                recurrence_interval: 1,
            }),
            deps
        );
        const caught = await applyPreparedTaskRecurrence(
            prepared,
            {},
            deps
        ).catch((error) => error);
        expect(caught).toBeInstanceOf(TaskStatePostCommitError);
        expect(caught.taskUid).toBe(TASK_UID);
        await expect(caught.reconcile()).rejects.toThrow(
            'TASK_RECURRENCE_COMMITTED_RECONCILIATION_MISMATCH'
        );
        await expect(caught.reconcile()).resolves.toEqual(canonical);
        expect(fetchTask).toHaveBeenNthCalledWith(1, TASK_UID);
        expect(apply).toHaveBeenCalledTimes(1);
    }
);
