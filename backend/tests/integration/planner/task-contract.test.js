'use strict';

const { UniqueConstraintError } = require('sequelize');
const { sequelize, Task, Tag, TaskEvent, Action } = require('../../../models');
const {
    normalizePlannerTagNames,
    resolvePlannerTags,
    previewTaskOperation,
    applyTaskEffects,
} = require('../../../modules/planner/services/taskOperationService');
const {
    createPlannerOwner,
    createPlannerTask,
    createPlannerProject,
    createPlannerGoal,
    createPlannerArea,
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

async function previewAndApply({ operation, actor, transactionNowMs }) {
    return sequelize.transaction(async (transaction) => {
        const preview = await previewTaskOperation({
            operation,
            actor,
            transaction,
            transactionNowMs,
        });
        return applyTaskEffects({
            effects: preview.effects,
            actor,
            transaction,
        });
    });
}

test('creates one ordinary owner Task and one TaskEvent', async () => {
    const owner = await createPlannerOwner({
        email: 'task-create-slice@example.com',
        uid: 'owner-task-create-slice',
    });
    const actor = actorFor(owner);
    const uid = '20000000-0000-4000-8000-000000000001';

    await sequelize.transaction(async (transaction) => {
        const preview = await previewTaskOperation({
            operation: {
                type: 'task_create',
                uid,
                expected_absent: true,
                name: 'First planner task',
            },
            actor,
            transaction,
            transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
        });
        expect(preview.protectedOptions).toEqual({});
        await applyTaskEffects({
            effects: preview.effects,
            actor,
            transaction,
        });
    });

    const created = await Task.findOne({ where: { uid } });
    expect(created).toMatchObject({
        name: 'First planner task',
        user_id: owner.id,
        status: Task.STATUS.NOT_STARTED,
        habit_mode: false,
        completion_based: false,
        planner_revision: 1,
    });
    const [event] = await TaskEvent.findAll({ where: { task_id: created.id } });
    expect(event).toMatchObject({
        event_type: 'created',
        metadata: { source: 'life_planner', operation: 'task_create' },
    });
});

test('creates and conditionally updates UID links and tag_names', async () => {
    const owner = await createPlannerOwner({
        email: 'task-contract@example.com',
        uid: 'owner-task-contract',
    });
    const parent = await createPlannerTask(owner, {
        uid: 'native-parent-task-contract',
        name: 'Parent',
    });
    const project = await createPlannerProject(owner, {
        uid: 'native-project-task-contract',
        name: 'Project',
    });
    const goal = await createPlannerGoal(owner, {
        uid: 'native-goal-task-contract',
        title: 'Goal',
    });
    const area = await createPlannerArea(owner, {
        uid: 'native-area-task-contract',
        name: 'Area',
    });
    const actor = actorFor(owner);
    const uid = '20000000-0000-4000-8000-000000000002';

    await previewAndApply({
        operation: {
            type: 'task_create',
            uid,
            expected_absent: true,
            name: 'Draft',
            note: 'Notes',
            priority: 2,
            due_date: '2026-09-05T08:00:00.000Z',
            defer_until: '2026-09-02T08:00:00.000Z',
            estimated_minutes: 45,
            parent_task_uid: parent.uid,
            project_uid: project.uid,
            goal_uid: goal.uid,
            area_uid: area.uid,
            tag_names: ['deep-work', 'writing'],
        },
        actor,
        transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
    });

    const created = await Task.findOne({ where: { uid } });
    expect(created).toMatchObject({
        name: 'Draft',
        note: 'Notes',
        priority: 2,
        estimated_minutes: 45,
        planner_revision: 1,
        habit_mode: false,
        completion_based: false,
        parent_task_id: parent.id,
        project_id: project.id,
        goal_id: goal.id,
        area_id: area.id,
    });
    expect((await created.getTags()).map((tag) => tag.name).sort()).toEqual([
        'deep-work',
        'writing',
    ]);

    await previewAndApply({
        operation: {
            type: 'task_update',
            uid,
            expected_revision: 1,
            name: 'Ready',
            project_uid: null,
            tag_names: ['writing'],
        },
        actor,
        transactionNowMs: Date.parse('2026-09-01T08:01:00.000Z'),
    });
    await created.reload();
    expect(created).toMatchObject({
        name: 'Ready',
        project_id: null,
        planner_revision: 2,
    });
    expect((await created.getTags()).map((tag) => tag.name)).toEqual([
        'writing',
    ]);
    const events = await TaskEvent.findAll({
        where: { task_id: created.id },
        order: [['id', 'ASC']],
    });
    expect(events.map((event) => [event.event_type, event.metadata])).toEqual([
        ['created', { source: 'life_planner', operation: 'task_create' }],
        [
            'status_changed',
            { source: 'life_planner', operation: 'task_update' },
        ],
    ]);
});

test('an unchanged update is an exact no-op and does not rewrite tags', async () => {
    const owner = await createPlannerOwner({
        email: 'task-update-noop@example.com',
        uid: 'owner-task-update-noop',
    });
    const task = await createPlannerTask(owner, {
        uid: 'native-task-update-noop',
        name: 'Same',
        planner_revision: 4,
    });
    const tag = await Tag.create({ user_id: owner.id, name: 'focus' });
    await task.setTags([tag]);
    const setTags = jest.spyOn(Task.prototype, 'setTags');

    const preview = await sequelize.transaction((transaction) =>
        previewTaskOperation({
            operation: {
                type: 'task_update',
                uid: task.uid,
                expected_revision: 4,
                name: 'Same',
                tag_names: ['focus'],
            },
            actor: actorFor(owner),
            transaction,
            transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
        })
    );
    expect(preview).toEqual({ effects: [], protectedOptions: {} });
    expect(setTags).not.toHaveBeenCalled();
    await task.reload();
    expect(task.planner_revision).toBe(4);
    expect(await TaskEvent.count({ where: { task_id: task.id } })).toBe(0);
    setTags.mockRestore();
});

const invalidTaskOperations = [
    [
        'duplicate uid',
        ({ target }) => ({
            type: 'task_create',
            uid: target.uid,
            expected_absent: true,
            name: 'Duplicate',
        }),
        'UID_EXISTS',
    ],
    [
        'stale revision',
        ({ target }) => ({
            type: 'task_update',
            uid: target.uid,
            expected_revision: 99,
            name: 'Stale',
        }),
        'STALE_VERSION',
    ],
    [
        'cross-owner uid',
        ({ foreign }) => ({
            type: 'task_update',
            uid: foreign.uid,
            expected_revision: 1,
            name: 'Foreign',
        }),
        'TASK_NOT_FOUND',
    ],
    [
        'archived uid',
        ({ archived }) => ({
            type: 'task_update',
            uid: archived.uid,
            expected_revision: 1,
            name: 'Archived',
        }),
        'TASK_ARCHIVED',
    ],
    [
        'parent cycle',
        ({ target }) => ({
            type: 'task_update',
            uid: target.uid,
            expected_revision: 1,
            parent_task_uid: target.uid,
        }),
        'INVALID_LINEAGE',
    ],
    [
        'raw Tag IDs',
        ({ target }) => ({
            type: 'task_update',
            uid: target.uid,
            expected_revision: 1,
            tag_ids: [1],
        }),
        'UNKNOWN_FIELD',
    ],
    [
        'unknown Task field',
        ({ target }) => ({
            type: 'task_update',
            uid: target.uid,
            expected_revision: 1,
            user_id: 999,
        }),
        'UNKNOWN_FIELD',
    ],
];

test.each(invalidTaskOperations)(
    '%s rejects with zero writes',
    async (label, makeOperation, errorCode) => {
        const slug = label.replace(/\s+/g, '-');
        const index = invalidTaskOperations.findIndex(
            ([candidate]) => candidate === label
        );
        const owner = await createPlannerOwner({
            email: `reject-${slug}@example.com`,
            uid: `reject-${slug}`,
        });
        const other = await createPlannerOwner({
            email: `reject-other-${slug}@example.com`,
            uid: `reject-other-${slug}`,
        });
        const target = await createPlannerTask(owner, {
            uid: `20000000-0000-4000-8001-${String(index).padStart(12, '0')}`,
            planner_revision: 1,
        });
        const foreign = await createPlannerTask(other, {
            uid: `20000000-0000-4000-8002-${String(index).padStart(12, '0')}`,
            planner_revision: 1,
        });
        const archived = await createPlannerTask(owner, {
            uid: `20000000-0000-4000-8003-${String(index).padStart(12, '0')}`,
            archived_at: new Date('2026-08-01T00:00:00.000Z'),
            planner_revision: 1,
        });
        const models = [Task, Tag, TaskEvent, Action];
        const before = await Promise.all(models.map((model) => model.count()));

        await expect(
            sequelize.transaction((transaction) =>
                previewTaskOperation({
                    operation: makeOperation({ target, foreign, archived }),
                    actor: actorFor(owner),
                    transaction,
                    transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
                })
            )
        ).rejects.toMatchObject({ code: errorCode });
        expect(await Promise.all(models.map((model) => model.count()))).toEqual(
            before
        );
        await Promise.all([
            target.reload(),
            foreign.reload(),
            archived.reload(),
        ]);
        expect([
            target.planner_revision,
            foreign.planner_revision,
            archived.planner_revision,
        ]).toEqual([1, 1, 1]);
    }
);

test('a tag association failure rolls back Task fields and TaskEvent', async () => {
    const owner = await createPlannerOwner({
        email: 'tag-rollback@example.com',
        uid: 'owner-tag-rollback',
    });
    const task = await createPlannerTask(owner, {
        uid: 'native-task-tag-rollback',
        name: 'Before',
        planner_revision: 2,
    });
    const originalSetTags = Task.prototype.setTags;
    Task.prototype.setTags = jest
        .fn()
        .mockRejectedValue(new Error('TAG_WRITE_FAILED'));
    try {
        await expect(
            sequelize.transaction(async (transaction) => {
                const preview = await previewTaskOperation({
                    operation: {
                        type: 'task_update',
                        uid: task.uid,
                        expected_revision: 2,
                        name: 'After',
                        tag_names: ['deep-work'],
                    },
                    actor: actorFor(owner),
                    transaction,
                    transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
                });
                return applyTaskEffects({
                    effects: preview.effects,
                    actor: actorFor(owner),
                    transaction,
                });
            })
        ).rejects.toThrow('TAG_WRITE_FAILED');
    } finally {
        Task.prototype.setTags = originalSetTags;
    }
    await task.reload();
    expect(task.name).toBe('Before');
    expect(task.planner_revision).toBe(2);
    expect(await TaskEvent.count({ where: { task_id: task.id } })).toBe(0);
});

test.each([
    '#',
    '%',
    '&',
    '{',
    '}',
    '\\',
    '<',
    '>',
    '*',
    '?',
    '/',
    '$',
    '!',
    "'",
    '"',
    '@',
    '+',
    '`',
    '|',
    '=',
])('rejects upstream-dangerous tag character %s', async (character) => {
    const findOne = jest.spyOn(Tag, 'findOne');
    await expect(
        resolvePlannerTags({
            ownerUserId: 7,
            tagNames: [`safe${character}bad`],
            transaction: { id: 'tag-tx' },
        })
    ).rejects.toBeDefined();
    expect(findOne).not.toHaveBeenCalled();
    findOne.mockRestore();
});

test('NFC/trim tag normalization deduplicates before owner-scoped reads', async () => {
    const existing = { id: 9, name: 'équipe' };
    const findOne = jest.spyOn(Tag, 'findOne').mockResolvedValue(existing);
    await expect(
        resolvePlannerTags({
            ownerUserId: 7,
            tagNames: ['  e\u0301quipe  ', 'équipe'],
            transaction: { id: 'tag-tx' },
        })
    ).resolves.toEqual([existing]);
    expect(findOne).toHaveBeenCalledTimes(1);
    expect(findOne).toHaveBeenCalledWith({
        where: { user_id: 7, name: 'équipe' },
        transaction: { id: 'tag-tx' },
    });
    findOne.mockRestore();
});

test('tag unique lost-race rereads the same owner/name transactionally', async () => {
    const transaction = { id: 'tag-race-tx' };
    const winner = { id: 10, name: 'focus' };
    const findOne = jest
        .spyOn(Tag, 'findOne')
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(winner);
    const create = jest.spyOn(Tag, 'create').mockRejectedValueOnce(
        new UniqueConstraintError({
            message: 'Validation error',
            errors: [],
        })
    );
    await expect(
        resolvePlannerTags({
            ownerUserId: 7,
            tagNames: ['focus'],
            transaction,
        })
    ).resolves.toEqual([winner]);
    expect(findOne).toHaveBeenNthCalledWith(2, {
        where: { user_id: 7, name: 'focus' },
        transaction,
    });
    create.mockRestore();
    findOne.mockRestore();
});

test('normalizer export remains the exact upstream-backed tag seam', () => {
    expect(normalizePlannerTagNames([' focus ', 'focus'])).toEqual(['focus']);
});

test('preview validates actor before touching hostile transaction or operation', async () => {
    const transaction = {};
    Object.defineProperty(transaction, 'finished', {
        get() {
            throw new Error('TRANSACTION_TOUCHED');
        },
    });
    const operation = {};
    Object.defineProperty(operation, 'type', {
        enumerable: true,
        get() {
            throw new Error('OPERATION_TOUCHED');
        },
    });
    await expect(
        previewTaskOperation({
            operation,
            actor: null,
            transaction,
            transactionNowMs: 1,
        })
    ).rejects.toMatchObject({ code: 'INVALID_ACTOR' });
});

test.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER])(
    'rejects unsafe transaction clock %s before model reads',
    async (transactionNowMs) => {
        const owner = await createPlannerOwner({
            email: `clock-${String(transactionNowMs).replace(/\W/g, '-')}@example.com`,
            uid: `clock-${String(transactionNowMs).replace(/\W/g, '-')}`,
        });
        const findOne = jest.spyOn(Task, 'findOne');
        await expect(
            sequelize.transaction((transaction) =>
                previewTaskOperation({
                    operation: {
                        type: 'task_create',
                        uid: '20000000-0000-4000-8000-000000000090',
                        expected_absent: true,
                        name: 'Clock',
                    },
                    actor: actorFor(owner),
                    transaction,
                    transactionNowMs,
                })
            )
        ).rejects.toMatchObject({ code: 'INVALID_TASK_OPERATION' });
        expect(findOne).not.toHaveBeenCalled();
        findOne.mockRestore();
    }
);

test('apply rejects a forged Task effect without changing the Task', async () => {
    const owner = await createPlannerOwner({
        email: 'forged-task-effect@example.com',
        uid: 'owner-forged-task-effect',
    });
    const task = await createPlannerTask(owner, {
        uid: 'native-forged-task-effect',
        name: 'Before',
        planner_revision: 3,
    });
    const preview = await sequelize.transaction((transaction) =>
        previewTaskOperation({
            operation: {
                type: 'task_update',
                uid: task.uid,
                expected_revision: 3,
                name: 'After',
            },
            actor: actorFor(owner),
            transaction,
            transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
        })
    );
    const forged = {
        ...preview.effects[0],
        after: { ...preview.effects[0].after, user_id: 999 },
    };
    await expect(
        sequelize.transaction((transaction) =>
            applyTaskEffects({
                effects: [forged],
                actor: actorFor(owner),
                transaction,
            })
        )
    ).rejects.toMatchObject({ code: 'INVALID_EFFECT' });
    await task.reload();
    expect([task.name, task.planner_revision]).toEqual(['Before', 3]);
});

test('apply detects a stale revision and writes no event', async () => {
    const owner = await createPlannerOwner({
        email: 'task-cas-race@example.com',
        uid: 'owner-task-cas-race',
    });
    const task = await createPlannerTask(owner, {
        uid: 'native-task-cas-race',
        name: 'Before',
        planner_revision: 2,
    });
    const preview = await sequelize.transaction((transaction) =>
        previewTaskOperation({
            operation: {
                type: 'task_update',
                uid: task.uid,
                expected_revision: 2,
                name: 'After',
            },
            actor: actorFor(owner),
            transaction,
            transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
        })
    );
    await Task.update({ planner_revision: 3 }, { where: { id: task.id } });
    await expect(
        sequelize.transaction((transaction) =>
            applyTaskEffects({
                effects: preview.effects,
                actor: actorFor(owner),
                transaction,
            })
        )
    ).rejects.toMatchObject({ code: 'STALE_VERSION' });
    await task.reload();
    expect([task.name, task.planner_revision]).toEqual(['Before', 3]);
    expect(await TaskEvent.count({ where: { task_id: task.id } })).toBe(0);
});

test('apply detects same-revision before drift and writes no event', async () => {
    const owner = await createPlannerOwner({
        email: 'task-before-race@example.com',
        uid: 'owner-task-before-race',
    });
    const task = await createPlannerTask(owner, {
        uid: 'native-task-before-race',
        name: 'Before',
        planner_revision: 2,
    });
    const preview = await sequelize.transaction((transaction) =>
        previewTaskOperation({
            operation: {
                type: 'task_update',
                uid: task.uid,
                expected_revision: 2,
                name: 'Requested',
            },
            actor: actorFor(owner),
            transaction,
            transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
        })
    );
    await Task.update(
        { name: 'Concurrent', planner_revision: 2 },
        { where: { id: task.id } }
    );
    await expect(
        sequelize.transaction((transaction) =>
            applyTaskEffects({
                effects: preview.effects,
                actor: actorFor(owner),
                transaction,
            })
        )
    ).rejects.toMatchObject({ code: 'PRECONDITION_CHANGED' });
    await task.reload();
    expect([task.name, task.planner_revision]).toEqual(['Concurrent', 2]);
    expect(await TaskEvent.count({ where: { task_id: task.id } })).toBe(0);
});

test('global create UID race is rejected without touching the winner', async () => {
    const owner = await createPlannerOwner({
        email: 'task-create-race@example.com',
        uid: 'owner-task-create-race',
    });
    const other = await createPlannerOwner({
        email: 'task-create-race-other@example.com',
        uid: 'owner-task-create-race-other',
    });
    const uid = '20000000-0000-4000-8000-000000000091';
    const preview = await sequelize.transaction((transaction) =>
        previewTaskOperation({
            operation: {
                type: 'task_create',
                uid,
                expected_absent: true,
                name: 'Requested',
            },
            actor: actorFor(owner),
            transaction,
            transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
        })
    );
    const winner = await createPlannerTask(other, {
        uid,
        name: 'Winner',
    });
    await expect(
        sequelize.transaction((transaction) =>
            applyTaskEffects({
                effects: preview.effects,
                actor: actorFor(owner),
                transaction,
            })
        )
    ).rejects.toMatchObject({ code: 'PRECONDITION_CHANGED' });
    await winner.reload();
    expect([winner.user_id, winner.name]).toEqual([other.id, 'Winner']);
    expect(await TaskEvent.count({ where: { task_id: winner.id } })).toBe(0);
});

test.each([
    ['foreign ordinary Task', false, '20000000-0000-4000-8000-000000000094'],
    ['foreign Habit', true, '20000000-0000-4000-8000-000000000095'],
])(
    'create preview treats a %s UID as globally occupied',
    async (_label, habitMode, uid) => {
        const owner = await createPlannerOwner({
            email: `global-uid-owner-${habitMode}@example.com`,
            uid: `global-uid-owner-${habitMode}`,
        });
        const other = await createPlannerOwner({
            email: `global-uid-other-${habitMode}@example.com`,
            uid: `global-uid-other-${habitMode}`,
        });
        await createPlannerTask(other, { uid, habit_mode: habitMode });
        await expect(
            sequelize.transaction((transaction) =>
                previewTaskOperation({
                    operation: {
                        type: 'task_create',
                        uid,
                        expected_absent: true,
                        name: 'Duplicate',
                    },
                    actor: actorFor(owner),
                    transaction,
                    transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
                })
            )
        ).rejects.toMatchObject({ code: 'UID_EXISTS' });
    }
);

test('preview returns detached recursively frozen Task effects', async () => {
    const owner = await createPlannerOwner({
        email: 'task-effect-freeze@example.com',
        uid: 'owner-task-effect-freeze',
    });
    const operation = {
        type: 'task_create',
        uid: '20000000-0000-4000-8000-000000000092',
        expected_absent: true,
        name: 'Frozen',
        tag_names: ['focus'],
    };
    const preview = await sequelize.transaction((transaction) =>
        previewTaskOperation({
            operation,
            actor: actorFor(owner),
            transaction,
            transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
        })
    );
    operation.name = 'Mutated input';
    operation.tag_names[0] = 'mutated';
    expect(preview.effects[0].after.name).toBe('Frozen');
    expect(preview.effects[0].after.tag_names).toEqual(['focus']);
    expect([
        Object.isFrozen(preview),
        Object.isFrozen(preview.effects),
        Object.isFrozen(preview.effects[0]),
        Object.isFrozen(preview.effects[0].after),
        Object.isFrozen(preview.effects[0].after.tag_names),
        Object.isFrozen(preview.protectedOptions),
    ]).toEqual([true, true, true, true, true, true]);
});

test('apply validates actor before hostile effects and transaction', async () => {
    const poison = new Proxy(
        {},
        {
            get() {
                throw new Error('POISON_READ');
            },
            ownKeys() {
                throw new Error('POISON_READ');
            },
        }
    );
    await expect(
        applyTaskEffects({ effects: poison, actor: null, transaction: poison })
    ).rejects.toMatchObject({ code: 'INVALID_ACTOR' });
});

test('preview and apply reject missing or completed transactions', async () => {
    const owner = await createPlannerOwner({
        email: 'task-transaction-boundary@example.com',
        uid: 'owner-task-transaction-boundary',
    });
    const actor = actorFor(owner);
    const operation = {
        type: 'task_create',
        uid: '20000000-0000-4000-8000-000000000093',
        expected_absent: true,
        name: 'Transaction',
    };
    await expect(
        previewTaskOperation({
            operation,
            actor,
            transaction: {},
            transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
        })
    ).rejects.toMatchObject({ code: 'INVALID_TASK_OPERATION' });
    await expect(
        applyTaskEffects({ effects: [], actor, transaction: {} })
    ).rejects.toMatchObject({ code: 'INVALID_EFFECTS' });

    let completedTransaction;
    await sequelize.transaction(async (transaction) => {
        completedTransaction = transaction;
    });
    await expect(
        previewTaskOperation({
            operation,
            actor,
            transaction: completedTransaction,
            transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
        })
    ).rejects.toMatchObject({ code: 'INVALID_TASK_OPERATION' });
});

test('apply rejects accessor effects without invoking the accessor', async () => {
    const owner = await createPlannerOwner({
        email: 'task-effect-accessor@example.com',
        uid: 'owner-task-effect-accessor',
    });
    let invoked = false;
    const effect = {};
    Object.defineProperty(effect, 'type', {
        enumerable: true,
        get() {
            invoked = true;
            return 'task_update';
        },
    });
    await expect(
        sequelize.transaction((transaction) =>
            applyTaskEffects({
                effects: [effect],
                actor: actorFor(owner),
                transaction,
            })
        )
    ).rejects.toMatchObject({ code: 'INVALID_EFFECTS' });
    expect(invoked).toBe(false);
});

test('apply prevalidates the whole batch before the first write', async () => {
    const owner = await createPlannerOwner({
        email: 'task-batch-prevalidation@example.com',
        uid: 'owner-task-batch-prevalidation',
    });
    const task = await createPlannerTask(owner, {
        uid: 'native-task-batch-prevalidation',
        name: 'Before',
        planner_revision: 1,
    });
    const preview = await sequelize.transaction((transaction) =>
        previewTaskOperation({
            operation: {
                type: 'task_update',
                uid: task.uid,
                expected_revision: 1,
                name: 'After',
            },
            actor: actorFor(owner),
            transaction,
            transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
        })
    );
    const before = await Promise.all([
        Task.count(),
        Tag.count(),
        TaskEvent.count(),
    ]);
    await sequelize.transaction(async (transaction) => {
        const forged = {
            ...preview.effects[0],
            uid: 'other-target-that-is-invalid',
            after: { ...preview.effects[0].after, user_id: 999 },
        };
        const error = await applyTaskEffects({
            effects: [preview.effects[0], forged],
            actor: actorFor(owner),
            transaction,
        }).then(
            () => null,
            (caught) => caught
        );
        expect(error).toMatchObject({ code: 'INVALID_EFFECT' });
    });
    await task.reload();
    expect([task.name, task.planner_revision]).toEqual(['Before', 1]);
    expect(
        await Promise.all([Task.count(), Tag.count(), TaskEvent.count()])
    ).toEqual(before);
});

test('apply rejects duplicate logical targets before any write', async () => {
    const owner = await createPlannerOwner({
        email: 'task-batch-duplicate@example.com',
        uid: 'owner-task-batch-duplicate',
    });
    const task = await createPlannerTask(owner, {
        uid: 'native-task-batch-duplicate',
        name: 'Before',
        planner_revision: 1,
    });
    const preview = await sequelize.transaction((transaction) =>
        previewTaskOperation({
            operation: {
                type: 'task_update',
                uid: task.uid,
                expected_revision: 1,
                name: 'After',
            },
            actor: actorFor(owner),
            transaction,
            transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
        })
    );
    await sequelize.transaction(async (transaction) => {
        const error = await applyTaskEffects({
            effects: [preview.effects[0], preview.effects[0]],
            actor: actorFor(owner),
            transaction,
        }).then(
            () => null,
            (caught) => caught
        );
        expect(error).toMatchObject({ code: 'INVALID_EFFECTS' });
    });
    await task.reload();
    expect([task.name, task.planner_revision]).toEqual(['Before', 1]);
    expect(await TaskEvent.count({ where: { task_id: task.id } })).toBe(0);
});

test('apply preflights later stale rows before mutating an earlier Task', async () => {
    const owner = await createPlannerOwner({
        email: 'task-batch-stale-preflight@example.com',
        uid: 'owner-task-batch-stale-preflight',
    });
    const first = await createPlannerTask(owner, {
        uid: 'native-batch-1-first',
        name: 'First before',
        planner_revision: 1,
    });
    const later = await createPlannerTask(owner, {
        uid: 'native-batch-2-later',
        name: 'Later before',
        planner_revision: 1,
    });
    const actor = actorFor(owner);
    const effects = await sequelize.transaction(async (transaction) => {
        const firstPreview = await previewTaskOperation({
            operation: {
                type: 'task_update',
                uid: first.uid,
                expected_revision: 1,
                name: 'First after',
            },
            actor,
            transaction,
            transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
        });
        const laterPreview = await previewTaskOperation({
            operation: {
                type: 'task_update',
                uid: later.uid,
                expected_revision: 1,
                name: 'Later after',
            },
            actor,
            transaction,
            transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
        });
        return [...firstPreview.effects, ...laterPreview.effects];
    });
    await Task.update({ planner_revision: 2 }, { where: { id: later.id } });
    await sequelize.transaction(async (transaction) => {
        const error = await applyTaskEffects({
            effects,
            actor,
            transaction,
        }).then(
            () => null,
            (caught) => caught
        );
        expect(error).toMatchObject({ code: 'STALE_VERSION' });
    });
    await Promise.all([first.reload(), later.reload()]);
    expect([
        first.name,
        first.planner_revision,
        later.name,
        later.planner_revision,
    ]).toEqual(['First before', 1, 'Later before', 2]);
    expect(await TaskEvent.count({ where: { user_id: owner.id } })).toBe(0);
});

test('TaskEvent failure rolls back the Task CAS', async () => {
    const owner = await createPlannerOwner({
        email: 'task-event-rollback@example.com',
        uid: 'owner-task-event-rollback',
    });
    const task = await createPlannerTask(owner, {
        uid: 'native-task-event-rollback',
        name: 'Before',
        planner_revision: 1,
    });
    const createEvent = jest
        .spyOn(TaskEvent, 'create')
        .mockRejectedValue(new Error('EVENT_WRITE_FAILED'));
    const consoleError = jest
        .spyOn(console, 'error')
        .mockImplementation(() => {});
    try {
        await expect(
            sequelize.transaction(async (transaction) => {
                const preview = await previewTaskOperation({
                    operation: {
                        type: 'task_update',
                        uid: task.uid,
                        expected_revision: 1,
                        name: 'After',
                    },
                    actor: actorFor(owner),
                    transaction,
                    transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
                });
                return applyTaskEffects({
                    effects: preview.effects,
                    actor: actorFor(owner),
                    transaction,
                });
            })
        ).rejects.toThrow('EVENT_WRITE_FAILED');
    } finally {
        createEvent.mockRestore();
        consoleError.mockRestore();
    }
    await task.reload();
    expect([task.name, task.planner_revision]).toEqual(['Before', 1]);
    expect(await TaskEvent.count({ where: { task_id: task.id } })).toBe(0);
});
