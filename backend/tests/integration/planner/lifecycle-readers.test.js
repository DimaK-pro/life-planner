'use strict';

const request = require('supertest');
const app = require('../../../app');
const { Task } = require('../../../models');
const {
    resetLifePlannerReadinessForTests,
} = require('../../../modules/planner/readiness');
const {
    createPlannerOwner,
    createPlannerTask,
    createPlannerProject,
    createPlannerGoal,
    createPlannerArea,
} = require('../../helpers/plannerTestUtils');

const lifecycleRows = Object.freeze([
    Object.freeze([
        Task.STATUS.NOT_STARTED,
        'open',
        '00000000-0000-4000-8000-000000002290',
    ]),
    Object.freeze([
        Task.STATUS.IN_PROGRESS,
        'open',
        '00000000-0000-4000-8000-000000002291',
    ]),
    Object.freeze([
        Task.STATUS.PLANNED,
        'open',
        '00000000-0000-4000-8000-000000002292',
    ]),
    Object.freeze([
        Task.STATUS.WAITING,
        'waiting',
        '00000000-0000-4000-8000-000000002293',
    ]),
    Object.freeze([
        Task.STATUS.DONE,
        'done',
        '00000000-0000-4000-8000-000000002294',
    ]),
    Object.freeze([
        Task.STATUS.CANCELLED,
        'cancelled',
        '00000000-0000-4000-8000-000000002295',
    ]),
]);

let owner;
let area;
let goal;
let project;
let cancelledOnlyProject;
let tasks;
let cancelledSubtask;
let agent;

beforeEach(async () => {
    owner = await createPlannerOwner({
        email: 'lifecycle-readers@example.com',
        uid: 'lifecycle-readers-owner',
    });
    area = await createPlannerArea(owner, {
        uid: '00000000-0000-4000-8000-000000002280',
        name: 'Lifecycle area',
    });
    goal = await createPlannerGoal(owner, {
        uid: '00000000-0000-4000-8000-000000002281',
        title: 'Lifecycle goal',
        area_id: area.id,
    });
    project = await createPlannerProject(owner, {
        uid: '00000000-0000-4000-8000-000000002282',
        name: 'Lifecycle project',
        status: 'in_progress',
        goal_id: goal.id,
        area_id: area.id,
    });
    cancelledOnlyProject = await createPlannerProject(owner, {
        uid: '00000000-0000-4000-8000-000000002283',
        name: 'Cancelled-only project',
        status: 'in_progress',
    });
    tasks = [];
    for (const [status, state, uid] of lifecycleRows) {
        tasks.push(
            await createPlannerTask(owner, {
                uid,
                name: `Lifecycle ${state} ${status}`,
                status,
                project_id: project.id,
                goal_id: goal.id,
                area_id: area.id,
                due_date: new Date('2026-08-01T08:00:00.000Z'),
                completed_at: status === Task.STATUS.DONE ? new Date() : null,
            })
        );
    }
    cancelledSubtask = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000002296',
        name: 'Lifecycle cancelled nested',
        status: Task.STATUS.CANCELLED,
        parent_task_id: tasks[0].id,
        project_id: project.id,
        goal_id: goal.id,
        area_id: area.id,
    });
    await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000002297',
        name: 'Lifecycle cancelled debt',
        status: Task.STATUS.CANCELLED,
        project_id: cancelledOnlyProject.id,
        due_date: new Date('2026-08-01T08:00:00.000Z'),
    });
    global.seedLifePlannerReadinessForOwner(owner);
    agent = request.agent(app);
    await agent
        .post('/api/login')
        .send({ email: owner.email, password: 'password123' })
        .expect(200);
});

afterEach(() => resetLifePlannerReadinessForTests());

function expectProjectedLifecycle(rows) {
    for (const [status, state, uid] of lifecycleRows) {
        const row = rows.find((candidate) => candidate.uid === uid);
        expect(row).toMatchObject({ uid, status: state, state });
        expect(row.status).not.toBe(status);
    }
}

test('list and search project all six native states through one canonical DTO contract', async () => {
    const list = await agent
        .get('/api/tasks')
        .query({ type: 'all', client_side_filtering: 'true' })
        .expect(200);
    expectProjectedLifecycle(list.body.tasks);
    const parent = list.body.tasks.find((row) => row.uid === tasks[0].uid);
    expect(
        parent.subtasks.find((row) => row.uid === cancelledSubtask.uid)
    ).toMatchObject({ status: 'cancelled', state: 'cancelled' });

    const search = await agent
        .get('/api/search')
        .query({ q: 'Lifecycle', filters: 'Task', limit: 20 })
        .expect(200);
    expectProjectedLifecycle(
        search.body.results.filter((row) => row.type === 'Task')
    );

    const overdue = await agent
        .get('/api/search')
        .query({
            q: 'Lifecycle',
            filters: 'Task',
            extras: 'overdue',
            limit: 20,
        })
        .expect(200);
    expect(
        overdue.body.results
            .filter((row) => row.type === 'Task')
            .map((row) => row.uid)
            .sort()
    ).toEqual([tasks[0].uid, tasks[1].uid, tasks[2].uid].sort());
});

test('metrics count open as NOT_STARTED plus IN_PROGRESS plus PLANNED and exclude CANCELLED', async () => {
    const metrics = await agent.get('/api/tasks/metrics').expect(200);
    expect(metrics.body.total_open_tasks).toBe(3);
    expect(metrics.body.tasks_in_progress_count).toBe(1);
    expect(metrics.body.tasks_overdue.map((row) => row.uid)).toEqual([
        tasks[0].uid,
    ]);
    for (const key of [
        'tasks_in_progress',
        'tasks_today_plan',
        'tasks_due_today',
        'tasks_overdue',
        'suggested_tasks',
        'tasks_completed_today',
    ]) {
        for (const row of metrics.body[key]) {
            expect(['open', 'waiting', 'done', 'cancelled']).toContain(
                row.status
            );
            expect(row.state).toBe(row.status);
        }
    }
});

test('reports include PLANNED as open and exclude CANCELLED from activity and area work', async () => {
    const report = (await agent.get('/api/reports/gtd').expect(200)).body;
    expect(
        report.weekly_review.stalled_projects.map((row) => row.id)
    ).toContain(cancelledOnlyProject.id);
    expect(
        report.weekly_review.stalled_projects.map((row) => row.id)
    ).not.toContain(project.id);
    expect(report.project_health.action_debt.map((row) => row.id)).toContain(
        cancelledOnlyProject.id
    );
    expect(
        report.project_health.action_debt.map((row) => row.id)
    ).not.toContain(project.id);
    expect(report.area_balance.find((row) => row.id === area.id)).toMatchObject(
        { open: 3, completed: 1 }
    );
});

test('Project, Goal, and Area aggregates expose the same four lifecycle buckets', async () => {
    const expected = {
        total: 6,
        open: 3,
        waiting: 1,
        done: 1,
        cancelled: 1,
    };
    const projects = (await agent.get('/api/projects').expect(200)).body
        .projects;
    expect(projects.find((row) => row.uid === project.uid).task_status).toEqual(
        expected
    );
    expect(
        projects.find((row) => row.uid === cancelledOnlyProject.uid)
    ).toMatchObject({
        task_status: {
            total: 1,
            open: 0,
            waiting: 0,
            done: 0,
            cancelled: 1,
        },
        is_stalled: true,
    });
    const goals = (await agent.get('/api/goals').expect(200)).body.goals;
    expect(goals.find((row) => row.uid === goal.uid).task_status).toEqual(
        expected
    );
    const areas = (await agent.get('/api/areas').expect(200)).body;
    expect(areas.find((row) => row.uid === area.uid).task_status).toEqual(
        expected
    );
});

test('Project and Goal detail readers project top-level and nested Task DTOs', async () => {
    const projectBody = (
        await agent.get(`/api/project/${project.uid}`).expect(200)
    ).body;
    expectProjectedLifecycle(projectBody.Tasks);
    expect(
        projectBody.Tasks.find((row) => row.uid === tasks[0].uid).subtasks.find(
            (row) => row.uid === cancelledSubtask.uid
        )
    ).toMatchObject({ status: 'cancelled', state: 'cancelled' });
    const goalBody = (await agent.get(`/api/goals/${goal.uid}`).expect(200))
        .body.goal;
    expectProjectedLifecycle(goalBody.Tasks);
    expect(goalBody.Tasks).toHaveLength(6);
    expect(
        goalBody.Tasks.find((row) => row.uid === tasks[0].uid).Subtasks.find(
            (row) => row.uid === cancelledSubtask.uid
        )
    ).toMatchObject({ status: 'cancelled', state: 'cancelled' });
});
