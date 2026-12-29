process.env.LIFE_PLANNER_ENABLED = 'true';
const request = require('supertest');
const app = require('../../../app');
const {
    Task,
    Project,
    Goal,
    Area,
    Tag,
    Note,
    ApiToken,
    Action,
} = require('../../../models');
const { createTestUser } = require('../../helpers/testUtils');

const U = Object.freeze({
    task: '00000000-0000-4000-8000-000000001001',
    project: '00000000-0000-4000-8000-000000001002',
    goal: '00000000-0000-4000-8000-000000001003',
    area: '00000000-0000-4000-8000-000000001004',
    tag: '00000000-0000-4000-8000-000000001005',
    note: '00000000-0000-4000-8000-000000001006',
    template: '00000000-0000-4000-8000-000000001007',
    habit: '00000000-0000-4000-8000-000000001008',
});

const ROUTES = Object.freeze([
    ['post', '/api/task', 'task.legacy_create', { name: 'x' }],
    ['post', '/api/v1/task', 'task.legacy_create', { name: 'x' }],
    [
        'patch',
        `/api/task/${U.task}`,
        'task.legacy_update',
        { name: 'x', subtasks: [] },
    ],
    ['patch', `/api/v1/task/${U.task}`, 'task.legacy_update', { name: 'x' }],
    ['delete', `/api/task/${U.task}`, 'task.purge', null],
    ['post', '/api/project', 'project.create', { name: 'x' }],
    ['patch', `/api/project/${U.project}`, 'project.update', { name: 'x' }],
    ['delete', `/api/project/${U.project}`, 'project.purge', null],
    ['post', '/api/goals', 'goal.create', { title: 'x' }],
    ['patch', `/api/goals/${U.goal}`, 'goal.update', { title: 'x' }],
    ['delete', `/api/goals/${U.goal}`, 'goal.purge', null],
    ['post', '/api/areas', 'area.create', { name: 'x' }],
    ['patch', `/api/areas/${U.area}`, 'area.update', { name: 'x' }],
    ['delete', `/api/areas/${U.area}`, 'area.purge', null],
    ['post', '/api/tag', 'tag.create', { name: 'x' }],
    ['patch', `/api/tag/${U.tag}`, 'tag.update', { name: 'x' }],
    ['delete', `/api/tag/${U.tag}`, 'tag.delete', null],
    [
        'patch',
        `/api/note/${U.note}`,
        'note.update_without_planner_cas',
        { content: 'x' },
    ],
    ['delete', `/api/note/${U.note}`, 'note.delete', null],
    [
        'patch',
        '/api/profile',
        'profile.planner_fields.overwrite',
        { timezone: 'UTC' },
    ],
    [
        'put',
        '/api/profile/ui-settings',
        'profile.planner_fields.overwrite',
        { life_planner: {} },
    ],
    [
        'post',
        '/api/profile/api-keys',
        'api_token.general.create',
        { name: 'broad' },
    ],
    ['delete', '/api/profile/api-keys/1', 'api_token.general.delete', null],
    ['post', '/api/template', 'template.create', { name: 'x' }],
    [
        'post',
        `/api/project/${U.project}/save-as-template`,
        'template.save_project',
        {},
    ],
    ['post', `/api/template/${U.template}/clone`, 'template.clone', {}],
    ['patch', `/api/template/${U.template}`, 'template.update', { name: 'x' }],
    ['delete', `/api/template/${U.template}`, 'template.delete', null],
    [
        'post',
        `/api/marketplace/templates/${U.template}/install`,
        'template.marketplace_install',
        {},
    ],
    ['post', '/api/habits', 'habit.create', { name: 'x' }],
    ['post', `/api/habits/${U.habit}/complete`, 'habit.completion.create', {}],
    [
        'delete',
        `/api/habits/${U.habit}/completions/1`,
        'habit.completion.delete',
        null,
    ],
    ['put', `/api/habits/${U.habit}`, 'habit.update', { name: 'x' }],
    ['delete', `/api/habits/${U.habit}`, 'habit.delete', null],
    ['post', '/api/backup/export', 'backup.json', {}],
    ['post', '/api/backup/import', 'backup.json', {}],
    ['post', '/api/backup/validate', 'backup.json', {}],
    ['get', '/api/backup/list', 'backup.json', null],
    ['get', `/api/backup/${U.task}/download`, 'backup.json', null],
    ['post', `/api/backup/${U.task}/restore`, 'backup.json', {}],
    ['delete', `/api/backup/${U.task}`, 'backup.json', null],
    ['get', '/api/mcp/status', 'mcp.default', null],
    ['get', '/api/mcp/config', 'mcp.default', null],
    ['get', '/api/mcp/tools', 'mcp.default', null],
    [
        'post',
        '/api/mcp',
        'mcp.default',
        { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
    ],
]);

const DENIED_CALDAV = Object.freeze([
    ['put', `/caldav/owner@example.com/tasks/${U.task}`],
    ['delete', `/caldav/owner@example.com/tasks/${U.task}`],
    ['post', '/api/caldav/calendars'],
    ['put', '/api/caldav/calendars/1'],
    ['delete', '/api/caldav/calendars/1'],
    ['post', '/api/caldav/remote-calendars'],
    ['put', '/api/caldav/remote-calendars/1'],
    ['delete', '/api/caldav/remote-calendars/1'],
    ['post', '/api/caldav/remote-calendars/test-connection'],
    ['post', '/api/caldav/sync/calendars/1'],
    ['post', '/api/caldav/sync/all'],
    ['post', '/api/caldav/conflicts/1/resolve'],
]);

let agent;
let csrf;

beforeEach(async () => {
    const owner = await createTestUser({
        email: 'contracts-routes@example.com',
        uid: '00000000-0000-4000-8000-000000001009',
        timezone: 'Europe/Moscow',
    });
    global.seedLifePlannerReadinessForOwner(owner);
    agent = request.agent(app);
    await agent
        .post('/api/login')
        .send({ email: owner.email, password: 'password123' })
        .expect(200);
    csrf = (await agent.get('/api/csrf-token').expect(200)).body.csrfToken;
});

async function counts() {
    return Promise.all(
        [Task, Project, Goal, Area, Tag, Note, ApiToken, Action].map((Model) =>
            Model.count()
        )
    );
}

async function invoke(method, path, body) {
    let call = agent[method](path).set('x-csrf-token', csrf);
    if (body !== null) call = call.send(body);
    return call;
}

test.each(ROUTES)(
    '%s %s hits %s before its route collaborator',
    async (method, path, capability, body) => {
        const before = await counts();
        const response = await invoke(method, path, body);
        expect(response).toMatchObject({
            status: 403,
            body: { code: 'ABILITY_DENIED', capability },
        });
        expect(await counts()).toEqual(before);
    }
);

test.each(DENIED_CALDAV)(
    '%s %s is denied before XML, network, or DB work',
    async (method, path) => {
        const before = await counts();
        expect(await invoke(method, path, {})).toMatchObject({
            status: 403,
            body: { code: 'ABILITY_DENIED', capability: 'caldav.use' },
        });
        expect(await counts()).toEqual(before);
    }
);

test.each([
    ['post', '/api/task', 'task.legacy_create'],
    ['patch', `/api/task/${U.task}`, 'task.legacy_update'],
    ['patch', '/api/profile', 'profile.planner_fields.overwrite'],
])(
    '%s %s rejects before malformed JSON parsing',
    async (method, path, capability) => {
        const response = await agent[method](path)
            .set('x-csrf-token', csrf)
            .set('Content-Type', 'application/json')
            .send('{');
        expect(response).toMatchObject({
            status: 403,
            body: { code: 'ABILITY_DENIED', capability },
        });
    }
);
