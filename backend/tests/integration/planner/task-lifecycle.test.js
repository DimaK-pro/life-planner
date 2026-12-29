'use strict';

const { sequelize, Task, TaskEvent } = require('../../../models');
const {
    buildLifecycleStatePatch,
    previewTaskOperation,
    selectProtectedEffects,
    applyTaskEffects,
} = require('../../../modules/planner/services/taskOperationService');
const {
    APPLY_TRANSACTION_TIME_V1,
    materializeApplyTimestamps,
} = require('../../../modules/planner/domain/effect-timestamps');
const {
    previewBlockOperation,
} = require('../../../modules/planner/services/blockOperationService');
const {
    createPlannerOwner,
    createPlannerTask,
    createPlannerBlock,
} = require('../../helpers/plannerTestUtils');

function actorFor(owner) {
    return {
        kind: 'ui',
        userId: owner.id,
        ownerUid: owner.uid,
        ownerTimeZone: owner.timezone,
        apiTokenId: null,
    };
}

async function runLifecycle({
    task,
    actor,
    operation,
    expectedRevision,
    transactionNowMs,
    protectedChoices = {},
}) {
    return sequelize.transaction(async (transaction) => {
        const preview = await previewTaskOperation({
            operation: {
                type: 'task_lifecycle',
                uid: task.uid,
                expected_revision: expectedRevision,
                ...operation,
            },
            actor,
            transaction,
            transactionNowMs,
        });
        const selected = selectProtectedEffects({
            effects: preview.effects,
            protectedOptions: preview.protectedOptions,
            protectedChoices,
        });
        return applyTaskEffects({
            effects: materializeApplyTimestamps({
                effects: selected,
                transactionNowMs,
            }),
            actor,
            transaction,
        });
    });
}

test('lifecycle reducer uses symbolic completion time and exact same-state no-op', () => {
    expect(
        buildLifecycleStatePatch({
            currentStatus: Task.STATUS.NOT_STARTED,
            currentCompletedAt: null,
            nextState: 'done',
        })
    ).toEqual({
        status: Task.STATUS.DONE,
        completed_at: APPLY_TRANSACTION_TIME_V1,
    });
    expect(
        buildLifecycleStatePatch({
            currentStatus: Task.STATUS.DONE,
            currentCompletedAt: new Date('2026-08-30T06:00:00.000Z'),
            nextState: 'done',
        })
    ).toEqual({});
});

const lifecycleStates = Object.freeze([
    ['open', Task.STATUS.NOT_STARTED],
    ['waiting', Task.STATUS.WAITING],
    ['done', Task.STATUS.DONE],
    ['cancelled', Task.STATUS.CANCELLED],
]);
const lifecycleTransitions = lifecycleStates.flatMap(
    ([from, fromStatus], fromIndex) =>
        lifecycleStates.map(([to, toStatus], toIndex) => ({
            from,
            fromStatus,
            fromIndex,
            to,
            toStatus,
            toIndex,
        }))
);

test.each(lifecycleTransitions)(
    '$from -> $to preserves completed_at and exact no-op',
    async ({ from, fromStatus, fromIndex, to, toStatus, toIndex }) => {
        const owner = await createPlannerOwner({
            email: `matrix-${from}-${to}@example.com`,
            uid: `matrix-${from}-${to}`,
        });
        const originalCompletedAt = new Date('2026-08-30T06:00:00.000Z');
        const transactionNowMs = Date.parse('2026-09-01T08:00:00.000Z');
        const task = await createPlannerTask(owner, {
            uid: `native-lifecycle-${fromIndex}-${toIndex}`,
            status: fromStatus,
            completed_at:
                fromStatus === Task.STATUS.DONE ? originalCompletedAt : null,
            planner_revision: 7,
        });
        await runLifecycle({
            task,
            actor: actorFor(owner),
            operation: { action: 'set_state', state: to },
            expectedRevision: 7,
            transactionNowMs,
        });
        await task.reload();
        expect(task.status).toBe(toStatus);
        const expectedCompletedAt =
            toStatus !== Task.STATUS.DONE
                ? null
                : fromStatus === Task.STATUS.DONE
                  ? originalCompletedAt.toISOString()
                  : new Date(transactionNowMs).toISOString();
        expect(task.completed_at?.toISOString() ?? null).toBe(
            expectedCompletedAt
        );
        const changed = fromStatus !== toStatus;
        expect(task.planner_revision).toBe(changed ? 8 : 7);
        expect(await TaskEvent.count({ where: { task_id: task.id } })).toBe(
            changed ? 1 : 0
        );
    }
);

test.each(lifecycleStates)(
    'archive/reactivate preserves the %s state and reopening is explicit',
    async (label, initialStatus) => {
        const owner = await createPlannerOwner({
            email: `archive-${label}@example.com`,
            uid: `owner-archive-${label}`,
        });
        const originalCompletedAt = new Date('2026-08-30T06:00:00.000Z');
        const task = await createPlannerTask(owner, {
            uid: `native-archive-${label}`,
            status: initialStatus,
            completed_at:
                initialStatus === Task.STATUS.DONE ? originalCompletedAt : null,
            planner_revision: 1,
        });
        const actor = actorFor(owner);
        await runLifecycle({
            task,
            actor,
            operation: { action: 'archive' },
            expectedRevision: 1,
            transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
        });
        await task.reload();
        expect(task.status).toBe(initialStatus);
        expect(task.archived_at.toISOString()).toBe('2026-09-01T08:00:00.000Z');
        expect(task.completed_at?.toISOString() ?? null).toBe(
            initialStatus === Task.STATUS.DONE
                ? originalCompletedAt.toISOString()
                : null
        );
        await runLifecycle({
            task,
            actor,
            operation: { action: 'reactivate' },
            expectedRevision: 2,
            transactionNowMs: Date.parse('2026-09-01T08:01:00.000Z'),
        });
        await task.reload();
        expect(task.status).toBe(initialStatus);
        expect(task.archived_at).toBeNull();
        expect(task.completed_at?.toISOString() ?? null).toBe(
            initialStatus === Task.STATUS.DONE
                ? originalCompletedAt.toISOString()
                : null
        );
        const reopensTerminal = [
            Task.STATUS.DONE,
            Task.STATUS.CANCELLED,
        ].includes(initialStatus);
        if (reopensTerminal) {
            await runLifecycle({
                task,
                actor,
                operation: { action: 'set_state', state: 'open' },
                expectedRevision: 3,
                transactionNowMs: Date.parse('2026-09-01T08:02:00.000Z'),
            });
            await task.reload();
        }
        expect(task.status).toBe(
            reopensTerminal ? Task.STATUS.NOT_STARTED : initialStatus
        );
        expect(task.completed_at).toBeNull();
        expect(task.planner_revision).toBe(reopensTerminal ? 4 : 3);
    }
);

test('reactivating an already-active Task is an exact no-op', async () => {
    const owner = await createPlannerOwner({
        email: 'reactivate-noop@example.com',
        uid: 'owner-reactivate-noop',
    });
    const task = await createPlannerTask(owner, {
        uid: 'native-reactivate-noop',
        status: Task.STATUS.WAITING,
        planner_revision: 7,
    });
    const preview = await sequelize.transaction((transaction) =>
        previewTaskOperation({
            operation: {
                type: 'task_lifecycle',
                uid: task.uid,
                expected_revision: 7,
                action: 'reactivate',
            },
            actor: actorFor(owner),
            transaction,
            transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
        })
    );
    expect(preview).toEqual({ effects: [], protectedOptions: {} });
    expect(await TaskEvent.count({ where: { task_id: task.id } })).toBe(0);
});

test('terminal Task impacts only strictly-future direct blocks', async () => {
    const owner = await createPlannerOwner({
        email: 'lifecycle-impact@example.com',
        uid: 'owner-lifecycle-impact',
    });
    const parent = await createPlannerTask(owner, {
        uid: 'native-lifecycle-impact-parent',
        status: Task.STATUS.NOT_STARTED,
        planner_revision: 4,
    });
    const child = await createPlannerTask(owner, {
        uid: 'native-lifecycle-impact-child',
        status: Task.STATUS.NOT_STARTED,
        parent_task_id: parent.id,
    });
    const ongoing = await createPlannerBlock(owner, parent, {
        uid: '20000000-0000-4000-8000-000000000010',
        start_at: '2026-09-01T07:45:00.000Z',
        end_at: '2026-09-01T08:15:00.000Z',
        lock_policy: 'flexible',
    });
    const startsNow = await createPlannerBlock(owner, parent, {
        uid: '20000000-0000-4000-8000-000000000011',
        start_at: '2026-09-01T08:00:00.000Z',
        end_at: '2026-09-01T08:30:00.000Z',
        lock_policy: 'flexible',
    });
    const flexible = await createPlannerBlock(owner, parent, {
        uid: '20000000-0000-4000-8000-000000000012',
        start_at: '2026-09-03T08:00:00.000Z',
        end_at: '2026-09-03T08:30:00.000Z',
        lock_policy: 'flexible',
        outcome: 'done',
        reminder_status: 'pending',
        reminder_for_start_at: new Date('2026-09-03T08:00:00.000Z'),
        reminder_due_at: new Date('2026-09-03T07:50:00.000Z'),
    });
    const protectedBlock = await createPlannerBlock(owner, parent, {
        uid: '20000000-0000-4000-8000-000000000013',
        start_at: '2026-09-03T09:00:00.000Z',
        end_at: '2026-09-03T09:30:00.000Z',
        lock_policy: 'protected',
        outcome: 'not_done',
        reminder_status: 'failed',
        reminder_attempt_id: 'attempt-terminal',
        reminder_attempting_at: new Date('2026-09-03T08:50:00.000Z'),
        reminder_attempted_at: new Date('2026-09-03T08:51:00.000Z'),
        reminder_failure_reason: 'provider',
    });
    const locked = await createPlannerBlock(owner, parent, {
        uid: '20000000-0000-4000-8000-000000000014',
        start_at: '2026-09-03T10:00:00.000Z',
        end_at: '2026-09-03T10:30:00.000Z',
        lock_policy: 'locked',
    });
    const actor = actorFor(owner);
    const transactionNowMs = Date.parse('2026-09-01T08:00:00.000Z');

    await sequelize.transaction(async (transaction) => {
        const preview = await previewTaskOperation({
            operation: {
                type: 'task_lifecycle',
                uid: parent.uid,
                expected_revision: 4,
                action: 'set_state',
                state: 'done',
            },
            actor,
            transaction,
            transactionNowMs,
        });
        expect(Object.isFrozen(preview)).toBe(true);
        expect(Object.isFrozen(preview.effects)).toBe(true);
        expect(preview.protectedOptions).toEqual({
            [protectedBlock.uid]: {
                expected_version: 1,
                choices: ['keep', 'cancel'],
            },
        });
        const cancellationByUid = new Map(
            preview.effects
                .filter((effect) => effect.type === 'block_cancel')
                .map((effect) => [effect.uid, effect])
        );
        expect(cancellationByUid.get(flexible.uid).condition).toBeNull();
        expect(cancellationByUid.get(protectedBlock.uid).condition).toEqual({
            choice_key: protectedBlock.uid,
            equals: 'cancel',
        });
        expect(Object.keys(cancellationByUid.get(flexible.uid).before)).toEqual(
            [
                'task_uid',
                'kind',
                'start_at',
                'end_at',
                'state',
                'outcome',
                'lock_policy',
                'notification_mode',
                'reminder_for_start_at',
                'reminder_due_at',
                'reminder_status',
                'reminder_attempt_id',
                'reminder_attempting_at',
                'reminder_attempted_at',
                'reminder_failure_reason',
                'cancelled_at',
            ]
        );
        expect(preview.effects).toContainEqual(
            expect.objectContaining({
                type: 'block_retained',
                uid: locked.uid,
                reason: 'locked',
                condition: null,
            })
        );
        expect(
            preview.effects.some(
                (effect) =>
                    [ongoing.uid, startsNow.uid].includes(effect.uid) &&
                    effect.type === 'block_cancel'
            )
        ).toBe(false);

        const selected = selectProtectedEffects({
            effects: preview.effects,
            protectedOptions: preview.protectedOptions,
            protectedChoices: { [protectedBlock.uid]: 'cancel' },
        });
        expect(
            selected.some((effect) => effect.type === 'block_retained')
        ).toBe(false);
        await applyTaskEffects({
            effects: materializeApplyTimestamps({
                effects: selected,
                transactionNowMs,
            }),
            actor,
            transaction,
        });
    });

    await Promise.all([
        parent.reload(),
        child.reload(),
        ongoing.reload(),
        startsNow.reload(),
        flexible.reload(),
        protectedBlock.reload(),
        locked.reload(),
    ]);
    expect(parent.status).toBe(Task.STATUS.DONE);
    expect(child.status).toBe(Task.STATUS.NOT_STARTED);
    expect([
        ongoing.state,
        startsNow.state,
        flexible.state,
        protectedBlock.state,
        locked.state,
    ]).toEqual([
        'scheduled',
        'scheduled',
        'cancelled',
        'cancelled',
        'scheduled',
    ]);
    for (const cancelled of [flexible, protectedBlock]) {
        expect(cancelled).toMatchObject({
            outcome: null,
            reminder_for_start_at: null,
            reminder_due_at: null,
            reminder_status: 'not_eligible',
            reminder_attempt_id: null,
            reminder_attempting_at: null,
            reminder_attempted_at: null,
            reminder_failure_reason: null,
            version: 2,
        });
    }
    expect(await TaskEvent.count({ where: { task_id: parent.id } })).toBe(1);
});

test.each([
    [{}, 'INVALID_PROTECTED_CHOICES'],
    [
        {
            '20000000-0000-4000-8000-000000000020': 'cancel',
            '20000000-0000-4000-8000-000000000021': 'keep',
        },
        'INVALID_PROTECTED_CHOICES',
    ],
    [
        { '20000000-0000-4000-8000-000000000020': 'later' },
        'INVALID_PROTECTED_CHOICE',
    ],
])(
    'protected choices must match the exact option bijection',
    (choices, code) => {
        const uid = '20000000-0000-4000-8000-000000000020';
        const effect = Object.freeze({
            type: 'block_cancel',
            target_type: 'schedule_block',
            uid,
            expected_revision: null,
            expected_version: 1,
            before: Object.freeze({
                task_uid: 'native-choice-task',
                kind: 'task',
                start_at: '2026-09-03T08:00:00.000Z',
                end_at: '2026-09-03T08:30:00.000Z',
                state: 'scheduled',
                outcome: null,
                lock_policy: 'protected',
                notification_mode: 'default',
                reminder_for_start_at: null,
                reminder_due_at: null,
                reminder_status: 'not_eligible',
                reminder_attempt_id: null,
                reminder_attempting_at: null,
                reminder_attempted_at: null,
                reminder_failure_reason: null,
                cancelled_at: null,
            }),
            after: Object.freeze({
                state: 'cancelled',
                outcome: null,
                cancelled_at: APPLY_TRANSACTION_TIME_V1,
                reminder_for_start_at: null,
                reminder_due_at: null,
                reminder_status: 'not_eligible',
                reminder_attempt_id: null,
                reminder_attempting_at: null,
                reminder_attempted_at: null,
                reminder_failure_reason: null,
            }),
            condition: Object.freeze({ choice_key: uid, equals: 'cancel' }),
        });
        expect(() =>
            selectProtectedEffects({
                effects: [effect],
                protectedOptions: {
                    [uid]: { expected_version: 1, choices: ['keep', 'cancel'] },
                },
                protectedChoices: choices,
            })
        ).toThrow(expect.objectContaining({ code }));
    }
);

test('keep leaves a protected cancellation out and never restores it later', async () => {
    const owner = await createPlannerOwner({
        email: 'protected-keep@example.com',
        uid: 'owner-protected-keep',
    });
    const task = await createPlannerTask(owner, {
        uid: 'native-protected-keep',
        planner_revision: 1,
    });
    const block = await createPlannerBlock(owner, task, {
        uid: '20000000-0000-4000-8000-000000000030',
        start_at: '2026-09-03T08:00:00.000Z',
        end_at: '2026-09-03T08:30:00.000Z',
        lock_policy: 'protected',
    });
    await runLifecycle({
        task,
        actor: actorFor(owner),
        operation: { action: 'archive' },
        expectedRevision: 1,
        transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
        protectedChoices: { [block.uid]: 'keep' },
    });
    await task.reload();
    await block.reload();
    expect([task.archived_at != null, block.state, block.version]).toEqual([
        true,
        'scheduled',
        1,
    ]);
    await runLifecycle({
        task,
        actor: actorFor(owner),
        operation: { action: 'reactivate' },
        expectedRevision: 2,
        transactionNowMs: Date.parse('2026-09-01T08:01:00.000Z'),
    });
    await block.reload();
    expect([block.state, block.version]).toEqual(['scheduled', 1]);
});

test.each([Task.STATUS.IN_PROGRESS, Task.STATUS.PLANNED])(
    'public open canonicalizes native status %s with one revision/event',
    async (status) => {
        const owner = await createPlannerOwner({
            email: `canonical-open-${status}@example.com`,
            uid: `owner-canonical-open-${status}`,
        });
        const task = await createPlannerTask(owner, {
            uid: `native-canonical-open-${status}`,
            status,
            planner_revision: 3,
        });
        await runLifecycle({
            task,
            actor: actorFor(owner),
            operation: { action: 'set_state', state: 'open' },
            expectedRevision: 3,
            transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
        });
        await task.reload();
        expect([task.status, task.planner_revision]).toEqual([
            Task.STATUS.NOT_STARTED,
            4,
        ]);
        expect(await TaskEvent.count({ where: { task_id: task.id } })).toBe(1);
    }
);

test('a lifecycle update with unchanged tags never rewrites associations', async () => {
    const owner = await createPlannerOwner({
        email: 'lifecycle-tag-stability@example.com',
        uid: 'owner-lifecycle-tag-stability',
    });
    const task = await createPlannerTask(owner, {
        uid: 'native-lifecycle-tag-stability',
        planner_revision: 1,
    });
    const { Tag } = require('../../../models');
    const tag = await Tag.create({ user_id: owner.id, name: 'focus' });
    await task.setTags([tag]);
    const setTags = jest.spyOn(Task.prototype, 'setTags');
    await runLifecycle({
        task,
        actor: actorFor(owner),
        operation: { action: 'set_state', state: 'waiting' },
        expectedRevision: 1,
        transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
    });
    expect(setTags).not.toHaveBeenCalled();
    setTags.mockRestore();
});

test('terminalization tolerates archived scope but planning-active ingress does not', async () => {
    const owner = await createPlannerOwner({
        email: 'terminal-archived-scope@example.com',
        uid: 'owner-terminal-archived-scope',
    });
    const { createPlannerProject } = require('../../helpers/plannerTestUtils');
    const project = await createPlannerProject(owner, {
        uid: 'native-terminal-archived-project',
        archived_at: new Date('2026-08-01T00:00:00.000Z'),
    });
    const task = await createPlannerTask(owner, {
        uid: 'native-terminal-archived-scope',
        project_id: project.id,
        planner_revision: 1,
    });
    const actor = actorFor(owner);
    await runLifecycle({
        task,
        actor,
        operation: { action: 'set_state', state: 'done' },
        expectedRevision: 1,
        transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
    });
    await task.reload();
    expect(task.status).toBe(Task.STATUS.DONE);
    await expect(
        runLifecycle({
            task,
            actor,
            operation: { action: 'set_state', state: 'open' },
            expectedRevision: 2,
            transactionNowMs: Date.parse('2026-09-01T08:01:00.000Z'),
        })
    ).rejects.toMatchObject({ code: 'ARCHIVED_SCOPE' });
    await task.reload();
    expect([task.status, task.planner_revision]).toEqual([Task.STATUS.DONE, 2]);
});

test('a terminal unarchived ancestor does not block child planning ingress', async () => {
    const owner = await createPlannerOwner({
        email: 'terminal-ancestor@example.com',
        uid: 'owner-terminal-ancestor',
    });
    const parent = await createPlannerTask(owner, {
        uid: 'native-terminal-ancestor-parent',
        status: Task.STATUS.DONE,
        completed_at: new Date('2026-08-30T06:00:00.000Z'),
    });
    const child = await createPlannerTask(owner, {
        uid: 'native-terminal-ancestor-child',
        parent_task_id: parent.id,
        status: Task.STATUS.DONE,
        completed_at: new Date('2026-08-30T07:00:00.000Z'),
        planner_revision: 1,
    });
    await runLifecycle({
        task: child,
        actor: actorFor(owner),
        operation: { action: 'set_state', state: 'waiting' },
        expectedRevision: 1,
        transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
    });
    await Promise.all([parent.reload(), child.reload()]);
    expect([parent.status, child.status]).toEqual([
        Task.STATUS.DONE,
        Task.STATUS.WAITING,
    ]);
});

test('Task18 selector accepts direct block effects and apply routes direct cancel safely', async () => {
    const owner = await createPlannerOwner({
        email: 'direct-block-routing@example.com',
        uid: 'owner-direct-block-routing',
    });
    const task = await createPlannerTask(owner, {
        uid: 'native-direct-block-routing',
    });
    const block = await createPlannerBlock(owner, task, {
        uid: '20000000-0000-4000-8000-000000000040',
        start_at: '2026-09-03T08:00:00.000Z',
        end_at: '2026-09-03T08:30:00.000Z',
        lock_policy: 'flexible',
    });
    const actor = actorFor(owner);
    const transactionNowMs = Date.parse('2026-09-01T08:00:00.000Z');
    await sequelize.transaction(async (transaction) => {
        const [move] = await previewBlockOperation({
            operation: {
                type: 'block_move',
                uid: block.uid,
                expected_version: 1,
                start_at: '2026-09-03T09:00:00.000Z',
                end_at: '2026-09-03T09:30:00.000Z',
            },
            actor,
            transaction,
            transactionNowMs,
            ownerTimeZone: owner.timezone,
        });
        expect(
            selectProtectedEffects({
                effects: [move],
                protectedOptions: {},
                protectedChoices: {},
            })
        ).toEqual([move]);

        const [cancel] = await previewBlockOperation({
            operation: {
                type: 'block_cancel',
                uid: block.uid,
                expected_version: 1,
            },
            actor,
            transaction,
            transactionNowMs,
            ownerTimeZone: owner.timezone,
        });
        const selected = selectProtectedEffects({
            effects: [cancel],
            protectedOptions: {},
            protectedChoices: {},
        });
        await applyTaskEffects({
            effects: materializeApplyTimestamps({
                effects: selected,
                transactionNowMs,
            }),
            actor,
            transaction,
        });
    });
    await block.reload();
    expect([block.state, block.version]).toEqual(['cancelled', 2]);
});

test('selector rejects duplicate logical targets', async () => {
    const owner = await createPlannerOwner({
        email: 'selector-duplicate@example.com',
        uid: 'owner-selector-duplicate',
    });
    const task = await createPlannerTask(owner, {
        uid: 'native-selector-duplicate',
    });
    const block = await createPlannerBlock(owner, task, {
        uid: '20000000-0000-4000-8000-000000000041',
        start_at: '2026-09-03T08:00:00.000Z',
        end_at: '2026-09-03T08:30:00.000Z',
    });
    const effect = await sequelize.transaction(async (transaction) => {
        const [direct] = await previewBlockOperation({
            operation: {
                type: 'block_cancel',
                uid: block.uid,
                expected_version: 1,
            },
            actor: actorFor(owner),
            transaction,
            transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
            ownerTimeZone: owner.timezone,
        });
        return direct;
    });
    expect(() =>
        selectProtectedEffects({
            effects: [effect, effect],
            protectedOptions: {},
            protectedChoices: {},
        })
    ).toThrow(expect.objectContaining({ code: 'INVALID_EFFECTS' }));
});

test('lifecycle events use exact type mapping and planner metadata', async () => {
    const owner = await createPlannerOwner({
        email: 'lifecycle-event-mapping@example.com',
        uid: 'owner-lifecycle-event-mapping',
    });
    const task = await createPlannerTask(owner, {
        uid: 'native-lifecycle-event-mapping',
        planner_revision: 1,
    });
    const actor = actorFor(owner);
    await runLifecycle({
        task,
        actor,
        operation: { action: 'set_state', state: 'done' },
        expectedRevision: 1,
        transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
    });
    await runLifecycle({
        task,
        actor,
        operation: { action: 'archive' },
        expectedRevision: 2,
        transactionNowMs: Date.parse('2026-09-01T08:01:00.000Z'),
    });
    await runLifecycle({
        task,
        actor,
        operation: { action: 'reactivate' },
        expectedRevision: 3,
        transactionNowMs: Date.parse('2026-09-01T08:02:00.000Z'),
    });
    const events = await TaskEvent.findAll({
        where: { task_id: task.id },
        order: [['id', 'ASC']],
    });
    expect(events.map((event) => [event.event_type, event.metadata])).toEqual([
        ['completed', { source: 'life_planner', operation: 'task_lifecycle' }],
        ['archived', { source: 'life_planner', operation: 'task_lifecycle' }],
        ['restored', { source: 'life_planner', operation: 'task_lifecycle' }],
    ]);
});

test('batch overlay rejects a two-Task parent cycle before every write', async () => {
    const owner = await createPlannerOwner({
        email: 'batch-parent-cycle@example.com',
        uid: 'owner-batch-parent-cycle',
    });
    const first = await createPlannerTask(owner, {
        uid: 'native-batch-cycle-a',
        planner_revision: 1,
    });
    const second = await createPlannerTask(owner, {
        uid: 'native-batch-cycle-b',
        planner_revision: 1,
    });
    const actor = actorFor(owner);
    const effects = await sequelize.transaction(async (transaction) => {
        const firstPreview = await previewTaskOperation({
            operation: {
                type: 'task_update',
                uid: first.uid,
                expected_revision: 1,
                parent_task_uid: second.uid,
            },
            actor,
            transaction,
            transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
        });
        const secondPreview = await previewTaskOperation({
            operation: {
                type: 'task_update',
                uid: second.uid,
                expected_revision: 1,
                parent_task_uid: first.uid,
            },
            actor,
            transaction,
            transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
        });
        return [...firstPreview.effects, ...secondPreview.effects];
    });

    let applyError;
    await sequelize.transaction(async (transaction) => {
        applyError = await applyTaskEffects({
            effects,
            actor,
            transaction,
        }).then(
            () => null,
            (error) => error
        );
    });
    expect(applyError).toMatchObject({ code: 'INVALID_LINEAGE' });
    await Promise.all([first.reload(), second.reload()]);
    expect([
        first.parent_task_id,
        first.planner_revision,
        second.parent_task_id,
        second.planner_revision,
    ]).toEqual([null, 1, null, 1]);
    expect(await TaskEvent.count({ where: { user_id: owner.id } })).toBe(0);
});

test('batch overlay rejects active child ingress below a final archived parent', async () => {
    const owner = await createPlannerOwner({
        email: 'batch-archive-ingress@example.com',
        uid: 'owner-batch-archive-ingress',
    });
    const parent = await createPlannerTask(owner, {
        uid: 'native-batch-archive-parent',
        planner_revision: 1,
    });
    const child = await createPlannerTask(owner, {
        uid: 'native-batch-archive-child',
        parent_task_id: parent.id,
        name: 'Before',
        planner_revision: 1,
    });
    const actor = actorFor(owner);
    const transactionNowMs = Date.parse('2026-09-01T08:00:00.000Z');
    const symbolicEffects = await sequelize.transaction(async (transaction) => {
        const parentPreview = await previewTaskOperation({
            operation: {
                type: 'task_lifecycle',
                uid: parent.uid,
                expected_revision: 1,
                action: 'archive',
            },
            actor,
            transaction,
            transactionNowMs,
        });
        const childPreview = await previewTaskOperation({
            operation: {
                type: 'task_update',
                uid: child.uid,
                expected_revision: 1,
                name: 'After',
            },
            actor,
            transaction,
            transactionNowMs,
        });
        return [...parentPreview.effects, ...childPreview.effects];
    });
    const effects = materializeApplyTimestamps({
        effects: symbolicEffects,
        transactionNowMs,
    });

    let applyError;
    await sequelize.transaction(async (transaction) => {
        applyError = await applyTaskEffects({
            effects,
            actor,
            transaction,
        }).then(
            () => null,
            (error) => error
        );
    });
    expect(applyError).toMatchObject({ code: 'TASK_NOT_SCHEDULABLE' });
    await Promise.all([parent.reload(), child.reload()]);
    expect([
        parent.archived_at,
        parent.planner_revision,
        child.name,
        child.planner_revision,
    ]).toEqual([null, 1, 'Before', 1]);
    expect(await TaskEvent.count({ where: { user_id: owner.id } })).toBe(0);
});
