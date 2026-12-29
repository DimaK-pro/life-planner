'use strict';

const request = require('supertest');
const app = require('../../../app');
const { Project, Task, Area, Goal, Tag, Person } = require('../../../models');
const { createTestUser } = require('../../helpers/testUtils');
const templatesService = require('../../../modules/templates/service');
const { getConfig } = require('../../../config/config');

const UID = Object.freeze({
    activeTemplate: '00000000-0000-4000-8000-000000002601',
    safeTemplate: '00000000-0000-4000-8000-000000002602',
    archivedTemplate: '00000000-0000-4000-8000-000000002603',
    foreignTemplate: '00000000-0000-4000-8000-000000002604',
    missingTemplate: '00000000-0000-4000-8000-000000002605',
    foreignSource: '00000000-0000-4000-8000-000000002606',
    safeSource: '00000000-0000-4000-8000-000000002607',
});

let agent;
let owner;
let other;
let fixture;

afterEach(async () => {
    await Person.destroy({ where: {} });
});

async function createTask(values, options = {}) {
    return Task.create(
        {
            recurrence_type: 'none',
            habit_mode: false,
            archived_at: null,
            status: Task.STATUS.NOT_STARTED,
            ...values,
        },
        options
    );
}

beforeEach(async () => {
    owner = await createTestUser({
        email: 'template-reader-owner@example.com',
        uid: 'template-reader-owner',
    });
    other = await createTestUser({
        email: 'template-reader-other@example.com',
        uid: 'template-reader-other',
    });
    global.seedLifePlannerReadinessForOwner(owner);

    agent = request.agent(app);
    await agent
        .post('/api/login')
        .send({ email: owner.email, password: 'password123' })
        .expect(200);

    const archivedAt = new Date('2026-08-20T10:00:00.000Z');
    const ownerArea = await Area.create({
        uid: '00000000-0000-4000-8000-000000002608',
        user_id: owner.id,
        name: 'Owner active Area',
        archived_at: null,
    });
    const foreignArea = await Area.create({
        uid: '00000000-0000-4000-8000-000000002609',
        user_id: other.id,
        name: 'Foreign Area secret',
        archived_at: null,
    });
    const archivedArea = await Area.create({
        uid: '00000000-0000-4000-8000-000000002610',
        user_id: owner.id,
        name: 'Owner archived Area secret',
        archived_at: archivedAt,
    });
    const ownerGoal = await Goal.create({
        uid: '00000000-0000-4000-8000-000000002611',
        user_id: owner.id,
        area_id: ownerArea.id,
        title: 'Owner active Goal',
        archived_at: null,
    });
    const foreignGoal = await Goal.create({
        uid: '00000000-0000-4000-8000-000000002612',
        user_id: other.id,
        area_id: foreignArea.id,
        title: 'Foreign Goal secret',
        archived_at: null,
    });
    const archivedGoal = await Goal.create({
        uid: '00000000-0000-4000-8000-000000002613',
        user_id: owner.id,
        area_id: archivedArea.id,
        title: 'Owner archived Goal secret',
        archived_at: archivedAt,
    });

    const foreignSource = await Project.create({
        uid: UID.foreignSource,
        user_id: other.id,
        name: 'Foreign source Project secret',
        archived_at: null,
    });
    const safeSource = await Project.create({
        uid: UID.safeSource,
        user_id: owner.id,
        name: 'Owner active source Project',
        archived_at: null,
    });
    const activeTemplate = await Project.create({
        uid: UID.activeTemplate,
        user_id: owner.id,
        name: 'Owner active unsafe-linked Template',
        is_template: true,
        area_id: foreignArea.id,
        goal_id: archivedGoal.id,
        source_template_id: foreignSource.id,
        archived_at: null,
    });
    const safeTemplate = await Project.create({
        uid: UID.safeTemplate,
        user_id: owner.id,
        name: 'Owner active safe-linked Template',
        is_template: true,
        area_id: ownerArea.id,
        goal_id: ownerGoal.id,
        source_template_id: safeSource.id,
        archived_at: null,
    });
    await Project.create({
        uid: UID.archivedTemplate,
        user_id: owner.id,
        name: 'Owner archived Template',
        is_template: true,
        area_id: foreignArea.id,
        goal_id: archivedGoal.id,
        source_template_id: foreignSource.id,
        archived_at: archivedAt,
    });
    await Project.create({
        uid: UID.foreignTemplate,
        user_id: other.id,
        name: 'Foreign Template secret',
        is_template: true,
        archived_at: null,
    });

    const ownerTag = await Tag.create({
        uid: '00000000-0000-4000-8000-000000002614',
        user_id: owner.id,
        name: 'Owner template tag',
    });
    const foreignTag = await Tag.create({
        uid: '00000000-0000-4000-8000-000000002615',
        user_id: other.id,
        name: 'Foreign tag secret',
    });
    await activeTemplate.setTags([ownerTag, foreignTag]);
    await safeTemplate.setTags([ownerTag]);

    const ownerPerson = await Person.create({
        user_id: owner.id,
        name: 'Owner person',
    });
    const foreignPerson = await Person.create({
        user_id: other.id,
        name: 'Foreign person secret',
    });
    const foreignRecurringParent = await createTask({
        uid: '00000000-0000-4000-8000-000000002618',
        user_id: other.id,
        name: 'Foreign recurring parent secret',
    });
    const safeRecurringParent = await createTask({
        uid: '00000000-0000-4000-8000-000000002630',
        user_id: owner.id,
        name: 'Owner safe recurring parent',
    });
    const visibleParent = await createTask({
        uid: '00000000-0000-4000-8000-000000002619',
        user_id: owner.id,
        project_id: activeTemplate.id,
        area_id: foreignArea.id,
        goal_id: foreignGoal.id,
        assigned_to: ownerPerson.uid,
        involves: [ownerPerson.uid, foreignPerson.uid],
        name: 'Visible ordinary template task',
    });
    await visibleParent.setTags([ownerTag, foreignTag]);

    const visibleSubtask = await createTask({
        uid: '00000000-0000-4000-8000-000000002620',
        user_id: owner.id,
        project_id: activeTemplate.id,
        parent_task_id: visibleParent.id,
        recurring_parent_id: foreignRecurringParent.id,
        area_id: archivedArea.id,
        goal_id: archivedGoal.id,
        assigned_to: foreignPerson.uid,
        involves: [ownerPerson.uid, foreignPerson.uid],
        name: 'Visible ordinary template subtask',
    });
    await visibleSubtask.setTags([ownerTag, foreignTag]);

    const safeLinkedParent = await createTask({
        uid: '00000000-0000-4000-8000-000000002631',
        user_id: owner.id,
        project_id: safeTemplate.id,
        area_id: ownerArea.id,
        goal_id: ownerGoal.id,
        assigned_to: ownerPerson.uid,
        involves: [ownerPerson.uid],
        name: 'Owner safe-linked template task',
    });
    await safeLinkedParent.setTags([ownerTag]);
    const safeLinkedSubtask = await createTask({
        uid: '00000000-0000-4000-8000-000000002632',
        user_id: owner.id,
        project_id: safeTemplate.id,
        parent_task_id: safeLinkedParent.id,
        recurring_parent_id: safeRecurringParent.id,
        area_id: ownerArea.id,
        goal_id: ownerGoal.id,
        assigned_to: ownerPerson.uid,
        involves: [ownerPerson.uid],
        name: 'Owner safe-linked template subtask',
    });
    await safeLinkedSubtask.setTags([ownerTag]);

    await createTask({
        uid: '00000000-0000-4000-8000-000000002621',
        user_id: other.id,
        project_id: activeTemplate.id,
        parent_task_id: visibleParent.id,
        name: 'Foreign subtask secret',
    });
    await createTask({
        uid: '00000000-0000-4000-8000-000000002622',
        user_id: owner.id,
        project_id: activeTemplate.id,
        parent_task_id: visibleParent.id,
        name: 'Archived subtask secret',
        archived_at: archivedAt,
    });
    await createTask({
        uid: '00000000-0000-4000-8000-000000002623',
        user_id: owner.id,
        project_id: activeTemplate.id,
        parent_task_id: visibleParent.id,
        name: 'Habit subtask secret',
        habit_mode: true,
    });
    await createTask(
        {
            uid: '00000000-0000-4000-8000-000000002624',
            user_id: owner.id,
            project_id: activeTemplate.id,
            parent_task_id: visibleParent.id,
            name: 'Legacy status subtask secret',
            status: Task.STATUS.ARCHIVED,
        },
        { validate: false }
    );

    await createTask({
        uid: '00000000-0000-4000-8000-000000002625',
        user_id: other.id,
        project_id: activeTemplate.id,
        name: 'Foreign top task secret',
    });
    await createTask({
        uid: '00000000-0000-4000-8000-000000002626',
        user_id: owner.id,
        project_id: activeTemplate.id,
        name: 'Archived top task secret',
        archived_at: archivedAt,
    });
    await createTask({
        uid: '00000000-0000-4000-8000-000000002627',
        user_id: owner.id,
        project_id: activeTemplate.id,
        name: 'Habit top task secret',
        habit_mode: true,
    });
    await createTask(
        {
            uid: '00000000-0000-4000-8000-000000002628',
            user_id: owner.id,
            project_id: activeTemplate.id,
            name: 'Legacy status top task secret',
            status: Task.STATUS.ARCHIVED,
        },
        { validate: false }
    );
    await createTask({
        uid: '00000000-0000-4000-8000-000000002629',
        user_id: owner.id,
        project_id: activeTemplate.id,
        name: 'Recurring-linked top task secret',
        recurring_parent_id: foreignRecurringParent.id,
    });

    fixture = {
        activeTemplate,
        safeTemplate,
        visibleParent,
        visibleSubtask,
        safeLinkedParent,
        safeLinkedSubtask,
        safeRecurringParent,
        ownerArea,
        ownerGoal,
        ownerPerson,
        safeSource,
        foreignArea,
        archivedGoal,
        foreignSource,
        foreignTag,
        foreignPerson,
    };
});

test.each(['/api', '/api/v1'])(
    '%s template list exposes only owner roots and ordinary active tasks',
    async (basePath) => {
        const response = await agent.get(`${basePath}/templates`).expect(200);
        const names = response.body.templates.map((row) => row.name);

        expect(names).toEqual(
            [
                'Owner archived Template',
                'Owner active safe-linked Template',
                'Owner active unsafe-linked Template',
            ].sort()
        );
        expect(JSON.stringify(response.body)).not.toContain('secret');

        const unsafeLinked = response.body.templates.find(
            (row) => row.uid === UID.activeTemplate
        );
        expect(unsafeLinked).toMatchObject({
            area_id: null,
            goal_id: null,
            source_template_id: null,
            task_count: 1,
        });
        expect(unsafeLinked.Area).toBeNull();
        expect(unsafeLinked.Tags.map((tag) => tag.name)).toEqual([
            'Owner template tag',
        ]);
        expect(unsafeLinked.Tasks).toEqual([
            expect.objectContaining({
                id: fixture.visibleParent.id,
                status: 'open',
                state: 'open',
            }),
        ]);

        const safeLinked = response.body.templates.find(
            (row) => row.uid === UID.safeTemplate
        );
        expect(safeLinked).toMatchObject({
            area_id: fixture.ownerArea.id,
            goal_id: fixture.ownerGoal.id,
            source_template_id: null,
            task_count: 1,
            Area: { name: 'Owner active Area' },
            Goal: { title: 'Owner active Goal' },
        });
    }
);

test.each(['/api', '/api/v1'])(
    '%s template detail filters nested rows, tags, scope links and raw references',
    async (basePath) => {
        const response = await agent
            .get(`${basePath}/template/${UID.activeTemplate}`)
            .expect(200);
        const body = response.body;

        expect(JSON.stringify(body)).not.toContain('secret');
        expect(body).toMatchObject({
            area_id: null,
            goal_id: null,
            source_template_id: null,
            Area: null,
            Goal: null,
        });
        expect(body.tags.map((tag) => tag.name)).toEqual([
            'Owner template tag',
        ]);
        expect(body.Tasks).toHaveLength(1);

        const parent = body.Tasks.find(
            (task) => task.id === fixture.visibleParent.id
        );
        expect(parent).toMatchObject({
            id: fixture.visibleParent.id,
            area_id: null,
            goal_id: null,
            assigned_to: fixture.ownerPerson.uid,
            involves: [fixture.ownerPerson.uid],
            recurring_parent_id: null,
            parent_task_id: null,
            status: 'open',
            state: 'open',
            AssignedTo: { name: 'Owner person' },
        });
        expect(parent.tags.map((tag) => tag.name)).toEqual([
            'Owner template tag',
        ]);
        expect(parent.subtasks).toHaveLength(1);

        const subtask = parent.subtasks[0];
        expect(subtask).toMatchObject({
            id: fixture.visibleSubtask.id,
            area_id: null,
            goal_id: null,
            assigned_to: null,
            involves: [fixture.ownerPerson.uid],
            recurring_parent_id: null,
            parent_task_id: fixture.visibleParent.id,
            status: 'open',
            state: 'open',
        });
        expect(subtask.tags.map((tag) => tag.name)).toEqual([
            'Owner template tag',
        ]);

        const safeResponse = await agent
            .get(`${basePath}/template/${UID.safeTemplate}`)
            .expect(200);
        const safeParent = safeResponse.body.Tasks.find(
            (task) => task.id === fixture.safeLinkedParent.id
        );
        expect(safeParent).toMatchObject({
            project_id: fixture.safeTemplate.id,
            area_id: fixture.ownerArea.id,
            goal_id: fixture.ownerGoal.id,
            assigned_to: fixture.ownerPerson.uid,
            involves: [fixture.ownerPerson.uid],
            recurring_parent_id: null,
            parent_task_id: null,
            status: 'open',
            state: 'open',
            Area: { name: 'Owner active Area' },
            Goal: { title: 'Owner active Goal' },
            AssignedTo: { name: 'Owner person' },
        });
        expect(safeParent.subtasks).toHaveLength(1);
        expect(safeParent.subtasks[0]).toMatchObject({
            id: fixture.safeLinkedSubtask.id,
            project_id: fixture.safeTemplate.id,
            area_id: fixture.ownerArea.id,
            goal_id: fixture.ownerGoal.id,
            assigned_to: fixture.ownerPerson.uid,
            involves: [fixture.ownerPerson.uid],
            recurring_parent_id: fixture.safeRecurringParent.id,
            parent_task_id: fixture.safeLinkedParent.id,
            status: 'open',
            state: 'open',
            Area: { name: 'Owner active Area' },
            Goal: { title: 'Owner active Goal' },
            AssignedTo: { name: 'Owner person' },
        });
    }
);

test.each(['/api', '/api/v1'])(
    '%s foreign and missing details share 404 while archived owner roots remain readable',
    async (basePath) => {
        const [foreign, archived, missing] = await Promise.all([
            agent.get(`${basePath}/template/${UID.foreignTemplate}`),
            agent.get(`${basePath}/template/${UID.archivedTemplate}`),
            agent.get(`${basePath}/template/${UID.missingTemplate}`),
        ]);

        expect(foreign.status).toBe(404);
        expect(archived.status).toBe(200);
        expect(archived.body.uid).toBe(UID.archivedTemplate);
        expect(archived.body).toMatchObject({
            area_id: null,
            goal_id: null,
            source_template_id: null,
            Area: null,
            Goal: null,
        });
        expect(JSON.stringify(archived.body)).not.toContain('secret');
        expect(missing.status).toBe(404);
        expect(foreign.body).toEqual(missing.body);
    }
);

test('baseline direct service keeps its historical unscoped read semantics', async () => {
    const config = getConfig();
    const previous = config.lifePlannerEnabled;
    expect(previous).toBe(true);
    config.lifePlannerEnabled = false;

    try {
        const list = await templatesService.getAll(owner.id);
        expect(list.templates.map((row) => row.name)).toContain(
            'Owner archived Template'
        );
        expect(
            list.templates.find((row) => row.uid === UID.activeTemplate)
                .task_count
        ).toBe(5);

        const detail = await templatesService.getByUid(
            UID.activeTemplate,
            owner.id
        );
        expect(detail.area_id).toBe(fixture.foreignArea.id);
        expect(detail.goal_id).toBe(fixture.archivedGoal.id);
        expect(detail.source_template_id).toBe(fixture.foreignSource.id);
        expect(detail.tags.map((tag) => tag.id)).toContain(
            fixture.foreignTag.id
        );
        expect(detail.Tasks.map((task) => task.name)).toEqual(
            expect.arrayContaining([
                'Foreign top task secret',
                'Archived top task secret',
                'Habit top task secret',
                'Legacy status top task secret',
            ])
        );
        const parent = detail.Tasks.find(
            (task) => task.id === fixture.visibleParent.id
        );
        expect(parent.assigned_to).toBe(fixture.ownerPerson.uid);
        expect(parent.subtasks.map((task) => task.name)).toEqual(
            expect.arrayContaining([
                'Foreign subtask secret',
                'Archived subtask secret',
                'Habit subtask secret',
                'Legacy status subtask secret',
            ])
        );
    } finally {
        config.lifePlannerEnabled = previous;
    }
});
