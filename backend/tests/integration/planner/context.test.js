'use strict';

const { sequelize, Task, Tag, ScheduleBlock } = require('../../../models');
const { computeTaskEtag } = require('../../../modules/planner/domain/etag');
const {
    TASK_CONTEXT_KEYS,
    BLOCK_TASK_CONTEXT_KEYS,
    BLOCK_CONTEXT_KEYS,
    getPlannerContext,
    computeContextEtag,
    normalizeContextQuery,
    normalizeContextRange,
    projectContextTask,
    projectContextBlock,
} = require('../../../modules/planner/services/contextService');
const {
    createPlannerOwner,
    createPlannerTask,
    createPlannerProject,
    createPlannerGoal,
    createPlannerArea,
    createPlannerBlock,
} = require('../../helpers/plannerTestUtils');

function actorFor(owner, overrides = {}) {
    return {
        kind: 'ui',
        userId: owner.id,
        ownerUid: owner.uid,
        ownerTimeZone: owner.timezone,
        apiTokenId: null,
        ...overrides,
    };
}

function readContext(owner, options = {}) {
    return getPlannerContext({
        actor: actorFor(owner),
        from: '2026-09-01',
        to: '2026-09-07',
        ...options,
    });
}

function projectionRow(overrides = {}) {
    return {
        uid: 'opaque-native-task-uid',
        name: 'Public task',
        status: Task.STATUS.NOT_STARTED,
        priority: 2,
        due_date: null,
        defer_until: null,
        estimated_minutes: 30,
        archived_at: null,
        completed_at: null,
        planner_revision: 4,
        parent_task_id: null,
        ParentTask: null,
        Tags: [],
        habit_mode: false,
        ...overrides,
    };
}

const EMPTY_LINEAGE = Object.freeze({
    project: null,
    goal: null,
    area: null,
});

test('validates the actor before opening a transaction or reading a model', async () => {
    const transaction = jest.spyOn(sequelize, 'transaction');
    const taskRead = jest.spyOn(Task, 'findAll');
    const blockRead = jest.spyOn(ScheduleBlock, 'findAll');

    await expect(
        getPlannerContext({
            actor: null,
            from: '2026-09-01',
            to: '2026-09-07',
        })
    ).rejects.toMatchObject({ status: 401, code: 'INVALID_ACTOR' });

    expect(transaction).not.toHaveBeenCalled();
    expect(taskRead).not.toHaveBeenCalled();
    expect(blockRead).not.toHaveBeenCalled();
});

test('uses a caller transaction without opening a nested snapshot', async () => {
    const owner = await createPlannerOwner({
        email: 'context-caller-transaction@example.com',
        uid: 'context-caller-transaction-owner',
    });
    const task = await createPlannerTask(owner, {
        uid: 'context-caller-transaction-task',
    });

    await sequelize.transaction(async (transaction) => {
        const nestedTransaction = jest.spyOn(sequelize, 'transaction');
        try {
            const context = await readContext(owner, { transaction });
            expect(context.tasks.map(({ uid }) => uid)).toContain(task.uid);
            expect(nestedTransaction).not.toHaveBeenCalled();
        } finally {
            nestedTransaction.mockRestore();
        }
    });
});

test('returns owner context while excluding foreign, Habit, template, and unreferenced terminal Tasks', async () => {
    const owner = await createPlannerOwner({
        email: 'owner-context@example.com',
        uid: 'owner-context',
    });
    const other = await createPlannerOwner({
        email: 'other-context@example.com',
        uid: 'other-context',
    });
    const open = await createPlannerTask(owner, {
        uid: 'legacy-opaque-task-uid',
        name: 'Owner open',
    });
    const terminal = await createPlannerTask(owner, {
        uid: 'referenced-done-task',
        name: 'Referenced done',
        status: Task.STATUS.DONE,
        completed_at: new Date('2026-08-31T08:00:00.000Z'),
        archived_at: new Date('2026-08-31T09:00:00.000Z'),
    });
    await createPlannerTask(owner, {
        uid: 'unreferenced-done-task',
        name: 'Unreferenced done',
        status: Task.STATUS.DONE,
        completed_at: new Date('2026-08-31T08:00:00.000Z'),
    });
    await createPlannerTask(owner, {
        uid: 'unreferenced-archived-task',
        name: 'Unreferenced archived',
        archived_at: new Date('2026-08-31T08:00:00.000Z'),
    });
    const habit = await createPlannerTask(owner, {
        uid: 'habit-context-task',
        name: 'Habit',
        habit_mode: true,
    });
    const foreign = await createPlannerTask(other, {
        uid: 'foreign-context-task',
        name: 'Foreign',
    });
    const templateProject = await createPlannerProject(owner, {
        uid: 'template-context-project',
        name: 'Template',
        is_template: true,
    });
    const templateTask = await createPlannerTask(owner, {
        uid: 'template-context-task',
        name: 'Template task',
        project_id: templateProject.id,
    });

    const keptBlock = await createPlannerBlock(owner, terminal, {
        uid: '00000000-0000-4000-8000-000000000319',
        start_at: '2026-09-03T08:00:00.000Z',
        end_at: '2026-09-03T08:30:00.000Z',
    });
    const cancelledBlock = await createPlannerBlock(owner, open, {
        uid: '00000000-0000-4000-8000-000000000324',
        start_at: '2026-09-03T08:30:00.000Z',
        end_at: '2026-09-03T09:00:00.000Z',
        state: 'cancelled',
        outcome: null,
        cancelled_at: '2026-09-02T12:00:00.000Z',
    });
    await createPlannerBlock(owner, habit, {
        uid: '00000000-0000-4000-8000-000000000320',
        start_at: '2026-09-03T09:00:00.000Z',
        end_at: '2026-09-03T09:30:00.000Z',
    });
    await createPlannerBlock(owner, templateTask, {
        uid: '00000000-0000-4000-8000-000000000321',
        start_at: '2026-09-03T10:00:00.000Z',
        end_at: '2026-09-03T10:30:00.000Z',
    });
    await createPlannerBlock(other, foreign, {
        uid: '00000000-0000-4000-8000-000000000322',
        start_at: '2026-09-03T11:00:00.000Z',
        end_at: '2026-09-03T11:30:00.000Z',
    });
    await ScheduleBlock.create({
        uid: '00000000-0000-4000-8000-000000000323',
        user_id: owner.id,
        task_id: foreign.id,
        kind: 'task',
        start_at: '2026-09-03T12:00:00.000Z',
        end_at: '2026-09-03T12:30:00.000Z',
        state: 'scheduled',
        lock_policy: 'flexible',
        notification_mode: 'default',
        version: 1,
    });

    const context = await readContext(owner);

    expect(context.tasks.map(({ uid }) => uid)).toEqual(
        [open.uid, terminal.uid].sort()
    );
    expect(context.blocks.map(({ uid }) => uid)).toEqual(
        [keptBlock.uid, cancelledBlock.uid].sort()
    );
    expect(
        context.blocks.find(({ uid }) => uid === keptBlock.uid).task_uid
    ).toBe(terminal.uid);
    expect(
        context.blocks.find(({ uid }) => uid === cancelledBlock.uid)
    ).toMatchObject({ state: 'cancelled', outcome: null, task_uid: open.uid });
    expect(context.context_etag).toMatch(/^[a-f0-9]{64}$/);
    expect(Object.keys(context)).toEqual([
        'contract_version',
        'from',
        'to',
        'settings',
        'agreement',
        'areas',
        'goals',
        'projects',
        'tasks',
        'blocks',
        'balance',
        'virtual_containers',
        'warnings',
        'context_etag',
    ]);
    expect(Object.isFrozen(context)).toBe(true);
    expect(Object.isFrozen(context.tasks)).toBe(true);
    expect(Object.isFrozen(context.blocks)).toBe(true);
});

test('default context keeps all four active native statuses and resolves each lineage dimension independently', async () => {
    const owner = await createPlannerOwner({
        email: 'context-lineage@example.com',
        uid: 'context-lineage-owner',
    });
    const area = await createPlannerArea(owner, {
        uid: 'lineage-area',
    });
    const goal = await createPlannerGoal(owner, {
        uid: 'lineage-goal',
    });
    const project = await createPlannerProject(owner, {
        uid: 'lineage-project',
    });
    const root = await createPlannerTask(owner, {
        uid: 'lineage-root',
        status: Task.STATUS.PLANNED,
        area_id: area.id,
    });
    const parent = await createPlannerTask(owner, {
        uid: 'lineage-parent',
        status: Task.STATUS.IN_PROGRESS,
        parent_task_id: root.id,
        goal_id: goal.id,
    });
    const child = await createPlannerTask(owner, {
        uid: 'lineage-child',
        status: Task.STATUS.NOT_STARTED,
        parent_task_id: parent.id,
        project_id: project.id,
    });
    const waiting = await createPlannerTask(owner, {
        uid: 'lineage-waiting',
        status: Task.STATUS.WAITING,
    });

    const context = await readContext(owner);

    expect(context.tasks.map(({ uid }) => uid)).toEqual(
        [root.uid, parent.uid, child.uid, waiting.uid].sort()
    );
    expect(context.tasks.find(({ uid }) => uid === child.uid)).toMatchObject({
        state: 'open',
        project_uid: project.uid,
        project_inherited_from_task_uid: child.uid,
        goal_uid: goal.uid,
        goal_inherited_from_task_uid: parent.uid,
        area_uid: area.uid,
        area_inherited_from_task_uid: root.uid,
    });
    expect(context.tasks.find(({ uid }) => uid === waiting.uid).state).toBe(
        'waiting'
    );
});

test('a block embeds its archived terminal Task and archived effective lineage in the sealed DTO', async () => {
    const owner = await createPlannerOwner({
        email: 'context-block-task@example.com',
        uid: 'context-block-task-owner',
    });
    const archivedArea = await createPlannerArea(owner, {
        uid: 'archived-lineage-area',
        archived_at: new Date('2026-08-01T00:00:00.000Z'),
    });
    const ancestor = await createPlannerTask(owner, {
        uid: 'archived-lineage-ancestor',
        area_id: archivedArea.id,
        archived_at: new Date('2026-08-02T00:00:00.000Z'),
    });
    const terminal = await createPlannerTask(owner, {
        uid: 'archived-terminal-task',
        parent_task_id: ancestor.id,
        status: Task.STATUS.DONE,
        completed_at: new Date('2026-08-03T00:00:00.000Z'),
        archived_at: new Date('2026-08-04T00:00:00.000Z'),
    });
    const block = await createPlannerBlock(owner, terminal, {
        uid: '00000000-0000-4000-8000-000000000397',
        start_at: '2026-09-03T08:00:00.000Z',
        end_at: '2026-09-03T08:30:00.000Z',
        lock_policy: 'locked',
    });

    const first = await readContext(owner);
    const projected = first.blocks.find(({ uid }) => uid === block.uid);

    expect(Object.keys(projected.task)).toEqual(BLOCK_TASK_CONTEXT_KEYS);
    expect(projected.task).toMatchObject({
        uid: terminal.uid,
        state: 'done',
        archived_at: '2026-08-04T00:00:00.000Z',
        area_uid: archivedArea.uid,
        area_inherited_from_task_uid: ancestor.uid,
    });
    expect(Object.isFrozen(projected.task)).toBe(true);

    const changedBlocks = first.blocks.map((row) =>
        row.uid === block.uid
            ? {
                  ...row,
                  task: { ...row.task, name: 'Changed sealed Task name' },
              }
            : row
    );
    expect(
        computeContextEtag({
            ownerUid: owner.uid,
            from: first.from,
            to: first.to,
            tasks: first.tasks,
            blocks: changedBlocks,
        })
    ).not.toBe(first.context_etag);
});

test('normalizes queries as NFC scalar text and couples archived lookup to a nonempty query', async () => {
    expect(normalizeContextQuery('  focus\t\nplan  ')).toBe('focus plan');
    expect(normalizeContextQuery('E\u0301clair')).toBe('\u00c9clair');
    expect(normalizeContextQuery('   ')).toBeNull();
    expect([...normalizeContextQuery('\ud83d\ude80'.repeat(150))]).toHaveLength(
        150
    );
    expect(() => normalizeContextQuery('\ud83d\ude80'.repeat(151))).toThrow(
        'INVALID_QUERY'
    );
    expect(() => normalizeContextQuery('\ud800')).toThrow('INVALID_QUERY');
    expect(() => normalizeContextQuery(42)).toThrow('INVALID_QUERY');

    const owner = await createPlannerOwner({
        email: 'invalid-query@example.com',
        uid: 'invalid-query-owner',
    });
    const transaction = jest.spyOn(sequelize, 'transaction');

    await expect(
        readContext(owner, { query: '   ', includeArchived: true })
    ).rejects.toMatchObject({ status: 422, code: 'INVALID_QUERY' });
    await expect(
        readContext(owner, { query: 'valid', includeArchived: 'true' })
    ).rejects.toMatchObject({ status: 422, code: 'INVALID_QUERY' });
    expect(transaction).not.toHaveBeenCalled();
});

test('lookup is ASCII-insensitive, NFC-normalized, note-aware, and explicitly controls archived rows', async () => {
    const owner = await createPlannerOwner({
        email: 'lookup-semantics@example.com',
        uid: 'lookup-semantics-owner',
    });
    const byName = await createPlannerTask(owner, {
        uid: 'lookup-by-name',
        name: 'FoCuS target',
    });
    const byNote = await createPlannerTask(owner, {
        uid: 'lookup-by-note',
        name: 'Unrelated title',
        note: 'Deep FOCUS lives here',
    });
    const accented = await createPlannerTask(owner, {
        uid: 'lookup-accented',
        name: '\u00c9clair target',
    });
    const archived = await createPlannerTask(owner, {
        uid: 'lookup-archived',
        name: 'focus archived',
        archived_at: new Date('2026-08-01T00:00:00.000Z'),
    });

    const active = await readContext(owner, { query: 'focus' });
    expect(active.tasks.map(({ uid }) => uid)).toEqual(
        [byName.uid, byNote.uid].sort()
    );
    expect(active.blocks).toEqual([]);

    const withArchived = await readContext(owner, {
        query: 'focus',
        includeArchived: true,
    });
    expect(withArchived.tasks.map(({ uid }) => uid)).toEqual(
        [byName.uid, byNote.uid, archived.uid].sort()
    );

    const composedFromDecomposed = await readContext(owner, {
        query: 'E\u0301clair',
    });
    expect(composedFromDecomposed.tasks.map(({ uid }) => uid)).toEqual([
        accented.uid,
    ]);

    const differentUnicodeCase = await readContext(owner, {
        query: '\u00e9clair',
    });
    expect(differentUnicodeCase.tasks).toEqual([]);
});

test('allows exactly 50 direct matches plus required ancestors despite multi-tag joins and never leaks a foreign Tag', async () => {
    const owner = await createPlannerOwner({
        email: 'lookup-fifty@example.com',
        uid: 'lookup-fifty-owner',
    });
    const other = await createPlannerOwner({
        email: 'lookup-fifty-other@example.com',
        uid: 'lookup-fifty-other',
    });
    const ancestor = await createPlannerTask(owner, {
        uid: 'bounded-shared-ancestor',
        name: 'Required shared ancestor',
        archived_at: new Date('2026-08-01T00:00:00.000Z'),
    });
    const children = await Task.bulkCreate(
        Array.from({ length: 50 }, (_, index) => ({
            uid: `bounded-child-${String(index).padStart(3, '0')}`,
            name: `bounded-target-${String(index).padStart(3, '0')}`,
            user_id: owner.id,
            status: Task.STATUS.NOT_STARTED,
            habit_mode: false,
            archived_at: null,
            planner_revision: 1,
            parent_task_id: ancestor.id,
        }))
    );
    const ownerTags = await Tag.bulkCreate(
        Array.from({ length: 60 }, (_, index) => ({
            name: `owner-tag-${String(index).padStart(3, '0')}`,
            user_id: owner.id,
        }))
    );
    const foreignTag = await Tag.create({
        name: 'foreign-secret-tag',
        user_id: other.id,
    });
    await children[0].addTags([...ownerTags, foreignTag]);

    const context = await readContext(owner, { query: 'bounded-target' });

    expect(context.tasks).toHaveLength(51);
    expect(context.tasks.map(({ uid }) => uid)).toEqual(
        [ancestor.uid, ...children.map(({ uid }) => uid)].sort()
    );
    const tagged = context.tasks.find(({ uid }) => uid === children[0].uid);
    expect(tagged.tag_names).toHaveLength(60);
    expect(tagged.tag_names).not.toContain(foreignTag.name);
});

test('rejects 51 direct lookup matches instead of silently truncating', async () => {
    const owner = await createPlannerOwner({
        email: 'lookup-overflow@example.com',
        uid: 'lookup-overflow-owner',
    });
    await Task.bulkCreate(
        Array.from({ length: 51 }, (_, index) => ({
            uid: `overflow-task-${String(index).padStart(3, '0')}`,
            name: `overflow-target-${String(index).padStart(3, '0')}`,
            user_id: owner.id,
            status: Task.STATUS.NOT_STARTED,
            habit_mode: false,
            archived_at: null,
            planner_revision: 1,
        }))
    );

    await expect(
        readContext(owner, { query: 'overflow-target' })
    ).rejects.toMatchObject({
        status: 413,
        code: 'CONTEXT_QUERY_TOO_LARGE',
        details: { limit: 50 },
    });
});

test('template matches do not consume or overflow the 50-result lookup budget', async () => {
    const owner = await createPlannerOwner({
        email: 'lookup-template@example.com',
        uid: 'lookup-template-owner',
    });
    const template = await createPlannerProject(owner, {
        uid: 'lookup-template-project',
        is_template: true,
    });
    await Task.bulkCreate(
        Array.from({ length: 51 }, (_, index) => ({
            uid: `template-crowd-${String(index).padStart(3, '0')}`,
            name: `template-crowd-target-${String(index).padStart(3, '0')}`,
            user_id: owner.id,
            project_id: template.id,
            status: Task.STATUS.NOT_STARTED,
            habit_mode: false,
            archived_at: null,
            planner_revision: 1,
        }))
    );
    const valid = await createPlannerTask(owner, {
        uid: 'ordinary-after-template-crowd',
        name: 'template-crowd-target-valid',
    });

    const context = await readContext(owner, {
        query: 'template-crowd-target',
    });

    expect(context.tasks.map(({ uid }) => uid)).toEqual([valid.uid]);
});

test('projects exact detached and deeply frozen public DTO allowlists', () => {
    const sourceTag = { name: 'focus', id: 99 };
    const source = projectionRow({
        parent_task_id: 991,
        ParentTask: { uid: 'opaque-parent-task-uid' },
        Tags: [sourceTag],
        user_id: 7,
        project_id: 81,
        ai_insights: { secret: true },
    });
    const lineage = {
        project: {
            uid: 'project-public-uid',
            inherited_from_task_uid: source.uid,
        },
        goal: {
            uid: 'goal-public-uid',
            inherited_from_task_uid: source.ParentTask.uid,
        },
        area: {
            uid: 'area-public-uid',
            inherited_from_task_uid: source.ParentTask.uid,
        },
    };

    const task = projectContextTask(source, lineage);
    const block = projectContextBlock(
        {
            uid: '00000000-0000-4000-8000-000000000385',
            Task: { uid: task.uid },
            task_id: 991,
            kind: 'task',
            start_at: new Date('2026-09-01T08:00:00.000Z'),
            end_at: new Date('2026-09-01T08:30:00.000Z'),
            state: 'scheduled',
            outcome: null,
            lock_policy: 'flexible',
            notification_mode: 'default',
            version: 2,
            reminder_attempt_id: 'secret-attempt',
        },
        task
    );

    source.name = 'Mutated source';
    sourceTag.name = 'mutated-source-tag';
    lineage.project.uid = 'mutated-source-project';

    expect(Object.keys(task)).toEqual(TASK_CONTEXT_KEYS);
    expect(task).toMatchObject({
        uid: 'opaque-native-task-uid',
        name: 'Public task',
        state: 'open',
        parent_task_uid: 'opaque-parent-task-uid',
        project_uid: 'project-public-uid',
        project_inherited_from_task_uid: 'opaque-native-task-uid',
        tag_names: ['focus'],
        etag: computeTaskEtag({
            uid: 'opaque-native-task-uid',
            planner_revision: 4,
        }),
    });
    expect(Object.keys(block)).toEqual(BLOCK_CONTEXT_KEYS);
    expect(Object.keys(block.task)).toEqual(BLOCK_TASK_CONTEXT_KEYS);
    expect(JSON.stringify({ task, block })).not.toMatch(
        /user_id|task_id|project_id|goal_id|area_id|ai_insights|reminder_|attempt|secret/
    );
    for (const value of [task, task.tag_names, block, block.task]) {
        expect(Object.isFrozen(value)).toBe(true);
    }
    expect(() => {
        task.name = 'Cannot mutate';
    }).toThrow(TypeError);
    expect(() => {
        block.task.name = 'Cannot mutate';
    }).toThrow(TypeError);
});

test.each([
    [Task.STATUS.NOT_STARTED, 'open'],
    [Task.STATUS.IN_PROGRESS, 'open'],
    [Task.STATUS.PLANNED, 'open'],
    [Task.STATUS.DONE, 'done'],
    [Task.STATUS.WAITING, 'waiting'],
    [Task.STATUS.CANCELLED, 'cancelled'],
])('maps native Task status %i to public state %s', (status, state) => {
    const task = projectContextTask(
        projectionRow({
            status,
            completed_at:
                status === Task.STATUS.DONE
                    ? new Date('2026-09-01T08:00:00.000Z')
                    : null,
        }),
        EMPTY_LINEAGE
    );

    expect(task.state).toBe(state);
});

test('rejects lossy or unsafe Task revisions and block versions', () => {
    for (const planner_revision of ['4', 0, Number.MAX_SAFE_INTEGER + 1]) {
        expect(() =>
            projectContextTask(
                projectionRow({ planner_revision }),
                EMPTY_LINEAGE
            )
        ).toThrow('INVALID_CONTEXT_TASK');
    }

    const task = projectContextTask(projectionRow(), EMPTY_LINEAGE);
    for (const version of ['2', 0, Number.MAX_SAFE_INTEGER + 1]) {
        expect(() =>
            projectContextBlock(
                {
                    uid: '00000000-0000-4000-8000-000000000400',
                    Task: { uid: task.uid },
                    kind: 'task',
                    start_at: new Date('2026-09-01T08:00:00.000Z'),
                    end_at: new Date('2026-09-01T08:30:00.000Z'),
                    state: 'scheduled',
                    outcome: null,
                    lock_policy: 'flexible',
                    notification_mode: 'default',
                    version,
                },
                task
            )
        ).toThrow('INVALID_CONTEXT_BLOCK');
    }
});

test('bounds context identifiers by UTF-16 code units without leaking raw errors', () => {
    const maximumUid = `${'x'.repeat(253)}😀`;
    const oversizedUid = `${'x'.repeat(254)}😀`;

    expect(maximumUid).toHaveLength(255);
    expect(oversizedUid).toHaveLength(256);
    expect(
        projectContextTask(projectionRow({ uid: maximumUid }), EMPTY_LINEAGE)
            .uid
    ).toBe(maximumUid);
    expect(() =>
        projectContextTask(projectionRow({ uid: oversizedUid }), EMPTY_LINEAGE)
    ).toThrow('INVALID_CONTEXT_TASK');
    expect(() =>
        computeContextEtag({
            ownerUid: oversizedUid,
            from: '2026-09-01',
            to: '2026-09-07',
            tasks: [],
            blocks: [],
        })
    ).toThrow('INVALID_CONTEXT_ETAG_INPUT');
    expect(() =>
        computeContextEtag({
            ownerUid: 'etag-owner',
            from: '2026-09-01',
            to: '2026-09-07',
            tasks: [{ uid: oversizedUid }],
            blocks: [],
        })
    ).toThrow('INVALID_CONTEXT_ETAG_INPUT');
});

test('context ETag is owner-bound, order-independent, and does not mutate inputs', () => {
    const first = projectContextTask(
        projectionRow({ uid: 'etag-task-b' }),
        EMPTY_LINEAGE
    );
    const second = projectContextTask(
        projectionRow({ uid: 'etag-task-a' }),
        EMPTY_LINEAGE
    );
    const tasks = [first, second];
    const facts = {
        from: '2026-09-01',
        to: '2026-09-07',
        tasks,
        blocks: [],
    };

    const hash = computeContextEtag({ ownerUid: 'owner-a', ...facts });

    expect(hash).toBe(
        computeContextEtag({
            ownerUid: 'owner-a',
            ...facts,
            tasks: [...tasks].reverse(),
        })
    );
    expect(hash).not.toBe(
        computeContextEtag({ ownerUid: 'owner-b', ...facts })
    );
    expect(tasks.map(({ uid }) => uid)).toEqual(['etag-task-b', 'etag-task-a']);
});

test.each([
    ['null envelope', null],
    ['blank owner', { ownerUid: '' }],
    ['long owner', { ownerUid: 'x'.repeat(256) }],
    ['invalid owner Unicode', { ownerUid: '\ud800' }],
    ['invalid from', { from: '2026-02-30' }],
    ['reversed dates', { from: '2026-09-08' }],
    ['non-array tasks', { tasks: {} }],
])('rejects invalid context ETag input: %s', (_label, override) => {
    expect(() =>
        computeContextEtag(
            override === null
                ? null
                : {
                      ownerUid: 'etag-owner',
                      from: '2026-09-01',
                      to: '2026-09-07',
                      tasks: [],
                      blocks: [],
                      ...override,
                  }
        )
    ).toThrow('INVALID_CONTEXT_ETAG_INPUT');
});

test('context ETag rejects duplicate UIDs and non-canonicalizable projections', () => {
    const task = projectContextTask(projectionRow(), EMPTY_LINEAGE);
    expect(() =>
        computeContextEtag({
            ownerUid: 'etag-owner',
            from: '2026-09-01',
            to: '2026-09-07',
            tasks: [task, task],
            blocks: [],
        })
    ).toThrow('INVALID_CONTEXT_ETAG_INPUT');

    const accessor = {};
    Object.defineProperty(accessor, 'uid', {
        enumerable: true,
        get() {
            throw new Error('must not execute');
        },
    });
    expect(() =>
        computeContextEtag({
            ownerUid: 'etag-owner',
            from: '2026-09-01',
            to: '2026-09-07',
            tasks: [accessor],
            blocks: [],
        })
    ).toThrow('INVALID_CONTEXT_ETAG_INPUT');
});

test.each([
    [
        'spring',
        '2026-03-07',
        '2026-03-09',
        '2026-03-07T05:00:00.000Z',
        '2026-03-10T04:00:00.000Z',
        71,
    ],
    [
        'fall',
        '2026-10-31',
        '2026-11-02',
        '2026-10-31T04:00:00.000Z',
        '2026-11-03T05:00:00.000Z',
        73,
    ],
])(
    'uses owner-local midnight across New York %s DST',
    (_label, from, to, startAt, endAt, hours) => {
        const range = normalizeContextRange({
            from,
            to,
            ownerTimeZone: 'America/New_York',
        });
        expect(range).toEqual({
            from,
            to,
            startAt,
            endAt,
            localDateCount: 3,
        });
        expect((Date.parse(endAt) - Date.parse(startAt)) / 3600000).toBe(hours);
        expect(Object.isFrozen(range)).toBe(true);
    }
);

test.each([
    ['invalid day', '2026-02-30', '2026-03-01'],
    ['reversed', '2026-09-02', '2026-09-01'],
    ['empty', '', '2026-09-01'],
    ['year zero', '0000-01-01', '0000-01-01'],
])('rejects %s local range', (_label, from, to) => {
    expect(() =>
        normalizeContextRange({
            from,
            to,
            ownerTimeZone: 'Europe/Moscow',
        })
    ).toThrow('INVALID_CONTEXT_RANGE');
});

test('rejects more than 366 local dates but accepts exactly 366', () => {
    expect(
        normalizeContextRange({
            from: '2024-01-01',
            to: '2024-12-31',
            ownerTimeZone: 'UTC',
        }).localDateCount
    ).toBe(366);
    expect(() =>
        normalizeContextRange({
            from: '2026-01-01',
            to: '2027-01-03',
            ownerTimeZone: 'UTC',
        })
    ).toThrow('CONTEXT_RANGE_TOO_LARGE');
});

test.each(['0001-01-01', '0099-12-31'])(
    'accepts early-year local date %s without 1900 remapping',
    (localDate) => {
        expect(
            normalizeContextRange({
                from: localDate,
                to: localDate,
                ownerTimeZone: 'UTC',
            })
        ).toMatchObject({
            from: localDate,
            to: localDate,
            localDateCount: 1,
        });
    }
);

test('supports the final four-digit local date with an extended-year exclusive end', () => {
    expect(
        normalizeContextRange({
            from: '9999-12-31',
            to: '9999-12-31',
            ownerTimeZone: 'UTC',
        })
    ).toEqual({
        from: '9999-12-31',
        to: '9999-12-31',
        startAt: '9999-12-31T00:00:00.000Z',
        endAt: '+010000-01-01T00:00:00.000Z',
        localDateCount: 1,
    });
});

test('reads a block on the final four-digit local date end to end', async () => {
    const owner = await createPlannerOwner({
        email: 'context-year-9999@example.com',
        uid: 'context-year-9999-owner',
        timezone: 'UTC',
    });
    const task = await createPlannerTask(owner, {
        uid: 'context-year-9999-task',
    });
    const block = await createPlannerBlock(owner, task, {
        uid: '00000000-0000-4000-8000-000000009999',
        start_at: '9999-12-31T23:00:00.000Z',
        end_at: '9999-12-31T23:30:00.000Z',
    });

    const context = await readContext(owner, {
        from: '9999-12-31',
        to: '9999-12-31',
    });

    expect(context.blocks.map(({ uid }) => uid)).toEqual([block.uid]);
    expect(context.tasks.map(({ uid }) => uid)).toContain(task.uid);
});

test('translates an invalid time zone to a stable PlannerError', () => {
    expect(() =>
        normalizeContextRange({
            from: '2026-09-01',
            to: '2026-09-07',
            ownerTimeZone: 'Bad/Zone',
        })
    ).toThrow(
        expect.objectContaining({ status: 422, code: 'INVALID_TIME_ZONE' })
    );
});
