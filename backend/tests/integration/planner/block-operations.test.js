'use strict';

const { sequelize, Task, ScheduleBlock } = require('../../../models');
const {
    BLOCK_STATE_OPERATIONS,
    previewBlockOperation,
    applyBlockEffect,
} = require('../../../modules/planner/services/blockOperationService');
const {
    materializeApplyTimestamps,
} = require('../../../modules/planner/domain/effect-timestamps');
const {
    createPlannerOwner,
    createPlannerTask,
    createPlannerBlock,
} = require('../../helpers/plannerTestUtils');

function actorFor(owner, kind = 'ui') {
    return {
        kind,
        userId: owner.id,
        ownerUid: owner.uid,
        ownerTimeZone: owner.timezone,
        apiTokenId: kind === 'hermes' ? 41 : null,
    };
}

function blockUid(suffix) {
    return `10000000-0000-4000-8000-${String(suffix).padStart(12, '0')}`;
}

const EXPECTED_BLOCK_STATE_OPERATIONS = Object.freeze({
    scheduled: Object.freeze([
        'block_move',
        'block_resize',
        'block_cancel',
        'block_outcome',
        'block_notification',
        'block_lock_change',
    ]),
    cancelled: Object.freeze([
        'block_restore',
        'block_notification',
        'block_lock_change',
    ]),
});

test('exports the canonical persisted-state operation matrix', () => {
    expect(BLOCK_STATE_OPERATIONS).toEqual(EXPECTED_BLOCK_STATE_OPERATIONS);
    expect(Object.isFrozen(BLOCK_STATE_OPERATIONS)).toBe(true);
    expect(Object.values(BLOCK_STATE_OPERATIONS).every(Object.isFrozen)).toBe(
        true
    );
});

const stateOperationCases = ['scheduled', 'cancelled'].flatMap(
    (state, stateIndex) =>
        [
            [
                'block_move',
                {
                    start_at: '2026-09-02T09:00:00.000Z',
                    end_at: '2026-09-02T09:30:00.000Z',
                },
            ],
            [
                'block_resize',
                {
                    start_at: '2026-09-02T08:00:00.000Z',
                    end_at: '2026-09-02T09:00:00.000Z',
                },
            ],
            ['block_cancel', {}],
            ['block_restore', {}],
            ['block_outcome', { outcome: 'done' }],
            ['block_notification', { notification_mode: 'muted' }],
            ['block_lock_change', { lock_policy: 'protected' }],
        ].map(([type, payload], operationIndex) => ({
            state,
            type,
            payload,
            suffix: 100 + stateIndex * 20 + operationIndex,
            allowed: EXPECTED_BLOCK_STATE_OPERATIONS[state].includes(type),
        }))
);

test.each(stateOperationCases)(
    '$state x $type allowed=$allowed follows the closed persisted-state matrix',
    async ({ state, type, payload, suffix, allowed }) => {
        const owner = await createPlannerOwner({
            email: `block-state-${state}-${type}@example.com`,
            uid: `owner-block-state-${state}-${type}`,
        });
        const task = await createPlannerTask(owner, {
            uid: `native-task-state-${state}-${type}`,
        });
        const block = await createPlannerBlock(owner, task, {
            uid: blockUid(suffix),
            start_at: '2026-09-02T08:00:00.000Z',
            end_at: '2026-09-02T08:30:00.000Z',
            state,
            cancelled_at:
                state === 'cancelled'
                    ? new Date('2026-09-01T07:00:00.000Z')
                    : null,
            outcome: null,
            reminder_for_start_at: null,
            reminder_due_at: null,
            reminder_status: 'not_eligible',
            version: 1,
        });
        await block.reload();
        const before = block.toJSON();
        const actor = actorFor(owner);
        const transactionNowMs = Date.parse('2026-09-03T08:00:00.000Z');
        const run = () =>
            sequelize.transaction(async (transaction) => {
                const effects = await previewBlockOperation({
                    operation: {
                        type,
                        uid: block.uid,
                        expected_version: 1,
                        ...payload,
                    },
                    actor,
                    transaction,
                    transactionNowMs,
                    ownerTimeZone: owner.timezone,
                });
                for (const effect of materializeApplyTimestamps({
                    effects,
                    transactionNowMs,
                })) {
                    await applyBlockEffect({ effect, actor, transaction });
                }
            });

        const error = await run().then(
            () => null,
            (caught) => caught
        );
        expect(error?.code ?? null).toBe(
            allowed ? null : 'INVALID_BLOCK_STATE'
        );

        await block.reload();
        expect(allowed ? { version: block.version } : block.toJSON()).toEqual(
            allowed ? { version: 2 } : before
        );
        expect(
            state !== 'cancelled' ||
                (block.outcome === null &&
                    !['pending', 'attempting'].includes(block.reminder_status))
        ).toBe(true);
    }
);

const schedulingOperations = Object.freeze([
    [
        'block_move',
        {
            start_at: '2026-09-02T09:00:00.000Z',
            end_at: '2026-09-02T09:30:00.000Z',
        },
    ],
    [
        'block_resize',
        {
            start_at: '2026-09-02T08:00:00.000Z',
            end_at: '2026-09-02T09:00:00.000Z',
        },
    ],
    ['block_cancel', {}],
    ['block_restore', {}],
]);

test.each(
    ['ui', 'hermes'].flatMap((actorKind, actorIndex) =>
        schedulingOperations.map(([type, payload], operationIndex) => ({
            actorKind,
            type,
            payload,
            suffix: 300 + actorIndex * 10 + operationIndex,
        }))
    )
)(
    '$actorKind cannot $type a locked row',
    async ({ actorKind, type, payload, suffix }) => {
        const owner = await createPlannerOwner({
            email: `block-locked-${actorKind}-${type}@example.com`,
            uid: `owner-block-locked-${actorKind}-${type}`,
        });
        const task = await createPlannerTask(owner, {
            uid: `native-task-locked-${actorKind}-${type}`,
        });
        const state = type === 'block_restore' ? 'cancelled' : 'scheduled';
        const block = await createPlannerBlock(owner, task, {
            uid: blockUid(suffix),
            start_at: '2026-09-02T08:00:00.000Z',
            end_at: '2026-09-02T08:30:00.000Z',
            state,
            cancelled_at:
                state === 'cancelled'
                    ? new Date('2026-09-01T07:00:00.000Z')
                    : null,
            lock_policy: 'locked',
            reminder_status: 'not_eligible',
            version: 1,
        });
        await block.reload();
        const before = block.toJSON();
        const actor = actorFor(owner, actorKind);

        await expect(
            sequelize.transaction((transaction) =>
                previewBlockOperation({
                    operation: {
                        type,
                        uid: block.uid,
                        expected_version: 1,
                        ...payload,
                    },
                    actor,
                    transaction,
                    transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
                    ownerTimeZone: owner.timezone,
                })
            )
        ).rejects.toMatchObject({ code: 'LOCKED_BY_POLICY' });
        await block.reload();
        expect(block.toJSON()).toEqual(before);
    }
);

test.each(
    ['ui', 'hermes'].flatMap((actorKind, actorIndex) =>
        ['flexible', 'protected'].map((lockPolicy, policyIndex) => ({
            actorKind,
            lockPolicy,
            suffix: 840 + actorIndex * 10 + policyIndex,
        }))
    )
)(
    '$actorKind can round-trip a $lockPolicy scheduling change',
    async ({ actorKind, lockPolicy, suffix }) => {
        const owner = await createPlannerOwner({
            email: `block-schedule-${actorKind}-${lockPolicy}@example.com`,
            uid: `owner-block-schedule-${actorKind}-${lockPolicy}`,
        });
        const task = await createPlannerTask(owner, {
            uid: `native-task-schedule-${actorKind}-${lockPolicy}`,
        });
        const block = await createPlannerBlock(owner, task, {
            uid: blockUid(suffix),
            start_at: '2026-09-02T08:00:00.000Z',
            end_at: '2026-09-02T08:30:00.000Z',
            lock_policy: lockPolicy,
            version: 1,
        });
        const actor = actorFor(owner, actorKind);

        await sequelize.transaction(async (transaction) => {
            const [effect] = await previewBlockOperation({
                operation: {
                    type: 'block_move',
                    uid: block.uid,
                    expected_version: 1,
                    start_at: '2026-09-02T09:00:00.000Z',
                    end_at: '2026-09-02T09:30:00.000Z',
                },
                actor,
                transaction,
                transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
                ownerTimeZone: owner.timezone,
            });
            await applyBlockEffect({ effect, actor, transaction });
        });

        await block.reload();
        expect([
            block.start_at.toISOString(),
            block.end_at.toISOString(),
            block.version,
        ]).toEqual(['2026-09-02T09:00:00.000Z', '2026-09-02T09:30:00.000Z', 2]);
    }
);

test('only UI can perform a separately confirmed locked-row unlock', async () => {
    const owner = await createPlannerOwner({
        email: 'block-unlock@example.com',
        uid: 'owner-block-unlock',
    });
    const task = await createPlannerTask(owner, {
        uid: 'native-task-for-block-unlock',
    });
    const block = await createPlannerBlock(owner, task, {
        uid: blockUid(850),
        lock_policy: 'locked',
        version: 1,
    });
    const operation = {
        type: 'block_lock_change',
        uid: block.uid,
        expected_version: 1,
        lock_policy: 'protected',
    };
    const preview = (actor, manualUnlockConfirmed) =>
        sequelize.transaction((transaction) =>
            previewBlockOperation({
                operation: {
                    ...operation,
                    ...(manualUnlockConfirmed
                        ? { manual_unlock_confirmed: true }
                        : {}),
                },
                actor,
                transaction,
                transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
                ownerTimeZone: owner.timezone,
            })
        );

    await expect(preview(actorFor(owner), false)).rejects.toMatchObject({
        code: 'MANUAL_UNLOCK_CONFIRMATION_REQUIRED',
    });
    await expect(
        preview(actorFor(owner, 'hermes'), true)
    ).rejects.toMatchObject({ code: 'LOCKED_BY_POLICY' });
    await sequelize.transaction(async (transaction) => {
        const [effect] = await previewBlockOperation({
            operation: { ...operation, manual_unlock_confirmed: true },
            actor: actorFor(owner),
            transaction,
            transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
            ownerTimeZone: owner.timezone,
        });
        await applyBlockEffect({
            effect,
            actor: actorFor(owner),
            transaction,
        });
    });

    await block.reload();
    expect([block.lock_policy, block.version]).toEqual(['protected', 2]);
});

const factualOutcomeCases = ['ui', 'hermes'].flatMap((actorKind, actorIndex) =>
    ['flexible', 'protected', 'locked'].flatMap((lockPolicy, policyIndex) =>
        [
            {
                boundary: 'before',
                transactionNowMs: Date.parse('2026-09-01T07:59:59.999Z'),
                allowed: false,
            },
            {
                boundary: 'equality',
                transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
                allowed: true,
            },
            {
                boundary: 'after',
                transactionNowMs: Date.parse('2026-09-01T08:00:00.001Z'),
                allowed: true,
            },
        ].map((boundaryCase, boundaryIndex) => ({
            actorKind,
            lockPolicy,
            suffix: 400 + actorIndex * 100 + policyIndex * 10 + boundaryIndex,
            ...boundaryCase,
        }))
    )
);

test.each(factualOutcomeCases)(
    '$actorKind $lockPolicy outcome $boundary start allowed=$allowed',
    async ({ actorKind, lockPolicy, suffix, transactionNowMs, allowed }) => {
        const owner = await createPlannerOwner({
            email: `block-outcome-${actorKind}-${lockPolicy}-${suffix}@example.com`,
            uid: `owner-block-outcome-${actorKind}-${lockPolicy}-${suffix}`,
        });
        const task = await createPlannerTask(owner, {
            uid: `native-task-outcome-${suffix}`,
            status: Task.STATUS.NOT_STARTED,
        });
        const block = await createPlannerBlock(owner, task, {
            uid: blockUid(suffix),
            start_at: '2026-09-01T08:00:00.000Z',
            end_at: '2026-09-01T08:30:00.000Z',
            lock_policy: lockPolicy,
            outcome: null,
            version: 1,
        });
        const actor = actorFor(owner, actorKind);
        const run = () =>
            sequelize.transaction(async (transaction) => {
                const effects = await previewBlockOperation({
                    operation: {
                        type: 'block_outcome',
                        uid: block.uid,
                        expected_version: 1,
                        outcome: 'done',
                    },
                    actor,
                    transaction,
                    transactionNowMs,
                    ownerTimeZone: owner.timezone,
                });
                for (const effect of effects) {
                    await applyBlockEffect({ effect, actor, transaction });
                }
            });

        const error = await run().then(
            () => null,
            (caught) => caught
        );
        expect(error?.code ?? null).toBe(
            allowed ? null : 'OUTCOME_BEFORE_START'
        );
        await Promise.all([block.reload(), task.reload()]);
        expect([block.outcome, block.version]).toEqual(
            allowed ? ['done', 2] : [null, 1]
        );
        expect(task.status).toBe(Task.STATUS.NOT_STARTED);
    }
);

test.each(
    ['ui', 'hermes'].flatMap((actorKind, actorIndex) =>
        ['flexible', 'protected', 'locked'].map((lockPolicy, policyIndex) => ({
            actorKind,
            lockPolicy,
            suffix: 610 + actorIndex * 10 + policyIndex,
        }))
    )
)(
    '$actorKind may mute a $lockPolicy block without changing schedule fields',
    async ({ actorKind, lockPolicy, suffix }) => {
        const owner = await createPlannerOwner({
            email: `block-notification-${actorKind}-${lockPolicy}@example.com`,
            uid: `owner-block-notification-${actorKind}-${lockPolicy}`,
        });
        const task = await createPlannerTask(owner, {
            uid: `native-task-notification-${suffix}`,
        });
        const block = await createPlannerBlock(owner, task, {
            uid: blockUid(suffix),
            start_at: '2026-09-02T08:00:00.000Z',
            end_at: '2026-09-02T08:30:00.000Z',
            lock_policy: lockPolicy,
            notification_mode: 'default',
            version: 1,
        });
        const beforeSchedule = [
            block.task_id,
            block.kind,
            block.start_at.toISOString(),
            block.end_at.toISOString(),
            block.state,
            block.lock_policy,
        ];
        const actor = actorFor(owner, actorKind);

        await sequelize.transaction(async (transaction) => {
            const [effect] = await previewBlockOperation({
                operation: {
                    type: 'block_notification',
                    uid: block.uid,
                    expected_version: 1,
                    notification_mode: 'muted',
                },
                actor,
                transaction,
                transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
                ownerTimeZone: owner.timezone,
            });
            await applyBlockEffect({ effect, actor, transaction });
        });

        await block.reload();
        expect([block.notification_mode, block.version]).toEqual(['muted', 2]);
        expect([
            block.task_id,
            block.kind,
            block.start_at.toISOString(),
            block.end_at.toISOString(),
            block.state,
            block.lock_policy,
        ]).toEqual(beforeSchedule);
    }
);

test('creates a normalized block with a frozen preview effect and version one', async () => {
    const owner = await createPlannerOwner({
        email: 'block-create@example.com',
        uid: 'owner-block-create',
    });
    const task = await createPlannerTask(owner, {
        uid: 'native-task-for-block-create',
    });
    const actor = actorFor(owner);

    await sequelize.transaction(async (transaction) => {
        const [effect] = await previewBlockOperation({
            operation: {
                type: 'block_create',
                uid: '10000000-0000-4000-8000-000000000015',
                task_uid: task.uid,
                kind: 'task',
                start_at: '2026-09-02T08:00:00.000Z',
                end_at: '2026-09-02T08:15:00.000Z',
                lock_policy: 'flexible',
                notification_mode: 'default',
                expected_absent: true,
            },
            actor,
            transaction,
            transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
            ownerTimeZone: owner.timezone,
        });

        expect(Object.isFrozen(effect)).toBe(true);
        expect(Object.isFrozen(effect.after)).toBe(true);
        expect(effect).toEqual({
            type: 'block_create',
            target_type: 'schedule_block',
            uid: '10000000-0000-4000-8000-000000000015',
            expected_version: null,
            before: null,
            after: {
                task_uid: task.uid,
                recurrence_instance_key: null,
                kind: 'task',
                start_at: '2026-09-02T08:00:00.000Z',
                end_at: '2026-09-02T08:15:00.000Z',
                state: 'scheduled',
                outcome: null,
                lock_policy: 'flexible',
                notification_mode: 'default',
                reminder_for_start_at: '2026-09-02T08:00:00.000Z',
                reminder_due_at: '2026-09-02T07:50:00.000Z',
                reminder_status: 'pending',
                reminder_attempt_id: null,
                reminder_attempting_at: null,
                reminder_attempted_at: null,
                reminder_failure_reason: null,
                cancelled_at: null,
            },
        });

        const block = await applyBlockEffect({ effect, actor, transaction });
        expect(block.version).toBe(1);
        expect(block.task_id).toBe(task.id);
        expect(block.start_at.toISOString()).toBe('2026-09-02T08:00:00.000Z');
        expect(block.end_at.toISOString()).toBe('2026-09-02T08:15:00.000Z');
    });
});

test.each([30, 45, 90])(
    'creates a %i-minute block with version one',
    async (minutes) => {
        const owner = await createPlannerOwner({
            email: `block-create-${minutes}@example.com`,
            uid: `owner-block-create-${minutes}`,
        });
        const task = await createPlannerTask(owner, {
            uid: `native-task-for-block-create-${minutes}`,
        });
        const actor = actorFor(owner);
        const startAtMs = Date.parse('2026-09-02T08:00:00.000Z');

        await sequelize.transaction(async (transaction) => {
            const [effect] = await previewBlockOperation({
                operation: {
                    type: 'block_create',
                    uid: blockUid(700 + minutes),
                    task_uid: task.uid,
                    kind: 'task',
                    start_at: new Date(startAtMs).toISOString(),
                    end_at: new Date(
                        startAtMs + minutes * 60_000
                    ).toISOString(),
                    lock_policy: 'flexible',
                    expected_absent: true,
                },
                actor,
                transaction,
                transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
                ownerTimeZone: owner.timezone,
            });
            const block = await applyBlockEffect({
                effect,
                actor,
                transaction,
            });

            expect(block.version).toBe(1);
            expect(Date.parse(block.end_at) - Date.parse(block.start_at)).toBe(
                minutes * 60_000
            );
        });
    }
);

test('apply cannot use a UI preview to bypass the Hermes locked-create policy', async () => {
    const owner = await createPlannerOwner({
        email: 'block-apply-locked-hermes@example.com',
        uid: 'owner-block-apply-locked-hermes',
    });
    const task = await createPlannerTask(owner, {
        uid: 'native-task-for-apply-locked-hermes',
    });
    const uid = blockUid(791);

    await expect(
        sequelize.transaction(async (transaction) => {
            const [effect] = await previewBlockOperation({
                operation: {
                    type: 'block_create',
                    uid,
                    task_uid: task.uid,
                    kind: 'task',
                    start_at: '2026-09-02T08:00:00.000Z',
                    end_at: '2026-09-02T08:30:00.000Z',
                    lock_policy: 'locked',
                    expected_absent: true,
                },
                actor: actorFor(owner, 'ui'),
                transaction,
                transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
                ownerTimeZone: owner.timezone,
            });
            await applyBlockEffect({
                effect,
                actor: actorFor(owner, 'hermes'),
                transaction,
            });
        })
    ).rejects.toMatchObject({ code: 'LOCKED_BY_POLICY' });
    expect(await ScheduleBlock.count({ where: { uid } })).toBe(0);
});

test('apply cannot use a UI lock-change effect with a Hermes actor', async () => {
    const owner = await createPlannerOwner({
        email: 'block-apply-lock-change-hermes@example.com',
        uid: 'owner-block-apply-lock-change-hermes',
    });
    const task = await createPlannerTask(owner, {
        uid: 'native-task-apply-lock-change-hermes',
    });
    const block = await createPlannerBlock(owner, task, {
        uid: blockUid(797),
        lock_policy: 'flexible',
        version: 1,
    });
    const [effect] = await sequelize.transaction((transaction) =>
        previewBlockOperation({
            operation: {
                type: 'block_lock_change',
                uid: block.uid,
                expected_version: 1,
                lock_policy: 'protected',
            },
            actor: actorFor(owner, 'ui'),
            transaction,
            transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
            ownerTimeZone: owner.timezone,
        })
    );

    await expect(
        sequelize.transaction((transaction) =>
            applyBlockEffect({
                effect,
                actor: actorFor(owner, 'hermes'),
                transaction,
            })
        )
    ).rejects.toMatchObject({ code: 'LOCKED_BY_POLICY' });
    await block.reload();
    expect([block.lock_policy, block.version]).toEqual(['flexible', 1]);
});

test('block create UID precondition is global rather than owner-scoped', async () => {
    const owner = await createPlannerOwner({
        email: 'block-global-uid-owner@example.com',
        uid: 'owner-block-global-uid-owner',
    });
    const other = await createPlannerOwner({
        email: 'block-global-uid-other@example.com',
        uid: 'owner-block-global-uid-other',
    });
    const task = await createPlannerTask(owner, {
        uid: 'native-task-global-uid-owner',
    });
    const otherTask = await createPlannerTask(other, {
        uid: 'native-task-global-uid-other',
    });
    const uid = blockUid(792);
    await createPlannerBlock(other, otherTask, { uid });

    await expect(
        sequelize.transaction((transaction) =>
            previewBlockOperation({
                operation: {
                    type: 'block_create',
                    uid,
                    task_uid: task.uid,
                    kind: 'task',
                    start_at: '2026-09-02T08:00:00.000Z',
                    end_at: '2026-09-02T08:30:00.000Z',
                    lock_policy: 'flexible',
                    expected_absent: true,
                },
                actor: actorFor(owner),
                transaction,
                transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
                ownerTimeZone: owner.timezone,
            })
        )
    ).rejects.toMatchObject({ code: 'UID_EXISTS' });
    expect(await ScheduleBlock.count({ where: { uid } })).toBe(1);
});

test('apply maps a global block UID race to a deterministic precondition error', async () => {
    const owner = await createPlannerOwner({
        email: 'block-global-race-owner@example.com',
        uid: 'owner-block-global-race-owner',
    });
    const other = await createPlannerOwner({
        email: 'block-global-race-other@example.com',
        uid: 'owner-block-global-race-other',
    });
    const task = await createPlannerTask(owner, {
        uid: 'native-task-global-race-owner',
    });
    const otherTask = await createPlannerTask(other, {
        uid: 'native-task-global-race-other',
    });
    const actor = actorFor(owner);
    const uid = blockUid(793);
    const [effect] = await sequelize.transaction((transaction) =>
        previewBlockOperation({
            operation: {
                type: 'block_create',
                uid,
                task_uid: task.uid,
                kind: 'task',
                start_at: '2026-09-02T08:00:00.000Z',
                end_at: '2026-09-02T08:30:00.000Z',
                lock_policy: 'flexible',
                expected_absent: true,
            },
            actor,
            transaction,
            transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
            ownerTimeZone: owner.timezone,
        })
    );
    await createPlannerBlock(other, otherTask, { uid });

    await expect(
        sequelize.transaction((transaction) =>
            applyBlockEffect({ effect, actor, transaction })
        )
    ).rejects.toMatchObject({ code: 'PRECONDITION_CHANGED' });
    const rows = await ScheduleBlock.findAll({ where: { uid } });
    expect(rows).toHaveLength(1);
    expect(rows[0].user_id).toBe(other.id);
});

test('direct preview rejects overlap while orchestration mode defers only overlap', async () => {
    const owner = await createPlannerOwner({
        email: 'block-overlap@example.com',
        uid: 'owner-block-overlap',
    });
    const task = await createPlannerTask(owner, {
        uid: 'native-task-for-overlap',
    });
    await createPlannerBlock(owner, task, {
        uid: blockUid(220),
        start_at: '2026-09-02T08:00:00.000Z',
        end_at: '2026-09-02T09:00:00.000Z',
    });
    const actor = actorFor(owner);
    const operation = {
        type: 'block_create',
        uid: blockUid(221),
        task_uid: task.uid,
        kind: 'task',
        start_at: '2026-09-02T08:30:00.000Z',
        end_at: '2026-09-02T09:30:00.000Z',
        lock_policy: 'flexible',
        expected_absent: true,
    };
    const call = (deferOverlapValidation) =>
        sequelize.transaction((transaction) =>
            previewBlockOperation({
                operation,
                actor,
                transaction,
                transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
                ownerTimeZone: owner.timezone,
                deferOverlapValidation,
            })
        );

    await expect(call(false)).rejects.toMatchObject({ code: 'OVERLAP' });
    await expect(call(true)).resolves.toMatchObject([
        {
            type: 'block_create',
            uid: operation.uid,
            after: { task_uid: task.uid },
        },
    ]);
});

test('an interval adjacent to an existing block is not an overlap', async () => {
    const owner = await createPlannerOwner({
        email: 'block-adjacent@example.com',
        uid: 'owner-block-adjacent',
    });
    const task = await createPlannerTask(owner, {
        uid: 'native-task-for-adjacent',
    });
    await createPlannerBlock(owner, task, {
        uid: blockUid(835),
        start_at: '2026-09-02T08:00:00.000Z',
        end_at: '2026-09-02T09:00:00.000Z',
    });
    const actor = actorFor(owner);
    const uid = blockUid(836);

    await sequelize.transaction(async (transaction) => {
        const [effect] = await previewBlockOperation({
            operation: {
                type: 'block_create',
                uid,
                task_uid: task.uid,
                kind: 'task',
                start_at: '2026-09-02T09:00:00.000Z',
                end_at: '2026-09-02T09:30:00.000Z',
                lock_policy: 'flexible',
                expected_absent: true,
            },
            actor,
            transaction,
            transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
            ownerTimeZone: owner.timezone,
        });
        await applyBlockEffect({ effect, actor, transaction });
    });

    expect(await ScheduleBlock.count({ where: { user_id: owner.id } })).toBe(2);
});

test('preview rejects a missing caller transaction before any block write', async () => {
    const owner = await createPlannerOwner({
        email: 'block-preview-no-transaction@example.com',
        uid: 'owner-block-preview-no-transaction',
    });
    const task = await createPlannerTask(owner, {
        uid: 'native-task-preview-no-transaction',
    });
    const uid = blockUid(796);

    await expect(
        previewBlockOperation({
            operation: {
                type: 'block_create',
                uid,
                task_uid: task.uid,
                kind: 'task',
                start_at: '2026-09-02T08:00:00.000Z',
                end_at: '2026-09-02T08:30:00.000Z',
                lock_policy: 'flexible',
                expected_absent: true,
            },
            actor: actorFor(owner),
            transaction: undefined,
            transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
            ownerTimeZone: owner.timezone,
        })
    ).rejects.toMatchObject({ code: 'INVALID_BLOCK_OPERATION' });
    expect(await ScheduleBlock.count({ where: { uid } })).toBe(0);
});

test.each([0, -1, 8_640_000_000_000_001, 1.5, NaN, Infinity])(
    'preview rejects unsafe transaction clock %s',
    async (transactionNowMs) => {
        const owner = await createPlannerOwner({
            email: `block-clock-${String(transactionNowMs)}@example.com`,
            uid: `owner-block-clock-${String(transactionNowMs)}`,
        });

        await expect(
            sequelize.transaction((transaction) =>
                previewBlockOperation({
                    operation: {
                        type: 'block_outcome',
                        uid: blockUid(820),
                        expected_version: 1,
                        outcome: 'done',
                    },
                    actor: actorFor(owner),
                    transaction,
                    transactionNowMs,
                    ownerTimeZone: owner.timezone,
                })
            )
        ).rejects.toMatchObject({ code: 'INVALID_BLOCK_OPERATION' });
        expect(await ScheduleBlock.count()).toBe(0);
    }
);

test.each([
    ['missing', null, 'TASK_NOT_FOUND'],
    [
        'terminal',
        { status: 2, completed_at: new Date() },
        'TASK_NOT_SCHEDULABLE',
    ],
    ['archived', { archived_at: new Date() }, 'TASK_NOT_SCHEDULABLE'],
])(
    'deferred overlap mode still rejects a %s Task target',
    async (mode, taskPatch, expectedCode) => {
        const owner = await createPlannerOwner({
            email: `block-defer-${mode}@example.com`,
            uid: `owner-block-defer-${mode}`,
        });
        const taskUid = `native-task-defer-${mode}`;
        if (taskPatch) {
            await createPlannerTask(owner, { uid: taskUid, ...taskPatch });
        }
        const actor = actorFor(owner);

        await expect(
            sequelize.transaction((transaction) =>
                previewBlockOperation({
                    operation: {
                        type: 'block_create',
                        uid: blockUid(
                            230 +
                                ['missing', 'terminal', 'archived'].indexOf(
                                    mode
                                )
                        ),
                        task_uid: taskUid,
                        kind: 'task',
                        start_at: '2026-09-02T08:00:00.000Z',
                        end_at: '2026-09-02T08:30:00.000Z',
                        lock_policy: 'flexible',
                        expected_absent: true,
                    },
                    actor,
                    transaction,
                    transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
                    ownerTimeZone: owner.timezone,
                    deferOverlapValidation: true,
                })
            )
        ).rejects.toMatchObject({ code: expectedCode });
    }
);

test.each([
    [
        'done',
        {
            status: Task.STATUS.DONE,
            completed_at: new Date('2026-09-01T07:00:00.000Z'),
        },
    ],
    ['cancelled', { status: Task.STATUS.CANCELLED }],
    ['archived', { archived_at: new Date('2026-09-01T07:00:00.000Z') }],
])('direct create cannot schedule a %s Task', async (label, taskPatch) => {
    const owner = await createPlannerOwner({
        email: `block-direct-unschedulable-${label}@example.com`,
        uid: `owner-block-direct-unschedulable-${label}`,
    });
    const task = await createPlannerTask(owner, {
        uid: `native-task-direct-unschedulable-${label}`,
        ...taskPatch,
    });
    const uid = blockUid(
        830 + ['done', 'cancelled', 'archived'].indexOf(label)
    );

    await expect(
        sequelize.transaction((transaction) =>
            previewBlockOperation({
                operation: {
                    type: 'block_create',
                    uid,
                    task_uid: task.uid,
                    kind: 'task',
                    start_at: '2026-09-02T08:00:00.000Z',
                    end_at: '2026-09-02T08:30:00.000Z',
                    lock_policy: 'flexible',
                    expected_absent: true,
                },
                actor: actorFor(owner),
                transaction,
                transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
                ownerTimeZone: owner.timezone,
            })
        )
    ).rejects.toMatchObject({ code: 'TASK_NOT_SCHEDULABLE' });
    expect(await ScheduleBlock.count({ where: { uid } })).toBe(0);
});

test('create rejects an active child beneath an archived Task ancestor', async () => {
    const owner = await createPlannerOwner({
        email: 'block-archived-ancestor@example.com',
        uid: 'owner-block-archived-ancestor',
    });
    const parent = await createPlannerTask(owner, {
        uid: 'native-task-archived-ancestor-parent',
        archived_at: new Date('2026-09-01T07:00:00.000Z'),
    });
    const child = await createPlannerTask(owner, {
        uid: 'native-task-archived-ancestor-child',
        parent_task_id: parent.id,
    });
    const uid = blockUid(833);

    await expect(
        sequelize.transaction((transaction) =>
            previewBlockOperation({
                operation: {
                    type: 'block_create',
                    uid,
                    task_uid: child.uid,
                    kind: 'task',
                    start_at: '2026-09-02T08:00:00.000Z',
                    end_at: '2026-09-02T08:30:00.000Z',
                    lock_policy: 'flexible',
                    expected_absent: true,
                },
                actor: actorFor(owner),
                transaction,
                transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
                ownerTimeZone: owner.timezone,
            })
        )
    ).rejects.toMatchObject({ code: 'TASK_NOT_SCHEDULABLE' });
    expect(await ScheduleBlock.count({ where: { uid } })).toBe(0);
});

test('create allows an active child beneath a terminal unarchived Task ancestor', async () => {
    const owner = await createPlannerOwner({
        email: 'block-terminal-ancestor@example.com',
        uid: 'owner-block-terminal-ancestor',
    });
    const parent = await createPlannerTask(owner, {
        uid: 'native-task-terminal-ancestor-parent',
        status: Task.STATUS.DONE,
        completed_at: new Date('2026-09-01T07:00:00.000Z'),
    });
    const child = await createPlannerTask(owner, {
        uid: 'native-task-terminal-ancestor-child',
        parent_task_id: parent.id,
    });
    const actor = actorFor(owner);
    const uid = blockUid(834);

    await sequelize.transaction(async (transaction) => {
        const [effect] = await previewBlockOperation({
            operation: {
                type: 'block_create',
                uid,
                task_uid: child.uid,
                kind: 'task',
                start_at: '2026-09-02T08:00:00.000Z',
                end_at: '2026-09-02T08:30:00.000Z',
                lock_policy: 'flexible',
                expected_absent: true,
            },
            actor,
            transaction,
            transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
            ownerTimeZone: owner.timezone,
        });
        await applyBlockEffect({ effect, actor, transaction });
    });

    const block = await ScheduleBlock.findOne({ where: { uid } });
    expect([block.task_id, block.version]).toEqual([child.id, 1]);
});

test('moves an owned flexible block with one version increment', async () => {
    const owner = await createPlannerOwner({
        email: 'block-move@example.com',
        uid: 'owner-block-move',
    });
    const task = await createPlannerTask(owner, {
        uid: 'native-task-for-block-move',
    });
    const block = await createPlannerBlock(owner, task, {
        uid: '10000000-0000-4000-8000-000000000016',
        start_at: '2026-09-02T08:00:00.000Z',
        end_at: '2026-09-02T08:30:00.000Z',
    });
    const actor = actorFor(owner);

    await sequelize.transaction(async (transaction) => {
        const [effect] = await previewBlockOperation({
            operation: {
                type: 'block_move',
                uid: block.uid,
                expected_version: 1,
                start_at: '2026-09-02T09:00:00.000Z',
                end_at: '2026-09-02T09:30:00.000Z',
            },
            actor,
            transaction,
            transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
            ownerTimeZone: owner.timezone,
        });

        expect(effect.expected_version).toBe(1);
        expect(effect.before.task_uid).toBe(task.uid);
        expect(Object.isFrozen(effect.before)).toBe(true);
        expect(effect.after).toMatchObject({
            start_at: '2026-09-02T09:00:00.000Z',
            end_at: '2026-09-02T09:30:00.000Z',
        });
        const updated = await applyBlockEffect({ effect, actor, transaction });
        expect(updated.version).toBe(2);
    });

    await block.reload();
    expect([
        block.start_at.toISOString(),
        block.end_at.toISOString(),
        block.version,
    ]).toEqual(['2026-09-02T09:00:00.000Z', '2026-09-02T09:30:00.000Z', 2]);
});

test('apply rejects a missing caller transaction before writing', async () => {
    const owner = await createPlannerOwner({
        email: 'block-apply-no-transaction@example.com',
        uid: 'owner-block-apply-no-transaction',
    });
    const task = await createPlannerTask(owner, {
        uid: 'native-task-for-apply-no-transaction',
    });
    const block = await createPlannerBlock(owner, task, {
        uid: blockUid(821),
        start_at: '2026-09-02T08:00:00.000Z',
        end_at: '2026-09-02T08:30:00.000Z',
        version: 1,
    });
    const actor = actorFor(owner);
    const [effect] = await sequelize.transaction((transaction) =>
        previewBlockOperation({
            operation: {
                type: 'block_move',
                uid: block.uid,
                expected_version: 1,
                start_at: '2026-09-02T09:00:00.000Z',
                end_at: '2026-09-02T09:30:00.000Z',
            },
            actor,
            transaction,
            transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
            ownerTimeZone: owner.timezone,
        })
    );

    await expect(
        applyBlockEffect({ effect, actor, transaction: undefined })
    ).rejects.toMatchObject({ code: 'INVALID_EFFECT' });
    await block.reload();
    expect([
        block.start_at.toISOString(),
        block.end_at.toISOString(),
        block.version,
    ]).toEqual(['2026-09-02T08:00:00.000Z', '2026-09-02T08:30:00.000Z', 1]);
});

test('apply preserves repository stale-version semantics without a second write', async () => {
    const owner = await createPlannerOwner({
        email: 'block-apply-stale@example.com',
        uid: 'owner-block-apply-stale',
    });
    const task = await createPlannerTask(owner, {
        uid: 'native-task-for-apply-stale',
    });
    const block = await createPlannerBlock(owner, task, {
        uid: blockUid(794),
        notification_mode: 'default',
        version: 1,
    });
    const actor = actorFor(owner);
    const [effect] = await sequelize.transaction((transaction) =>
        previewBlockOperation({
            operation: {
                type: 'block_notification',
                uid: block.uid,
                expected_version: 1,
                notification_mode: 'muted',
            },
            actor,
            transaction,
            transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
            ownerTimeZone: owner.timezone,
        })
    );
    await ScheduleBlock.update(
        { lock_policy: 'protected', version: 2 },
        { where: { id: block.id } }
    );

    await expect(
        sequelize.transaction((transaction) =>
            applyBlockEffect({ effect, actor, transaction })
        )
    ).rejects.toMatchObject({ code: 'STALE_VERSION', status: 412 });
    await block.reload();
    expect([block.notification_mode, block.lock_policy, block.version]).toEqual(
        ['default', 'protected', 2]
    );
});

test('apply rejects a same-version row that no longer matches the sealed before snapshot', async () => {
    const owner = await createPlannerOwner({
        email: 'block-apply-before-mismatch@example.com',
        uid: 'owner-block-apply-before-mismatch',
    });
    const task = await createPlannerTask(owner, {
        uid: 'native-task-for-apply-before-mismatch',
    });
    const block = await createPlannerBlock(owner, task, {
        uid: blockUid(795),
        notification_mode: 'default',
        lock_policy: 'flexible',
        version: 1,
    });
    const actor = actorFor(owner);
    const [effect] = await sequelize.transaction((transaction) =>
        previewBlockOperation({
            operation: {
                type: 'block_notification',
                uid: block.uid,
                expected_version: 1,
                notification_mode: 'muted',
            },
            actor,
            transaction,
            transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
            ownerTimeZone: owner.timezone,
        })
    );
    await ScheduleBlock.update(
        { lock_policy: 'protected' },
        { where: { id: block.id } }
    );

    await expect(
        sequelize.transaction((transaction) =>
            applyBlockEffect({ effect, actor, transaction })
        )
    ).rejects.toMatchObject({ code: 'PRECONDITION_CHANGED', status: 409 });
    await block.reload();
    expect([block.notification_mode, block.lock_policy, block.version]).toEqual(
        ['default', 'protected', 1]
    );
});

test('apply fails closed when a same-version block becomes planner-invisible', async () => {
    const owner = await createPlannerOwner({
        email: 'block-apply-invisible@example.com',
        uid: 'owner-block-apply-invisible',
    });
    const task = await createPlannerTask(owner, {
        uid: 'native-task-for-apply-invisible',
    });
    const block = await createPlannerBlock(owner, task, {
        uid: blockUid(798),
        notification_mode: 'default',
        version: 1,
    });
    const actor = actorFor(owner);
    const [effect] = await sequelize.transaction((transaction) =>
        previewBlockOperation({
            operation: {
                type: 'block_notification',
                uid: block.uid,
                expected_version: 1,
                notification_mode: 'muted',
            },
            actor,
            transaction,
            transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
            ownerTimeZone: owner.timezone,
        })
    );
    await Task.update({ habit_mode: true }, { where: { id: task.id } });

    await expect(
        sequelize.transaction((transaction) =>
            applyBlockEffect({ effect, actor, transaction })
        )
    ).rejects.toMatchObject({ code: 'PRECONDITION_CHANGED', status: 409 });
    await block.reload();
    expect([block.notification_mode, block.version]).toEqual(['default', 1]);
});

test('an exact outcome no-op is elided before the outcome clock decision', async () => {
    const owner = await createPlannerOwner({
        email: 'block-outcome-noop@example.com',
        uid: 'owner-block-outcome-noop',
    });
    const task = await createPlannerTask(owner, {
        uid: 'native-task-for-outcome-noop',
    });
    const block = await createPlannerBlock(owner, task, {
        uid: '10000000-0000-4000-8000-000000000017',
        start_at: '2026-09-02T08:00:00.000Z',
        end_at: '2026-09-02T08:30:00.000Z',
        lock_policy: 'locked',
        outcome: null,
        version: 3,
    });
    const actor = actorFor(owner);

    const effects = await sequelize.transaction((transaction) =>
        previewBlockOperation({
            operation: {
                type: 'block_outcome',
                uid: block.uid,
                expected_version: 3,
                outcome: null,
            },
            actor,
            transaction,
            transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
            ownerTimeZone: owner.timezone,
        })
    );

    expect(effects).toEqual([]);
    await block.reload();
    expect([block.outcome, block.version]).toEqual([null, 3]);
});

test('cancels a block and clears factual/reminder state in one version', async () => {
    const owner = await createPlannerOwner({
        email: 'block-cancel@example.com',
        uid: 'owner-block-cancel',
    });
    const task = await createPlannerTask(owner, {
        uid: 'native-task-for-block-cancel',
    });
    const block = await createPlannerBlock(owner, task, {
        uid: '10000000-0000-4000-8000-000000000018',
        outcome: 'done',
        reminder_for_start_at: new Date('2026-09-02T08:00:00.000Z'),
        reminder_due_at: new Date('2026-09-02T07:50:00.000Z'),
        reminder_status: 'pending',
        version: 3,
    });
    const actor = actorFor(owner);
    const transactionNowMs = Date.parse('2026-09-01T08:00:00.000Z');

    await sequelize.transaction(async (transaction) => {
        const symbolic = await previewBlockOperation({
            operation: {
                type: 'block_cancel',
                uid: block.uid,
                expected_version: 3,
            },
            actor,
            transaction,
            transactionNowMs,
            ownerTimeZone: owner.timezone,
        });
        const [effect] = materializeApplyTimestamps({
            effects: symbolic,
            transactionNowMs,
        });
        await applyBlockEffect({ effect, actor, transaction });
    });

    await block.reload();
    expect(block).toMatchObject({
        state: 'cancelled',
        outcome: null,
        reminder_for_start_at: null,
        reminder_due_at: null,
        reminder_status: 'not_eligible',
        reminder_attempt_id: null,
        reminder_attempting_at: null,
        reminder_attempted_at: null,
        reminder_failure_reason: null,
        version: 4,
    });
    expect(block.cancelled_at.toISOString()).toBe('2026-09-01T08:00:00.000Z');
});

test('apply rejects a symbolic cancellation effect without writing', async () => {
    const owner = await createPlannerOwner({
        email: 'block-symbolic-apply@example.com',
        uid: 'owner-block-symbolic-apply',
    });
    const task = await createPlannerTask(owner, {
        uid: 'native-task-for-symbolic-apply',
    });
    const block = await createPlannerBlock(owner, task, {
        uid: blockUid(799),
        state: 'scheduled',
        version: 1,
    });
    const actor = actorFor(owner);

    await expect(
        sequelize.transaction(async (transaction) => {
            const [symbolic] = await previewBlockOperation({
                operation: {
                    type: 'block_cancel',
                    uid: block.uid,
                    expected_version: 1,
                },
                actor,
                transaction,
                transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
                ownerTimeZone: owner.timezone,
            });
            await applyBlockEffect({ effect: symbolic, actor, transaction });
        })
    ).rejects.toMatchObject({ code: 'UNMATERIALIZED_EFFECT' });
    await block.reload();
    expect([block.state, block.version]).toEqual(['scheduled', 1]);
});

test('apply rejects an effect patch with non-operation fields before writing', async () => {
    const owner = await createPlannerOwner({
        email: 'block-closed-patch@example.com',
        uid: 'owner-block-closed-patch',
    });
    const task = await createPlannerTask(owner, {
        uid: 'native-task-for-closed-patch',
    });
    const block = await createPlannerBlock(owner, task, {
        uid: '10000000-0000-4000-8000-000000000019',
        start_at: '2026-09-02T08:00:00.000Z',
        end_at: '2026-09-02T08:30:00.000Z',
    });
    const actor = actorFor(owner);

    await expect(
        sequelize.transaction(async (transaction) => {
            const [valid] = await previewBlockOperation({
                operation: {
                    type: 'block_move',
                    uid: block.uid,
                    expected_version: 1,
                    start_at: '2026-09-02T09:00:00.000Z',
                    end_at: '2026-09-02T09:30:00.000Z',
                },
                actor,
                transaction,
                transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
                ownerTimeZone: owner.timezone,
            });
            await applyBlockEffect({
                effect: {
                    ...valid,
                    after: {
                        ...valid.after,
                        task_id: 999999,
                        created_at: '2020-01-01T00:00:00.000Z',
                    },
                },
                actor,
                transaction,
            });
        })
    ).rejects.toMatchObject({ code: 'INVALID_EFFECT' });

    await block.reload();
    expect([
        block.start_at.toISOString(),
        block.end_at.toISOString(),
        block.version,
    ]).toEqual(['2026-09-02T08:00:00.000Z', '2026-09-02T08:30:00.000Z', 1]);
});

test.each([
    [
        'non-whole-minute',
        '2026-09-02T09:00:30.000Z',
        '2026-09-02T09:30:30.000Z',
        'BLOCK_NOT_WHOLE_MINUTE',
    ],
    [
        'overnight',
        '2026-09-02T20:30:00.000Z',
        '2026-09-02T21:30:00.000Z',
        'OVERNIGHT_BLOCK',
    ],
    [
        'longer-than-24-hours',
        '2026-09-02T08:00:00.000Z',
        '2026-09-03T08:01:00.000Z',
        'INVALID_BLOCK_DURATION',
    ],
])(
    'apply rejects a forged %s interval before CAS',
    async (_label, startAt, endAt, expectedCode) => {
        const owner = await createPlannerOwner({
            email: `block-forged-interval-${expectedCode}@example.com`,
            uid: `owner-block-forged-interval-${expectedCode}`,
        });
        const task = await createPlannerTask(owner, {
            uid: `native-task-forged-interval-${expectedCode}`,
        });
        const block = await createPlannerBlock(owner, task, {
            uid: blockUid(
                810 +
                    [
                        'BLOCK_NOT_WHOLE_MINUTE',
                        'OVERNIGHT_BLOCK',
                        'INVALID_BLOCK_DURATION',
                    ].indexOf(expectedCode)
            ),
            start_at: '2026-09-02T08:00:00.000Z',
            end_at: '2026-09-02T08:30:00.000Z',
            version: 1,
        });
        const actor = actorFor(owner);
        const [valid] = await sequelize.transaction((transaction) =>
            previewBlockOperation({
                operation: {
                    type: 'block_move',
                    uid: block.uid,
                    expected_version: 1,
                    start_at: '2026-09-02T09:00:00.000Z',
                    end_at: '2026-09-02T09:30:00.000Z',
                },
                actor,
                transaction,
                transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
                ownerTimeZone: owner.timezone,
            })
        );
        const forged = {
            ...valid,
            after: { ...valid.after, start_at: startAt, end_at: endAt },
        };

        await expect(
            sequelize.transaction((transaction) =>
                applyBlockEffect({ effect: forged, actor, transaction })
            )
        ).rejects.toMatchObject({ code: expectedCode });
        await block.reload();
        expect([
            block.start_at.toISOString(),
            block.end_at.toISOString(),
            block.version,
        ]).toEqual(['2026-09-02T08:00:00.000Z', '2026-09-02T08:30:00.000Z', 1]);
    }
);

test('apply snapshots hostile effect descriptors without invoking accessors', async () => {
    const owner = await createPlannerOwner({
        email: 'block-hostile-effect@example.com',
        uid: 'owner-block-hostile-effect',
    });
    const task = await createPlannerTask(owner, {
        uid: 'native-task-for-hostile-effect',
    });
    const block = await createPlannerBlock(owner, task, {
        uid: blockUid(800),
        version: 1,
    });
    let accessorCalls = 0;
    const hostileEffect = {
        type: 'block_move',
        target_type: 'schedule_block',
        uid: block.uid,
        expected_version: 1,
        before: null,
    };
    Object.defineProperty(hostileEffect, 'after', {
        enumerable: true,
        get() {
            accessorCalls += 1;
            throw new Error('ACCESSOR_MUST_NOT_RUN');
        },
    });

    await expect(
        sequelize.transaction((transaction) =>
            applyBlockEffect({
                effect: hostileEffect,
                actor: actorFor(owner),
                transaction,
            })
        )
    ).rejects.toMatchObject({ code: 'INVALID_EFFECT' });
    expect(accessorCalls).toBe(0);
    await block.reload();
    expect(block.version).toBe(1);
});

test('apply rechecks persisted state for a forged existing-row effect', async () => {
    const owner = await createPlannerOwner({
        email: 'block-forged-state@example.com',
        uid: 'owner-block-forged-state',
    });
    const task = await createPlannerTask(owner, {
        uid: 'native-task-for-forged-state',
    });
    const block = await createPlannerBlock(owner, task, {
        uid: blockUid(813),
        start_at: '2026-09-02T08:00:00.000Z',
        end_at: '2026-09-02T08:30:00.000Z',
        state: 'cancelled',
        cancelled_at: new Date('2026-09-01T08:00:00.000Z'),
        reminder_status: 'not_eligible',
        version: 1,
    });
    const actor = actorFor(owner);
    const [notification] = await sequelize.transaction((transaction) =>
        previewBlockOperation({
            operation: {
                type: 'block_notification',
                uid: block.uid,
                expected_version: 1,
                notification_mode: 'muted',
            },
            actor,
            transaction,
            transactionNowMs: Date.parse('2026-09-03T08:00:00.000Z'),
            ownerTimeZone: owner.timezone,
        })
    );
    const forged = {
        ...notification,
        type: 'block_move',
        after: {
            start_at: '2026-09-02T09:00:00.000Z',
            end_at: '2026-09-02T09:30:00.000Z',
            reminder_for_start_at: null,
            reminder_due_at: null,
            reminder_status: 'not_eligible',
            reminder_attempt_id: null,
            reminder_attempting_at: null,
            reminder_attempted_at: null,
            reminder_failure_reason: null,
        },
    };

    await expect(
        sequelize.transaction((transaction) =>
            applyBlockEffect({ effect: forged, actor, transaction })
        )
    ).rejects.toMatchObject({ code: 'INVALID_BLOCK_STATE' });
    await block.reload();
    expect([
        block.start_at.toISOString(),
        block.end_at.toISOString(),
        block.state,
        block.version,
    ]).toEqual([
        '2026-09-02T08:00:00.000Z',
        '2026-09-02T08:30:00.000Z',
        'cancelled',
        1,
    ]);
});

test('apply rechecks the persisted lock for a forged scheduling effect', async () => {
    const owner = await createPlannerOwner({
        email: 'block-forged-lock@example.com',
        uid: 'owner-block-forged-lock',
    });
    const task = await createPlannerTask(owner, {
        uid: 'native-task-for-forged-lock',
    });
    const block = await createPlannerBlock(owner, task, {
        uid: blockUid(814),
        start_at: '2026-09-02T08:00:00.000Z',
        end_at: '2026-09-02T08:30:00.000Z',
        lock_policy: 'flexible',
        version: 1,
    });
    const actor = actorFor(owner);
    const [valid] = await sequelize.transaction((transaction) =>
        previewBlockOperation({
            operation: {
                type: 'block_move',
                uid: block.uid,
                expected_version: 1,
                start_at: '2026-09-02T09:00:00.000Z',
                end_at: '2026-09-02T09:30:00.000Z',
            },
            actor,
            transaction,
            transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
            ownerTimeZone: owner.timezone,
        })
    );
    await ScheduleBlock.update(
        { lock_policy: 'locked' },
        { where: { id: block.id } }
    );
    const forged = {
        ...valid,
        before: { ...valid.before, lock_policy: 'locked' },
    };

    await expect(
        sequelize.transaction((transaction) =>
            applyBlockEffect({ effect: forged, actor, transaction })
        )
    ).rejects.toMatchObject({ code: 'LOCKED_BY_POLICY' });
    await block.reload();
    expect([
        block.start_at.toISOString(),
        block.end_at.toISOString(),
        block.lock_policy,
        block.version,
    ]).toEqual([
        '2026-09-02T08:00:00.000Z',
        '2026-09-02T08:30:00.000Z',
        'locked',
        1,
    ]);
});
