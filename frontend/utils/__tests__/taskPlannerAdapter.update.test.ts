import { serialize, deserialize } from 'node:v8';
Object.defineProperty(globalThis, 'structuredClone', {
    configurable: true,
    value: (value: unknown) => deserialize(serialize(value)),
});
import {
    TaskGraphPostCommitError,
    TaskStatePostCommitError,
    TaskUpdatePostCommitError,
    applyPreparedTaskGraphUpdate,
    applyPreparedTaskState,
    prepareTaskState,
    applyPreparedTaskUpdate,
    legacyTaskUpdatePatch,
    mergePlannerSubtaskView,
    prepareTaskGraphUpdate,
    prepareTaskUpdate,
    reconcilePlannerSubtaskDrafts,
    reconcileTaskIngressOwnerFailure,
    reconcileTaskStateOwnerFailure,
} from '../taskPlannerAdapter';
import { PlannerHttpError } from '../plannerService';
import type { PlannerAdapterDeps } from '../taskPlannerAdapter';
import type { Task } from '../../entities/Task';
jest.mock('../tasksService', () => ({ fetchTaskByUid: jest.fn() }));
jest.mock('../csrfService', () => ({ getCsrfToken: async () => 'test-csrf' }));
const previewMock = jest.fn<
    ReturnType<PlannerAdapterDeps['preview']>,
    Parameters<PlannerAdapterDeps['preview']>
>();
const applyMock = jest.fn<
    ReturnType<PlannerAdapterDeps['apply']>,
    Parameters<PlannerAdapterDeps['apply']>
>();
const tagFetchMock = jest.fn(),
    requestIdMock = jest.fn(() => '00000000-0000-4000-8000-000000001009'),
    contextSeal = {
        from: '2026-09-01',
        to: '2026-09-01',
        context_etag: 'd'.repeat(64),
    };
const deps = (): PlannerAdapterDeps => ({
    preview: previewMock,
    apply: applyMock,
    newRequestId: requestIdMock,
    loadContextSeal: async () => contextSeal,
    materializeTask: async (input) => ({
        uid: input.uid,
        name: 'Ship brief',
        status: 'open',
        completed_at: null,
        planner_revision: 8,
        etag: '8'.repeat(64),
    }),
});
const plannerTask = (
    value: Partial<Task> & { parent_task_uid?: string }
): Task => ({ name: 'Task', status: 'open', completed_at: null, ...value });
const TASK_UID = '00000000-0000-4000-8000-000000001001',
    PARENT_UID = '00000000-0000-4000-8000-000000001002',
    PROJECT_UID = '00000000-0000-4000-8000-000000001003',
    AREA_UID = '00000000-0000-4000-8000-000000001004';
beforeEach(() => jest.clearAllMocks());

it.each(['update', 'graph'] as const)(
    'captures the displayed %s preimage before preview awaits',
    async (kind) => {
        const current = plannerTask({
            uid: TASK_UID,
            planner_revision: 7,
            name: 'Before',
        });
        let release!: (
            value: Awaited<ReturnType<PlannerAdapterDeps['preview']>>
        ) => void;
        previewMock.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    release = resolve;
                })
        );
        const pending =
            kind === 'update'
                ? prepareTaskUpdate(current, { name: 'After' }, 'UTC', deps())
                : prepareTaskGraphUpdate(
                      current,
                      { name: 'After' },
                      [],
                      'UTC',
                      deps()
                  );
        await Promise.resolve();
        current.name = 'Concurrent row';
        current.planner_revision = 99;
        release({
            summary: { operation_count: 1, effect_count: 1 },
            preview_hash: 'a'.repeat(64),
            impact_hash: null,
            protected_options: {},
            normalized_effects: [],
        });
        const prepared = await pending,
            preimage = 'task' in prepared ? prepared.task : prepared.parent;
        expect(prepared.changes[0]).toMatchObject({
            uid: TASK_UID,
            expected_revision: 7,
        });
        expect(preimage).toMatchObject({
            uid: TASK_UID,
            name: 'Before',
            planner_revision: 7,
        });
        expect(Object.isFrozen(preimage)).toBe(true);
    }
);

it('previews and applies fields links parent and tag_names as one operation', async () => {
    previewMock.mockResolvedValue({
        summary: { operation_count: 1, effect_count: 1 },
        preview_hash: 'a'.repeat(64),
        impact_hash: null,
        protected_options: {},
        normalized_effects: [],
    });
    applyMock.mockResolvedValue({
        contract_version: 1,
        request_id: '00000000-0000-4000-8000-000000001009',
        context_etag: null,
        effects: [
            {
                type: 'task_update',
                target_type: 'task',
                uid: TASK_UID,
                before: null,
                after: { status: 0 },
            },
        ],
    });
    const prepared = await prepareTaskUpdate(
        plannerTask({ uid: TASK_UID, planner_revision: 7 }),
        {
            name: 'Ship brief',
            due_date: '2026-09-10',
            parent_task_uid: PARENT_UID,
            project_uid: PROJECT_UID,
            goal_uid: null,
            area_uid: AREA_UID,
            tag_names: ['client', ' client ', 'next'],
        },
        'Europe/Moscow',
        deps()
    );
    expect(previewMock).toHaveBeenCalledWith({
        changes: [
            {
                type: 'task_update',
                uid: TASK_UID,
                expected_revision: 7,
                name: 'Ship brief',
                due_date: '2026-09-09T21:00:00.000Z',
                parent_task_uid: PARENT_UID,
                project_uid: PROJECT_UID,
                goal_uid: null,
                area_uid: AREA_UID,
                tag_names: ['client', 'next'],
            },
        ],
    });
    expect(
        Object.isFrozen(prepared) &&
            Object.isFrozen(prepared.changes) &&
            Object.isFrozen(prepared.changes[0]) &&
            Object.isFrozen(prepared.preview)
    ).toBe(true);
    expect(() => {
        (prepared.changes[0] as any).name = 'mutated';
    }).toThrow();
    await applyPreparedTaskUpdate(prepared, {}, deps());
    expect(applyMock).toHaveBeenCalledWith(
        expect.objectContaining({
            changes: prepared.changes,
            protectedChoices: {},
            idempotencyKey: '00000000-0000-4000-8000-000000001009',
        })
    );
    expect(requestIdMock).toHaveBeenCalledTimes(1);
    expect(tagFetchMock).not.toHaveBeenCalled();
});
it('marks an ordinary field update as committed when only authoritative Task materialization fails', async () => {
    previewMock.mockResolvedValue({
        summary: { operation_count: 1, effect_count: 1 },
        preview_hash: 'e'.repeat(64),
        impact_hash: null,
        protected_options: {},
        normalized_effects: [],
    });
    applyMock.mockResolvedValue({
        contract_version: 1,
        request_id: '00000000-0000-4000-8000-000000001009',
        context_etag: null,
        effects: [
            {
                type: 'task_update',
                target_type: 'task',
                uid: TASK_UID,
                before: null,
                after: { status: 0 },
            },
        ],
    } as any);
    const failing = {
            ...deps(),
            materializeTask: async () => {
                throw new Error('effect row unavailable');
            },
        },
        prepared = await prepareTaskUpdate(
            plannerTask({ uid: TASK_UID, planner_revision: 7 }),
            { name: 'Committed' },
            'Europe/Moscow',
            failing
        );
    await expect(
        applyPreparedTaskUpdate(prepared, {}, failing)
    ).rejects.toEqual(
        expect.objectContaining({
            name: 'TaskUpdatePostCommitError',
            cause: expect.objectContaining({
                message: 'effect row unavailable',
            }),
        })
    );
});
it('seals parent plus existing and new subtasks into one stable retry', async () => {
    previewMock.mockResolvedValue({
        summary: { operation_count: 3, effect_count: 3 },
        preview_hash: 'b'.repeat(64),
        impact_hash: 'c'.repeat(64),
        protected_options: { [TASK_UID]: {} },
        normalized_effects: [],
    } as any);
    applyMock
        .mockRejectedValueOnce(new TypeError('network'))
        .mockResolvedValueOnce({
            contract_version: 1,
            request_id: '00000000-0000-4000-8000-000000001009',
            context_etag: null,
            effects: [],
        } as any);
    const childUid = '00000000-0000-4000-8000-000000001005',
        newUid = '00000000-0000-4000-8000-000000001006',
        prepared = await prepareTaskGraphUpdate(
            plannerTask({ uid: TASK_UID, planner_revision: 7 }),
            { name: 'Parent revised' },
            [
                {
                    uid: childUid,
                    planner_revision: 2,
                    name: 'Existing child',
                    tag_names: ['one'],
                },
                {
                    uid: newUid,
                    planner_revision: null,
                    name: 'New child',
                    tag_names: ['two'],
                },
            ],
            'Europe/Moscow',
            deps()
        );
    expect(previewMock).toHaveBeenCalledWith({
        changes: [
            expect.objectContaining({
                type: 'task_update',
                uid: TASK_UID,
                expected_revision: 7,
                name: 'Parent revised',
            }),
            expect.objectContaining({
                type: 'task_update',
                uid: childUid,
                expected_revision: 2,
                parent_task_uid: TASK_UID,
                tag_names: ['one'],
            }),
            expect.objectContaining({
                type: 'task_create',
                uid: newUid,
                expected_absent: true,
                parent_task_uid: TASK_UID,
                tag_names: ['two'],
            }),
        ],
        context: contextSeal,
    });
    expect(prepared.context).toEqual(contextSeal);
    const choice = { [TASK_UID]: 'keep' as const };
    await expect(
        applyPreparedTaskGraphUpdate(prepared, choice, deps())
    ).rejects.toThrow('network');
    await applyPreparedTaskGraphUpdate(prepared, { ...choice }, deps());
    expect(applyMock.mock.calls[0][0]).toEqual(applyMock.mock.calls[1][0]);
    expect(applyMock.mock.calls[1][0]).toMatchObject({ context: contextSeal });
    expect(requestIdMock).toHaveBeenCalledTimes(1);
});
it('keeps two separately staged subtask UUIDs visible and emits each exactly once after editing the first', async () => {
    const firstUid = '00000000-0000-4000-8000-000000001020',
        secondUid = '00000000-0000-4000-8000-000000001021',
        allocate = jest
            .fn()
            .mockReturnValueOnce(firstUid)
            .mockReturnValueOnce(secondUid),
        canonical: Task[] = [],
        first = {
            name: 'First child',
            status: 'open',
            completed_at: null,
        } as Task,
        second = {
            name: 'Second child',
            status: 'open',
            completed_at: null,
        } as Task;
    let drafts = reconcilePlannerSubtaskDrafts(
        TASK_UID,
        canonical,
        [],
        [first],
        allocate
    );
    expect(first.uid).toBeUndefined();
    let visible = mergePlannerSubtaskView(canonical, drafts);
    drafts = reconcilePlannerSubtaskDrafts(
        TASK_UID,
        canonical,
        drafts,
        [...visible, second],
        allocate
    );
    expect(second.uid).toBeUndefined();
    visible = mergePlannerSubtaskView(canonical, drafts);
    drafts = reconcilePlannerSubtaskDrafts(
        TASK_UID,
        canonical,
        drafts,
        visible.map((row) =>
            row.uid === firstUid ? { ...row, name: 'First child edited' } : row
        ),
        allocate
    );
    expect(allocate).toHaveBeenCalledTimes(2);
    expect(
        mergePlannerSubtaskView(canonical, drafts).map((row) => [
            row.uid,
            row.name,
        ])
    ).toEqual([
        [firstUid, 'First child edited'],
        [secondUid, 'Second child'],
    ]);
    previewMock.mockResolvedValue({
        summary: { operation_count: 2, effect_count: 2 },
        preview_hash: '9'.repeat(64),
        impact_hash: null,
        protected_options: {},
        normalized_effects: [],
    });
    const prepared = await prepareTaskGraphUpdate(
            plannerTask({ uid: TASK_UID, planner_revision: 7 }),
            {},
            drafts,
            'Europe/Moscow',
            deps()
        ),
        creates = prepared.changes.filter(
            (change) => change.type === 'task_create'
        );
    expect(creates.map((change) => change.uid)).toEqual([firstUid, secondUid]);
    expect(creates.filter((change) => change.uid === firstUid)).toHaveLength(1);
    expect(creates.filter((change) => change.uid === secondUid)).toHaveLength(
        1
    );
});
it.each([Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1])(
    'rejects non-incrementable canonical subtask revision %s',
    (revision) => {
        const child = plannerTask({
            uid: PARENT_UID,
            planner_revision: revision,
        });
        expect(() =>
            reconcilePlannerSubtaskDrafts(TASK_UID, [child], [], [child])
        ).toThrow('SUBTASK_REVISION_REQUIRED');
    }
);
it('reconciles a committed new-subtask graph by exact prepared UIDs when effect materialization is permanently broken', async () => {
    const newUid = '00000000-0000-4000-8000-000000001018',
        parent = plannerTask({ uid: TASK_UID, planner_revision: 7 }),
        materializeTask = jest
            .fn()
            .mockRejectedValue(new Error('effect shape mismatch')),
        fetchTask = jest.fn(async (uid: string) =>
            uid === TASK_UID
                ? plannerTask({
                      uid: TASK_UID,
                      name: 'Canonical parent',
                      planner_revision: 8,
                  })
                : plannerTask({
                      uid: newUid,
                      name: 'Canonical child',
                      parent_task_uid: TASK_UID,
                      planner_revision: 1,
                  })
        ),
        graphDeps = { ...deps(), materializeTask, fetchTask };
    previewMock.mockResolvedValue({
        summary: { operation_count: 2, effect_count: 2 },
        preview_hash: 'f'.repeat(64),
        impact_hash: null,
        protected_options: {},
        normalized_effects: [],
    });
    applyMock.mockResolvedValue({
        contract_version: 1,
        request_id: '00000000-0000-4000-8000-000000001009',
        context_etag: null,
        effects: [],
    } as any);
    const prepared = await prepareTaskGraphUpdate(
        parent,
        { name: 'Canonical parent' },
        [{ uid: newUid, planner_revision: null, name: 'Canonical child' }],
        'Europe/Moscow',
        graphDeps
    );
    let failure: TaskGraphPostCommitError | null = null;
    try {
        await applyPreparedTaskGraphUpdate(prepared, {}, graphDeps);
    } catch (caught) {
        failure = caught as TaskGraphPostCommitError;
    }
    expect(failure).not.toBeNull();
    expect(failure!.targetUids).toEqual([TASK_UID, newUid]);
    await expect(failure!.reconcile()).resolves.toEqual({
        task: expect.objectContaining({ uid: TASK_UID, planner_revision: 8 }),
        subtasks: [
            expect.objectContaining({ uid: newUid, planner_revision: 1 }),
        ],
    });
    expect(applyMock).toHaveBeenCalledTimes(1);
    expect(materializeTask).toHaveBeenCalledTimes(2);
    expect(fetchTask.mock.calls.map((call) => call[0])).toEqual([
        TASK_UID,
        newUid,
    ]);
});
it('never emits a null Task priority from the legacy compatibility boundary', () => {
    const current = plannerTask({
        uid: TASK_UID,
        planner_revision: 7,
        priority: 'medium',
    });
    expect(legacyTaskUpdatePatch(current, { priority: 'high' }).patch).toEqual({
        priority: 2,
    });
    expect(() => legacyTaskUpdatePatch(current, { priority: null })).toThrow(
        'TASK_PRIORITY_CLEAR_FORBIDDEN'
    );
    expect(
        legacyTaskUpdatePatch(
            plannerTask({ uid: TASK_UID, planner_revision: 7, priority: null }),
            { priority: null }
        ).patch
    ).not.toHaveProperty('priority');
});
it('ignores unchanged legacy-only fields carried by a full displayed Task', () => {
    const child = {
            uid: '00000000-0000-4000-8000-000000001015',
            name: 'Child',
            status: 'open',
            completed_at: null,
        },
        current = plannerTask({
            uid: TASK_UID,
            planner_revision: 7,
            status: 'open',
            project_id: 11,
            goal_id: null,
            area_id: 12,
            assigned_to: null,
            subtasks: [child as Task],
        });
    const full = { ...structuredClone(current), status: 'done' as const };
    expect(legacyTaskUpdatePatch(current, full)).toEqual({
        patch: {},
        state: 'done',
    });
    expect(
        legacyTaskUpdatePatch(current, {
            ...structuredClone(current),
            name: 'Renamed',
        })
    ).toEqual({ patch: { name: 'Renamed' }, state: null });
});
it('still rejects a real numeric-link or replacement-subtask mutation', () => {
    const child = {
            uid: '00000000-0000-4000-8000-000000001015',
            name: 'Child',
            status: 'open',
            completed_at: null,
        },
        current = plannerTask({
            uid: TASK_UID,
            planner_revision: 7,
            project_id: 11,
            subtasks: [child as Task],
        });
    expect(() =>
        legacyTaskUpdatePatch(current, {
            ...structuredClone(current),
            project_id: 12,
        })
    ).toThrow('LEGACY_PROJECT_ID_MUTATION_FORBIDDEN');
    expect(() =>
        legacyTaskUpdatePatch(current, {
            ...structuredClone(current),
            subtasks: [{ ...child, name: 'Changed' } as Task],
        })
    ).toThrow('LEGACY_SUBTASKS_MUTATION_FORBIDDEN');
});
it.each([
    new PlannerHttpError(412, 'STALE_VERSION', 'stale'),
    new TaskStatePostCommitError(new Error('effect mismatch')),
])(
    'reloads canonical Task and planner context before publishing after %s',
    async (failure) => {
        const fresh = plannerTask({
                uid: TASK_UID,
                planner_revision: 8,
                name: 'Canonical',
            }),
            order: string[] = [],
            publish = jest.fn(() => order.push('publish'));
        await expect(
            reconcileTaskStateOwnerFailure(failure, TASK_UID, {
                fetchTask: async () => {
                    order.push('fetch');
                    return fresh;
                },
                reloadPlannerContext: async () => {
                    order.push('context');
                },
                publish,
            })
        ).resolves.toBe(true);
        expect(order).toEqual(['fetch', 'context', 'publish']);
        expect(publish).toHaveBeenCalledWith(fresh);
    }
);
it('does not publish a fetched Task when post-conflict planner-context reload fails', async () => {
    const publish = jest.fn();
    await expect(
        reconcileTaskStateOwnerFailure(
            new PlannerHttpError(409, 'CONTEXT_CHANGED', 'changed'),
            TASK_UID,
            {
                fetchTask: async () =>
                    plannerTask({ uid: TASK_UID, planner_revision: 8 }),
                reloadPlannerContext: async () => {
                    throw new Error('context offline');
                },
                publish,
            }
        )
    ).rejects.toThrow('context offline');
    expect(publish).not.toHaveBeenCalled();
});
const mutablePageOwners = [
    'Tasks',
    'ProjectDetails',
    'TagDetails',
    'EisenhowerMatrix',
    'ViewDetail',
] as const;
it.each(
    mutablePageOwners.flatMap(
        (owner) =>
            [
                [
                    owner,
                    '409',
                    new PlannerHttpError(409, 'CONTEXT_CHANGED', 'changed'),
                    'conflict',
                ],
                [
                    owner,
                    '412',
                    new PlannerHttpError(412, 'STALE_VERSION', 'stale'),
                    'conflict',
                ],
                [
                    owner,
                    'state postcommit',
                    new TaskStatePostCommitError(
                        new Error('state effect missing')
                    ),
                    'committed',
                ],
                [
                    owner,
                    'field postcommit',
                    new TaskUpdatePostCommitError(
                        new Error('field effect missing')
                    ),
                    'committed',
                ],
            ] as const
    )
)(
    '%s performs canonical planner and list reconciliation after %s',
    async (_owner, _caseName, failure, expected) => {
        const fresh = plannerTask({
                uid: TASK_UID,
                planner_revision: 8,
                name: 'Canonical',
            }),
            order: string[] = [],
            publish = jest.fn(() => order.push('publish'));
        await expect(
            reconcileTaskIngressOwnerFailure(failure, TASK_UID, {
                fetchTask: async () => {
                    order.push('fetch');
                    return fresh;
                },
                reloadPlannerContext: async () => {
                    order.push('context');
                },
                reloadList: async () => {
                    order.push('list');
                },
                publish,
            })
        ).resolves.toBe(expected);
        expect(order).toEqual(['fetch', 'context', 'list', 'publish']);
        expect(publish).toHaveBeenCalledWith(fresh);
    }
);
it.each(mutablePageOwners)(
    '%s never publishes a canonical Task when its owning list reload fails',
    async () => {
        const order: string[] = [],
            publish = jest.fn();
        await expect(
            reconcileTaskIngressOwnerFailure(
                new PlannerHttpError(412, 'STALE_VERSION', 'stale'),
                TASK_UID,
                {
                    fetchTask: async () => {
                        order.push('fetch');
                        return plannerTask({
                            uid: TASK_UID,
                            planner_revision: 8,
                        });
                    },
                    reloadPlannerContext: async () => {
                        order.push('context');
                    },
                    reloadList: async () => {
                        order.push('list');
                        throw new Error('list offline');
                    },
                    publish,
                }
            )
        ).rejects.toThrow('list offline');
        expect(order).toEqual(['fetch', 'context', 'list']);
        expect(publish).not.toHaveBeenCalled();
    }
);

it.each(['update', 'graph', 'state'] as const)(
    'rejects changed %s protected choices after an unknown Apply and retries exact frozen choices',
    async (kind) => {
        previewMock.mockResolvedValue({
            summary: { operation_count: 1, effect_count: 1 },
            preview_hash: 'a'.repeat(64),
            impact_hash: 'b'.repeat(64),
            protected_options: { [TASK_UID]: {} },
            normalized_effects: [],
        } as any);
        applyMock
            .mockRejectedValueOnce(new TypeError('unknown outcome'))
            .mockResolvedValue({
                contract_version: 1,
                request_id: '00000000-0000-4000-8000-000000001009',
                context_etag: null,
                effects: [],
            });
        const task = plannerTask({ uid: TASK_UID, planner_revision: 7 }),
            d = deps();
        const run =
            kind === 'update'
                ? (
                      (
                          prepared: Awaited<
                              ReturnType<typeof prepareTaskUpdate>
                          >
                      ) =>
                      (choices: Record<string, 'keep' | 'cancel'>) =>
                          applyPreparedTaskUpdate(prepared, choices, d)
                  )(await prepareTaskUpdate(task, { name: 'After' }, 'UTC', d))
                : kind === 'graph'
                  ? (
                        (
                            prepared: Awaited<
                                ReturnType<typeof prepareTaskGraphUpdate>
                            >
                        ) =>
                        (choices: Record<string, 'keep' | 'cancel'>) =>
                            applyPreparedTaskGraphUpdate(prepared, choices, d)
                    )(
                        await prepareTaskGraphUpdate(
                            task,
                            { name: 'After' },
                            [],
                            'UTC',
                            d
                        )
                    )
                  : (
                        (
                            prepared: Awaited<
                                ReturnType<typeof prepareTaskState>
                            >
                        ) =>
                        (choices: Record<string, 'keep' | 'cancel'>) =>
                            applyPreparedTaskState(prepared, choices, d)
                    )(await prepareTaskState(task, 'done', d));
        const choices: Record<string, 'keep' | 'cancel'> = {
            [TASK_UID]: 'keep',
        };
        await expect(run(choices)).rejects.toThrow('unknown outcome');
        const first = structuredClone(applyMock.mock.calls[0][0]);
        choices[TASK_UID] = 'cancel';
        await expect(run(choices)).rejects.toThrow('PROTECTED_CHOICES_CHANGED');
        expect(applyMock).toHaveBeenCalledTimes(1);
        await run({ [TASK_UID]: 'keep' });
        expect(applyMock.mock.calls[1][0]).toEqual(first);
        expect(
            Object.isFrozen(applyMock.mock.calls[0][0].protectedChoices)
        ).toBe(true);
    }
);

it.each([
    ['project_id', { project_id: 7 }, 'PROJECT_UID_REQUIRED'],
    ['goal_id', { goal_id: 7 }, 'GOAL_UID_REQUIRED'],
    ['area_id', { area_id: 7 }, 'AREA_UID_REQUIRED'],
    [
        'nested project',
        { Project: { id: 7, name: 'Related' } },
        'PROJECT_UID_REQUIRED',
    ],
] as const)(
    'does not silently unlink a numeric-only %s while staging a child',
    (_field, value, error) => {
        const child = plannerTask({
            uid: PARENT_UID,
            planner_revision: 2,
            ...value,
        } as Partial<Task>);
        expect(() =>
            reconcilePlannerSubtaskDrafts(
                TASK_UID,
                [child],
                [],
                [{ ...child, name: 'Edited' }]
            )
        ).toThrow(error);
        expect(previewMock).not.toHaveBeenCalled();
    }
);
it('rejects a changed numeric-only parent link but preserves an unchanged full native row', () => {
    const current = plannerTask({
        uid: TASK_UID,
        planner_revision: 7,
        parent_task_id: 2,
    });
    expect(
        legacyTaskUpdatePatch(current, { ...current, name: 'Renamed' })
    ).toEqual({ patch: { name: 'Renamed' }, state: null });
    expect(() =>
        legacyTaskUpdatePatch(current, { ...current, parent_task_id: 3 })
    ).toThrow('LEGACY_PARENT_TASK_ID_MUTATION_FORBIDDEN');
    expect(() =>
        legacyTaskUpdatePatch(current, {
            parent_task: { id: 3, name: 'Parent' } as NonNullable<
                Task['parent_task']
            >,
        })
    ).toThrow('PARENT_TASK_UID_REQUIRED');
});

it.each(['update', 'graph', 'state'] as const)(
    'keeps the default prepared %s bound to its original owner before Apply',
    async (kind) => {
        const originalFetch = global.fetch;
        Object.defineProperty(crypto, 'randomUUID', {
            configurable: true,
            value: () => '00000000-0000-4000-8000-000000001009',
        });
        const fetchMock = jest.fn().mockResolvedValue({
            ok: true,
            status: 200,
            text: async () =>
                JSON.stringify({
                    summary: { operation_count: 1, effect_count: 1 },
                    preview_hash: 'a'.repeat(64),
                    impact_hash: null,
                    protected_options: {},
                    normalized_effects: [],
                }),
        });
        global.fetch = fetchMock;
        localStorage.setItem(
            'currentUser',
            JSON.stringify({ uid: 'owner-a', timezone: 'UTC' })
        );
        try {
            const task = plannerTask({ uid: TASK_UID, planner_revision: 7 });
            const run =
                kind === 'update'
                    ? (
                          (p: Awaited<ReturnType<typeof prepareTaskUpdate>>) =>
                          () =>
                              applyPreparedTaskUpdate(p, {})
                      )(await prepareTaskUpdate(task, { name: 'After' }, 'UTC'))
                    : kind === 'graph'
                      ? (
                            (
                                p: Awaited<
                                    ReturnType<typeof prepareTaskGraphUpdate>
                                >
                            ) =>
                            () =>
                                applyPreparedTaskGraphUpdate(p, {})
                        )(
                            await prepareTaskGraphUpdate(
                                task,
                                { name: 'After' },
                                [],
                                'UTC'
                            )
                        )
                      : (
                            (p: Awaited<ReturnType<typeof prepareTaskState>>) =>
                            () =>
                                applyPreparedTaskState(p, {})
                        )(await prepareTaskState(task, 'done'));
            expect(fetchMock).toHaveBeenCalledTimes(1);
            localStorage.setItem(
                'currentUser',
                JSON.stringify({ uid: 'owner-b', timezone: 'UTC' })
            );
            await expect(run()).rejects.toThrow('PLANNER_OWNER_CHANGED');
            expect(fetchMock).toHaveBeenCalledTimes(1);
        } finally {
            global.fetch = originalFetch;
            localStorage.clear();
        }
    }
);

it.each([
    ['Project', 'PROJECT_UID_REQUIRED'],
    ['Area', 'AREA_UID_REQUIRED'],
] as const)(
    'rejects a changed numeric-only nested %s while keeping unchanged legacy projection fields',
    (key, error) => {
        const current = plannerTask({
            uid: TASK_UID,
            planner_revision: 7,
            [key]: { id: 2, name: 'Before' },
        } as Partial<Task>);
        expect(
            legacyTaskUpdatePatch(current, { ...current, name: 'Renamed' })
        ).toEqual({ patch: { name: 'Renamed' }, state: null });
        expect(() =>
            legacyTaskUpdatePatch(current, {
                [key]: { id: 3, name: 'After' },
            } as Partial<Task>)
        ).toThrow(error);
        const child = plannerTask({
            uid: PARENT_UID,
            planner_revision: 2,
            project_id: 7,
            Project: {
                id: 7,
                uid: PROJECT_UID,
                name: 'Project',
            } as Task['Project'],
            area_id: 8,
            Area: { id: 8, uid: AREA_UID, name: 'Area' } as Task['Area'],
        });
        expect(
            reconcilePlannerSubtaskDrafts(
                TASK_UID,
                [child],
                [],
                [{ ...child, name: 'Edited' }]
            )[0]
        ).toMatchObject({
            project_uid: PROJECT_UID,
            area_uid: AREA_UID,
            parent_task_uid: TASK_UID,
        });
    }
);
