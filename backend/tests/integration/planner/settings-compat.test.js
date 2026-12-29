const request = require('supertest');
const app = require('../../../app');
const { User } = require('../../../models');
const { createTestUser } = require('../../helpers/testUtils');

let owner;
let agent;
let csrf;
beforeEach(async () => {
    owner = await createTestUser({
        email: 'settings-compat@example.com',
        uid: '00000000-0000-4000-8000-000000000302',
        timezone: 'UTC',
        ui_settings: {
            appearance: { theme: 'dark' },
            life_planner: { weekly_rhythm: [] },
        },
    });
    global.seedLifePlannerReadinessForOwner(owner);
    agent = request.agent(app);
    await agent
        .post('/api/login')
        .send({ email: owner.email, password: 'password123' })
        .expect(200);
    csrf = (await agent.get('/api/csrf-token').expect(200)).body.csrfToken;
});

test.each([
    [{ timezone: 'Europe/Moscow' }],
    [{ ui_settings: { life_planner: {} } }],
])(
    'legacy profile payload %j cannot overwrite planner fields',
    async (body) => {
        const before = (await User.findByPk(owner.id)).toJSON();
        const response = await agent
            .patch('/api/profile')
            .set('x-csrf-token', csrf)
            .send(body);
        expect(response).toMatchObject({
            status: 403,
            body: {
                code: 'ABILITY_DENIED',
                capability: 'profile.planner_fields.overwrite',
            },
        });
        expect((await User.findByPk(owner.id)).toJSON()).toEqual(before);
    }
);

test.each(['/api/profile/ui-settings', '/api/v1/profile/ui-settings'])(
    'non-planner UI setting on %s preserves life_planner',
    async (path) => {
        const response = await agent
            .put(path)
            .set('x-csrf-token', csrf)
            .send({ appearance: { theme: 'light' } });
        expect(response.status).toBe(200);
        const row = await User.findByPk(owner.id);
        expect(row.ui_settings).toMatchObject({
            appearance: { theme: 'light' },
            life_planner: { weekly_rhythm: [] },
        });
    }
);

test.each(['/api/profile/ui-settings', '/api/v1/profile/ui-settings'])(
    'planner UI setting on %s is denied with the canonical response',
    async (path) => {
        const before = (await User.findByPk(owner.id)).toJSON();
        const response = await agent
            .put(path)
            .set('x-csrf-token', csrf)
            .send({ life_planner: { weekly_rhythm: [] } });
        expect(response).toMatchObject({
            status: 403,
            body: {
                code: 'ABILITY_DENIED',
                capability: 'profile.planner_fields.overwrite',
            },
        });
        expect((await User.findByPk(owner.id)).toJSON()).toEqual(before);
    }
);

test('owner saves language and ordinary preferences without changing planner settings', async () => {
    const before = (await User.findByPk(owner.id)).toJSON();
    const response = await agent
        .patch('/api/profile/preferences')
        .set('x-csrf-token', csrf)
        .send({
            language: 'ru',
            notification_preferences: null,
            keyboard_shortcuts: null,
            name: 'Тест',
            first_day_of_week: 1,
            ui_settings: { appearance: { theme: 'light' } },
        })
        .expect(200);
    expect(response.body.language).toBe('ru');
    expect(response.body.password_digest).toBeUndefined();
    const persisted = (await User.findByPk(owner.id)).toJSON();
    expect(persisted.language).toBe('ru');
    expect(persisted.timezone).toBe(before.timezone);
    expect(persisted.ui_settings.life_planner).toEqual(
        before.ui_settings.life_planner
    );
    expect((await agent.get('/api/profile').expect(200)).body.language).toBe(
        'ru'
    );
});

test.each([
    { timezone: 'Europe/Moscow' },
    { password_digest: 'x' },
    { is_admin: true },
    { ui_settings: { life_planner: {} } },
])('preference path cannot write protected fields %j', async (body) => {
    const before = (await User.findByPk(owner.id)).toJSON();
    const r = await agent
        .patch('/api/profile/preferences')
        .set('x-csrf-token', csrf)
        .send(body);
    expect([400, 403]).toContain(r.status);
    expect((await User.findByPk(owner.id)).toJSON()).toEqual(before);
});

test('preferences require an owner session and CSRF', async () => {
    await request(app)
        .patch('/api/profile/preferences')
        .send({ language: 'ru' })
        .expect(401);
    // NODE_ENV=test disables global CSRF; missing-token rejection is checked on the running disposable instance.
    await agent
        .patch('/api/profile/preferences')
        .set('Authorization', 'Bearer tt_' + '0'.repeat(64))
        .set('x-csrf-token', csrf)
        .send({ language: 'ru' })
        .expect(403);
});
