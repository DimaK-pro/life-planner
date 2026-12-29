const {
    sequelize,
    Action,
    Area,
    Note,
    ScheduleBlock,
    Task,
    TaskEvent,
    User,
} = require('../../../models');
const {
    createPlannerOwner,
    createPlannerArea,
    createPlannerTask,
    createPlannerBlock,
} = require('../../helpers/plannerTestUtils');
const {
    APPLY_TRANSACTION_TIME_V1,
    assertSymbolicEffectTimestamps,
    materializeApplyTimestamps,
} = require('../../../modules/planner/domain/effect-timestamps');
const {
    buildLifecycleImpact,
    collectOpenDescendantUids,
    validateProtectedChoices,
    resolveConditionalLifecycleEffects,
    previewTaskLifecycle,
    applyLifecycleEffects,
} = require('../../../modules/planner/services/lifecycleService');
const {
    previewPlannerChanges,
    applyPlannerChanges,
} = require('../../../modules/planner/services/plannerService');
const { computeScopeEtag } = require('../../../modules/planner/domain/scopes');
const {
    normalizeSettingsAggregate,
    computeSettingsEtag,
} = require('../../../modules/planner/domain/settings');
const {
    createRecurrenceSnapshotContext,
    previewRecurrenceChange,
    applyRecurrenceChange,
} = require('../../../modules/planner/services/recurrenceService');
const {
    getPlannerContext,
} = require('../../../modules/planner/services/contextService');
const {
    finalizeLifecycleWarnings,
} = require('../../../modules/planner/services/contractsExtension');

const PREVIEW_NOW = Date.parse('2026-09-01T08:00:00.000Z');
const APPLY_NOW = Date.parse('2026-09-01T09:00:00.000Z');
let owner;
let actor;
let task;
let ongoing;
let flexible;
let protectedBlock;
let locked;

beforeEach(async () => {
    owner = await createPlannerOwner({
        email: 'lifecycle-owner@example.com',
        uid: '00000000-0000-4000-8000-000000000800',
    });
    actor = {
        kind: 'ui',
        userId: owner.id,
        ownerUid: owner.uid,
        ownerTimeZone: owner.timezone,
        apiTokenId: null,
    };
    task = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000801',
        name: 'Stop me',
        status: Task.STATUS.NOT_STARTED,
        planner_revision: 3,
    });
    ongoing = await createPlannerBlock(owner, task, {
        uid: '00000000-0000-4000-8000-000000000802',
        start_at: '2026-09-01T07:30:00.000Z',
        end_at: '2026-09-01T08:30:00.000Z',
        lock_policy: 'flexible',
    });
    flexible = await createPlannerBlock(owner, task, {
        uid: '00000000-0000-4000-8000-000000000803',
        start_at: '2026-09-01T10:00:00.000Z',
        end_at: '2026-09-01T10:30:00.000Z',
        lock_policy: 'flexible',
    });
    protectedBlock = await createPlannerBlock(owner, task, {
        uid: '00000000-0000-4000-8000-000000000804',
        start_at: '2026-09-01T11:00:00.000Z',
        end_at: '2026-09-01T11:30:00.000Z',
        lock_policy: 'protected',
    });
    locked = await createPlannerBlock(owner, task, {
        uid: '00000000-0000-4000-8000-000000000805',
        start_at: '2026-09-01T12:00:00.000Z',
        end_at: '2026-09-01T12:30:00.000Z',
        lock_policy: 'locked',
    });
});

function terminalOperation() {
    return {
        type: 'task_lifecycle',
        uid: task.uid,
        expected_revision: 3,
        action: 'set_state',
        state: 'done',
    };
}

function applyEnvelope(base, preview, requestId, protectedChoices = {}) {
    return {
        ...base,
        request_id: requestId,
        preview_hash: preview.preview_hash,
        impact_hash: preview.impact_hash,
        protected_choices: protectedChoices,
    };
}

async function contextualEnvelope(operations, principal = actor) {
    const context = await getPlannerContext({
        actor: principal,
        from: '2026-09-01',
        to: '2026-09-08',
        query: null,
        includeArchived: false,
        transaction: null,
    });
    return {
        contract_version: 1,
        context_from: context.from,
        context_to: context.to,
        context_etag: context.context_etag,
        operations,
    };
}

test('strict start_at > now excludes ongoing and maps every lock policy', async () => {
    const impact = await sequelize.transaction((transaction) =>
        buildLifecycleImpact({
            actor,
            operations: [terminalOperation()],
            transactionNowMs: PREVIEW_NOW,
            transaction,
        })
    );
    expect(impact.impacts.map(({ uid }) => uid)).toEqual([
        flexible.uid,
        protectedBlock.uid,
        locked.uid,
    ]);
    expect(impact.impacts.map(({ uid }) => uid)).not.toContain(ongoing.uid);
    expect(impact.protected_options).toEqual({
        [protectedBlock.uid]: {
            expected_version: protectedBlock.version,
            choices: ['keep', 'cancel'],
        },
    });
    expect(
        impact.effects.find(({ uid }) => uid === flexible.uid)
    ).toMatchObject({
        task_uid: task.uid,
        condition: null,
        after: {
            state: 'cancelled',
            outcome: null,
            cancelled_at: APPLY_TRANSACTION_TIME_V1,
            reminder_status: 'not_eligible',
            reminder_for_start_at: null,
            reminder_due_at: null,
            reminder_attempt_id: null,
            reminder_attempting_at: null,
            reminder_attempted_at: null,
            reminder_failure_reason: null,
            version: flexible.version + 1,
        },
    });
    expect(JSON.stringify(impact.effects)).not.toContain('task_id');
    expect(
        Object.keys(
            impact.effects.find(({ uid }) => uid === flexible.uid).after
        ).sort()
    ).toEqual(
        [
            'cancelled_at',
            'outcome',
            'reminder_attempt_id',
            'reminder_attempted_at',
            'reminder_attempting_at',
            'reminder_due_at',
            'reminder_failure_reason',
            'reminder_for_start_at',
            'reminder_status',
            'state',
            'version',
        ].sort()
    );
    expect(
        impact.effects.find(({ uid }) => uid === protectedBlock.uid)
    ).toMatchObject({
        condition: { choice_key: protectedBlock.uid, equals: 'cancel' },
        after: {
            state: 'cancelled',
            outcome: null,
            cancelled_at: APPLY_TRANSACTION_TIME_V1,
            reminder_status: 'not_eligible',
            version: protectedBlock.version + 1,
        },
    });
    expect(() => assertSymbolicEffectTimestamps(impact.effects)).not.toThrow();
    expect(impact.effects.find(({ uid }) => uid === locked.uid)).toMatchObject({
        type: 'block_retained',
        reason: 'locked',
        condition: null,
        task_uid: task.uid,
        before: { task_uid: task.uid },
    });
});

test('choices exist only on apply; locked UID is rejected before exact-key validation', async () => {
    const impact = await sequelize.transaction((transaction) =>
        buildLifecycleImpact({
            actor,
            operations: [terminalOperation()],
            transactionNowMs: PREVIEW_NOW,
            transaction,
        })
    );
    expect(() =>
        validateProtectedChoices({
            impact,
            protectedOptions: impact.protected_options,
            protectedChoices: { [locked.uid]: 'cancel' },
        })
    ).toThrow(expect.objectContaining({ code: 'LOCKED_BY_POLICY' }));
    expect(() =>
        validateProtectedChoices({
            impact,
            protectedOptions: impact.protected_options,
            protectedChoices: {},
        })
    ).toThrow(
        expect.objectContaining({ code: 'PROTECTED_CONFIRMATION_REQUIRED' })
    );
    expect(() =>
        validateProtectedChoices({
            impact,
            protectedOptions: impact.protected_options,
            protectedChoices: { [protectedBlock.uid]: 'later' },
        })
    ).toThrow(expect.objectContaining({ code: 'INVALID_PROTECTED_CHOICE' }));
});

test.each([
    ['keep', ['00000000-0000-4000-8000-000000000803']],
    [
        'cancel',
        [
            '00000000-0000-4000-8000-000000000803',
            '00000000-0000-4000-8000-000000000804',
        ],
    ],
])(
    '%s resolves the complete conditional map before later-clock materialization',
    async (choice, cancelledUids) => {
        const taskEffects = await sequelize.transaction((transaction) =>
            previewTaskLifecycle({
                actor,
                operation: terminalOperation(),
                transaction,
                transactionNowMs: PREVIEW_NOW,
            })
        );
        const impact = await sequelize.transaction((transaction) =>
            buildLifecycleImpact({
                actor,
                operations: [terminalOperation()],
                transactionNowMs: PREVIEW_NOW,
                transaction,
            })
        );
        const protectedChoices = { [protectedBlock.uid]: choice };
        validateProtectedChoices({
            impact,
            protectedOptions: impact.protected_options,
            protectedChoices,
        });
        const selected = resolveConditionalLifecycleEffects({
            effects: [...taskEffects, ...impact.effects],
            protectedChoices,
        });
        const concrete = materializeApplyTimestamps({
            effects: selected,
            transactionNowMs: APPLY_NOW,
        });
        await sequelize.transaction((transaction) =>
            applyLifecycleEffects({
                actor,
                effects: concrete,
                transaction,
                transactionNowMs: APPLY_NOW,
            })
        );
        const rows = await ScheduleBlock.findAll({
            where: { task_id: task.id },
            order: [['uid', 'ASC']],
        });
        for (const row of rows) {
            expect(row.state).toBe(
                cancelledUids.includes(row.uid) ? 'cancelled' : 'scheduled'
            );
            if (cancelledUids.includes(row.uid)) {
                // eslint-disable-next-line jest/no-conditional-expect
                expect(new Date(row.cancelled_at).toISOString()).toBe(
                    '2026-09-01T09:00:00.000Z'
                );
            }
        }
        expect((await ongoing.reload()).state).toBe('scheduled');
        expect((await locked.reload()).state).toBe('scheduled');
    }
);

test('parent terminal effect changes no child', async () => {
    const child = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000814',
        name: 'Child',
        parent_task_id: task.id,
        status: Task.STATUS.NOT_STARTED,
    });
    const effects = await sequelize.transaction(async (transaction) => {
        const rawEffects = await previewTaskLifecycle({
            actor,
            operation: terminalOperation(),
            transaction,
            transactionNowMs: PREVIEW_NOW,
        });
        return finalizeLifecycleWarnings({
            actor,
            effects: rawEffects,
            state: {},
            transaction,
        });
    });
    const concrete = materializeApplyTimestamps({
        effects,
        transactionNowMs: APPLY_NOW,
    });
    await sequelize.transaction((transaction) =>
        applyLifecycleEffects({
            actor,
            effects: concrete,
            transaction,
            transactionNowMs: APPLY_NOW,
        })
    );
    expect((await child.reload()).status).toBe(Task.STATUS.NOT_STARTED);
});

test('Habit and template Task lifecycle are rejected through the normalized service path', async () => {
    const habit = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000815',
        name: 'Legacy Habit',
        habit_mode: true,
        status: Task.STATUS.NOT_STARTED,
        planner_revision: 1,
    });
    const templateProject = await require('../../../models').Project.create({
        uid: '00000000-0000-4000-8000-000000000816',
        user_id: owner.id,
        name: 'Template',
        is_template: true,
        status: 'not_started',
    });
    const templateTask = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000817',
        name: 'Template Task',
        project_id: templateProject.id,
        status: Task.STATUS.NOT_STARTED,
        planner_revision: 1,
    });
    for (const [target, code] of [
        [habit, 'HABIT_NOT_PLANNABLE'],
        [templateTask, 'TEMPLATE_NOT_PLANNABLE'],
    ]) {
        await expect(
            sequelize.transaction((transaction) =>
                previewTaskLifecycle({
                    actor,
                    operation: {
                        type: 'task_lifecycle',
                        uid: target.uid,
                        expected_revision: 1,
                        action: 'set_state',
                        state: 'done',
                    },
                    state: {},
                    transaction,
                    transactionNowMs: PREVIEW_NOW,
                })
            )
        ).rejects.toMatchObject({ code });
    }
});

test('reactivate/reopen requires active effective scopes but accepts an earlier batch reactivation', async () => {
    const { Area } = require('../../../models');
    const area = await Area.create({
        uid: '00000000-0000-4000-8000-000000000818',
        user_id: owner.id,
        name: 'Archived',
        archived_at: new Date('2026-08-01T00:00:00.000Z'),
    });
    const archivedTask = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000819',
        name: 'Archived Task',
        area_id: area.id,
        status: Task.STATUS.DONE,
        archived_at: new Date('2026-08-02T00:00:00.000Z'),
        completed_at: new Date('2026-08-01T12:00:00.000Z'),
        planner_revision: 2,
    });
    const operation = {
        type: 'task_lifecycle',
        uid: archivedTask.uid,
        expected_revision: 2,
        action: 'reactivate',
    };
    await expect(
        sequelize.transaction((transaction) =>
            previewTaskLifecycle({
                actor,
                operation,
                state: {},
                transaction,
                transactionNowMs: PREVIEW_NOW,
            })
        )
    ).rejects.toMatchObject({ code: 'ARCHIVED_SCOPE' });
    const effects = await sequelize.transaction((transaction) =>
        previewTaskLifecycle({
            actor,
            operation,
            state: {
                scopes: {
                    area: new Map([
                        [
                            area.uid,
                            { ...area.get({ plain: true }), archived_at: null },
                        ],
                    ]),
                },
            },
            transaction,
            transactionNowMs: PREVIEW_NOW,
        })
    );
    expect(effects[0].after.archived_at).toBeNull();
});

test('public archive preserves an open Task inside an archived scope', async () => {
    const area = await Area.create({
        uid: '00000000-0000-4000-8000-000000000887',
        user_id: owner.id,
        name: 'Already archived scope',
        archived_at: new Date('2026-08-01T00:00:00.000Z'),
    });
    const scopedTask = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000888',
        name: 'Archive in place',
        area_id: area.id,
        status: Task.STATUS.NOT_STARTED,
        planner_revision: 1,
    });
    const base = {
        contract_version: 1,
        context_from: null,
        context_to: null,
        context_etag: null,
        operations: [
            {
                type: 'task_lifecycle',
                uid: scopedTask.uid,
                expected_revision: 1,
                action: 'archive',
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    expect(preview.normalized_effects).toEqual([
        expect.objectContaining({
            type: 'task_lifecycle',
            uid: scopedTask.uid,
            before: expect.objectContaining({
                status: Task.STATUS.NOT_STARTED,
                archived_at: null,
            }),
            after: expect.objectContaining({
                status: Task.STATUS.NOT_STARTED,
                archived_at: APPLY_TRANSACTION_TIME_V1,
                planner_revision: 2,
            }),
        }),
    ]);
    const requestId = '00000000-0000-4000-8000-000000000889';
    await applyPlannerChanges({
        actor,
        envelope: applyEnvelope(base, preview, requestId),
    });
    await scopedTask.reload();
    expect(scopedTask).toMatchObject({
        status: Task.STATUS.NOT_STARTED,
        planner_revision: 2,
    });
    expect(scopedTask.archived_at).not.toBeNull();
    expect(
        await TaskEvent.count({
            where: { task_id: scopedTask.id, event_type: 'archived' },
        })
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
});

test('recursive open-descendant warning is UID-sorted, sealed, and rechecked', async () => {
    const child = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000820',
        name: 'Open child',
        parent_task_id: task.id,
        status: Task.STATUS.NOT_STARTED,
    });
    const grandchild = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000821',
        name: 'Open grandchild',
        parent_task_id: child.id,
        status: Task.STATUS.WAITING,
    });
    const effects = await sequelize.transaction(async (transaction) => {
        // Task 12 verifies warning finalization byte-for-byte.
        // prettier-ignore
        const rawEffects = await previewTaskLifecycle({ actor,
            operation: terminalOperation(), state: {}, transaction,
            transactionNowMs: PREVIEW_NOW });
        expect(rawEffects[0].open_descendant_uids).toEqual([]);
        return finalizeLifecycleWarnings({
            actor,
            effects: rawEffects,
            state: {},
            transaction,
        });
    });
    expect(effects[0].open_descendant_uids).toEqual(
        [child.uid, grandchild.uid].sort((left, right) =>
            left < right ? -1 : left > right ? 1 : 0
        )
    );
    const late = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000822',
        name: 'Late descendant',
        parent_task_id: child.id,
        status: Task.STATUS.NOT_STARTED,
    });
    const concrete = materializeApplyTimestamps({
        effects,
        transactionNowMs: APPLY_NOW,
    });
    await expect(
        sequelize.transaction((transaction) =>
            applyLifecycleEffects({
                actor,
                effects: concrete,
                state: {},
                transaction,
                transactionNowMs: APPLY_NOW,
            })
        )
    ).rejects.toMatchObject({ code: 'PREVIEW_CHANGED' });
    expect((await task.reload()).status).toBe(Task.STATUS.NOT_STARTED);
    expect((await late.reload()).status).toBe(Task.STATUS.NOT_STARTED);
});

test('done, reopen, archive, reactivate, and exact no-op change only explicit Task state', async () => {
    const isolated = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000806',
        name: 'Lifecycle matrix',
        status: Task.STATUS.NOT_STARTED,
        planner_revision: 10,
    });
    const applyOne = async (operation, expectedRevision) => {
        const effects = await sequelize.transaction((transaction) =>
            previewTaskLifecycle({
                actor,
                operation: {
                    type: 'task_lifecycle',
                    uid: isolated.uid,
                    expected_revision: expectedRevision,
                    ...operation,
                },
                transaction,
                transactionNowMs: PREVIEW_NOW,
            })
        );
        const concrete = materializeApplyTimestamps({
            effects,
            transactionNowMs: APPLY_NOW,
        });
        await sequelize.transaction((transaction) =>
            applyLifecycleEffects({
                actor,
                effects: concrete,
                transaction,
                transactionNowMs: APPLY_NOW,
            })
        );
        return effects;
    };
    expect(
        (await applyOne({ action: 'set_state', state: 'done' }, 10))[0].after
            .completed_at
    ).toEqual(APPLY_TRANSACTION_TIME_V1);
    expect((await isolated.reload()).status).toBe(Task.STATUS.DONE);
    expect(
        (await applyOne({ action: 'set_state', state: 'open' }, 11))[0].after
            .completed_at
    ).toBeNull();
    expect((await isolated.reload()).status).toBe(Task.STATUS.NOT_STARTED);
    expect(
        (await applyOne({ action: 'archive' }, 12))[0].after.archived_at
    ).toEqual(APPLY_TRANSACTION_TIME_V1);
    expect((await isolated.reload()).archived_at).not.toBeNull();
    expect(
        (await applyOne({ action: 'reactivate' }, 13))[0].after.archived_at
    ).toBeNull();
    expect((await isolated.reload()).archived_at).toBeNull();
    const noOp = await sequelize.transaction((transaction) =>
        previewTaskLifecycle({
            actor,
            operation: {
                type: 'task_lifecycle',
                uid: isolated.uid,
                expected_revision: 14,
                action: 'set_state',
                state: 'open',
            },
            transaction,
            transactionNowMs: PREVIEW_NOW,
        })
    );
    expect(noOp).toEqual([]);
    expect((await isolated.reload()).planner_revision).toBe(14);
});

test('public mixed no-ops seal every declared primary CAS and replay with zero domain write', async () => {
    const area = await createPlannerArea(owner, {
        uid: '00000000-0000-4000-8000-000000000830',
        name: 'Already active',
    });
    const recurrenceTask = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000831',
        name: 'Already stopped',
        due_date: '2026-09-01T09:00:00.000Z',
        recurrence_type: 'none',
        completion_based: false,
        planner_revision: 5,
    });
    const lifecycleTask = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000832',
        name: 'Already open',
        status: Task.STATUS.NOT_STARTED,
        planner_revision: 7,
    });
    const areaEtag = computeScopeEtag({
        ownerUid: owner.uid,
        scopeType: 'area',
        row: area,
    });
    const base = await contextualEnvelope([
        {
            type: 'scope_lifecycle',
            scope_type: 'area',
            uid: area.uid,
            expected_etag: areaEtag,
            action: 'reactivate',
        },
        {
            type: 'recurrence_change',
            task_uid: recurrenceTask.uid,
            expected_revision: 5,
            action: 'stop',
        },
        {
            type: 'task_lifecycle',
            uid: lifecycleTask.uid,
            expected_revision: 7,
            action: 'set_state',
            state: 'open',
        },
    ]);
    const preview = await previewPlannerChanges({ actor, envelope: base });
    expect(preview.normalized_effects).toEqual([]);
    await Promise.all([
        area.reload(),
        recurrenceTask.reload(),
        lifecycleTask.reload(),
    ]);
    const before = {
        area: area.get({ plain: true }),
        recurrenceTask: recurrenceTask.get({ plain: true }),
        lifecycleTask: lifecycleTask.get({ plain: true }),
    };
    const beforeEvents = await TaskEvent.count();
    const requestId = '00000000-0000-4000-8000-000000000833';
    const envelope = applyEnvelope(base, preview, requestId);
    const first = await applyPlannerChanges({ actor, envelope });
    expect(first.effects).toEqual([]);
    expect(await applyPlannerChanges({ actor, envelope })).toEqual(first);
    expect((await area.reload()).get({ plain: true })).toEqual(before.area);
    expect((await recurrenceTask.reload()).get({ plain: true })).toEqual(
        before.recurrenceTask
    );
    expect((await lifecycleTask.reload()).get({ plain: true })).toEqual(
        before.lifecycleTask
    );
    expect(await TaskEvent.count()).toBe(beforeEvents);
    const receipt = await Action.findOne({
        where: {
            actor_user_id: owner.id,
            resource_type: 'life_planner_receipt',
            resource_uid: requestId,
        },
    });
    expect(receipt.metadata.receipt_seal.preconditions).toEqual(
        expect.arrayContaining([
            {
                kind: 'row',
                target_type: 'area',
                uid: area.uid,
                expected_etag: areaEtag,
            },
            {
                kind: 'row',
                target_type: 'task',
                uid: recurrenceTask.uid,
                expected_revision: 5,
            },
            {
                kind: 'row',
                target_type: 'task',
                uid: lifecycleTask.uid,
                expected_revision: 7,
            },
        ])
    );
    expect(
        await Action.count({
            where: {
                actor_user_id: owner.id,
                resource_type: 'life_planner_receipt',
                resource_uid: requestId,
            },
        })
    ).toBe(1);
});

test('archived Task matrix is read-only except reactivate and archive no-op writes nothing', async () => {
    const archivedTask = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000823',
        name: 'Archived matrix',
        status: Task.STATUS.DONE,
        archived_at: '2026-08-01T00:00:00.000Z',
        completed_at: '2026-07-31T12:00:00.000Z',
        planner_revision: 7,
        recurrence_type: 'weekly',
        recurrence_interval: 1,
        recurrence_weekdays: [2],
        due_date: '2026-09-01T10:00:00.000Z',
    });
    const beforeEvents = await TaskEvent.count({
        where: { task_id: archivedTask.id },
    });
    const updateSpy = jest.spyOn(Task, 'update');
    const run = (operation) =>
        sequelize.transaction((transaction) => {
            const normalized = {
                ...(operation.type === 'recurrence_change'
                    ? { task_uid: archivedTask.uid }
                    : { uid: archivedTask.uid }),
                expected_revision: 7,
                ...operation,
            };
            return operation.type === 'recurrence_change'
                ? previewRecurrenceChange({
                      actor,
                      operation: normalized,
                      transaction,
                      transactionNowMs: PREVIEW_NOW,
                  })
                : previewTaskLifecycle({
                      actor,
                      operation: normalized,
                      state: {},
                      transaction,
                      transactionNowMs: PREVIEW_NOW,
                  });
        });
    await expect(
        run({ type: 'task_lifecycle', action: 'archive' })
    ).resolves.toEqual([]);
    for (const operation of [
        { type: 'task_lifecycle', action: 'set_state', state: 'open' },
        { type: 'recurrence_change', action: 'stop' },
    ]) {
        await expect(run(operation)).rejects.toMatchObject({
            code: 'ARCHIVED_TASK_READ_ONLY',
        });
    }
    expect(updateSpy).not.toHaveBeenCalled();
    expect(await TaskEvent.count({ where: { task_id: archivedTask.id } })).toBe(
        beforeEvents
    );
    await expect(
        run({ type: 'task_lifecycle', action: 'reactivate' })
    ).resolves.toEqual([
        expect.objectContaining({
            after: expect.objectContaining({ archived_at: null }),
        }),
    ]);
});

test('lifecycle previews contain only ISO/null/symbolic timestamps and no Date object', async () => {
    const effects = await sequelize.transaction((transaction) =>
        previewTaskLifecycle({
            actor,
            operation: terminalOperation(),
            state: {},
            transaction,
            transactionNowMs: PREVIEW_NOW,
        })
    );
    const visit = (value) => {
        expect(value).not.toBeInstanceOf(Date);
        if (Array.isArray(value)) value.forEach(visit);
        else if (value && typeof value === 'object')
            Object.values(value).forEach(visit);
    };
    visit(effects);
    expect(effects[0].before.completed_at).toBeNull();
    expect(effects[0].before.archived_at).toBeNull();
});

test('recurrence stop clears only recurrence fields and uses the same future impact cut', async () => {
    const recurring = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000807',
        name: 'Recurring',
        status: Task.STATUS.NOT_STARTED,
        planner_revision: 5,
        recurrence_type: 'weekly',
        recurrence_interval: 1,
        recurrence_weekdays: [2],
        due_date: '2026-09-01T10:00:00.000Z',
        completion_based: false,
    });
    const future = await createPlannerBlock(owner, recurring, {
        uid: '00000000-0000-4000-8000-000000000808',
        start_at: '2026-09-02T10:00:00.000Z',
        end_at: '2026-09-02T10:30:00.000Z',
        lock_policy: 'flexible',
    });
    const operation = {
        type: 'recurrence_change',
        task_uid: recurring.uid,
        expected_revision: 5,
        action: 'stop',
    };
    const effects = await sequelize.transaction(async (transaction) => {
        const taskEffect = await previewRecurrenceChange({
            actor,
            operation,
            transaction,
            transactionNowMs: PREVIEW_NOW,
        });
        const impact = await buildLifecycleImpact({
            actor,
            operations: [operation],
            transaction,
            transactionNowMs: PREVIEW_NOW,
        });
        return [taskEffect, ...impact.effects].filter(Boolean);
    });
    expect(effects).toEqual(
        expect.arrayContaining([
            expect.objectContaining({
                uid: recurring.uid,
                after: expect.objectContaining({
                    recurrence_type: 'none',
                    recurrence_interval: null,
                    recurrence_end_date: null,
                    recurrence_weekdays: null,
                    recurrence_month_day: null,
                    recurrence_week_of_month: null,
                }),
            }),
            expect.objectContaining({
                uid: future.uid,
                type: 'block_cancel',
                after: expect.objectContaining({
                    cancelled_at: APPLY_TRANSACTION_TIME_V1,
                }),
            }),
        ])
    );
});

test('recurrence stop uses task_uid through cut, choices, drift, receipt, and replay', async () => {
    const recurring = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000824',
        name: 'Stop full path',
        status: Task.STATUS.NOT_STARTED,
        planner_revision: 2,
        recurrence_type: 'daily',
        recurrence_interval: 1,
        due_date: '2026-09-01T10:00:00.000Z',
        completion_based: false,
    });
    const protectedFuture = await createPlannerBlock(owner, recurring, {
        uid: '00000000-0000-4000-8000-000000000825',
        start_at: '2099-09-02T10:00:00.000Z',
        end_at: '2099-09-02T10:30:00.000Z',
        lock_policy: 'protected',
    });
    const base = {
        contract_version: 1,
        context_from: null,
        context_to: null,
        context_etag: null,
        operations: [
            {
                type: 'recurrence_change',
                task_uid: recurring.uid,
                expected_revision: 2,
                action: 'stop',
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    expect(preview.impact_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(preview.protected_options).toEqual({
        [protectedFuture.uid]: {
            expected_version: protectedFuture.version,
            choices: ['keep', 'cancel'],
        },
    });
    const envelope = applyEnvelope(
        base,
        preview,
        '00000000-0000-4000-8000-000000000826',
        { [protectedFuture.uid]: 'cancel' }
    );
    const first = await applyPlannerChanges({ actor, envelope });
    expect(await applyPlannerChanges({ actor, envelope })).toEqual(first);
    expect((await recurring.reload()).recurrence_type).toBe('none');
    expect((await protectedFuture.reload()).state).toBe('cancelled');
    expect(
        await Action.count({
            where: { resource_uid: '00000000-0000-4000-8000-000000000826' },
        })
    ).toBe(1);

    const driftTask = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000827',
        name: 'Stop drift',
        status: Task.STATUS.NOT_STARTED,
        planner_revision: 1,
        recurrence_type: 'daily',
        recurrence_interval: 1,
        due_date: '2026-09-01T10:00:00.000Z',
        completion_based: false,
    });
    const driftBlock = await createPlannerBlock(owner, driftTask, {
        uid: '00000000-0000-4000-8000-000000000828',
        start_at: '2099-09-03T10:00:00.000Z',
        end_at: '2099-09-03T10:30:00.000Z',
        lock_policy: 'flexible',
    });
    const driftBase = {
        ...base,
        operations: [
            {
                type: 'recurrence_change',
                task_uid: driftTask.uid,
                expected_revision: 1,
                action: 'stop',
            },
        ],
    };
    const driftPreview = await previewPlannerChanges({
        actor,
        envelope: driftBase,
    });
    driftBlock.version += 1;
    await driftBlock.save();
    await expect(
        applyPlannerChanges({
            actor,
            envelope: applyEnvelope(
                driftBase,
                driftPreview,
                '00000000-0000-4000-8000-000000000829'
            ),
        })
    ).rejects.toMatchObject({ code: 'PREVIEW_CHANGED' });
    expect((await driftTask.reload()).recurrence_type).toBe('daily');
    expect(
        await Action.count({
            where: { resource_uid: '00000000-0000-4000-8000-000000000829' },
        })
    ).toBe(0);
});

test('one owner-timezone recurrence snapshot drives rule, effect, and TaskEvent across DST', async () => {
    const dstOwner = await createPlannerOwner({
        email: 'lifecycle-dst-snapshot@example.com',
        uid: '00000000-0000-4000-8000-000000000839',
        timezone: 'America/New_York',
    });
    const dstActor = {
        kind: 'ui',
        userId: dstOwner.id,
        ownerUid: dstOwner.uid,
        ownerTimeZone: dstOwner.timezone,
        apiTokenId: null,
    };
    const recurring = await createPlannerTask(dstOwner, {
        uid: '00000000-0000-4000-8000-000000000856',
        name: 'DST snapshot',
        due_date: '2026-10-31T13:00:00.000Z',
        recurrence_type: 'daily',
        recurrence_interval: 1,
        recurrence_end_date: '2026-11-02T05:00:00.000Z',
        completion_based: false,
        planner_revision: 1,
    });
    const transactionNowMs = Date.parse('2026-11-01T05:30:00.000Z');
    const recurrenceContext = createRecurrenceSnapshotContext({
        actor: dstActor,
        transactionNowMs,
    });
    expect(recurrenceContext).toEqual({
        ownerTimeZone: 'America/New_York',
        todayLocalDate: '2026-11-01',
    });
    const operation = {
        type: 'recurrence_change',
        task_uid: recurring.uid,
        expected_revision: 1,
        action: 'set',
        recurrence_type: 'weekly',
        recurrence_interval: 1,
        recurrence_weekdays: [0],
        recurrence_end_date: '2026-11-02',
    };
    const effect = await sequelize.transaction((transaction) =>
        previewRecurrenceChange({
            actor: dstActor,
            operation,
            transaction,
            transactionNowMs,
            recurrenceContext,
        })
    );
    expect(effect.before.recurrence_end_date).toBe('2026-11-02');
    expect(effect.after.recurrence_end_date).toBe('2026-11-02');
    const applied = await sequelize.transaction((transaction) =>
        applyRecurrenceChange({
            actor: dstActor,
            effect,
            transaction,
            transactionNowMs,
            recurrenceContext,
        })
    );
    expect(applied.after.recurrence_end_date).toBe('2026-11-02');
    const event = await TaskEvent.findOne({
        where: { task_id: recurring.id, event_type: 'recurrence_changed' },
    });
    expect(event.old_value.recurrence.recurrence_end_date).toBe('2026-11-02');
    expect(event.new_value.recurrence.recurrence_end_date).toBe('2026-11-02');
    expect(
        JSON.stringify([effect, event.old_value, event.new_value])
    ).not.toContain('T05:00:00.000Z');
});

test('same-batch final Task overlay closes or reparents descendants before sealing', async () => {
    const child = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000830',
        name: 'Overlay child',
        parent_task_id: task.id,
        status: Task.STATUS.NOT_STARTED,
    });
    const closedState = {
        tasks: new Map([
            [
                child.uid,
                {
                    id: child.id,
                    uid: child.uid,
                    parent_task_uid: task.uid,
                    status: Task.STATUS.DONE,
                },
            ],
        ]),
    };
    await expect(
        sequelize.transaction((transaction) =>
            collectOpenDescendantUids({
                actor,
                taskUid: task.uid,
                state: closedState,
                transaction,
            })
        )
    ).resolves.toEqual([]);
    const reparentedState = {
        tasks: new Map([
            [
                child.uid,
                {
                    id: child.id,
                    uid: child.uid,
                    parent_task_uid: null,
                    status: Task.STATUS.NOT_STARTED,
                },
            ],
        ]),
    };
    await expect(
        sequelize.transaction((transaction) =>
            collectOpenDescendantUids({
                actor,
                taskUid: task.uid,
                state: reparentedState,
                transaction,
            })
        )
    ).resolves.toEqual([]);
});

test('terminal lifecycle ignores Habit and archived direct children but traverses archived ancestry', async () => {
    const parent = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000857',
        name: 'Ordinary parent',
        status: Task.STATUS.NOT_STARTED,
        planner_revision: 1,
    });
    const habit = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000858',
        name: 'Habit child',
        parent_task_id: parent.id,
        status: Task.STATUS.NOT_STARTED,
        habit_mode: true,
    });
    const archived = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000859',
        name: 'Archived child',
        parent_task_id: parent.id,
        status: Task.STATUS.NOT_STARTED,
        archived_at: '2026-08-01T00:00:00.000Z',
    });
    const base = {
        contract_version: 1,
        context_from: null,
        context_to: null,
        context_etag: null,
        operations: [
            {
                type: 'task_lifecycle',
                uid: parent.uid,
                expected_revision: 1,
                action: 'set_state',
                state: 'done',
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    expect(
        preview.normalized_effects.find(
            ({ type, uid }) => type === 'task_lifecycle' && uid === parent.uid
        )
    ).toMatchObject({ open_descendant_uids: [] });
    await applyPlannerChanges({
        actor,
        envelope: applyEnvelope(
            base,
            preview,
            '00000000-0000-4000-8000-000000000860'
        ),
    });
    expect((await parent.reload()).status).toBe(Task.STATUS.DONE);
    expect((await habit.reload()).habit_mode).toBe(true);
    expect((await archived.reload()).archived_at).not.toBeNull();

    const ancestryParent = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000861',
        name: 'Ancestry parent',
    });
    const archivedMiddle = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000862',
        name: 'Archived middle',
        parent_task_id: ancestryParent.id,
        status: Task.STATUS.NOT_STARTED,
        archived_at: '2026-08-01T00:00:00.000Z',
    });
    const activeGrandchild = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000863',
        name: 'Active grandchild',
        parent_task_id: archivedMiddle.id,
        status: Task.STATUS.NOT_STARTED,
    });
    await expect(
        sequelize.transaction((transaction) =>
            collectOpenDescendantUids({
                actor,
                taskUid: ancestryParent.uid,
                transaction,
            })
        )
    ).resolves.toEqual([activeGrandchild.uid]);
});

test('one mixed planner batch dispatches Tasks 2–8, seals response, receipts, and replays', async () => {
    const settingsRow = await User.findByPk(owner.id);
    const settingsEtag = computeSettingsEtag({
        ownerUid: owner.uid,
        timezone: settingsRow.timezone,
        lifePlanner: normalizeSettingsAggregate(settingsRow),
    });
    const linkedTask = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000831',
        name: 'Link me',
        status: Task.STATUS.NOT_STARTED,
        planner_revision: 1,
    });
    const recurring = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000832',
        name: 'Rule me',
        due_date: '2026-09-01T09:00:00.000Z',
        recurrence_type: 'daily',
        recurrence_interval: 1,
        completion_based: false,
        planner_revision: 2,
    });
    const terminal = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000833',
        name: 'Finish me',
        status: Task.STATUS.NOT_STARTED,
        planner_revision: 4,
    });
    const future = await createPlannerBlock(owner, terminal, {
        uid: '00000000-0000-4000-8000-000000000834',
        start_at: '2099-09-04T10:00:00.000Z',
        end_at: '2099-09-04T10:30:00.000Z',
        lock_policy: 'flexible',
    });
    const emptyArea = await Area.create({
        uid: '00000000-0000-4000-8000-000000000835',
        user_id: owner.id,
        name: 'Archive after writes',
    });
    const newAreaUid = '00000000-0000-4000-8000-000000000836';
    const noteUid = '00000000-0000-4000-8000-000000000837';
    const base = await contextualEnvelope([
        {
            type: 'day_constraints',
            expected_settings_etag: settingsEtag,
            timezone: 'UTC',
            weekly_availability: { mon: [['09:00', '17:00']] },
            default_max_load_minutes: 360,
        },
        {
            type: 'agreement_ensure',
            expected_settings_etag: settingsEtag,
            expected_pointer_absent: true,
            note_uid: noteUid,
            initial_content: 'Protect focus',
        },
        {
            type: 'scope_create',
            scope_type: 'area',
            uid: newAreaUid,
            expected_absent: true,
            name: 'Created in batch',
        },
        {
            type: 'task_update',
            uid: linkedTask.uid,
            expected_revision: 1,
            area_uid: newAreaUid,
        },
        {
            type: 'recurrence_change',
            task_uid: recurring.uid,
            expected_revision: 2,
            action: 'set',
            recurrence_type: 'weekly',
            recurrence_interval: 1,
            recurrence_weekdays: [2],
        },
        {
            type: 'task_lifecycle',
            uid: terminal.uid,
            expected_revision: 4,
            action: 'set_state',
            state: 'done',
        },
        {
            type: 'scope_lifecycle',
            scope_type: 'area',
            uid: emptyArea.uid,
            expected_etag: computeScopeEtag({
                ownerUid: owner.uid,
                scopeType: 'area',
                row: emptyArea,
            }),
            action: 'archive',
        },
    ]);
    const preview = await previewPlannerChanges({ actor, envelope: base });
    expect(preview.normalized_effects.map(({ type }) => type)).toEqual(
        expect.arrayContaining([
            'settings_replace',
            'agreement_ensure',
            'scope_create',
            'task_update',
            'recurrence_change',
            'task_lifecycle',
            'block_cancel',
            'scope_lifecycle',
        ])
    );
    const envelope = applyEnvelope(
        base,
        preview,
        '00000000-0000-4000-8000-000000000838'
    );
    const response = await applyPlannerChanges({ actor, envelope });
    expect(await applyPlannerChanges({ actor, envelope })).toEqual(response);
    expect(
        response.effects.find(
            ({ type, uid }) => type === 'scope_create' && uid === newAreaUid
        )
    ).toMatchObject({
        after: {
            uid: newAreaUid,
            etag: expect.stringMatching(/^[0-9a-f]{64}$/),
        },
    });
    const createdArea = await Area.findOne({
        where: { uid: newAreaUid, user_id: owner.id },
    });
    expect((await linkedTask.reload()).area_id).toBe(createdArea.id);
    expect((await recurring.reload()).recurrence_type).toBe('weekly');
    expect((await terminal.reload()).status).toBe(Task.STATUS.DONE);
    expect((await future.reload()).state).toBe('cancelled');
    expect((await emptyArea.reload()).archived_at).not.toBeNull();
    expect(
        await Note.count({ where: { uid: noteUid, user_id: owner.id } })
    ).toBe(1);
    expect(
        await TaskEvent.count({
            where: { task_id: recurring.id, event_type: 'recurrence_changed' },
        })
    ).toBe(1);
    expect(
        await Action.count({
            where: { resource_uid: '00000000-0000-4000-8000-000000000838' },
        })
    ).toBe(1);
});

test('progressive order permits Area→Goal→Project→Task→block and rejects every reverse reference', async () => {
    const areaUid = '00000000-0000-4000-8000-000000000840';
    const goalUid = '00000000-0000-4000-8000-000000000841';
    const projectUid = '00000000-0000-4000-8000-000000000842';
    const taskUid = '00000000-0000-4000-8000-000000000843';
    const blockUid = '00000000-0000-4000-8000-000000000844';
    const operations = [
        {
            type: 'scope_create',
            scope_type: 'area',
            uid: areaUid,
            expected_absent: true,
            name: 'Earlier area',
        },
        {
            type: 'scope_create',
            scope_type: 'goal',
            uid: goalUid,
            expected_absent: true,
            title: 'Earlier goal',
            area_uid: areaUid,
        },
        {
            type: 'scope_create',
            scope_type: 'project',
            uid: projectUid,
            expected_absent: true,
            name: 'Earlier project',
            goal_uid: goalUid,
        },
        {
            type: 'task_create',
            uid: taskUid,
            expected_absent: true,
            name: 'Earlier Task',
            project_uid: projectUid,
        },
        {
            type: 'block_create',
            uid: blockUid,
            expected_absent: true,
            task_uid: taskUid,
            kind: 'task',
            start_at: '2026-09-05T08:00:00.000Z',
            end_at: '2026-09-05T09:00:00.000Z',
            lock_policy: 'flexible',
        },
    ];
    const base = await contextualEnvelope(operations);
    const preview = await previewPlannerChanges({ actor, envelope: base });
    const response = await applyPlannerChanges({
        actor,
        envelope: applyEnvelope(
            base,
            preview,
            '00000000-0000-4000-8000-000000000845'
        ),
    });
    expect(response.effects.map(({ uid }) => uid)).toEqual(
        expect.arrayContaining([
            areaUid,
            goalUid,
            projectUid,
            taskUid,
            blockUid,
        ])
    );
    const createdTask = await Task.findOne({
        where: { uid: taskUid, user_id: owner.id },
    });
    expect(createdTask).not.toBeNull();
    expect(
        await ScheduleBlock.count({
            where: {
                uid: blockUid,
                task_id: createdTask.id,
                user_id: owner.id,
            },
        })
    ).toBe(1);

    const futureTaskUid = '00000000-0000-4000-8000-000000000846';
    const futureBlockUid = '00000000-0000-4000-8000-000000000847';
    await expect(
        previewPlannerChanges({
            actor,
            envelope: await contextualEnvelope([
                {
                    type: 'block_create',
                    uid: futureBlockUid,
                    expected_absent: true,
                    task_uid: futureTaskUid,
                    kind: 'task',
                    start_at: '2026-09-06T08:00:00.000Z',
                    end_at: '2026-09-06T09:00:00.000Z',
                    lock_policy: 'flexible',
                },
                {
                    type: 'task_create',
                    uid: futureTaskUid,
                    expected_absent: true,
                    name: 'Declared too late',
                },
            ]),
        })
    ).rejects.toMatchObject({ code: 'INVALID_BATCH_ORDER' });
    const futureGoalUid = '00000000-0000-4000-8000-000000000848';
    await expect(
        previewPlannerChanges({
            actor,
            envelope: await contextualEnvelope([
                {
                    type: 'scope_create',
                    scope_type: 'project',
                    uid: '00000000-0000-4000-8000-000000000849',
                    expected_absent: true,
                    name: 'Reverse project',
                    goal_uid: futureGoalUid,
                },
                {
                    type: 'scope_create',
                    scope_type: 'goal',
                    uid: futureGoalUid,
                    expected_absent: true,
                    title: 'Declared too late',
                },
            ]),
        })
    ).rejects.toMatchObject({ code: 'INVALID_BATCH_ORDER' });
});

test('earlier settings clear, Task relink, and block cancel are visible to scope archive', async () => {
    const area = await createPlannerArea(owner, {
        uid: '00000000-0000-4000-8000-000000000850',
        name: 'Clear then archive',
    });
    const target = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000851',
        name: 'Relink me',
        area_id: area.id,
        status: Task.STATUS.NOT_STARTED,
        planner_revision: 1,
    });
    const block = await createPlannerBlock(owner, target, {
        uid: '00000000-0000-4000-8000-000000000852',
        start_at: '2099-09-01T08:00:00.000Z',
        end_at: '2099-09-01T09:00:00.000Z',
        lock_policy: 'flexible',
    });
    owner.ui_settings = {
        life_planner: {
            weekly_rhythm: [
                {
                    weekday: 'tue',
                    start_local: '09:00',
                    end_local: '10:00',
                    primary_area_uid: area.uid,
                },
            ],
        },
    };
    await owner.save();
    const settingsEtag = computeSettingsEtag({
        ownerUid: owner.uid,
        timezone: owner.timezone,
        lifePlanner: normalizeSettingsAggregate(owner),
    });
    const base = await contextualEnvelope([
        {
            type: 'planning_settings',
            expected_settings_etag: settingsEtag,
            weekly_rhythm: [],
        },
        {
            type: 'task_update',
            uid: target.uid,
            expected_revision: 1,
            area_uid: null,
        },
        {
            type: 'block_cancel',
            uid: block.uid,
            expected_version: block.version,
        },
        {
            type: 'scope_lifecycle',
            scope_type: 'area',
            uid: area.uid,
            expected_etag: computeScopeEtag({
                ownerUid: owner.uid,
                scopeType: 'area',
                row: area,
            }),
            action: 'archive',
        },
    ]);
    const preview = await previewPlannerChanges({ actor, envelope: base });
    await applyPlannerChanges({
        actor,
        envelope: applyEnvelope(
            base,
            preview,
            '00000000-0000-4000-8000-000000000853'
        ),
    });
    expect((await area.reload()).archived_at).not.toBeNull();
    expect((await block.reload()).state).toBe('cancelled');
    expect((await target.reload()).area_id).toBeNull();
});

test('scope archive requires an earlier protected branch to be cancel; keep/locked write zero', async () => {
    const seed = async (suffix, lockPolicy) => {
        const area = await createPlannerArea(owner, {
            uid: `20000000-0000-4000-8000-${suffix}00000000000`,
            name: `Area ${suffix}`,
        });
        const target = await createPlannerTask(owner, {
            uid: `30000000-0000-4000-8000-${suffix}00000000000`,
            name: `Task ${suffix}`,
            area_id: area.id,
            status: Task.STATUS.NOT_STARTED,
            planner_revision: 1,
        });
        const block = await createPlannerBlock(owner, target, {
            uid: `40000000-0000-4000-8000-${suffix}00000000000`,
            start_at: '2099-10-01T08:00:00.000Z',
            end_at: '2099-10-01T09:00:00.000Z',
            lock_policy: lockPolicy,
        });
        return { area, target, block };
    };
    const protectedRows = await seed('1', 'protected');
    const operations = [
        {
            type: 'task_lifecycle',
            uid: protectedRows.target.uid,
            expected_revision: 1,
            action: 'set_state',
            state: 'done',
        },
        {
            type: 'scope_lifecycle',
            scope_type: 'area',
            uid: protectedRows.area.uid,
            expected_etag: computeScopeEtag({
                ownerUid: owner.uid,
                scopeType: 'area',
                row: protectedRows.area,
            }),
            action: 'archive',
        },
    ];
    const base = await contextualEnvelope(operations);
    const preview = await previewPlannerChanges({ actor, envelope: base });
    await expect(
        applyPlannerChanges({
            actor,
            envelope: applyEnvelope(
                base,
                preview,
                '00000000-0000-4000-8000-000000000854',
                { [protectedRows.block.uid]: 'keep' }
            ),
        })
    ).rejects.toMatchObject({ code: 'SCOPE_NOT_EMPTY' });
    expect((await protectedRows.area.reload()).archived_at).toBeNull();
    expect((await protectedRows.target.reload()).status).toBe(
        Task.STATUS.NOT_STARTED
    );
    const applied = await applyPlannerChanges({
        actor,
        envelope: applyEnvelope(
            base,
            preview,
            '00000000-0000-4000-8000-000000000855',
            { [protectedRows.block.uid]: 'cancel' }
        ),
    });
    expect(applied.effects).toEqual(
        expect.arrayContaining([
            expect.objectContaining({
                uid: protectedRows.area.uid,
                type: 'scope_lifecycle',
            }),
            expect.objectContaining({
                uid: protectedRows.block.uid,
                type: 'block_cancel',
            }),
        ])
    );
    expect((await protectedRows.area.reload()).archived_at).not.toBeNull();

    const lockedRows = await seed('2', 'locked');
    await expect(
        previewPlannerChanges({
            actor,
            envelope: await contextualEnvelope([
                {
                    type: 'task_lifecycle',
                    uid: lockedRows.target.uid,
                    expected_revision: 1,
                    action: 'set_state',
                    state: 'done',
                },
                {
                    type: 'scope_lifecycle',
                    scope_type: 'area',
                    uid: lockedRows.area.uid,
                    expected_etag: computeScopeEtag({
                        ownerUid: owner.uid,
                        scopeType: 'area',
                        row: lockedRows.area,
                    }),
                    action: 'archive',
                },
            ]),
        })
    ).rejects.toMatchObject({ code: 'SCOPE_NOT_EMPTY' });
    expect((await lockedRows.area.reload()).archived_at).toBeNull();
    expect((await lockedRows.target.reload()).status).toBe(
        Task.STATUS.NOT_STARTED
    );
});

test('cut drift and audit failure both roll back the complete apply', async () => {
    const isolated = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000809',
        name: 'Rollback',
        status: Task.STATUS.NOT_STARTED,
        planner_revision: 2,
    });
    const base = {
        contract_version: 1,
        context_from: null,
        context_to: null,
        context_etag: null,
        operations: [
            {
                type: 'task_lifecycle',
                uid: isolated.uid,
                expected_revision: 2,
                action: 'set_state',
                state: 'done',
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    await createPlannerBlock(owner, isolated, {
        uid: '00000000-0000-4000-8000-000000000810',
        start_at: '2026-09-03T10:00:00.000Z',
        end_at: '2026-09-03T10:30:00.000Z',
        lock_policy: 'flexible',
    });
    await expect(
        applyPlannerChanges({
            actor,
            envelope: applyEnvelope(
                base,
                preview,
                '00000000-0000-4000-8000-000000000811'
            ),
        })
    ).rejects.toMatchObject({ code: 'PREVIEW_CHANGED' });
    expect((await isolated.reload()).status).toBe(Task.STATUS.NOT_STARTED);
    expect(
        await Action.count({
            where: { resource_uid: '00000000-0000-4000-8000-000000000811' },
        })
    ).toBe(0);

    const auditTask = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000812',
        name: 'Audit rollback',
        status: Task.STATUS.NOT_STARTED,
        planner_revision: 1,
    });
    const auditBase = {
        contract_version: 1,
        context_from: null,
        context_to: null,
        context_etag: null,
        operations: [
            {
                type: 'task_lifecycle',
                uid: auditTask.uid,
                expected_revision: 1,
                action: 'set_state',
                state: 'done',
            },
        ],
    };
    const auditPreview = await previewPlannerChanges({
        actor,
        envelope: auditBase,
    });
    jest.spyOn(TaskEvent, 'create').mockRejectedValueOnce(
        new Error('audit failed')
    );
    await expect(
        applyPlannerChanges({
            actor,
            envelope: applyEnvelope(
                auditBase,
                auditPreview,
                '00000000-0000-4000-8000-000000000813'
            ),
        })
    ).rejects.toThrow('audit failed');
    expect((await auditTask.reload()).status).toBe(Task.STATUS.NOT_STARTED);
    expect(
        await Action.count({
            where: { resource_uid: '00000000-0000-4000-8000-000000000813' },
        })
    ).toBe(0);
});

const RECURRENCE_STORAGE_FIELDS = Object.freeze([
    'recurrence_type',
    'recurrence_interval',
    'recurrence_end_date',
    'recurrence_weekday',
    'recurrence_weekdays',
    'recurrence_month_day',
    'recurrence_week_of_month',
    'completion_based',
]);
const RECURRENCE_AUDIT_FIELDS = Object.freeze([
    'completion_based',
    'recurrence_end_date',
    'recurrence_interval',
    'recurrence_month_day',
    'recurrence_type',
    'recurrence_week_of_month',
    'recurrence_weekday',
    'recurrence_weekdays',
]);

function storedRecurrence(row) {
    return Object.fromEntries(
        RECURRENCE_STORAGE_FIELDS.map((field) => [
            field,
            field === 'recurrence_end_date'
                ? row[field] == null
                    ? null
                    : new Date(row[field]).getTime()
                : Array.isArray(row[field])
                  ? [...row[field]]
                  : row[field],
        ])
    );
}

test('ordinary lifecycle preserves the exact DATE instant and every recurrence column', async () => {
    expect(Task.rawAttributes.recurrence_end_date.type.key).toBe('DATE');
    const dstOwner = await createPlannerOwner({
        email: 'lifecycle-storage-dst@example.com',
        uid: '00000000-0000-4000-8000-000000000860',
        timezone: 'America/New_York',
    });
    const dstActor = {
        kind: 'ui',
        userId: dstOwner.id,
        ownerUid: dstOwner.uid,
        ownerTimeZone: dstOwner.timezone,
        apiTokenId: null,
    };
    const recurring = await createPlannerTask(dstOwner, {
        uid: '00000000-0000-4000-8000-000000000861',
        name: 'Preserve instant',
        status: Task.STATUS.NOT_STARTED,
        planner_revision: 20,
        due_date: '2026-10-31T13:00:00.000Z',
        recurrence_type: 'monthly_weekday',
        recurrence_interval: 2,
        recurrence_end_date: '2026-11-01T05:30:00.000Z',
        recurrence_weekday: 0,
        recurrence_weekdays: [0, 3],
        recurrence_month_day: 31,
        recurrence_week_of_month: -1,
        completion_based: true,
    });
    const recurrenceBefore = storedRecurrence(recurring);
    const updatedAtBefore = new Date(recurring.updated_at).getTime();
    const updateSpy = jest.spyOn(Task, 'update');
    const actionsBefore = await Action.count();
    const cases = [
        [{ action: 'set_state', state: 'done' }, 20],
        [{ action: 'set_state', state: 'cancelled' }, 21],
        [{ action: 'archive' }, 22],
        [{ action: 'reactivate' }, 23],
    ];
    for (const [change, expectedRevision] of cases) {
        const effects = await sequelize.transaction((transaction) =>
            previewTaskLifecycle({
                actor: dstActor,
                operation: {
                    type: 'task_lifecycle',
                    uid: recurring.uid,
                    expected_revision: expectedRevision,
                    ...change,
                },
                state: {},
                transaction,
                transactionNowMs: PREVIEW_NOW,
            })
        );
        const concrete = materializeApplyTimestamps({
            effects,
            transactionNowMs: APPLY_NOW,
        });
        const callIndex = updateSpy.mock.calls.length;
        await sequelize.transaction((transaction) =>
            applyLifecycleEffects({
                actor: dstActor,
                effects: concrete,
                state: {},
                transaction,
                transactionNowMs: APPLY_NOW,
            })
        );
        expect(Object.keys(updateSpy.mock.calls[callIndex][0]).sort()).toEqual([
            'archived_at',
            'completed_at',
            'planner_revision',
            'status',
        ]);
        await recurring.reload();
        expect(storedRecurrence(recurring)).toEqual(recurrenceBefore);
        expect(new Date(recurring.updated_at).getTime()).toBe(updatedAtBefore);
        expect(new Date(recurring.recurrence_end_date).toISOString()).toBe(
            '2026-11-01T05:30:00.000Z'
        );
    }
    const writesBeforeNoOp = updateSpy.mock.calls.length;
    const eventsBeforeNoOp = await TaskEvent.count({
        where: {
            task_id: recurring.id,
        },
    });
    const noOp = await sequelize.transaction((transaction) =>
        previewTaskLifecycle({
            actor: dstActor,
            operation: {
                type: 'task_lifecycle',
                uid: recurring.uid,
                expected_revision: 24,
                action: 'set_state',
                state: 'cancelled',
            },
            state: {},
            transaction,
            transactionNowMs: PREVIEW_NOW,
        })
    );
    expect(noOp).toEqual([]);
    expect(updateSpy.mock.calls).toHaveLength(writesBeforeNoOp);
    expect(await TaskEvent.count({ where: { task_id: recurring.id } })).toBe(
        eventsBeforeNoOp
    );
    expect(await Action.count()).toBe(actionsBefore);
    for (const event of await TaskEvent.findAll({
        where: {
            task_id: recurring.id,
        },
    })) {
        expect(JSON.stringify([event.old_value, event.new_value])).not.toMatch(
            /recurrence_|completion_based/
        );
    }
    updateSpy.mockRestore();
});

test('set and legacy null-due stop share one actor-local closed audit writer', async () => {
    const dstOwner = await createPlannerOwner({
        email: 'recurrence-audit-dst@example.com',
        uid: '00000000-0000-4000-8000-000000000862',
        timezone: 'America/New_York',
    });
    const dstActor = {
        kind: 'ui',
        userId: dstOwner.id,
        ownerUid: dstOwner.uid,
        ownerTimeZone: dstOwner.timezone,
        apiTokenId: null,
    };
    const legacy = await createPlannerTask(dstOwner, {
        uid: '00000000-0000-4000-8000-000000000863',
        name: 'Legacy no due',
        status: Task.STATUS.NOT_STARTED,
        planner_revision: 7,
        due_date: null,
        recurrence_type: 'weekly',
        recurrence_interval: 2,
        recurrence_end_date: '2026-11-01T05:30:00.000Z',
        recurrence_weekday: 0,
        recurrence_weekdays: [0, 3],
        recurrence_month_day: null,
        recurrence_week_of_month: null,
        completion_based: true,
    });
    const stopBase = {
        contract_version: 1,
        context_from: null,
        context_to: null,
        context_etag: null,
        operations: [
            {
                type: 'recurrence_change',
                task_uid: legacy.uid,
                expected_revision: 7,
                action: 'stop',
            },
        ],
    };
    const stopPreview = await previewPlannerChanges({
        actor: dstActor,
        envelope: stopBase,
    });
    const stopEffect = stopPreview.normalized_effects.find(
        ({ type, uid }) => type === 'recurrence_change' && uid === legacy.uid
    );
    expect(stopEffect.before.recurrence_end_date).toBe('2026-11-01');
    expect(stopEffect.before).not.toHaveProperty('status');
    expect(stopEffect.before).not.toHaveProperty('archived_at');
    const stopEnvelope = applyEnvelope(
        stopBase,
        stopPreview,
        '00000000-0000-4000-8000-000000000864'
    );
    const stopResult = await applyPlannerChanges({
        actor: dstActor,
        envelope: stopEnvelope,
    });
    expect(
        await applyPlannerChanges({ actor: dstActor, envelope: stopEnvelope })
    ).toEqual(stopResult);
    await legacy.reload();
    expect(legacy.due_date).toBeNull();
    expect(storedRecurrence(legacy)).toEqual({
        recurrence_type: 'none',
        recurrence_interval: null,
        recurrence_end_date: null,
        recurrence_weekday: null,
        recurrence_weekdays: null,
        recurrence_month_day: null,
        recurrence_week_of_month: null,
        completion_based: false,
    });
    expect(
        await Action.count({
            where: { resource_uid: '00000000-0000-4000-8000-000000000864' },
        })
    ).toBe(1);
    const stopEvents = await TaskEvent.findAll({
        where: { task_id: legacy.id, event_type: 'recurrence_changed' },
    });
    expect(stopEvents).toHaveLength(1);
    expect(Object.keys(stopEvents[0].old_value)).toEqual(['recurrence']);
    expect(Object.keys(stopEvents[0].new_value)).toEqual(['recurrence']);
    expect(Object.keys(stopEvents[0].old_value.recurrence).sort()).toEqual(
        RECURRENCE_AUDIT_FIELDS
    );
    expect(Object.keys(stopEvents[0].new_value.recurrence).sort()).toEqual(
        RECURRENCE_AUDIT_FIELDS
    );
    expect(stopEvents[0].old_value.recurrence.recurrence_end_date).toBe(
        '2026-11-01'
    );
    expect(stopEvents[0].new_value.recurrence).toMatchObject({
        recurrence_type: 'none',
        recurrence_end_date: null,
        completion_based: false,
    });

    const settable = await createPlannerTask(dstOwner, {
        uid: '00000000-0000-4000-8000-000000000865',
        name: 'Set recurrence',
        status: Task.STATUS.NOT_STARTED,
        planner_revision: 1,
        due_date: '2026-10-31T13:00:00.000Z',
        recurrence_type: 'none',
        completion_based: false,
    });
    const setBase = {
        contract_version: 1,
        context_from: null,
        context_to: null,
        context_etag: null,
        operations: [
            {
                type: 'recurrence_change',
                task_uid: settable.uid,
                expected_revision: 1,
                action: 'set',
                recurrence_type: 'weekly',
                recurrence_interval: 1,
                recurrence_weekdays: [1],
                recurrence_end_date: '2026-11-02',
            },
        ],
    };
    const setPreview = await previewPlannerChanges({
        actor: dstActor,
        envelope: setBase,
    });
    await applyPlannerChanges({
        actor: dstActor,
        envelope: applyEnvelope(
            setBase,
            setPreview,
            '00000000-0000-4000-8000-000000000866'
        ),
    });
    const setEvent = await TaskEvent.findOne({
        where: { task_id: settable.id, event_type: 'recurrence_changed' },
    });
    expect(Object.keys(setEvent.old_value)).toEqual(['recurrence']);
    expect(Object.keys(setEvent.new_value)).toEqual(['recurrence']);
    expect(Object.keys(setEvent.old_value.recurrence).sort()).toEqual(
        RECURRENCE_AUDIT_FIELDS
    );
    expect(Object.keys(setEvent.new_value.recurrence).sort()).toEqual(
        RECURRENCE_AUDIT_FIELDS
    );
    expect(setEvent.new_value.recurrence.recurrence_end_date).toBe(
        '2026-11-02'
    );
    expect(
        JSON.stringify([
            stopEvents[0].old_value,
            stopEvents[0].new_value,
            setEvent.old_value,
            setEvent.new_value,
        ])
    ).not.toMatch(/status|completed_at|archived_at|planner_revision/);

    const missingAnchor = await createPlannerTask(dstOwner, {
        uid: '00000000-0000-4000-8000-000000000867',
        name: 'Set still needs due',
        status: Task.STATUS.NOT_STARTED,
        planner_revision: 1,
        due_date: null,
        recurrence_type: 'none',
    });
    const writesBefore = jest.spyOn(Task, 'update');
    const eventCount = await TaskEvent.count();
    const actionCount = await Action.count();
    await expect(
        previewPlannerChanges({
            actor: dstActor,
            envelope: {
                ...setBase,
                operations: [
                    {
                        type: 'recurrence_change',
                        task_uid: missingAnchor.uid,
                        expected_revision: 1,
                        action: 'set',
                        recurrence_type: 'daily',
                        recurrence_interval: 1,
                    },
                ],
            },
        })
    ).rejects.toMatchObject({ code: 'INVALID_RECURRENCE_TASK' });
    expect(writesBefore).not.toHaveBeenCalled();
    expect(await TaskEvent.count()).toBe(eventCount);
    expect(await Action.count()).toBe(actionCount);
    writesBefore.mockRestore();

    const rollbackTask = await createPlannerTask(dstOwner, {
        uid: '00000000-0000-4000-8000-000000000879',
        name: 'Recurrence audit rollback',
        status: Task.STATUS.NOT_STARTED,
        planner_revision: 1,
        due_date: '2026-10-31T13:00:00.000Z',
        recurrence_type: 'none',
        completion_based: false,
    });
    const rollbackBase = {
        ...setBase,
        operations: [
            {
                type: 'recurrence_change',
                task_uid: rollbackTask.uid,
                expected_revision: 1,
                action: 'set',
                recurrence_type: 'daily',
                recurrence_interval: 1,
            },
        ],
    };
    const rollbackPreview = await previewPlannerChanges({
        actor: dstActor,
        envelope: rollbackBase,
    });
    jest.spyOn(TaskEvent, 'create').mockRejectedValueOnce(
        new Error('recurrence audit failed')
    );
    await expect(
        applyPlannerChanges({
            actor: dstActor,
            envelope: applyEnvelope(
                rollbackBase,
                rollbackPreview,
                '00000000-0000-4000-8000-000000000880'
            ),
        })
    ).rejects.toThrow('recurrence audit failed');
    await rollbackTask.reload();
    expect(rollbackTask.recurrence_type).toBe('none');
    expect(rollbackTask.planner_revision).toBe(1);
    expect(
        await Action.count({
            where: { resource_uid: '00000000-0000-4000-8000-000000000880' },
        })
    ).toBe(0);
});

test('stop then relink then done has one persisted CAS and one lifecycle impact', async () => {
    await task.update({
        planner_revision: 4,
        recurrence_type: 'weekly',
        recurrence_interval: 1,
        recurrence_weekdays: [2],
        due_date: new Date('2026-09-01T10:00:00.000Z'),
    });
    await flexible.update({
        start_at: new Date('2099-09-01T10:00:00.000Z'),
        end_at: new Date('2099-09-01T10:30:00.000Z'),
    });
    await protectedBlock.update({
        start_at: new Date('2099-09-01T11:00:00.000Z'),
        end_at: new Date('2099-09-01T11:30:00.000Z'),
    });
    await locked.update({
        start_at: new Date('2099-09-01T12:00:00.000Z'),
        end_at: new Date('2099-09-01T12:30:00.000Z'),
    });
    const nextArea = await createPlannerArea(owner, {
        uid: '00000000-0000-4000-8000-000000000881',
        name: 'Next Area',
    });
    const base = await contextualEnvelope([
        {
            type: 'recurrence_change',
            task_uid: task.uid,
            expected_revision: 4,
            action: 'stop',
        },
        {
            type: 'task_update',
            uid: task.uid,
            expected_revision: 5,
            area_uid: nextArea.uid,
        },
        {
            type: 'task_lifecycle',
            uid: task.uid,
            expected_revision: 6,
            action: 'set_state',
            state: 'done',
        },
    ]);
    const preview = await previewPlannerChanges({ actor, envelope: base });
    const taskEffects = preview.normalized_effects.filter(
        (effect) => effect.target_type === 'task' && effect.uid === task.uid
    );
    expect(
        taskEffects.map((effect) => [
            effect.type,
            effect.expected_revision,
            effect.after.planner_revision,
        ])
    ).toEqual([
        ['recurrence_change', 4, 5],
        ['task_lifecycle', 6, 7],
        ['task_update', 5, 6],
    ]);
    expect(
        preview.normalized_effects.filter((effect) =>
            [flexible.uid, protectedBlock.uid, locked.uid].includes(effect.uid)
        )
    ).toHaveLength(3);
    const requestId = '00000000-0000-4000-8000-000000000882';
    const envelope = applyEnvelope(base, preview, requestId, {
        [protectedBlock.uid]: 'cancel',
    });
    const response = await applyPlannerChanges({ actor, envelope });
    expect(await applyPlannerChanges({ actor, envelope })).toEqual(response);
    await task.reload();
    expect(task).toMatchObject({
        recurrence_type: 'none',
        status: Task.STATUS.DONE,
        area_id: nextArea.id,
        planner_revision: 7,
    });
    const events = await TaskEvent.findAll({
        where: { task_id: task.id },
        order: [['id', 'ASC']],
    });
    expect(events.map(({ event_type }) => event_type)).toEqual([
        'recurrence_changed',
        'status_changed',
        'completed',
    ]);
    const receipt = await Action.findOne({
        where: { resource_uid: requestId },
    });
    expect(
        receipt.metadata.receipt_seal.preconditions.filter(
            (item) => item.target_type === 'task' && item.uid === task.uid
        )
    ).toEqual([
        {
            kind: 'row',
            target_type: 'task',
            uid: task.uid,
            expected_revision: 4,
        },
    ]);
});

test('a no-op stop does not consume the next revision or lifecycle impact', async () => {
    await task.update({ planner_revision: 4, recurrence_type: 'none' });
    const base = await contextualEnvelope([
        {
            type: 'recurrence_change',
            task_uid: task.uid,
            expected_revision: 4,
            action: 'stop',
        },
        {
            type: 'task_update',
            uid: task.uid,
            expected_revision: 4,
            name: 'No-op stop kept revision',
        },
    ]);
    const preview = await previewPlannerChanges({ actor, envelope: base });
    expect(
        preview.normalized_effects.filter(
            (effect) => effect.target_type === 'task'
        )
    ).toEqual([
        expect.objectContaining({
            type: 'task_update',
            expected_revision: 4,
            after: expect.objectContaining({ planner_revision: 5 }),
        }),
    ]);
    expect(
        preview.normalized_effects.some(
            (effect) => effect.lifecycle_impact === true
        )
    ).toBe(false);
    const requestId = '00000000-0000-4000-8000-000000000883';
    await applyPlannerChanges({
        actor,
        envelope: applyEnvelope(base, preview, requestId),
    });
    expect((await task.reload()).planner_revision).toBe(5);
    const receipt = await Action.findOne({
        where: { resource_uid: requestId },
    });
    expect(
        receipt.metadata.receipt_seal.preconditions.filter(
            (item) => item.target_type === 'task' && item.uid === task.uid
        )
    ).toEqual([
        {
            kind: 'row',
            target_type: 'task',
            uid: task.uid,
            expected_revision: 4,
        },
    ]);

    for (const [index, recurring] of [false, true].entries()) {
        const stale = await createPlannerTask(owner, {
            uid: `00000000-0000-4000-8000-00000000088${index + 4}`,
            name: 'Stale sequence',
            planner_revision: 4,
            recurrence_type: recurring ? 'weekly' : 'none',
            recurrence_interval: recurring ? 1 : null,
            recurrence_weekdays: recurring ? [2] : null,
            due_date: recurring ? new Date('2026-09-02T10:00:00.000Z') : null,
        });
        const counts = await Promise.all([
            TaskEvent.count({ where: { task_id: stale.id } }),
            Action.count({ where: { actor_user_id: owner.id } }),
        ]);
        await expect(
            previewPlannerChanges({
                actor,
                envelope: await contextualEnvelope([
                    {
                        type: 'recurrence_change',
                        task_uid: stale.uid,
                        expected_revision: 4,
                        action: 'stop',
                    },
                    {
                        type: 'task_update',
                        uid: stale.uid,
                        expected_revision: recurring ? 4 : 5,
                        name: 'Rejected',
                    },
                ]),
            })
        ).rejects.toMatchObject({ code: 'STALE_VERSION' });
        expect((await stale.reload()).planner_revision).toBe(4);
        expect(await TaskEvent.count({ where: { task_id: stale.id } })).toBe(
            counts[0]
        );
        expect(await Action.count({ where: { actor_user_id: owner.id } })).toBe(
            counts[1]
        );
    }
});

test('Habit and archived descendants are traversal bridges, not warnings', async () => {
    const habitMiddle = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000886',
        name: 'Habit bridge',
        parent_task_id: task.id,
        habit_mode: true,
    });
    const habitGrandchild = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000887',
        name: 'Habit grandchild',
        parent_task_id: habitMiddle.id,
        status: Task.STATUS.NOT_STARTED,
    });
    const archivedMiddle = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000888',
        name: 'Archived bridge',
        parent_task_id: task.id,
        archived_at: new Date('2026-08-01T00:00:00.000Z'),
    });
    const archivedGrandchild = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000889',
        name: 'Archived grandchild',
        parent_task_id: archivedMiddle.id,
        status: Task.STATUS.WAITING,
    });
    const preview = await previewPlannerChanges({
        actor,
        envelope: {
            contract_version: 1,
            context_from: null,
            context_to: null,
            context_etag: null,
            operations: [terminalOperation()],
        },
    });
    const warning = preview.normalized_effects.find(
        (effect) => effect.type === 'task_lifecycle' && effect.uid === task.uid
    ).open_descendant_uids;
    expect(warning).toEqual(
        [habitGrandchild.uid, archivedGrandchild.uid].sort()
    );
    expect(warning).not.toEqual(
        expect.arrayContaining([habitMiddle.uid, archivedMiddle.uid])
    );
});

test('terminal parent warnings use the final Task overlay in either order', async () => {
    let sequence = 0;
    for (const mutation of ['close', 'reparent']) {
        for (const parentFirst of [true, false]) {
            sequence += 1;
            const parent = await createPlannerTask(owner, {
                uid: `00000000-0000-4000-8000-00000000093${sequence}`,
                name: 'Warning parent',
                planner_revision: 1,
            });
            const child = await createPlannerTask(owner, {
                uid: `00000000-0000-4000-8000-00000000094${sequence}`,
                name: 'Warning child',
                parent_task_id: parent.id,
                planner_revision: 1,
                status: Task.STATUS.NOT_STARTED,
            });
            const parentDone = {
                type: 'task_lifecycle',
                uid: parent.uid,
                expected_revision: 1,
                action: 'set_state',
                state: 'done',
            };
            const childMutation =
                mutation === 'close'
                    ? {
                          type: 'task_lifecycle',
                          uid: child.uid,
                          expected_revision: 1,
                          action: 'set_state',
                          state: 'done',
                      }
                    : {
                          type: 'task_update',
                          uid: child.uid,
                          expected_revision: 1,
                          parent_task_uid: null,
                      };
            const operations = parentFirst
                ? [parentDone, childMutation]
                : [childMutation, parentDone];
            const base = await contextualEnvelope(operations);
            const preview = await previewPlannerChanges({
                actor,
                envelope: base,
            });
            expect(
                preview.normalized_effects.find(
                    (effect) =>
                        effect.type === 'task_lifecycle' &&
                        effect.uid === parent.uid
                ).open_descendant_uids
            ).toEqual([]);
            const response = await applyPlannerChanges({
                actor,
                envelope: {
                    ...base,
                    request_id: `00000000-0000-4000-8000-00000000095${sequence}`,
                    preview_hash: preview.preview_hash,
                    impact_hash: preview.impact_hash,
                    protected_choices: {},
                },
            });
            expect(
                response.effects.find(
                    (effect) =>
                        effect.type === 'task_lifecycle' &&
                        effect.uid === parent.uid
                ).open_descendant_uids
            ).toEqual([]);
        }
    }

    const driftingParent = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000960',
        name: 'Drifting parent',
        planner_revision: 1,
    });
    const base = await contextualEnvelope([
        {
            type: 'task_lifecycle',
            uid: driftingParent.uid,
            expected_revision: 1,
            action: 'set_state',
            state: 'done',
        },
    ]);
    const preview = await previewPlannerChanges({ actor, envelope: base });
    await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000961',
        name: 'Late child',
        parent_task_id: driftingParent.id,
        status: Task.STATUS.NOT_STARTED,
    });
    await expect(
        applyPlannerChanges({
            actor,
            envelope: {
                ...base,
                request_id: '00000000-0000-4000-8000-000000000962',
                preview_hash: preview.preview_hash,
                impact_hash: preview.impact_hash,
                protected_choices: {},
            },
        })
    ).rejects.toMatchObject({ code: 'PREVIEW_CHANGED' });
    expect((await driftingParent.reload()).planner_revision).toBe(1);
});

test('final scheduling follows operation order rather than canonical effect order', async () => {
    for (const [index, blockBeforeUpdate] of [false, true].entries()) {
        const composed = await createPlannerTask(owner, {
            uid: `00000000-0000-4000-8000-00000000091${index}`,
            name: 'Operation ordered',
            planner_revision: 4,
            recurrence_type: 'weekly',
            recurrence_interval: 1,
            recurrence_weekdays: [2],
            due_date: new Date('2026-09-02T12:00:00.000Z'),
        });
        const blockUid = `00000000-0000-4000-8000-00000000091${index + 2}`;
        const stop = {
            type: 'recurrence_change',
            task_uid: composed.uid,
            expected_revision: 4,
            action: 'stop',
        };
        const update = {
            type: 'task_update',
            uid: composed.uid,
            expected_revision: 5,
            name: 'Updated before terminal',
        };
        const create = {
            type: 'block_create',
            uid: blockUid,
            task_uid: composed.uid,
            kind: 'task',
            start_at: `2026-09-0${index + 4}T10:00:00.000Z`,
            end_at: `2026-09-0${index + 4}T10:30:00.000Z`,
            lock_policy: 'flexible',
            notification_mode: 'default',
            expected_absent: true,
        };
        const done = {
            type: 'task_lifecycle',
            uid: composed.uid,
            expected_revision: 6,
            action: 'set_state',
            state: 'done',
        };
        const operations = blockBeforeUpdate
            ? [stop, create, update, done]
            : [stop, update, create, done];
        const counts = await Promise.all([
            TaskEvent.count({ where: { task_id: composed.id } }),
            Action.count({ where: { actor_user_id: owner.id } }),
        ]);
        await expect(
            previewPlannerChanges({
                actor,
                envelope: await contextualEnvelope(operations),
            })
        ).rejects.toMatchObject({ status: 409, code: 'TASK_NOT_SCHEDULABLE' });
        expect((await composed.reload()).planner_revision).toBe(4);
        expect(await ScheduleBlock.count({ where: { uid: blockUid } })).toBe(0);
        expect(await TaskEvent.count({ where: { task_id: composed.id } })).toBe(
            counts[0]
        );
        expect(await Action.count({ where: { actor_user_id: owner.id } })).toBe(
            counts[1]
        );
    }
});

test('recurrence anchor removal is rejected in either operation order', async () => {
    const originalPlannerClock = process.env.LIFE_PLANNER_TEST_NOW;
    // Both Tuesdays must be inside the owner-local 14-day occurrence window.
    process.env.LIFE_PLANNER_TEST_NOW = '2026-09-07T08:00:00.000Z';
    try {
        const occurrenceDates = ['2026-09-08', '2026-09-15'];
        for (const [index, updateFirst] of [true, false].entries()) {
            const recurring = await createPlannerTask(owner, {
                uid: `00000000-0000-4000-8000-00000000092${index}`,
                name: 'Anchored recurring',
                planner_revision: 4,
                recurrence_type: 'weekly',
                recurrence_interval: 1,
                recurrence_weekdays: [2],
                due_date: new Date('2026-09-02T12:00:00.000Z'),
            });
            const blockUid = `00000000-0000-4000-8000-00000000092${index + 2}`;
            const update = {
                type: 'task_update',
                uid: recurring.uid,
                expected_revision: 4,
                due_date: null,
            };
            const create = {
                type: 'block_create',
                uid: blockUid,
                task_uid: recurring.uid,
                kind: 'task',
                occurrence_local_date: occurrenceDates[index],
                start_at: `${occurrenceDates[index]}T12:00:00.000Z`,
                end_at: `${occurrenceDates[index]}T12:30:00.000Z`,
                lock_policy: 'flexible',
                notification_mode: 'default',
                expected_absent: true,
            };
            const actionCount = await Action.count({
                where: { actor_user_id: owner.id },
            });
            await expect(
                previewPlannerChanges({
                    actor,
                    envelope: await contextualEnvelope(
                        updateFirst ? [update, create] : [create, update]
                    ),
                })
            ).rejects.toMatchObject({
                code: 'TASK_NOT_SCHEDULABLE',
                details: { reason: 'RECURRENCE_ANCHOR_REQUIRED' },
            });
            expect((await recurring.reload()).planner_revision).toBe(4);
            expect(
                await ScheduleBlock.count({ where: { uid: blockUid } })
            ).toBe(0);
            expect(
                await TaskEvent.count({ where: { task_id: recurring.id } })
            ).toBe(0);
            expect(
                await Action.count({ where: { actor_user_id: owner.id } })
            ).toBe(actionCount);
        }
    } finally {
        if (originalPlannerClock === undefined)
            delete process.env.LIFE_PLANNER_TEST_NOW;
        else process.env.LIFE_PLANNER_TEST_NOW = originalPlannerClock;
    }
});
