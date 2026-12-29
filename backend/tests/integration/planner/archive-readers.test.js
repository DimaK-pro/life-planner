const request = require('supertest');
const app = require('../../../app');
const { Task, Project, Goal, Area } = require('../../../models');
const { createTestUser } = require('../../helpers/testUtils');

const families = [
    {
        family: 'Task',
        path: (mode) =>
            `/api/tasks?type=all&client_side_filtering=true${mode ? `&archive=${mode}` : ''}`,
        rows: (body) => body.tasks,
    },
    {
        family: 'Project',
        path: (mode) => `/api/projects${mode ? `?archive=${mode}` : ''}`,
        rows: (body) => body.projects,
    },
    {
        family: 'Goal',
        path: (mode) => `/api/goals${mode ? `?archive=${mode}` : ''}`,
        rows: (body) => body.goals,
    },
    {
        family: 'Area',
        path: (mode) => `/api/areas${mode ? `?archive=${mode}` : ''}`,
        rows: (body) => body,
    },
];
const modes = [
    { label: 'default', mode: null, expected: 'active' },
    { label: 'active', mode: 'active', expected: 'active' },
    { label: 'only', mode: 'only', expected: 'archived' },
    { label: 'all', mode: 'all', expected: 'all' },
];
const matrix = families.flatMap((family) =>
    modes.map((mode) => ({ ...family, ...mode }))
);

describe('closed owner-scoped archive readers', () => {
    let agent;
    let expectedUids;

    beforeEach(async () => {
        const owner = await createTestUser({
            email: 'archive-owner@example.com',
            uid: 'archive-owner',
        });
        const other = await createTestUser({
            email: 'archive-other@example.com',
            uid: 'archive-other',
        });
        global.seedLifePlannerReadinessForOwner(owner);
        agent = request.agent(app);
        await agent
            .post('/api/login')
            .send({ email: owner.email, password: 'password123' })
            .expect(200);
        const archivedAt = new Date('2026-09-01T07:00:00.000Z');
        const fixtureRows = {
            Task: [
                await Task.create({
                    uid: '00000000-0000-4000-8000-000000002201',
                    user_id: owner.id,
                    name: 'Active Task',
                    status: 0,
                    archived_at: null,
                }),
                await Task.create({
                    uid: '00000000-0000-4000-8000-000000002202',
                    user_id: owner.id,
                    name: 'Archived Task',
                    status: 0,
                    archived_at: archivedAt,
                }),
                await Task.create({
                    uid: '00000000-0000-4000-8000-000000002203',
                    user_id: other.id,
                    name: 'Foreign Task',
                    status: 0,
                    archived_at: null,
                }),
                await Task.create({
                    uid: '00000000-0000-4000-8000-000000002213',
                    user_id: owner.id,
                    name: 'Habit never generic',
                    status: 0,
                    habit_mode: true,
                    archived_at: null,
                }),
            ],
            Project: [
                await Project.create({
                    uid: '00000000-0000-4000-8000-000000002204',
                    user_id: owner.id,
                    name: 'Active Project',
                    archived_at: null,
                }),
                await Project.create({
                    uid: '00000000-0000-4000-8000-000000002205',
                    user_id: owner.id,
                    name: 'Archived Project',
                    archived_at: archivedAt,
                }),
                await Project.create({
                    uid: '00000000-0000-4000-8000-000000002206',
                    user_id: other.id,
                    name: 'Foreign Project',
                    archived_at: null,
                }),
            ],
            Goal: [
                await Goal.create({
                    uid: '00000000-0000-4000-8000-000000002207',
                    user_id: owner.id,
                    title: 'Active Goal',
                    archived_at: null,
                }),
                await Goal.create({
                    uid: '00000000-0000-4000-8000-000000002208',
                    user_id: owner.id,
                    title: 'Archived Goal',
                    archived_at: archivedAt,
                }),
                await Goal.create({
                    uid: '00000000-0000-4000-8000-000000002209',
                    user_id: other.id,
                    title: 'Foreign Goal',
                    archived_at: null,
                }),
            ],
            Area: [
                await Area.create({
                    uid: '00000000-0000-4000-8000-000000002210',
                    user_id: owner.id,
                    name: 'Active Area',
                    archived_at: null,
                }),
                await Area.create({
                    uid: '00000000-0000-4000-8000-000000002211',
                    user_id: owner.id,
                    name: 'Archived Area',
                    archived_at: archivedAt,
                }),
                await Area.create({
                    uid: '00000000-0000-4000-8000-000000002212',
                    user_id: other.id,
                    name: 'Foreign Area',
                    archived_at: null,
                }),
            ],
        };
        await fixtureRows.Project[1].update({
            area_id: fixtureRows.Area[1].id,
        });
        expectedUids = Object.fromEntries(
            Object.entries(fixtureRows).map(([family, rows]) => [
                family,
                {
                    active: [rows[0].uid],
                    archived: [rows[1].uid],
                    all: [rows[0].uid, rows[1].uid].sort(),
                },
            ])
        );
    });

    test.each(matrix)(
        '$family archive=$label returns exactly the owner rows',
        async ({ family, path, rows, mode, expected }) => {
            const models = [Task, Project, Goal, Area];
            const beforeCounts = await Promise.all(
                models.map((model) => model.count())
            );
            const response = await agent.get(path(mode)).expect(200);
            expect(
                rows(response.body)
                    .map((row) => row.uid)
                    .sort()
            ).toEqual(expectedUids[family][expected]);
            expect(
                await Promise.all(models.map((model) => model.count()))
            ).toEqual(beforeCounts);
        }
    );

    test.each(families)(
        '$family rejects an open-ended archive value',
        async ({ path }) => {
            const response = await agent.get(path('deleted')).expect(422);
            expect(response.body).toMatchObject({
                code: 'INVALID_ARCHIVE_FILTER',
            });
        }
    );

    test('Task metrics remain owner-scoped and active-only', async () => {
        const response = await agent.get('/api/tasks/metrics').expect(200);
        expect(response.body.total_open_tasks).toBe(1);
    });

    test('search and reports do not reintroduce archived scope facts', async () => {
        const search = await agent
            .get('/api/search')
            .query({ q: 'Archived', filters: 'Project,Area' })
            .expect(200);
        expect(search.body.results).toEqual([]);

        const report = await agent.get('/api/reports/gtd').expect(200);
        expect(JSON.stringify(report.body)).not.toContain('Archived Project');
        expect(JSON.stringify(report.body)).not.toContain('Archived Area');
    });
});
