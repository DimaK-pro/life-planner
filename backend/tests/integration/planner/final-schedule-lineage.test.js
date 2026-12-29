'use strict';

const {
    sequelize,
    Task,
    ScheduleBlock,
    TaskEvent,
    Action,
} = require('../../../models');
const {
    APPLY_TRANSACTION_TIME_V1,
} = require('../../../modules/planner/domain/effect-timestamps');
const {
    assertFinalSchedule,
} = require('../../../modules/planner/services/plannerService');
const {
    createPlannerOwner,
    createPlannerTask,
    createPlannerProject,
    createPlannerGoal,
    createPlannerArea,
    createPlannerBlock,
} = require('../../helpers/plannerTestUtils');

const OPERATIONS = Object.freeze([
    'block_create',
    'block_move',
    'block_resize',
    'block_restore',
]);
const BARRIERS = Object.freeze([
    Object.freeze({
        key: 'ancestor',
        targetType: 'task',
        failureCode: 'TASK_NOT_SCHEDULABLE',
    }),
    Object.freeze({
        key: 'project',
        targetType: 'project',
        failureCode: 'TASK_NOT_SCHEDULABLE',
    }),
    Object.freeze({
        key: 'goal',
        targetType: 'goal',
        failureCode: 'TASK_NOT_SCHEDULABLE',
    }),
    Object.freeze({
        key: 'area',
        targetType: 'area',
        failureCode: 'TASK_NOT_SCHEDULABLE',
    }),
]);
const CASES = BARRIERS.flatMap((barrier) =>
    OPERATIONS.map((operation) => ({ barrier, operation }))
);
const uid = (number) =>
    `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const iso = (value) =>
    value === null || value === undefined
        ? null
        : new Date(value).toISOString();

function reminderPatch(startAt) {
    return {
        reminder_for_start_at: startAt,
        reminder_due_at: new Date(Date.parse(startAt) - 600000).toISOString(),
        reminder_status: 'pending',
        reminder_attempt_id: null,
        reminder_attempting_at: null,
        reminder_attempted_at: null,
        reminder_failure_reason: null,
    };
}

function emptyReminderPatch() {
    return {
        reminder_for_start_at: null,
        reminder_due_at: null,
        reminder_status: 'not_eligible',
        reminder_attempt_id: null,
        reminder_attempting_at: null,
        reminder_attempted_at: null,
        reminder_failure_reason: null,
    };
}

async function createLineageFixture(owner, seed, operation, uidOffset) {
    const base = 2400 + uidOffset + seed * 10;
    const day = String(seed).padStart(2, '0');
    const area = await createPlannerArea(owner, {
        uid: uid(base),
        name: `Area ${seed}`,
    });
    const goal = await createPlannerGoal(owner, {
        uid: uid(base + 1),
        title: `Goal ${seed}`,
        area_id: area.id,
    });
    const project = await createPlannerProject(owner, {
        uid: uid(base + 2),
        name: `Project ${seed}`,
        goal_id: goal.id,
        area_id: area.id,
    });
    const ancestor = await createPlannerTask(owner, {
        uid: uid(base + 3),
        name: `Ancestor ${seed}`,
        status: Task.STATUS.NOT_STARTED,
        planner_revision: 1,
    });
    const task = await createPlannerTask(owner, {
        uid: uid(base + 4),
        name: `Task ${seed}`,
        status: Task.STATUS.PLANNED,
        parent_task_id: ancestor.id,
        project_id: project.id,
        planner_revision: 1,
    });
    const startAt = `2026-09-${day}T08:00:00.000Z`;
    const endAt = `2026-09-${day}T08:30:00.000Z`;
    const block =
        operation === 'block_create'
            ? null
            : await createPlannerBlock(owner, task, {
                  uid: uid(base + 5),
                  start_at: startAt,
                  end_at: endAt,
                  state:
                      operation === 'block_restore' ? 'cancelled' : 'scheduled',
                  cancelled_at:
                      operation === 'block_restore'
                          ? new Date(`2026-09-${day}T07:00:00.000Z`)
                          : null,
                  version: 1,
              });
    return {
        day,
        area,
        goal,
        project,
        ancestor,
        task,
        block,
        startAt,
        endAt,
        createUid: uid(base + 6),
    };
}

function blockBefore(fixture, operation) {
    return {
        task_uid: fixture.task.uid,
        kind: 'task',
        start_at: fixture.startAt,
        end_at: fixture.endAt,
        state: operation === 'block_restore' ? 'cancelled' : 'scheduled',
        outcome: null,
        lock_policy: 'flexible',
        notification_mode: 'default',
        ...emptyReminderPatch(),
        cancelled_at:
            operation === 'block_restore'
                ? `2026-09-${fixture.day}T07:00:00.000Z`
                : null,
    };
}

function schedulingEffect(fixture, operation) {
    const blockUid =
        operation === 'block_create' ? fixture.createUid : fixture.block.uid;
    const common = {
        type: operation,
        target_type: 'schedule_block',
        uid: blockUid,
        expected_version: operation === 'block_create' ? null : 1,
        before:
            operation === 'block_create'
                ? null
                : blockBefore(fixture, operation),
    };
    if (operation === 'block_create') {
        const startAt = `2026-09-${fixture.day}T12:00:00.000Z`;
        return {
            ...common,
            after: {
                task_uid: fixture.task.uid,
                recurrence_instance_key: null,
                kind: 'task',
                start_at: startAt,
                end_at: `2026-09-${fixture.day}T12:30:00.000Z`,
                state: 'scheduled',
                outcome: null,
                lock_policy: 'flexible',
                notification_mode: 'default',
                ...reminderPatch(startAt),
                cancelled_at: null,
            },
        };
    }
    if (operation === 'block_move') {
        const startAt = `2026-09-${fixture.day}T10:00:00.000Z`;
        return {
            ...common,
            after: {
                start_at: startAt,
                end_at: `2026-09-${fixture.day}T10:30:00.000Z`,
                ...reminderPatch(startAt),
            },
        };
    }
    if (operation === 'block_resize') {
        return {
            ...common,
            after: {
                start_at: fixture.startAt,
                end_at: `2026-09-${fixture.day}T09:00:00.000Z`,
                ...reminderPatch(fixture.startAt),
            },
        };
    }
    return {
        ...common,
        after: {
            state: 'scheduled',
            cancelled_at: null,
            outcome: null,
            ...reminderPatch(fixture.startAt),
        },
    };
}

function taskSnapshot(task, archivedAt) {
    return {
        name: task.name,
        note: task.note ?? null,
        priority: task.priority ?? null,
        due_date: iso(task.due_date),
        defer_until: iso(task.defer_until),
        estimated_minutes: task.estimated_minutes ?? null,
        status: Number(task.status),
        completed_at: iso(task.completed_at),
        archived_at: archivedAt,
        parent_task_uid: null,
        project_uid: null,
        goal_uid: null,
        area_uid: null,
        tag_names: [],
        planner_revision: Number(task.planner_revision),
    };
}

function lifecycleEffect(fixture, barrier, archivedAt) {
    const row = fixture[barrier.key];
    const beforeArchivedAt = iso(row.archived_at);
    if (barrier.targetType === 'task') {
        return {
            type: 'task_lifecycle',
            target_type: 'task',
            uid: row.uid,
            expected_revision: Number(row.planner_revision),
            expected_version: null,
            before: taskSnapshot(row, beforeArchivedAt),
            after: taskSnapshot(row, archivedAt),
        };
    }
    return {
        type: `${barrier.targetType}_lifecycle`,
        target_type: barrier.targetType,
        uid: row.uid,
        expected_revision: null,
        expected_version: null,
        before: { archived_at: beforeArchivedAt },
        after: { archived_at: archivedAt },
    };
}

async function immutableSnapshot(owner) {
    const [tasks, blocks, events, receipts] = await Promise.all([
        Task.findAll({
            where: { user_id: owner.id },
            order: [['uid', 'ASC']],
            raw: true,
        }),
        ScheduleBlock.findAll({
            where: { user_id: owner.id },
            order: [['uid', 'ASC']],
            raw: true,
        }),
        TaskEvent.findAll({
            where: { user_id: owner.id },
            order: [['id', 'ASC']],
            raw: true,
        }),
        Action.findAll({
            where: {
                actor_user_id: owner.id,
                resource_type: 'life_planner_receipt',
            },
            order: [['id', 'ASC']],
            raw: true,
        }),
    ]);
    return JSON.parse(JSON.stringify({ tasks, blocks, events, receipts }));
}

async function makeFixtures(owner, uidOffset) {
    const fixtures = [];
    for (let index = 0; index < CASES.length; index += 1) {
        fixtures.push({
            ...CASES[index],
            fixture: await createLineageFixture(
                owner,
                index + 1,
                CASES[index].operation,
                uidOffset
            ),
        });
    }
    return fixtures;
}

async function checkFinal(owner, effects) {
    return sequelize.transaction((transaction) =>
        assertFinalSchedule({ ownerUserId: owner.id, effects, transaction })
    );
}

test('persisted archived ancestor and scopes reject every scheduling mutation without writes', async () => {
    const owner = await createPlannerOwner({
        email: 'final-lineage-direct@example.com',
        uid: 'final-lineage-direct-owner',
    });
    const fixtures = await makeFixtures(owner, 0);
    for (const { barrier, fixture } of fixtures) {
        await fixture[barrier.key].update({
            archived_at: new Date('2026-08-01T00:00:00.000Z'),
        });
    }
    const before = await immutableSnapshot(owner);
    for (const { barrier, operation, fixture } of fixtures) {
        await expect(
            checkFinal(owner, [schedulingEffect(fixture, operation)])
        ).rejects.toMatchObject({ code: barrier.failureCode });
    }
    expect(await immutableSnapshot(owner)).toEqual(before);
});

test('same-batch ancestor and scope archive rejects all scheduling mutations in either order', async () => {
    const owner = await createPlannerOwner({
        email: 'final-lineage-archive@example.com',
        uid: 'final-lineage-archive-owner',
    });
    const fixtures = await makeFixtures(owner, 1000);
    const before = await immutableSnapshot(owner);
    for (const { barrier, operation, fixture } of fixtures) {
        const archive = lifecycleEffect(
            fixture,
            barrier,
            APPLY_TRANSACTION_TIME_V1
        );
        const schedule = schedulingEffect(fixture, operation);
        for (const effects of [
            [archive, schedule],
            [schedule, archive],
        ]) {
            let failure;
            try {
                await checkFinal(owner, effects);
            } catch (error) {
                failure = error;
            }
            if (failure?.code !== barrier.failureCode) throw failure;
        }
    }
    expect(await immutableSnapshot(owner)).toEqual(before);
});

test('same-batch ancestor and scope reactivation admits every scheduling mutation in either order', async () => {
    const owner = await createPlannerOwner({
        email: 'final-lineage-reactivate@example.com',
        uid: 'final-lineage-reactivate-owner',
    });
    const fixtures = await makeFixtures(owner, 2000);
    for (const { barrier, fixture } of fixtures) {
        await fixture[barrier.key].update({
            archived_at: new Date('2026-08-01T00:00:00.000Z'),
        });
        await fixture[barrier.key].reload();
    }
    const before = await immutableSnapshot(owner);
    for (const { barrier, operation, fixture } of fixtures) {
        const reactivate = lifecycleEffect(fixture, barrier, null);
        const schedule = schedulingEffect(fixture, operation);
        for (const effects of [
            [reactivate, schedule],
            [schedule, reactivate],
        ]) {
            await expect(checkFinal(owner, effects)).resolves.toEqual(
                expect.any(Array)
            );
        }
    }
    expect(await immutableSnapshot(owner)).toEqual(before);
});

function standaloneCreateEffect(taskUid, blockUid, startAt, endAt) {
    return {
        type: 'block_create',
        target_type: 'schedule_block',
        uid: blockUid,
        expected_version: null,
        before: null,
        after: {
            task_uid: taskUid,
            recurrence_instance_key: null,
            kind: 'task',
            start_at: startAt,
            end_at: endAt,
            state: 'scheduled',
            outcome: null,
            lock_policy: 'flexible',
            notification_mode: 'default',
            ...reminderPatch(startAt),
            cancelled_at: null,
        },
    };
}

test('direct Task barriers fail while a terminal unarchived ancestor remains schedulable', async () => {
    const owner = await createPlannerOwner({
        email: 'final-direct-task-state@example.com',
        uid: 'final-direct-task-state-owner',
    });
    const terminalAncestor = await createPlannerTask(owner, {
        uid: uid(6001),
        status: Task.STATUS.DONE,
        completed_at: new Date('2026-08-01T10:00:00.000Z'),
    });
    const activeChild = await createPlannerTask(owner, {
        uid: uid(6002),
        status: Task.STATUS.NOT_STARTED,
        parent_task_id: terminalAncestor.id,
    });
    const terminalTask = await createPlannerTask(owner, {
        uid: uid(6003),
        status: Task.STATUS.CANCELLED,
    });
    const archivedTask = await createPlannerTask(owner, {
        uid: uid(6004),
        status: Task.STATUS.NOT_STARTED,
        archived_at: new Date('2026-08-01T00:00:00.000Z'),
    });
    const allowed = standaloneCreateEffect(
        activeChild.uid,
        uid(6005),
        '2026-09-20T08:00:00.000Z',
        '2026-09-20T08:30:00.000Z'
    );
    const result = await checkFinal(owner, [allowed]);
    expect(result).toEqual([
        {
            uid: uid(6005),
            start_at: '2026-09-20T08:00:00.000Z',
            end_at: '2026-09-20T08:30:00.000Z',
        },
    ]);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result[0])).toBe(true);

    for (const [task, blockUid] of [
        [terminalTask, uid(6006)],
        [archivedTask, uid(6007)],
    ]) {
        await expect(
            checkFinal(owner, [
                standaloneCreateEffect(
                    task.uid,
                    blockUid,
                    '2026-09-21T08:00:00.000Z',
                    '2026-09-21T08:30:00.000Z'
                ),
            ])
        ).rejects.toMatchObject({ code: 'TASK_NOT_SCHEDULABLE' });
    }
});

test('Habit and template lineage fail closed, including a same-batch Habit Task effect', async () => {
    const owner = await createPlannerOwner({
        email: 'final-habit-template@example.com',
        uid: 'final-habit-template-owner',
    });
    const habit = await createPlannerTask(owner, {
        uid: uid(6010),
        habit_mode: true,
        planner_revision: 1,
    });
    const habitSchedule = standaloneCreateEffect(
        habit.uid,
        uid(6011),
        '2026-09-22T08:00:00.000Z',
        '2026-09-22T08:30:00.000Z'
    );
    await expect(checkFinal(owner, [habitSchedule])).rejects.toMatchObject({
        code: 'TASK_NOT_SCHEDULABLE',
    });
    const beforeHabit = taskSnapshot(habit, null);
    const habitEffect = {
        type: 'task_update',
        target_type: 'task',
        uid: habit.uid,
        expected_revision: 1,
        expected_version: null,
        before: beforeHabit,
        after: { ...beforeHabit, name: 'Forged ordinary Task' },
    };
    for (const effects of [
        [habitEffect, habitSchedule],
        [habitSchedule, habitEffect],
    ]) {
        await expect(checkFinal(owner, effects)).rejects.toMatchObject({
            code: 'PRECONDITION_CHANGED',
        });
    }

    const template = await createPlannerProject(owner, {
        uid: uid(6012),
        is_template: true,
    });
    const task = await createPlannerTask(owner, {
        uid: uid(6013),
        project_id: template.id,
    });
    await expect(
        checkFinal(owner, [
            standaloneCreateEffect(
                task.uid,
                uid(6014),
                '2026-09-23T08:00:00.000Z',
                '2026-09-23T08:30:00.000Z'
            ),
        ])
    ).rejects.toMatchObject({ code: 'TASK_NOT_SCHEDULABLE' });
});

test('missing and cross-owner parent links fail closed', async () => {
    const owner = await createPlannerOwner({
        email: 'final-missing-link@example.com',
        uid: 'final-missing-link-owner',
    });
    const foreignOwner = await createPlannerOwner({
        email: 'final-foreign-link@example.com',
        uid: 'final-foreign-link-owner',
    });
    const foreignParent = await createPlannerTask(foreignOwner, {
        uid: uid(6020),
    });
    const crossOwner = await createPlannerTask(owner, {
        uid: uid(6021),
        parent_task_id: foreignParent.id,
    });
    const missing = await createPlannerTask(owner, {
        uid: uid(6022),
    });
    await expect(
        checkFinal(owner, [
            standaloneCreateEffect(
                crossOwner.uid,
                uid(6023),
                '2026-09-24T08:00:00.000Z',
                '2026-09-24T08:30:00.000Z'
            ),
        ])
    ).rejects.toMatchObject({ code: 'INVALID_LINEAGE' });

    const before = taskSnapshot(missing, null);
    const missingParentEffect = {
        type: 'task_update',
        target_type: 'task',
        uid: missing.uid,
        expected_revision: 1,
        expected_version: null,
        before,
        after: { ...before, parent_task_uid: 'missing-parent-task' },
    };
    await expect(
        checkFinal(owner, [
            missingParentEffect,
            standaloneCreateEffect(
                missing.uid,
                uid(6024),
                '2026-09-24T09:00:00.000Z',
                '2026-09-24T09:30:00.000Z'
            ),
        ])
    ).rejects.toMatchObject({ code: 'INVALID_LINEAGE' });
});

test.each([
    ['task', 'task_update', 422],
    ['project', 'project_lifecycle', 422],
    ['schedule_block', 'block_retained', 409],
])(
    'duplicate %s targets reject before overlay',
    async (targetType, type, status) => {
        const owner = await createPlannerOwner({
            email: `final-duplicate-${targetType}@example.com`,
            uid: `final-duplicate-${targetType}-owner`,
        });
        const duplicateUid = uid(
            targetType === 'task'
                ? 6030
                : targetType === 'project'
                  ? 6031
                  : 6032
        );
        const effect = { type, target_type: targetType, uid: duplicateUid };
        const modelRead = jest.spyOn(Task, 'findAll');
        await expect(
            checkFinal(owner, [effect, { ...effect }])
        ).rejects.toMatchObject({ status });
        expect(modelRead).not.toHaveBeenCalled();
        modelRead.mockRestore();
    }
);

test('untouched historical scheduled blocks remain readable on a terminal Task', async () => {
    const owner = await createPlannerOwner({
        email: 'final-historical-terminal@example.com',
        uid: 'final-historical-terminal-owner',
    });
    const task = await createPlannerTask(owner, {
        uid: uid(6040),
        status: Task.STATUS.DONE,
        completed_at: new Date('2026-08-01T10:00:00.000Z'),
    });
    const block = await createPlannerBlock(owner, task, {
        uid: uid(6041),
        start_at: '2026-09-25T08:00:00.000Z',
        end_at: '2026-09-25T08:30:00.000Z',
        lock_policy: 'locked',
    });

    await expect(checkFinal(owner, [])).resolves.toEqual([
        {
            uid: block.uid,
            start_at: '2026-09-25T08:00:00.000Z',
            end_at: '2026-09-25T08:30:00.000Z',
        },
    ]);
});

test.each([
    [
        'partial create',
        (taskUid, blockUid) => ({
            type: 'block_create',
            target_type: 'schedule_block',
            uid: blockUid,
            expected_version: null,
            before: null,
            after: { state: 'cancelled' },
        }),
    ],
    [
        'move injecting final identity and state',
        (taskUid, blockUid) => ({
            type: 'block_move',
            target_type: 'schedule_block',
            uid: blockUid,
            expected_version: 1,
            before: {
                task_uid: taskUid,
                kind: 'task',
                start_at: '2026-09-26T08:00:00.000Z',
                end_at: '2026-09-26T08:30:00.000Z',
                state: 'scheduled',
                outcome: null,
                lock_policy: 'flexible',
                notification_mode: 'default',
                ...emptyReminderPatch(),
                cancelled_at: null,
            },
            after: {
                start_at: '2026-09-26T09:00:00.000Z',
                end_at: '2026-09-26T09:30:00.000Z',
                ...reminderPatch('2026-09-26T09:00:00.000Z'),
                task_uid: uid(6052),
                state: 'cancelled',
            },
        }),
    ],
    [
        'partial restore',
        (taskUid, blockUid) => ({
            type: 'block_restore',
            target_type: 'schedule_block',
            uid: blockUid,
            expected_version: 1,
            before: {
                task_uid: taskUid,
                kind: 'task',
                start_at: '2026-09-26T10:00:00.000Z',
                end_at: '2026-09-26T10:30:00.000Z',
                state: 'cancelled',
                outcome: null,
                lock_policy: 'flexible',
                notification_mode: 'default',
                ...emptyReminderPatch(),
                cancelled_at: '2026-09-26T09:00:00.000Z',
            },
            after: { state: 'scheduled' },
        }),
    ],
    [
        'create with an extra after key',
        (taskUid, blockUid) => ({
            ...standaloneCreateEffect(
                taskUid,
                blockUid,
                '2026-09-26T12:00:00.000Z',
                '2026-09-26T12:30:00.000Z'
            ),
            after: {
                ...standaloneCreateEffect(
                    taskUid,
                    blockUid,
                    '2026-09-26T12:00:00.000Z',
                    '2026-09-26T12:30:00.000Z'
                ).after,
                injected: true,
            },
        }),
    ],
])(
    'rejects malformed direct %s effects before ORM reads',
    async (_label, build) => {
        const owner = await createPlannerOwner({
            email: `final-malformed-${_label.replaceAll(' ', '-')}@example.com`,
            uid: `final-malformed-${_label.replaceAll(' ', '-')}-owner`,
        });
        const taskRead = jest.spyOn(Task, 'findAll');
        await expect(
            checkFinal(owner, [build(uid(6050), uid(6051))])
        ).rejects.toMatchObject({
            status: 422,
            code: 'INVALID_FINAL_SCHEDULE',
        });
        expect(taskRead).not.toHaveBeenCalled();
        taskRead.mockRestore();
    }
);
