'use strict';

const { Task, Tag, ScheduleBlock } = require('../../../models');
const {
    taskIncludesForOwner,
    findTaskByUid,
    findBlockByUid,
    findOverlappingBlocks,
    updateTaskCas,
    updateBlockCas,
    appendAncestors,
    listPlannerContextRows,
    listTaskLookupMatches,
    buildPlannerLineageLoaders,
    compareUid,
} = require('../../../modules/planner/repositories/plannerRepository');
const {
    createPlannerOwner,
    createPlannerTask,
    createPlannerProject,
    createPlannerGoal,
    createPlannerArea,
    createPlannerBlock,
} = require('../../helpers/plannerTestUtils');

const uuid = (suffix) =>
    `00000000-0000-4000-8000-${String(suffix).padStart(12, '0')}`;

test('findTaskByUid is owner-, archive-, Habit-, template-, and join-scoped', async () => {
    const owner = await createPlannerOwner({
        email: 'repository-owner@example.com',
        uid: 'repository-owner',
    });
    const other = await createPlannerOwner({
        email: 'repository-other@example.com',
        uid: 'repository-other',
    });
    const project = await createPlannerProject(owner, { uid: 'project-owner' });
    const template = await createPlannerProject(owner, {
        uid: 'project-template',
        is_template: true,
    });
    const foreignProject = await createPlannerProject(other, {
        uid: 'project-foreign',
    });
    const active = await createPlannerTask(owner, {
        uid: 'native-opaque-task',
        project_id: project.id,
    });
    const archived = await createPlannerTask(owner, {
        uid: 'archived-opaque-task',
        archived_at: new Date('2026-08-01T00:00:00.000Z'),
    });
    const habit = await createPlannerTask(owner, {
        uid: 'habit-opaque-task',
        habit_mode: true,
    });
    const foreign = await createPlannerTask(other, {
        uid: 'foreign-opaque-task',
    });
    const templateTask = await createPlannerTask(owner, {
        uid: 'template-opaque-task',
        project_id: template.id,
    });
    const foreignProjectTask = await createPlannerTask(owner, {
        uid: 'foreign-project-task',
        project_id: foreignProject.id,
    });
    const ownerTag = await Tag.create({
        user_id: owner.id,
        name: 'owner-visible-tag',
    });
    const foreignTag = await Tag.create({
        user_id: other.id,
        name: 'foreign-hidden-tag',
    });
    await active.addTags([ownerTag, foreignTag]);

    const found = await findTaskByUid({
        ownerUserId: owner.id,
        taskUid: active.uid,
    });
    expect(found.uid).toBe(active.uid);
    expect(found.Project.uid).toBe(project.uid);
    expect(found.Tags.map((tag) => tag.name)).toEqual(['owner-visible-tag']);
    expect(
        taskIncludesForOwner(owner.id).every(
            (include) => include.where?.user_id === owner.id
        )
    ).toBe(true);

    await expect(
        findTaskByUid({ ownerUserId: owner.id, taskUid: archived.uid })
    ).resolves.toBeNull();
    await expect(
        findTaskByUid({
            ownerUserId: owner.id,
            taskUid: archived.uid,
            includeArchived: true,
        })
    ).resolves.toMatchObject({ uid: archived.uid });
    for (const task of [habit, foreign, templateTask, foreignProjectTask]) {
        await expect(
            findTaskByUid({
                ownerUserId: owner.id,
                taskUid: task.uid,
                includeArchived: true,
            })
        ).resolves.toBeNull();
    }

    await expect(
        findTaskByUid({ ownerUserId: 0, taskUid: active.uid })
    ).rejects.toMatchObject({ code: 'INVALID_OWNER_USER_ID' });
    await expect(
        findTaskByUid({ ownerUserId: owner.id, taskUid: '' })
    ).rejects.toMatchObject({ code: 'INVALID_UID' });
});

test('findBlockByUid requires an owner ordinary non-template Task join', async () => {
    const owner = await createPlannerOwner({
        email: 'block-owner@example.com',
        uid: 'block-owner',
    });
    const other = await createPlannerOwner({
        email: 'block-other@example.com',
        uid: 'block-other',
    });
    const ordinary = await createPlannerTask(owner, {
        uid: 'block-task-owner',
    });
    const archived = await createPlannerTask(owner, {
        uid: 'block-task-archived',
        archived_at: new Date('2026-08-01T00:00:00.000Z'),
    });
    const habit = await createPlannerTask(owner, {
        uid: 'block-task-habit',
        habit_mode: true,
    });
    const foreign = await createPlannerTask(other, {
        uid: 'block-task-foreign',
    });
    const template = await createPlannerProject(owner, {
        uid: 'block-template-project',
        is_template: true,
    });
    const templateTask = await createPlannerTask(owner, {
        uid: 'block-task-template',
        project_id: template.id,
    });
    const valid = await createPlannerBlock(owner, ordinary, { uid: uuid(1) });
    const archivedValid = await createPlannerBlock(owner, archived, {
        uid: uuid(2),
    });
    const corruptForeign = await ScheduleBlock.create({
        uid: uuid(3),
        user_id: owner.id,
        task_id: foreign.id,
        start_at: '2026-09-01T11:00:00.000Z',
        end_at: '2026-09-01T11:30:00.000Z',
    });
    const corruptHabit = await ScheduleBlock.create({
        uid: uuid(4),
        user_id: owner.id,
        task_id: habit.id,
        start_at: '2026-09-01T12:00:00.000Z',
        end_at: '2026-09-01T12:30:00.000Z',
    });
    const corruptTemplate = await ScheduleBlock.create({
        uid: uuid(5),
        user_id: owner.id,
        task_id: templateTask.id,
        start_at: '2026-09-01T13:00:00.000Z',
        end_at: '2026-09-01T13:30:00.000Z',
    });

    await expect(
        findBlockByUid({ ownerUserId: owner.id, blockUid: valid.uid })
    ).resolves.toMatchObject({ uid: valid.uid });
    await expect(
        findBlockByUid({ ownerUserId: owner.id, blockUid: archivedValid.uid })
    ).resolves.toMatchObject({ uid: archivedValid.uid });
    for (const block of [corruptForeign, corruptHabit, corruptTemplate]) {
        await expect(
            findBlockByUid({ ownerUserId: owner.id, blockUid: block.uid })
        ).resolves.toBeNull();
    }
    await expect(
        findBlockByUid({ ownerUserId: owner.id, blockUid: 'not-a-uuid' })
    ).rejects.toMatchObject({ code: 'INVALID_UUID' });
});

test('overlap reads use strict half-open boundaries, state, owner, exclusion, and UID order', async () => {
    const owner = await createPlannerOwner({
        email: 'overlap-owner@example.com',
        uid: 'overlap-owner',
    });
    const other = await createPlannerOwner({
        email: 'overlap-other@example.com',
        uid: 'overlap-other',
    });
    const task = await createPlannerTask(owner, { uid: 'overlap-task' });
    const otherTask = await createPlannerTask(other, {
        uid: 'overlap-other-task',
    });
    const first = await createPlannerBlock(owner, task, {
        uid: uuid(12),
        start_at: '2026-09-01T10:15:00.000Z',
        end_at: '2026-09-01T10:45:00.000Z',
    });
    const second = await createPlannerBlock(owner, task, {
        uid: uuid(11),
        start_at: '2026-09-01T10:30:00.000Z',
        end_at: '2026-09-01T11:00:00.000Z',
    });
    await createPlannerBlock(owner, task, {
        uid: uuid(13),
        start_at: '2026-09-01T09:30:00.000Z',
        end_at: '2026-09-01T10:00:00.000Z',
    });
    await createPlannerBlock(owner, task, {
        uid: uuid(14),
        start_at: '2026-09-01T11:00:00.000Z',
        end_at: '2026-09-01T11:30:00.000Z',
    });
    await createPlannerBlock(owner, task, {
        uid: uuid(15),
        start_at: '2026-09-01T10:10:00.000Z',
        end_at: '2026-09-01T10:20:00.000Z',
        state: 'cancelled',
        cancelled_at: new Date('2026-09-01T09:00:00.000Z'),
    });
    await createPlannerBlock(other, otherTask, {
        uid: uuid(16),
        start_at: '2026-09-01T10:10:00.000Z',
        end_at: '2026-09-01T10:20:00.000Z',
    });

    const overlaps = await findOverlappingBlocks({
        ownerUserId: owner.id,
        startAt: '2026-09-01T10:00:00.000Z',
        endAt: '2026-09-01T11:00:00.000Z',
    });
    expect(overlaps.map((row) => row.uid)).toEqual([second.uid, first.uid]);

    const excluded = await findOverlappingBlocks({
        ownerUserId: owner.id,
        startAt: '2026-09-01T10:00:00.000Z',
        endAt: '2026-09-01T11:00:00.000Z',
        excludeBlockUid: second.uid,
    });
    expect(excluded.map((row) => row.uid)).toEqual([first.uid]);
});

test('Task and block CAS are atomic, owner-scoped, ordinary-scoped, and stale-safe', async () => {
    const owner = await createPlannerOwner({
        email: 'cas-owner@example.com',
        uid: 'cas-owner',
    });
    const other = await createPlannerOwner({
        email: 'cas-other@example.com',
        uid: 'cas-other',
    });
    const task = await createPlannerTask(owner, {
        uid: '0123456789abcde',
        name: 'Before',
    });
    const habit = await createPlannerTask(owner, {
        uid: 'cas-habit-task',
        name: 'Habit before',
        habit_mode: true,
    });
    const foreign = await createPlannerTask(other, {
        uid: 'cas-foreign-task',
        name: 'Foreign before',
    });
    const block = await createPlannerBlock(owner, task, { uid: uuid(20) });

    await updateTaskCas({
        ownerUserId: owner.id,
        taskUid: task.uid,
        expectedRevision: 1,
        values: { name: 'After', planner_revision: 2 },
    });
    await task.reload();
    expect(task).toMatchObject({ name: 'After', planner_revision: 2 });

    await expect(
        updateTaskCas({
            ownerUserId: owner.id,
            taskUid: task.uid,
            expectedRevision: 1,
            values: { name: 'Stale mutation', planner_revision: 3 },
        })
    ).rejects.toMatchObject({ status: 412, code: 'STALE_VERSION' });
    await expect(
        updateTaskCas({
            ownerUserId: owner.id,
            taskUid: foreign.uid,
            expectedRevision: 1,
            values: { name: 'Cross-owner mutation', planner_revision: 2 },
        })
    ).rejects.toMatchObject({ code: 'STALE_VERSION' });
    await expect(
        updateTaskCas({
            ownerUserId: owner.id,
            taskUid: habit.uid,
            expectedRevision: 1,
            values: { name: 'Habit mutation', planner_revision: 2 },
        })
    ).rejects.toMatchObject({ code: 'STALE_VERSION' });
    await task.reload();
    await habit.reload();
    await foreign.reload();
    expect(task.name).toBe('After');
    expect(habit.name).toBe('Habit before');
    expect(foreign.name).toBe('Foreign before');

    await updateBlockCas({
        ownerUserId: owner.id,
        blockUid: block.uid,
        expectedVersion: 1,
        values: { notification_mode: 'muted', version: 2 },
    });
    await block.reload();
    expect(block).toMatchObject({ notification_mode: 'muted', version: 2 });
    await expect(
        updateBlockCas({
            ownerUserId: owner.id,
            blockUid: block.uid,
            expectedVersion: 1,
            values: { notification_mode: 'default', version: 3 },
        })
    ).rejects.toMatchObject({ code: 'STALE_VERSION' });
    await expect(
        updateBlockCas({
            ownerUserId: other.id,
            blockUid: block.uid,
            expectedVersion: 2,
            values: { notification_mode: 'default', version: 3 },
        })
    ).rejects.toMatchObject({ code: 'STALE_VERSION' });
    await block.reload();
    expect(block).toMatchObject({ notification_mode: 'muted', version: 2 });
});

test('default context rows include public-open Tasks and valid in-range references only', async () => {
    const owner = await createPlannerOwner({
        email: 'rows-owner@example.com',
        uid: 'rows-owner',
    });
    const other = await createPlannerOwner({
        email: 'rows-other@example.com',
        uid: 'rows-other',
    });
    const parent = await createPlannerTask(owner, {
        uid: 'rows-parent-done',
        status: Task.STATUS.DONE,
        completed_at: new Date('2026-08-01T00:00:00.000Z'),
        archived_at: new Date('2026-08-02T00:00:00.000Z'),
    });
    const open = await createPlannerTask(owner, {
        uid: 'rows-child-open',
        parent_task_id: parent.id,
    });
    const waiting = await createPlannerTask(owner, {
        uid: 'rows-waiting',
        status: Task.STATUS.WAITING,
    });
    const referenced = await createPlannerTask(owner, {
        uid: 'rows-referenced-done',
        status: Task.STATUS.DONE,
        completed_at: new Date('2026-08-01T00:00:00.000Z'),
        archived_at: new Date('2026-08-02T00:00:00.000Z'),
    });
    const unreferenced = await createPlannerTask(owner, {
        uid: 'rows-unreferenced-done',
        status: Task.STATUS.DONE,
        completed_at: new Date('2026-08-01T00:00:00.000Z'),
    });
    const habit = await createPlannerTask(owner, {
        uid: 'rows-habit',
        habit_mode: true,
    });
    const foreign = await createPlannerTask(other, { uid: 'rows-foreign' });
    const template = await createPlannerProject(owner, {
        uid: 'rows-template-project',
        is_template: true,
    });
    const templateTask = await createPlannerTask(owner, {
        uid: 'rows-template-task',
        project_id: template.id,
    });
    const validBlock = await createPlannerBlock(owner, referenced, {
        uid: uuid(30),
        start_at: '2026-09-03T08:00:00.000Z',
        end_at: '2026-09-03T08:30:00.000Z',
    });
    const corruptRows = [habit, foreign, templateTask];
    for (let index = 0; index < corruptRows.length; index += 1) {
        const startHour = String(9 + index).padStart(2, '0');
        const endHour = String(10 + index).padStart(2, '0');
        await ScheduleBlock.create({
            uid: uuid(31 + index),
            user_id: owner.id,
            task_id: corruptRows[index].id,
            start_at: new Date(`2026-09-03T${startHour}:00:00.000Z`),
            end_at: new Date(`2026-09-03T${endHour}:30:00.000Z`),
        });
    }

    const rows = await listPlannerContextRows({
        ownerUserId: owner.id,
        startAt: new Date('2026-09-01T00:00:00.000Z'),
        endAt: new Date('2026-09-08T00:00:00.000Z'),
    });
    expect(rows.tasks.map((row) => row.uid)).toEqual(
        [parent.uid, open.uid, waiting.uid, referenced.uid].sort(compareUid)
    );
    expect(rows.tasks.map((row) => row.uid)).not.toContain(unreferenced.uid);
    expect(rows.blocks.map((row) => row.uid)).toEqual([validBlock.uid]);
});

test('lookup limits direct non-template matches before tag hydration and appends ancestors', async () => {
    const owner = await createPlannerOwner({
        email: 'lookup-repository@example.com',
        uid: 'lookup-repository',
    });
    const template = await createPlannerProject(owner, {
        uid: 'lookup-template-project',
        is_template: true,
    });
    await Task.bulkCreate(
        [0, 1, 2].map((index) => ({
            uid: `000-template-needle-${index}`,
            name: `Needle template ${index}`,
            user_id: owner.id,
            project_id: template.id,
            status: Task.STATUS.NOT_STARTED,
            habit_mode: false,
            planner_revision: 1,
        }))
    );
    const rows = await Task.bulkCreate(
        Array.from({ length: 50 }, (_, index) => ({
            uid: `lookup-needle-${String(index).padStart(3, '0')}`,
            name: index === 0 ? 'NEEDLE first' : `needle task ${index}`,
            note: index === 1 ? 'contains needle in note' : null,
            user_id: owner.id,
            status: Task.STATUS.NOT_STARTED,
            habit_mode: false,
            planner_revision: 1,
        }))
    );
    const tags = await Promise.all([
        Tag.create({ user_id: owner.id, name: 'lookup-alpha' }),
        Tag.create({ user_id: owner.id, name: 'lookup-beta' }),
        Tag.create({ user_id: owner.id, name: 'lookup-gamma' }),
    ]);
    await rows[0].addTags(tags);

    const matches = await listTaskLookupMatches({
        ownerUserId: owner.id,
        normalizedQuery: 'needle',
        includeArchived: false,
    });
    expect(matches).toHaveLength(50);
    expect(matches.map((row) => row.uid)).toEqual(
        rows.map((row) => row.uid).sort(compareUid)
    );
    expect(matches.find((row) => row.uid === rows[0].uid).Tags).toHaveLength(3);

    await createPlannerTask(owner, {
        uid: 'lookup-needle-050',
        name: 'needle overflow',
    });
    await expect(
        listTaskLookupMatches({
            ownerUserId: owner.id,
            normalizedQuery: 'needle',
            includeArchived: false,
        })
    ).rejects.toMatchObject({
        status: 413,
        code: 'CONTEXT_QUERY_TOO_LARGE',
        details: { limit: 50 },
    });
});

test('lineage loaders and ancestor expansion never cross ownership or template policy', async () => {
    const owner = await createPlannerOwner({
        email: 'lineage-loader-owner@example.com',
        uid: 'lineage-loader-owner',
    });
    const other = await createPlannerOwner({
        email: 'lineage-loader-other@example.com',
        uid: 'lineage-loader-other',
    });
    const project = await createPlannerProject(owner, {
        uid: 'loader-project',
    });
    const foreignProject = await createPlannerProject(other, {
        uid: 'loader-foreign-project',
    });
    const goal = await createPlannerGoal(owner, { uid: 'loader-goal' });
    const area = await createPlannerArea(owner, { uid: 'loader-area' });
    const parent = await createPlannerTask(owner, { uid: 'loader-parent' });
    const child = await createPlannerTask(owner, {
        uid: 'loader-child',
        parent_task_id: parent.id,
    });
    const habit = await createPlannerTask(owner, {
        uid: 'loader-habit',
        habit_mode: true,
    });
    const foreign = await createPlannerTask(other, { uid: 'loader-foreign' });
    const template = await createPlannerProject(owner, {
        uid: 'loader-template',
        is_template: true,
    });
    const templateTask = await createPlannerTask(owner, {
        uid: 'loader-template-task',
        project_id: template.id,
    });

    const ancestors = await appendAncestors({
        ownerUserId: owner.id,
        seedRows: [child],
    });
    expect(ancestors.map((row) => row.uid).sort(compareUid)).toEqual(
        [child.uid, parent.uid].sort(compareUid)
    );

    const loaders = buildPlannerLineageLoaders({
        ownerUserId: owner.id,
        taskRows: [child, parent, habit, foreign, templateTask],
    });
    expect(Object.isFrozen(loaders)).toBe(true);
    await expect(loaders.loadParentById(parent.id)).resolves.toMatchObject({
        uid: parent.uid,
    });
    await expect(loaders.loadParentById(habit.id)).resolves.toBeNull();
    await expect(loaders.loadParentById(foreign.id)).resolves.toBeNull();
    await expect(loaders.loadParentById(templateTask.id)).resolves.toBeNull();
    await expect(loaders.loadProjectById(project.id)).resolves.toMatchObject({
        uid: project.uid,
    });
    await expect(loaders.loadGoalById(goal.id)).resolves.toMatchObject({
        uid: goal.uid,
    });
    await expect(loaders.loadAreaById(area.id)).resolves.toMatchObject({
        uid: area.uid,
    });
    await expect(loaders.loadProjectById(template.id)).resolves.toBeNull();
    await expect(
        loaders.loadProjectById(foreignProject.id)
    ).resolves.toBeNull();
});

test('ancestor expansion accepts depth 100 but rejects depth 101 and cycles', async () => {
    const owner = await createPlannerOwner({
        email: 'lineage-bounds-owner@example.com',
        uid: 'lineage-bounds-owner',
    });
    const chain = [];

    for (let index = 0; index < 101; index += 1) {
        chain.push(
            await createPlannerTask(owner, {
                uid: `lineage-depth-${String(index + 1).padStart(3, '0')}`,
                parent_task_id: index === 0 ? null : chain[index - 1].id,
            })
        );
    }

    await expect(
        appendAncestors({ ownerUserId: owner.id, seedRows: [chain[99]] })
    ).resolves.toHaveLength(100);
    await expect(
        appendAncestors({ ownerUserId: owner.id, seedRows: [chain[100]] })
    ).rejects.toMatchObject({ code: 'INVALID_LINEAGE' });

    const cycleA = await createPlannerTask(owner, {
        uid: 'lineage-cycle-a',
    });
    const cycleB = await createPlannerTask(owner, {
        uid: 'lineage-cycle-b',
        parent_task_id: cycleA.id,
    });
    cycleA.parent_task_id = cycleB.id;
    await cycleA.save();

    await expect(
        appendAncestors({
            ownerUserId: owner.id,
            seedRows: [cycleA, cycleB],
        })
    ).rejects.toMatchObject({ code: 'INVALID_LINEAGE' });
});
