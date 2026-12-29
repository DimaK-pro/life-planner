const request = require('supertest');
const app = require('../../../app');
const {
    Task,
    TaskEvent,
    Project,
    Area,
    Goal,
    Person,
    Note,
    RecurringCompletion,
    Tag,
    TaskAttachment,
} = require('../../../models');
const { createTestUser } = require('../../helpers/testUtils');
const { computeTaskEtag } = require('../../../modules/planner/domain/etag');
const {
    getPlannerContext,
} = require('../../../modules/planner/services/contextService');
const searchRepository = require('../../../modules/search/repository');
const {
    fetchSomedayExcludedTaskIds,
} = require('../../../modules/tasks/queries/metrics-queries');
const {
    buildOrdinaryTaskWhere,
} = require('../../../modules/planner/domain/archiveFilter');
const peopleRepository = require('../../../modules/people/repository');
const { getConfig } = require('../../../config/config');
const { serializeTask } = require('../../../modules/tasks/core/serializers');
const taskSummaryService = require('../../../modules/tasks/taskSummaryService');
const projectsService = require('../../../modules/projects/service');

let agent;
let owner;
let other;
let active;
let archived;
let habit;
let archivedHabit;
let foreign;
let parent;
let activeChild;
let completed;
let completedArchived;
let completedHabit;
let completedForeign;
let project;
let projectActive;
let expectedOrdinaryActiveOpenCount;

beforeEach(async () => {
    owner = await createTestUser({
        email: 'reader-owner@example.com',
        uid: 'reader-owner',
    });
    other = await createTestUser({
        email: 'reader-other@example.com',
        uid: 'reader-other',
    });
    global.seedLifePlannerReadinessForOwner(owner);
    agent = request.agent(app);
    await agent
        .post('/api/login')
        .send({ email: owner.email, password: 'password123' })
        .expect(200);
    const archivedAt = new Date('2026-08-20T10:00:00.000Z');
    const completedAt = new Date();

    active = await Task.create({
        uid: 'opaque-reader-task',
        user_id: owner.id,
        name: 'visibility-probe active',
        status: 0,
        archived_at: null,
    });
    archived = await Task.create({
        uid: '00000000-0000-4000-8000-000000002231',
        user_id: owner.id,
        name: 'visibility-probe archived',
        status: 0,
        archived_at: archivedAt,
    });
    habit = await Task.create({
        uid: '00000000-0000-4000-8000-000000002232',
        user_id: owner.id,
        name: 'visibility-probe Habit',
        status: 0,
        habit_mode: true,
        archived_at: null,
    });
    archivedHabit = await Task.create({
        uid: '00000000-0000-4000-8000-000000002233',
        user_id: owner.id,
        name: 'visibility-probe archived Habit',
        status: 0,
        habit_mode: true,
        archived_at: archivedAt,
    });
    foreign = await Task.create({
        uid: '00000000-0000-4000-8000-000000002234',
        user_id: other.id,
        name: 'visibility-probe foreign',
        status: 0,
        archived_at: null,
    });
    parent = await Task.create({
        uid: '00000000-0000-4000-8000-000000002235',
        user_id: owner.id,
        name: 'Reader parent',
        status: 0,
        archived_at: null,
    });
    activeChild = await Task.create({
        uid: '00000000-0000-4000-8000-000000002236',
        user_id: owner.id,
        name: 'Reader active child',
        status: 0,
        parent_task_id: parent.id,
        order: 1,
        archived_at: null,
    });
    await Task.create({
        uid: '00000000-0000-4000-8000-000000002237',
        user_id: owner.id,
        name: 'Reader archived child',
        status: 0,
        parent_task_id: parent.id,
        order: 2,
        archived_at: archivedAt,
    });
    await Task.create({
        uid: '00000000-0000-4000-8000-000000002238',
        user_id: owner.id,
        name: 'Reader Habit child',
        status: 0,
        habit_mode: true,
        parent_task_id: parent.id,
        order: 3,
        archived_at: null,
    });

    completed = await Task.create({
        uid: '00000000-0000-4000-8000-000000002239',
        user_id: owner.id,
        name: 'Completed included',
        status: Task.STATUS.DONE,
        completed_at: completedAt,
        archived_at: null,
    });
    completedArchived = await Task.create({
        uid: '00000000-0000-4000-8000-000000002240',
        user_id: owner.id,
        name: 'Completed archived control',
        status: Task.STATUS.DONE,
        completed_at: completedAt,
        archived_at: archivedAt,
    });
    completedHabit = await Task.create({
        uid: '00000000-0000-4000-8000-000000002241',
        user_id: owner.id,
        name: 'Completed Habit control',
        status: Task.STATUS.DONE,
        habit_mode: true,
        completed_at: completedAt,
        archived_at: null,
    });
    completedForeign = await Task.create({
        uid: '00000000-0000-4000-8000-000000002242',
        user_id: other.id,
        name: 'Completed foreign control',
        status: Task.STATUS.DONE,
        completed_at: completedAt,
        archived_at: null,
    });
    project = await Project.create({
        uid: '00000000-0000-4000-8000-000000002243',
        user_id: owner.id,
        name: 'Reader aggregate project',
        archived_at: null,
    });
    projectActive = await Task.create({
        uid: '00000000-0000-4000-8000-000000002244',
        user_id: owner.id,
        project_id: project.id,
        name: 'Project active ordinary',
        status: Task.STATUS.NOT_STARTED,
        archived_at: null,
    });
    await Task.create({
        uid: '00000000-0000-4000-8000-000000002245',
        user_id: owner.id,
        project_id: project.id,
        name: 'Project archived ordinary',
        status: Task.STATUS.NOT_STARTED,
        archived_at: archivedAt,
    });
    await Task.create({
        uid: '00000000-0000-4000-8000-000000002246',
        user_id: owner.id,
        project_id: project.id,
        name: 'Project active Habit',
        status: Task.STATUS.NOT_STARTED,
        habit_mode: true,
        archived_at: null,
    });
    for (const [eventTask, eventUserId] of [
        [completed, owner.id],
        [completedArchived, owner.id],
        [completedHabit, owner.id],
        [completedForeign, other.id],
    ]) {
        await TaskEvent.create(
            {
                task_id: eventTask.id,
                user_id: eventUserId,
                event_type: 'created',
                created_at: new Date('2026-08-31T07:00:00.000Z'),
            },
            { silent: true }
        );
        await TaskEvent.create(
            {
                task_id: eventTask.id,
                user_id: eventUserId,
                event_type: 'completed',
                created_at: new Date('2026-08-31T08:00:00.000Z'),
            },
            { silent: true }
        );
    }
    expectedOrdinaryActiveOpenCount = 3;
});

const taskSurfaces = [
    [
        'list',
        '/api/tasks?type=all&client_side_filtering=true',
        (body) => body.tasks,
    ],
    [
        'search',
        '/api/search?q=visibility-probe&filters=Task',
        (body) => body.results.filter((row) => row.type === 'Task'),
    ],
];

test.each(taskSurfaces)(
    '%s exposes only owner ordinary active Tasks',
    async (_label, path, rows) => {
        const response = await agent.get(path).expect(200);
        expect(rows(response.body).map((row) => row.uid)).toContain(active.uid);
        expect(rows(response.body).map((row) => row.uid)).not.toEqual(
            expect.arrayContaining([
                archived.uid,
                habit.uid,
                archivedHabit.uid,
                foreign.uid,
            ])
        );
    }
);

test('search repository refuses a missing ordinary owner predicate', async () => {
    await expect(searchRepository.findTasks({}, [], 10, 0)).rejects.toThrow(
        'ordinary owner predicate'
    );
    await expect(searchRepository.countTasks({}, [])).rejects.toThrow(
        'ordinary owner predicate'
    );
});

test.each([
    ['archived', () => archived],
    ['Habit', () => habit],
    ['foreign', () => foreign],
])('generic Task detail hides %s', async (_label, getTask) => {
    for (const path of [
        `/api/task/${getTask().uid}`,
        `/api/task/${getTask().uid}/subtasks`,
        `/api/task/${getTask().uid}/next-iterations`,
        `/api/tasks/${getTask().uid}/attachments`,
    ]) {
        const response = await agent.get(path);
        expect(response.status).toBe(404);
    }
});

test('subtasks include only ordinary active owner children', async () => {
    const response = await agent
        .get(`/api/task/${parent.uid}/subtasks`)
        .expect(200);
    expect(response.body.map((row) => row.uid)).toEqual([activeChild.uid]);
});

test('attachment readers hide rows uploaded by a foreign user', async () => {
    const foreignAttachment = await TaskAttachment.create({
        uid: '00000000-0000-4000-8000-000000002295',
        task_id: active.id,
        user_id: other.id,
        original_filename: 'foreign-secret.txt',
        stored_filename: 'foreign-secret.txt',
        file_size: 12,
        mime_type: 'text/plain',
        file_path: 'tasks/foreign-secret.txt',
    });

    const list = await agent
        .get(`/api/tasks/${active.uid}/attachments`)
        .expect(200);
    expect(list.body.map((row) => row.uid)).not.toContain(
        foreignAttachment.uid
    );
    await agent
        .get(`/api/attachments/${foreignAttachment.uid}/download`)
        .expect(404);
});

test('legacy native archived status never crosses admitted generic readers', async () => {
    const legacyArea = await Area.create({
        uid: '00000000-0000-4000-8000-000000002296',
        user_id: owner.id,
        name: 'Legacy status Area',
        archived_at: null,
    });
    const legacyGoal = await Goal.create({
        uid: '00000000-0000-4000-8000-000000002297',
        user_id: owner.id,
        area_id: legacyArea.id,
        title: 'Legacy status Goal',
        archived_at: null,
    });
    const legacyProject = await Project.create({
        uid: '00000000-0000-4000-8000-000000002298',
        user_id: owner.id,
        area_id: legacyArea.id,
        goal_id: legacyGoal.id,
        name: 'Legacy status Project',
        archived_at: null,
    });
    const legacyPerson = await Person.create({
        uid: '00000000-0000-4000-8000-000000002299',
        user_id: owner.id,
        name: 'Legacy status Person',
    });
    const legacyTag = await Tag.create({
        uid: '00000000-0000-4000-8000-000000002300',
        user_id: owner.id,
        name: 'Legacy status Tag',
    });
    const legacyTask = await Task.create({
        uid: '00000000-0000-4000-8000-000000002301',
        user_id: owner.id,
        project_id: legacyProject.id,
        area_id: legacyArea.id,
        goal_id: legacyGoal.id,
        assigned_to: legacyPerson.uid,
        name: 'legacy-native-archived-status-probe',
        status: Task.STATUS.ARCHIVED,
        archived_at: null,
    });
    const legacyChild = await Task.create({
        uid: '00000000-0000-4000-8000-000000002302',
        user_id: owner.id,
        parent_task_id: parent.id,
        name: 'Legacy native archived child',
        status: Task.STATUS.ARCHIVED,
        archived_at: null,
    });
    await legacyTask.setTags([legacyTag]);
    await TaskAttachment.create({
        uid: '00000000-0000-4000-8000-000000002303',
        task_id: legacyTask.id,
        user_id: owner.id,
        original_filename: 'legacy-status.txt',
        stored_filename: 'legacy-status.txt',
        file_size: 12,
        mime_type: 'text/plain',
        file_path: 'tasks/legacy-status.txt',
    });
    await TaskEvent.create(
        {
            task_id: legacyTask.id,
            user_id: owner.id,
            event_type: 'created',
            created_at: new Date('2026-08-31T06:00:00.000Z'),
        },
        { silent: true }
    );

    for (const path of [
        `/api/task/${legacyTask.uid}`,
        `/api/task/${legacyTask.uid}/subtasks`,
        `/api/task/${legacyTask.uid}/next-iterations`,
        `/api/tasks/${legacyTask.uid}/attachments`,
        `/api/task/${legacyTask.uid}/timeline`,
        `/api/task/${legacyTask.uid}/completion-time`,
    ]) {
        await agent.get(path).expect(404);
    }

    const list = await agent
        .get('/api/tasks')
        .query({ type: 'all', client_side_filtering: 'true' })
        .expect(200);
    expect(JSON.stringify(list.body)).not.toContain(legacyTask.uid);
    expect(JSON.stringify(list.body)).not.toContain(legacyChild.uid);

    const search = await agent
        .get('/api/search')
        .query({ q: 'legacy-native-archived-status-probe', filters: 'Task' })
        .expect(200);
    expect(search.body.results).toEqual([]);

    const metrics = await agent.get('/api/tasks/metrics').expect(200);
    expect(JSON.stringify(metrics.body)).not.toContain(legacyTask.uid);

    const projects = (await agent.get('/api/projects').expect(200)).body
        .projects;
    expect(
        projects.find((row) => row.uid === legacyProject.uid).task_status.total
    ).toBe(0);
    const projectDetail = await agent
        .get(`/api/project/${legacyProject.uid}`)
        .expect(200);
    expect(projectDetail.body.Tasks).toEqual([]);

    const goals = (await agent.get('/api/goals').expect(200)).body.goals;
    expect(
        goals.find((row) => row.uid === legacyGoal.uid).task_status.total
    ).toBe(0);
    const goalDetail = await agent
        .get(`/api/goals/${legacyGoal.uid}`)
        .expect(200);
    expect(goalDetail.body.goal.Tasks).toEqual([]);

    const areas = (await agent.get('/api/areas').expect(200)).body;
    expect(
        areas.find((row) => row.uid === legacyArea.uid).task_status.total
    ).toBe(0);

    const tags = await agent.get('/api/tags').expect(200);
    expect(tags.body.find((row) => row.uid === legacyTag.uid).tasks_count).toBe(
        0
    );
    await expect(
        peopleRepository.countAssignedTasks(legacyPerson.uid, owner.id)
    ).resolves.toBe(0);
});

test('non-UUID Task detail uses the same authoritative ETag as planner context', async () => {
    const detail = await agent.get(`/api/task/${active.uid}`).expect(200);
    const context = await getPlannerContext({
        actor: {
            kind: 'ui',
            userId: owner.id,
            ownerUid: owner.uid,
            ownerTimeZone: owner.timezone,
            apiTokenId: null,
        },
        from: '2026-09-01',
        to: '2026-09-07',
    });
    const contextTask = context.tasks.find((row) => row.uid === active.uid);
    const expected = computeTaskEtag({
        uid: active.uid,
        planner_revision: active.planner_revision,
    });
    expect(contextTask.etag).toBe(expected);
    expect(detail.body.etag).toBe(expected);
    expect(detail.headers.etag).toBe(expected);
});

test('upcoming Task response does not reintroduce an archived Project', async () => {
    const archivedProject = await Project.create({
        uid: '00000000-0000-4000-8000-000000002247',
        user_id: owner.id,
        name: 'Archived upcoming project',
        status: 'planned',
        due_date_at: new Date(Date.now() + 24 * 60 * 60 * 1000),
        archived_at: new Date(),
    });
    const response = await agent
        .get('/api/tasks')
        .query({ type: 'upcoming' })
        .expect(200);
    expect(JSON.stringify(response.body.projects || [])).not.toContain(
        archivedProject.uid
    );
});

test('Task list, detail, search, and metrics hide inactive or foreign scope DTOs', async () => {
    const foreignProject = await Project.create({
        uid: '00000000-0000-4000-8000-000000002248',
        user_id: other.id,
        name: 'Foreign nested scope',
        status: 'planned',
        archived_at: null,
    });
    const archivedArea = await Area.create({
        uid: '00000000-0000-4000-8000-000000002249',
        user_id: owner.id,
        name: 'Archived nested scope',
        archived_at: new Date(),
    });
    const foreignGoal = await Goal.create({
        uid: '00000000-0000-4000-8000-000000002265',
        user_id: other.id,
        title: 'Foreign nested goal',
        archived_at: null,
    });
    const foreignPerson = await Person.create({
        uid: '00000000-0000-4000-8000-000000002266',
        user_id: other.id,
        name: 'Foreign nested person secret',
    });
    const scopedTask = await Task.create({
        uid: '00000000-0000-4000-8000-000000002250',
        user_id: owner.id,
        name: 'nested-scope-visibility-probe',
        status: Task.STATUS.IN_PROGRESS,
        project_id: foreignProject.id,
        area_id: archivedArea.id,
        goal_id: foreignGoal.id,
        assigned_to: foreignPerson.uid,
        involves: [foreignPerson.uid],
        archived_at: null,
    });

    const list = await agent
        .get('/api/tasks')
        .query({ type: 'all', client_side_filtering: 'true' })
        .expect(200);
    const listed = list.body.tasks.find((row) => row.uid === scopedTask.uid);
    expect(listed).toMatchObject({
        project_uid: null,
        area_uid: null,
        goal_uid: null,
        project_id: null,
        area_id: null,
        goal_id: null,
        assigned_to: null,
        involves: [],
        Project: null,
        Area: null,
        AssignedTo: null,
    });

    const detail = await agent.get(`/api/task/${scopedTask.uid}`).expect(200);
    expect(detail.body).toMatchObject({
        project_uid: null,
        area_uid: null,
        goal_uid: null,
        project_id: null,
        area_id: null,
        goal_id: null,
        assigned_to: null,
        involves: [],
        Project: null,
        Area: null,
        AssignedTo: null,
    });

    const search = await agent
        .get('/api/search')
        .query({ q: 'nested-scope-visibility-probe', filters: 'Task' })
        .expect(200);
    expect(
        search.body.results.find((row) => row.uid === scopedTask.uid)
    ).toMatchObject({
        project_uid: null,
        goal_uid: null,
        project_id: null,
        area_id: null,
        goal_id: null,
        assigned_to: null,
        involves: [],
        Project: null,
    });

    const metrics = await agent.get('/api/tasks/metrics').expect(200);
    expect(
        metrics.body.tasks_in_progress.find((row) => row.uid === scopedTask.uid)
    ).toMatchObject({
        project_uid: null,
        area_uid: null,
        goal_uid: null,
        project_id: null,
        area_id: null,
        goal_id: null,
        assigned_to: null,
        involves: [],
        Project: null,
        Area: null,
    });
});

test('Task scope filters fail closed for missing, foreign, and archived scopes', async () => {
    const archivedAt = new Date();
    const foreignProject = await Project.create({
        uid: '00000000-0000-4000-8000-000000002251',
        user_id: other.id,
        name: 'Foreign filter project',
        archived_at: null,
    });
    const archivedProject = await Project.create({
        uid: '00000000-0000-4000-8000-000000002252',
        user_id: owner.id,
        name: 'Archived filter project',
        archived_at: archivedAt,
    });
    const foreignArea = await Area.create({
        uid: '00000000-0000-4000-8000-000000002253',
        user_id: other.id,
        name: 'Foreign filter area',
        archived_at: null,
    });
    const archivedArea = await Area.create({
        uid: '00000000-0000-4000-8000-000000002254',
        user_id: owner.id,
        name: 'Archived filter area',
        archived_at: archivedAt,
    });

    await Task.create({
        uid: '00000000-0000-4000-8000-000000002255',
        user_id: owner.id,
        name: 'Cross-linked scope filter probe',
        status: Task.STATUS.NOT_STARTED,
        project_id: foreignProject.id,
        area_id: foreignArea.id,
        archived_at: null,
    });
    await Task.create({
        uid: '00000000-0000-4000-8000-000000002256',
        user_id: owner.id,
        name: 'Archived-linked scope filter probe',
        status: Task.STATUS.NOT_STARTED,
        project_id: archivedProject.id,
        area_id: archivedArea.id,
        archived_at: null,
    });

    const filters = [
        ['project_uid', '00000000-0000-4000-8000-000000009999'],
        ['project_uid', foreignProject.uid],
        ['project_uid', archivedProject.uid],
        ['project_id', foreignProject.id],
        ['project_id', archivedProject.id],
        ['area_uid', '00000000-0000-4000-8000-000000009998'],
        ['area_uid', foreignArea.uid],
        ['area_uid', archivedArea.uid],
        ['area_id', foreignArea.id],
        ['area_id', archivedArea.id],
    ];

    for (const [field, value] of filters) {
        const response = await agent
            .get('/api/tasks')
            .query({
                type: 'all',
                client_side_filtering: 'true',
                [field]: value,
            })
            .expect(200);
        expect(response.body.tasks).toEqual([]);
    }
});

test('metrics ignore an archived Project due date but retain an active Project due date', async () => {
    const dueToday = new Date();
    const archivedProject = await Project.create({
        uid: '00000000-0000-4000-8000-000000002257',
        user_id: owner.id,
        name: 'Archived due-date scope',
        due_date_at: dueToday,
        archived_at: new Date(),
    });
    const activeProject = await Project.create({
        uid: '00000000-0000-4000-8000-000000002258',
        user_id: owner.id,
        name: 'Active due-date scope',
        due_date_at: dueToday,
        archived_at: null,
    });
    const archivedProjectTask = await Task.create({
        uid: '00000000-0000-4000-8000-000000002259',
        user_id: owner.id,
        name: 'Archived Project due-date probe',
        status: Task.STATUS.NOT_STARTED,
        project_id: archivedProject.id,
        archived_at: null,
    });
    const activeProjectTask = await Task.create({
        uid: '00000000-0000-4000-8000-000000002260',
        user_id: owner.id,
        name: 'Active Project due-date probe',
        status: Task.STATUS.NOT_STARTED,
        project_id: activeProject.id,
        archived_at: null,
    });

    const metrics = await agent.get('/api/tasks/metrics').expect(200);
    const dueUids = metrics.body.tasks_due_today.map((row) => row.uid);
    expect(dueUids).toContain(activeProjectTask.uid);
    expect(dueUids).not.toContain(archivedProjectTask.uid);
});

test('metrics never relabel a legacy archived recurring Task as completed today', async () => {
    const legacyArchived = await Task.create({
        uid: '00000000-0000-4000-8000-000000002280',
        user_id: owner.id,
        name: 'Legacy archived recurring completion control',
        status: Task.STATUS.ARCHIVED,
        archived_at: null,
    });
    const completedAt = new Date();
    await RecurringCompletion.create({
        task_id: legacyArchived.id,
        completed_at: completedAt,
        original_due_date: completedAt,
        skipped: false,
    });

    const metrics = await agent.get('/api/tasks/metrics').expect(200);
    expect(
        metrics.body.tasks_completed_today.map((row) => row.uid)
    ).not.toContain(legacyArchived.uid);
});

test('hidden foreign or archived Projects cannot influence someday exclusions', async () => {
    const somedayTag = await Tag.create({
        uid: '00000000-0000-4000-8000-000000002284',
        user_id: owner.id,
        name: 'someday',
    });
    const foreignProject = await Project.create({
        uid: '00000000-0000-4000-8000-000000002285',
        user_id: other.id,
        name: 'Foreign someday Project',
        archived_at: null,
    });
    const archivedProject = await Project.create({
        uid: '00000000-0000-4000-8000-000000002286',
        user_id: owner.id,
        name: 'Archived someday Project',
        archived_at: new Date(),
    });
    const foreignLinkedTask = await Task.create({
        uid: '00000000-0000-4000-8000-000000002287',
        user_id: owner.id,
        project_id: foreignProject.id,
        name: 'Foreign Project someday exclusion control',
        status: Task.STATUS.NOT_STARTED,
        archived_at: null,
    });
    const archivedLinkedTask = await Task.create({
        uid: '00000000-0000-4000-8000-000000002288',
        user_id: owner.id,
        project_id: archivedProject.id,
        name: 'Archived Project someday exclusion control',
        status: Task.STATUS.NOT_STARTED,
        archived_at: null,
    });
    await foreignProject.setTags([somedayTag]);
    await archivedProject.setTags([somedayTag]);

    const excluded = await fetchSomedayExcludedTaskIds(
        owner.id,
        buildOrdinaryTaskWhere({ ownerUserId: owner.id })
    );
    expect(excluded).not.toEqual(
        expect.arrayContaining([foreignLinkedTask.id, archivedLinkedTask.id])
    );
});

test('Task readers and filters never expose or trust a foreign Tag link', async () => {
    const foreignTag = await Tag.create({
        uid: '00000000-0000-4000-8000-000000002281',
        user_id: other.id,
        name: 'Foreign Tag reader secret',
        color: '#ff0000',
    });
    const taggedTask = await Task.create({
        uid: '00000000-0000-4000-8000-000000002282',
        user_id: owner.id,
        name: 'foreign-tag-reader-probe',
        status: Task.STATUS.IN_PROGRESS,
        archived_at: null,
    });
    const taggedProject = await Project.create({
        uid: '00000000-0000-4000-8000-000000002283',
        user_id: owner.id,
        name: 'foreign-tag-project-probe',
        archived_at: null,
    });
    await taggedTask.setTags([foreignTag]);
    await activeChild.setTags([foreignTag]);
    await taggedProject.setTags([foreignTag]);

    const list = await agent
        .get('/api/tasks')
        .query({ type: 'all', client_side_filtering: 'true' })
        .expect(200);
    const listed = list.body.tasks.find((row) => row.uid === taggedTask.uid);
    expect(JSON.stringify(listed)).not.toContain(foreignTag.name);

    const detail = await agent.get(`/api/task/${taggedTask.uid}`).expect(200);
    expect(JSON.stringify(detail.body)).not.toContain(foreignTag.name);

    const search = await agent
        .get('/api/search')
        .query({ q: 'foreign-tag-reader-probe', filters: 'Task' })
        .expect(200);
    expect(JSON.stringify(search.body)).not.toContain(foreignTag.name);

    const projectSearch = await agent
        .get('/api/search')
        .query({
            q: 'foreign-tag-project-probe',
            filters: 'Project',
            extras: 'has_tags',
        })
        .expect(200);
    expect(projectSearch.body.results.map((row) => row.uid)).not.toContain(
        taggedProject.uid
    );

    const metrics = await agent.get('/api/tasks/metrics').expect(200);
    const metricTask = metrics.body.tasks_in_progress.find(
        (row) => row.uid === taggedTask.uid
    );
    expect(JSON.stringify(metricTask)).not.toContain(foreignTag.name);

    const subtasks = await agent
        .get(`/api/task/${parent.uid}/subtasks`)
        .expect(200);
    expect(JSON.stringify(subtasks.body)).not.toContain(foreignTag.name);

    const filtered = await agent
        .get('/api/tasks')
        .query({
            type: 'all',
            client_side_filtering: 'true',
            tag: foreignTag.name,
        })
        .expect(200);
    expect(filtered.body.tasks).toEqual([]);
});

test('Task readers preserve valid owner scope and Person links', async () => {
    const ownerArea = await Area.create({
        uid: '00000000-0000-4000-8000-000000002289',
        user_id: owner.id,
        name: 'Owner linked Area',
        archived_at: null,
    });
    const ownerGoal = await Goal.create({
        uid: '00000000-0000-4000-8000-000000002290',
        user_id: owner.id,
        area_id: ownerArea.id,
        title: 'Owner linked Goal',
        archived_at: null,
    });
    const ownerProject = await Project.create({
        uid: '00000000-0000-4000-8000-000000002291',
        user_id: owner.id,
        area_id: ownerArea.id,
        goal_id: ownerGoal.id,
        name: 'Owner linked Project',
        archived_at: null,
    });
    const assignedPerson = await Person.create({
        uid: '00000000-0000-4000-8000-000000002292',
        user_id: owner.id,
        name: 'Owner assigned Person',
    });
    const involvedPerson = await Person.create({
        uid: '00000000-0000-4000-8000-000000002293',
        user_id: owner.id,
        name: 'Owner involved Person',
    });
    const validLinks = {
        project_id: ownerProject.id,
        area_id: ownerArea.id,
        goal_id: ownerGoal.id,
        assigned_to: assignedPerson.uid,
        involves: [involvedPerson.uid],
    };
    await parent.update({
        ...validLinks,
        name: 'owner-link-preservation-probe',
        status: Task.STATUS.IN_PROGRESS,
    });
    await activeChild.update(validLinks);

    const expectedTopLevel = {
        ...validLinks,
        project_uid: ownerProject.uid,
        area_uid: ownerArea.uid,
        goal_uid: ownerGoal.uid,
        Project: expect.objectContaining({ uid: ownerProject.uid }),
        Area: expect.objectContaining({ uid: ownerArea.uid }),
        Goal: expect.objectContaining({ uid: ownerGoal.uid }),
        AssignedTo: expect.objectContaining({ uid: assignedPerson.uid }),
    };
    const expectedNested = {
        ...validLinks,
        Project: expect.objectContaining({ uid: ownerProject.uid }),
        Area: expect.objectContaining({ uid: ownerArea.uid }),
        Goal: expect.objectContaining({ uid: ownerGoal.uid }),
        AssignedTo: expect.objectContaining({ uid: assignedPerson.uid }),
    };

    const list = await agent
        .get('/api/tasks')
        .query({ type: 'all', client_side_filtering: 'true' })
        .expect(200);
    const listed = list.body.tasks.find((row) => row.uid === parent.uid);
    expect(listed).toMatchObject(expectedTopLevel);
    expect(
        listed.subtasks.find((row) => row.uid === activeChild.uid)
    ).toMatchObject(expectedNested);

    const detail = await agent.get(`/api/task/${parent.uid}`).expect(200);
    expect(detail.body).toMatchObject(expectedTopLevel);
    expect(
        detail.body.subtasks.find((row) => row.uid === activeChild.uid)
    ).toMatchObject(expectedNested);

    const search = await agent
        .get('/api/search')
        .query({ q: 'owner-link-preservation-probe', filters: 'Task' })
        .expect(200);
    expect(
        search.body.results.find((row) => row.uid === parent.uid)
    ).toMatchObject(expectedTopLevel);

    const metrics = await agent.get('/api/tasks/metrics').expect(200);
    expect(
        metrics.body.tasks_in_progress.find((row) => row.uid === parent.uid)
    ).toMatchObject(expectedTopLevel);

    const subtasks = await agent
        .get(`/api/task/${parent.uid}/subtasks`)
        .expect(200);
    expect(
        subtasks.body.find((row) => row.uid === activeChild.uid)
    ).toMatchObject(expectedTopLevel);
});

test('Task DTOs hide foreign parent IDs and preserve valid owner parent IDs', async () => {
    await activeChild.update({ recurring_parent_id: completedForeign.id });
    const ownerNested = await Task.create({
        uid: '00000000-0000-4000-8000-000000002302',
        user_id: owner.id,
        name: 'Owner nested recurring parent probe',
        status: Task.STATUS.NOT_STARTED,
        parent_task_id: parent.id,
        recurring_parent_id: completed.id,
        archived_at: null,
    });
    const foreignLinked = await Task.create({
        uid: '00000000-0000-4000-8000-000000002299',
        user_id: owner.id,
        name: 'Foreign parent link probe',
        status: Task.STATUS.NOT_STARTED,
        parent_task_id: foreign.id,
        recurring_parent_id: completedForeign.id,
        archived_at: null,
    });
    const ownerLinked = await Task.create({
        uid: '00000000-0000-4000-8000-000000002300',
        user_id: owner.id,
        name: 'Owner parent link probe',
        status: Task.STATUS.NOT_STARTED,
        parent_task_id: parent.id,
        recurring_parent_id: completed.id,
        archived_at: null,
    });

    const foreignDetail = await agent
        .get(`/api/task/${foreignLinked.uid}`)
        .expect(200);
    expect(foreignDetail.body).toMatchObject({
        parent_task_id: null,
        parent_task: null,
        recurring_parent_id: null,
        recurring_parent_uid: null,
    });

    const ownerDetail = await agent
        .get(`/api/task/${ownerLinked.uid}`)
        .expect(200);
    expect(ownerDetail.body).toMatchObject({
        parent_task_id: parent.id,
        parent_task: expect.objectContaining({
            id: parent.id,
            uid: parent.uid,
        }),
        recurring_parent_id: completed.id,
        recurring_parent_uid: completed.uid,
    });

    const parentDetail = await agent.get(`/api/task/${parent.uid}`).expect(200);
    expect(
        parentDetail.body.subtasks.find((row) => row.uid === activeChild.uid)
    ).toMatchObject({
        parent_task_id: parent.id,
        recurring_parent_id: null,
        recurring_parent_uid: null,
    });
    expect(
        parentDetail.body.subtasks.find((row) => row.uid === ownerNested.uid)
    ).toMatchObject({
        parent_task_id: parent.id,
        recurring_parent_id: completed.id,
        recurring_parent_uid: completed.uid,
    });
});

test('Project and Goal detail preserve valid owner Task links', async () => {
    const ownerArea = await Area.create({
        uid: '00000000-0000-4000-8000-000000002294',
        user_id: owner.id,
        name: 'Aggregate owner Area',
        archived_at: null,
    });
    const ownerGoal = await Goal.create({
        uid: '00000000-0000-4000-8000-000000002295',
        user_id: owner.id,
        area_id: ownerArea.id,
        title: 'Aggregate owner Goal',
        archived_at: null,
    });
    const assignedPerson = await Person.create({
        uid: '00000000-0000-4000-8000-000000002296',
        user_id: owner.id,
        name: 'Aggregate assigned Person',
    });
    const involvedPerson = await Person.create({
        uid: '00000000-0000-4000-8000-000000002297',
        user_id: owner.id,
        name: 'Aggregate involved Person',
    });
    await project.update({ area_id: ownerArea.id, goal_id: ownerGoal.id });
    const validLinks = {
        project_id: project.id,
        area_id: ownerArea.id,
        goal_id: ownerGoal.id,
        assigned_to: assignedPerson.uid,
        involves: [involvedPerson.uid],
    };
    await projectActive.update(validLinks);
    const linkedChild = await Task.create({
        uid: '00000000-0000-4000-8000-000000002298',
        user_id: owner.id,
        parent_task_id: projectActive.id,
        name: 'Aggregate linked child',
        status: Task.STATUS.NOT_STARTED,
        archived_at: null,
        ...validLinks,
        recurring_parent_id: completedForeign.id,
    });
    const ownerRecurringChild = await Task.create({
        uid: '00000000-0000-4000-8000-000000002303',
        user_id: owner.id,
        parent_task_id: projectActive.id,
        name: 'Aggregate owner recurring child',
        status: Task.STATUS.NOT_STARTED,
        archived_at: null,
        ...validLinks,
        recurring_parent_id: completed.id,
    });
    const expectedLinks = {
        ...validLinks,
        Project: expect.objectContaining({ uid: project.uid }),
        Area: expect.objectContaining({ uid: ownerArea.uid }),
        Goal: expect.objectContaining({ uid: ownerGoal.uid }),
        AssignedTo: expect.objectContaining({ uid: assignedPerson.uid }),
    };

    const projectDetail = await agent
        .get(`/api/project/${project.uid}`)
        .expect(200);
    const projectTask = projectDetail.body.Tasks.find(
        (row) => row.uid === projectActive.uid
    );
    expect(projectTask).toMatchObject({
        ...expectedLinks,
        parent_task_id: null,
        recurring_parent_id: null,
        recurring_parent_uid: null,
    });
    expect(
        projectTask.subtasks.find((row) => row.uid === linkedChild.uid)
    ).toMatchObject({
        ...expectedLinks,
        parent_task_id: projectActive.id,
        recurring_parent_id: null,
        recurring_parent_uid: null,
    });
    expect(
        projectTask.subtasks.find((row) => row.uid === ownerRecurringChild.uid)
    ).toMatchObject({
        ...expectedLinks,
        parent_task_id: projectActive.id,
        recurring_parent_id: completed.id,
        recurring_parent_uid: completed.uid,
    });

    const goalDetail = await agent
        .get(`/api/goals/${ownerGoal.uid}`)
        .expect(200);
    const goalTask = goalDetail.body.goal.Tasks.find(
        (row) => row.uid === projectActive.uid
    );
    expect(goalTask).toMatchObject(expectedLinks);
    expect(
        goalTask.Subtasks.find((row) => row.uid === linkedChild.uid)
    ).toMatchObject(expectedLinks);
});

test('GTD report never projects a foreign Area through an owner Project', async () => {
    const foreignArea = await Area.create({
        uid: '00000000-0000-4000-8000-000000002261',
        user_id: other.id,
        name: 'Foreign report area secret',
        archived_at: null,
    });
    const stalled = await Project.create({
        uid: '00000000-0000-4000-8000-000000002262',
        user_id: owner.id,
        name: 'Foreign-area stalled project',
        status: 'in_progress',
        area_id: foreignArea.id,
        archived_at: null,
    });
    const waiting = await Project.create({
        uid: '00000000-0000-4000-8000-000000002263',
        user_id: owner.id,
        name: 'Foreign-area waiting project',
        status: 'waiting',
        area_id: foreignArea.id,
        archived_at: null,
    });
    const debt = await Project.create({
        uid: '00000000-0000-4000-8000-000000002264',
        user_id: owner.id,
        name: 'Foreign-area debt project',
        status: 'planned',
        area_id: foreignArea.id,
        archived_at: null,
    });

    const report = (await agent.get('/api/reports/gtd').expect(200)).body;
    expect(
        report.weekly_review.stalled_projects.find(
            (row) => row.id === stalled.id
        )
    ).toMatchObject({ area: null });
    expect(
        report.weekly_review.waiting_for.find((row) => row.id === waiting.id)
    ).toMatchObject({ area: null });
    expect(
        report.project_health.action_debt.find((row) => row.id === debt.id)
    ).toMatchObject({ area: null });
    expect(JSON.stringify(report)).not.toContain(foreignArea.name);
});

test('Project detail does not reveal whether a foreign Project exists', async () => {
    const foreignProject = await Project.create({
        uid: '00000000-0000-4000-8000-000000002305',
        user_id: other.id,
        name: 'Foreign Project existence probe',
        archived_at: null,
    });

    const foreignResponse = await agent.get(
        `/api/project/${foreignProject.uid}`
    );
    const missingResponse = await agent.get(
        '/api/project/00000000-0000-4000-8000-000000009999'
    );

    expect(foreignResponse.status).toBe(404);
    expect(missingResponse.status).toBe(404);
    expect(foreignResponse.body).toEqual(missingResponse.body);
});

test('Project and Goal readers hide foreign or archived scope links and raw IDs', async () => {
    const archivedAt = new Date();
    const foreignArea = await Area.create({
        uid: '00000000-0000-4000-8000-000000002267',
        user_id: other.id,
        name: 'Foreign Project and Goal Area secret',
        archived_at: null,
    });
    const archivedArea = await Area.create({
        uid: '00000000-0000-4000-8000-000000002268',
        user_id: owner.id,
        name: 'Archived Project and Goal Area',
        archived_at: archivedAt,
    });
    const foreignGoal = await Goal.create({
        uid: '00000000-0000-4000-8000-000000002269',
        user_id: other.id,
        title: 'Foreign Project Goal secret',
        archived_at: null,
    });
    const archivedGoal = await Goal.create({
        uid: '00000000-0000-4000-8000-000000002270',
        user_id: owner.id,
        title: 'Archived Project Goal',
        archived_at: archivedAt,
    });
    const foreignLinkedProject = await Project.create({
        uid: '00000000-0000-4000-8000-000000002271',
        user_id: owner.id,
        name: 'Foreign-linked Project',
        area_id: foreignArea.id,
        goal_id: foreignGoal.id,
        archived_at: null,
    });
    const archivedLinkedProject = await Project.create({
        uid: '00000000-0000-4000-8000-000000002272',
        user_id: owner.id,
        name: 'Archived-linked Project',
        area_id: archivedArea.id,
        goal_id: archivedGoal.id,
        archived_at: null,
    });
    const foreignLinkedGoal = await Goal.create({
        uid: '00000000-0000-4000-8000-000000002273',
        user_id: owner.id,
        title: 'Foreign-linked Goal',
        area_id: foreignArea.id,
        archived_at: null,
    });
    const archivedLinkedGoal = await Goal.create({
        uid: '00000000-0000-4000-8000-000000002274',
        user_id: owner.id,
        title: 'Archived-linked Goal',
        area_id: archivedArea.id,
        archived_at: null,
    });

    const projects = (await agent.get('/api/projects').expect(200)).body
        .projects;
    for (const target of [foreignLinkedProject, archivedLinkedProject]) {
        expect(projects.find((row) => row.uid === target.uid)).toMatchObject({
            area_id: null,
            goal_id: null,
            Area: null,
            Goal: null,
        });
    }
    const projectDetail = await agent
        .get(`/api/project/${foreignLinkedProject.uid}`)
        .expect(200);
    expect(projectDetail.body).toMatchObject({
        area_id: null,
        goal_id: null,
        Area: null,
        Goal: null,
    });

    const goals = (await agent.get('/api/goals').expect(200)).body.goals;
    for (const target of [foreignLinkedGoal, archivedLinkedGoal]) {
        expect(goals.find((row) => row.uid === target.uid)).toMatchObject({
            area_id: null,
            Area: null,
        });
    }
    const goalDetail = await agent
        .get(`/api/goals/${foreignLinkedGoal.uid}`)
        .expect(200);
    expect(goalDetail.body.goal).toMatchObject({ area_id: null, Area: null });
});

test('Project readers hide foreign or archived source template raw IDs while baseline remains unchanged', async () => {
    const archivedAt = new Date();
    const foreignTemplate = await Project.create({
        uid: '00000000-0000-4000-8000-000000002313',
        user_id: other.id,
        name: 'Foreign source template secret',
        is_template: true,
        archived_at: null,
    });
    const archivedTemplate = await Project.create({
        uid: '00000000-0000-4000-8000-000000002314',
        user_id: owner.id,
        name: 'Archived source template secret',
        is_template: true,
        archived_at: archivedAt,
    });
    const foreignSourceProject = await Project.create({
        uid: '00000000-0000-4000-8000-000000002315',
        user_id: owner.id,
        name: 'Foreign source clone',
        source_template_id: foreignTemplate.id,
        archived_at: null,
    });
    const archivedSourceProject = await Project.create({
        uid: '00000000-0000-4000-8000-000000002316',
        user_id: owner.id,
        name: 'Archived source clone',
        source_template_id: archivedTemplate.id,
        archived_at: null,
    });

    const list = (await agent.get('/api/projects').expect(200)).body.projects;
    for (const target of [foreignSourceProject, archivedSourceProject]) {
        expect(list.find((row) => row.uid === target.uid)).toMatchObject({
            source_template_id: null,
        });
        const detail = await agent
            .get(`/api/project/${target.uid}`)
            .expect(200);
        expect(detail.body).toMatchObject({ source_template_id: null });
    }

    const config = getConfig();
    expect(config.lifePlannerEnabled).toBe(true);
    config.lifePlannerEnabled = false;
    try {
        const baselineList = await projectsService.getAll(owner.id, {});
        expect(
            baselineList.projects.find(
                (row) => row.uid === foreignSourceProject.uid
            ).source_template_id
        ).toBe(foreignTemplate.id);
        const baselineDetail = await projectsService.getByUid(
            owner.id,
            foreignSourceProject.uid,
            'UTC'
        );
        expect(baselineDetail.source_template_id).toBe(foreignTemplate.id);
    } finally {
        config.lifePlannerEnabled = true;
    }
});

test('Project and Goal area filters fail closed outside the active owner scope', async () => {
    const archivedAt = new Date();
    const foreignArea = await Area.create({
        uid: '00000000-0000-4000-8000-000000002275',
        user_id: other.id,
        name: 'Foreign filter scope',
        archived_at: null,
    });
    const archivedArea = await Area.create({
        uid: '00000000-0000-4000-8000-000000002276',
        user_id: owner.id,
        name: 'Archived filter scope',
        archived_at: archivedAt,
    });
    await Project.create({
        uid: '00000000-0000-4000-8000-000000002277',
        user_id: owner.id,
        name: 'Cross-linked Project filter probe',
        area_id: foreignArea.id,
        archived_at: null,
    });
    await Goal.create({
        uid: '00000000-0000-4000-8000-000000002278',
        user_id: owner.id,
        title: 'Cross-linked Goal filter probe',
        area_id: foreignArea.id,
        archived_at: null,
    });

    const projectFilters = [
        ['area', '00000000-0000-4000-8000-000000009997'],
        ['area', foreignArea.uid],
        ['area', archivedArea.uid],
        ['area_id', foreignArea.id],
        ['area_id', archivedArea.id],
    ];
    for (const [field, value] of projectFilters) {
        const response = await agent
            .get('/api/projects')
            .query({ [field]: value })
            .expect(200);
        expect(response.body.projects).toEqual([]);
    }

    for (const value of [foreignArea.id, archivedArea.id, 999999]) {
        const response = await agent
            .get('/api/goals')
            .query({ area_id: value })
            .expect(200);
        expect(response.body.goals).toEqual([]);
    }
});

test('Project detail never includes a foreign Note attached to the owner Project', async () => {
    const foreignNote = await Note.create({
        uid: '00000000-0000-4000-8000-000000002279',
        user_id: other.id,
        project_id: project.id,
        title: 'Foreign project Note secret',
        content: 'This content belongs to another owner',
    });

    const response = await agent.get(`/api/project/${project.uid}`).expect(200);
    expect(response.body.Notes).toEqual([]);
    expect(JSON.stringify(response.body)).not.toContain(foreignNote.title);
    expect(JSON.stringify(response.body)).not.toContain(foreignNote.content);
});

test('metrics and GTD report contain no archived or Habit Task facts', async () => {
    const [metrics, report] = await Promise.all([
        agent.get('/api/tasks/metrics').expect(200),
        agent.get('/api/reports/gtd').expect(200),
    ]);
    expect(metrics.body.total_open_tasks).toBe(expectedOrdinaryActiveOpenCount);
    const suggested = JSON.stringify(metrics.body.suggested_tasks);
    for (const excluded of [archived, habit, archivedHabit, foreign]) {
        expect(suggested).not.toContain(excluded.uid);
    }
    const completedAcrossEightWeeks =
        report.body.completion_trends.weeks.reduce(
            (sum, week) => sum + week.count,
            0
        );
    expect(completedAcrossEightWeeks).toBe(1);
});

test.each([
    ['timeline', (task) => `/api/task/${task.uid}/timeline`],
    ['completion-time', (task) => `/api/task/${task.uid}/completion-time`],
])(
    '%s detail hides archived, Habit, and foreign Tasks before event reads',
    async (_label, path) => {
        for (const excluded of [
            completedArchived,
            completedHabit,
            completedForeign,
        ]) {
            const response = await agent.get(path(excluded));
            expect(response.status).toBe(404);
        }
        const readable = await agent.get(path(completed));
        expect(readable.status).toBe(200);
    }
);

test('event analytics include only owner ordinary active Task events', async () => {
    const foreignProject = await Project.create({
        uid: '00000000-0000-4000-8000-000000002294',
        user_id: other.id,
        name: 'Foreign completion analytics Project secret',
        archived_at: null,
    });
    await completed.update({ project_id: foreignProject.id });
    await TaskEvent.create(
        {
            task_id: completed.id,
            user_id: other.id,
            event_type: 'created',
            created_at: new Date('2026-08-31T06:00:00.000Z'),
        },
        { silent: true }
    );
    await TaskEvent.create(
        {
            task_id: completed.id,
            user_id: other.id,
            event_type: 'completed',
            created_at: new Date('2026-08-31T09:00:00.000Z'),
        },
        { silent: true }
    );

    const timeline = await agent
        .get(`/api/task/${completed.uid}/timeline`)
        .expect(200);
    expect(timeline.body.map((row) => row.user_id)).not.toContain(other.id);
    expect(JSON.stringify(timeline.body)).not.toContain(other.email);

    const productivity = await agent
        .get('/api/user/productivity-metrics')
        .expect(200);
    expect(productivity.body.total_events).toBe(2);
    expect(productivity.body.tasks_completed).toBe(1);
    expect(productivity.body.completion_times).toHaveLength(1);
    expect(productivity.body.completion_times[0].task_id).toBe(completed.id);

    const activity = await agent
        .get(
            '/api/user/activity-summary?startDate=2026-08-30T00:00:00.000Z&endDate=2026-09-02T00:00:00.000Z'
        )
        .expect(200);
    expect(activity.body.reduce((sum, row) => sum + Number(row.count), 0)).toBe(
        2
    );

    const analytics = await agent
        .get('/api/tasks/completion-analytics?limit=50&offset=0')
        .expect(200);
    expect(analytics.body.tasks.map((row) => row.task_id)).toEqual([
        completed.id,
    ]);
    expect(analytics.body.tasks[0].project_name).toBeNull();
    expect(analytics.body.tasks[0].duration_hours).toBe(1);
    expect(JSON.stringify(analytics.body)).not.toContain(foreignProject.name);
    expect(JSON.stringify(analytics.body)).not.toContain(
        completedArchived.name
    );
    expect(JSON.stringify(analytics.body)).not.toContain(completedHabit.name);
});

test('Task today move counts ignore events written by another owner', async () => {
    await TaskEvent.bulkCreate([
        {
            task_id: active.id,
            user_id: owner.id,
            event_type: 'today_changed',
            field_name: 'today',
            new_value: { today: true },
        },
        {
            task_id: active.id,
            user_id: other.id,
            event_type: 'today_changed',
            field_name: 'today',
            new_value: { today: true },
        },
    ]);

    const detail = await agent.get(`/api/task/${active.uid}`).expect(200);
    expect(detail.body.today_move_count).toBe(1);

    const list = await agent
        .get('/api/tasks?type=all&client_side_filtering=true')
        .expect(200);
    const listed = list.body.tasks.find((row) => row.uid === active.uid);
    expect(listed.today_move_count).toBe(1);
});

test('baseline Task serialization retains actor-agnostic today move counts', async () => {
    await TaskEvent.bulkCreate([
        {
            task_id: active.id,
            user_id: owner.id,
            event_type: 'today_changed',
            field_name: 'today',
            new_value: { today: true },
        },
        {
            task_id: active.id,
            user_id: other.id,
            event_type: 'today_changed',
            field_name: 'today',
            new_value: { today: true },
        },
    ]);

    const config = getConfig();
    expect(config.lifePlannerEnabled).toBe(true);
    config.lifePlannerEnabled = false;
    try {
        const serialized = await serializeTask(active, 'UTC', {
            ordinaryTaskWhere: { user_id: owner.id },
        });
        expect(serialized.today_move_count).toBe(2);
    } finally {
        config.lifePlannerEnabled = true;
    }
});

test('manual Task summary includes only owner ordinary active data', async () => {
    const activeProject = await Project.create({
        uid: '00000000-0000-4000-8000-000000002306',
        user_id: owner.id,
        name: 'Summary active Project',
        archived_at: null,
    });
    const foreignProject = await Project.create({
        uid: '00000000-0000-4000-8000-000000002307',
        user_id: other.id,
        name: 'Summary foreign Project secret',
        archived_at: null,
    });
    const dueNow = new Date();

    await Task.bulkCreate([
        {
            uid: '00000000-0000-4000-8000-000000002308',
            user_id: owner.id,
            project_id: activeProject.id,
            name: 'Summary owner visible',
            due_date: dueNow,
            status: Task.STATUS.NOT_STARTED,
            archived_at: null,
        },
        {
            uid: '00000000-0000-4000-8000-000000002309',
            user_id: owner.id,
            project_id: foreignProject.id,
            name: 'Summary foreign-linked owner Task',
            due_date: dueNow,
            status: Task.STATUS.NOT_STARTED,
            archived_at: null,
        },
        {
            uid: '00000000-0000-4000-8000-000000002310',
            user_id: owner.id,
            name: 'Summary Habit secret',
            due_date: dueNow,
            status: Task.STATUS.NOT_STARTED,
            habit_mode: true,
            archived_at: null,
        },
        {
            uid: '00000000-0000-4000-8000-000000002311',
            user_id: owner.id,
            name: 'Summary archived secret',
            due_date: dueNow,
            status: Task.STATUS.NOT_STARTED,
            archived_at: dueNow,
        },
        {
            uid: '00000000-0000-4000-8000-000000002312',
            user_id: owner.id,
            name: 'Summary legacy status secret',
            due_date: dueNow,
            status: Task.STATUS.ARCHIVED,
            archived_at: null,
        },
        {
            uid: '00000000-0000-4000-8000-000000002317',
            user_id: owner.id,
            name: 'Summary cancelled secret',
            due_date: dueNow,
            status: Task.STATUS.CANCELLED,
            archived_at: null,
        },
    ]);

    const summary = await taskSummaryService.generateSummaryForUser(owner.id);
    expect(summary).toContain('Summary owner visible');
    expect(summary).toContain('Summary active Project');
    expect(summary).toContain('Summary foreign\\-linked owner Task');
    expect(summary).not.toContain('Summary foreign Project secret');
    expect(summary).not.toContain('Summary Habit secret');
    expect(summary).not.toContain('Summary archived secret');
    expect(summary).not.toContain('Summary legacy status secret');
    expect(summary).not.toContain('Summary cancelled secret');
});

test('project list aggregates and detail contain only owner ordinary active Tasks', async () => {
    const list = await agent.get('/api/projects').expect(200);
    const listed = list.body.projects.find((row) => row.uid === project.uid);
    expect(listed.task_status).toEqual({
        total: 1,
        open: 1,
        waiting: 0,
        done: 0,
        cancelled: 0,
    });
    expect(listed.completion_percentage).toBe(0);
    expect(listed.Tasks).toBeUndefined();

    const detail = await agent.get(`/api/project/${project.uid}`).expect(200);
    expect(detail.body.Tasks.map((task) => task.uid)).toEqual([
        projectActive.uid,
    ]);
});
