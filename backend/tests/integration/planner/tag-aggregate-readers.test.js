'use strict';

const request = require('supertest');
const app = require('../../../app');
const { Task, Tag, Note } = require('../../../models');
const {
    resetLifePlannerReadinessForTests,
} = require('../../../modules/planner/readiness');
const {
    createPlannerOwner,
    createPlannerTask,
    createPlannerProject,
} = require('../../helpers/plannerTestUtils');

let agent;
let ownerTag;
let foreignTag;

beforeEach(async () => {
    const owner = await createPlannerOwner({
        email: 'tag-aggregate-owner@example.com',
        uid: 'tag-aggregate-owner',
    });
    const other = await createPlannerOwner({
        email: 'tag-aggregate-other@example.com',
        uid: 'tag-aggregate-other',
    });
    ownerTag = await Tag.create({
        uid: '00000000-0000-4000-8000-000000002320',
        user_id: owner.id,
        name: 'aggregate-probe',
    });
    foreignTag = await Tag.create({
        uid: '00000000-0000-4000-8000-000000002321',
        user_id: other.id,
        name: 'foreign-aggregate-probe',
    });

    const activeOrdinary = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000002322',
        name: 'Tag active ordinary',
        status: Task.STATUS.NOT_STARTED,
    });
    const archivedOrdinary = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000002323',
        name: 'Tag archived ordinary',
        status: Task.STATUS.NOT_STARTED,
        archived_at: new Date('2026-08-01T00:00:00.000Z'),
    });
    const activeHabit = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000002324',
        name: 'Tag active Habit',
        status: Task.STATUS.NOT_STARTED,
        habit_mode: true,
    });
    const archivedHabit = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000002325',
        name: 'Tag archived Habit',
        status: Task.STATUS.NOT_STARTED,
        habit_mode: true,
        archived_at: new Date('2026-08-02T00:00:00.000Z'),
    });
    const foreignTask = await createPlannerTask(other, {
        uid: '00000000-0000-4000-8000-000000002326',
        name: 'Tag foreign association',
        status: Task.STATUS.NOT_STARTED,
    });
    for (const task of [
        activeOrdinary,
        archivedOrdinary,
        activeHabit,
        archivedHabit,
        foreignTask,
    ]) {
        await task.addTag(ownerTag);
    }

    const project = await createPlannerProject(owner, {
        uid: '00000000-0000-4000-8000-000000002327',
        name: 'Tag project association',
    });
    const note = await Note.create({
        uid: '00000000-0000-4000-8000-000000002328',
        user_id: owner.id,
        title: 'Tag note association',
        content: 'Kept in usage count',
    });
    await project.addTag(ownerTag);
    await note.addTag(ownerTag);

    global.seedLifePlannerReadinessForOwner(owner);
    agent = request.agent(app);
    await agent
        .post('/api/login')
        .send({ email: owner.email, password: 'password123' })
        .expect(200);
});

afterEach(() => resetLifePlannerReadinessForTests());

test.each(['/api/tags', '/api/v1/tags'])(
    '%s counts only active ordinary owner Task associations',
    async (path) => {
        const before = await Promise.all([
            Task.count(),
            Tag.count(),
            Note.count(),
        ]);
        const response = await agent.get(path).expect(200);
        const row = response.body.find(
            (candidate) => candidate.uid === ownerTag.uid
        );
        expect(row).toEqual(
            expect.objectContaining({
                uid: ownerTag.uid,
                tasks_count: 1,
                notes_count: 1,
                projects_count: 1,
                usage_count: 3,
            })
        );
        expect(response.body.map((candidate) => candidate.uid)).not.toContain(
            foreignTag.uid
        );
        expect(
            await Promise.all([Task.count(), Tag.count(), Note.count()])
        ).toEqual(before);
    }
);
