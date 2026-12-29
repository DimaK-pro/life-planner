'use strict';

const mockMulterMiddlewareCalls = [];
const mockFirstBoundaryCalls = {
    authControllerRegister: [],
    authControllerVerifyEmail: [],
    authServiceRegister: [],
    authServiceVerifyEmail: [],
    registrationCreateUnverifiedUser: [],
    registrationVerifyUserEmail: [],
    buildTaskAttributes: [],
    buildUpdateAttributes: [],
    updateSubtasks: [],
    updateTaskTags: [],
};

jest.mock('multer', () => {
    const actualMulter = jest.requireActual('multer');

    function observedMulter(...args) {
        const instance = actualMulter(...args);
        const single = instance.single.bind(instance);
        instance.single = (...singleArgs) => {
            const middleware = single(...singleArgs);
            return (req, res, next) => {
                mockMulterMiddlewareCalls.push({
                    field: singleArgs[0],
                    method: req.method,
                    path: req.path,
                });
                return middleware(req, res, next);
            };
        };
        return instance;
    }

    Object.assign(observedMulter, actualMulter);
    return observedMulter;
});

jest.mock('../../../modules/auth/controller', () => {
    const actual = jest.requireActual('../../../modules/auth/controller');
    const register = actual.register.bind(actual);
    const verifyEmail = actual.verifyEmail.bind(actual);
    actual.register = (...args) => {
        mockFirstBoundaryCalls.authControllerRegister.push(args);
        return register(...args);
    };
    actual.verifyEmail = (...args) => {
        mockFirstBoundaryCalls.authControllerVerifyEmail.push(args);
        return verifyEmail(...args);
    };
    return actual;
});

jest.mock('../../../modules/auth/service', () => {
    const actual = jest.requireActual('../../../modules/auth/service');
    const register = actual.register.bind(actual);
    const verifyEmail = actual.verifyEmail.bind(actual);
    actual.register = (...args) => {
        mockFirstBoundaryCalls.authServiceRegister.push(args);
        return register(...args);
    };
    actual.verifyEmail = (...args) => {
        mockFirstBoundaryCalls.authServiceVerifyEmail.push(args);
        return verifyEmail(...args);
    };
    return actual;
});

jest.mock('../../../modules/auth/registrationService', () => {
    const actual = jest.requireActual(
        '../../../modules/auth/registrationService'
    );
    const createUnverifiedUser = actual.createUnverifiedUser;
    const verifyUserEmail = actual.verifyUserEmail;
    actual.createUnverifiedUser = (...args) => {
        mockFirstBoundaryCalls.registrationCreateUnverifiedUser.push(args);
        return createUnverifiedUser(...args);
    };
    actual.verifyUserEmail = (...args) => {
        mockFirstBoundaryCalls.registrationVerifyUserEmail.push(args);
        return verifyUserEmail(...args);
    };
    return actual;
});

jest.mock('../../../modules/tasks/core/builders', () => {
    const actual = jest.requireActual('../../../modules/tasks/core/builders');
    const buildTaskAttributes = actual.buildTaskAttributes;
    const buildUpdateAttributes = actual.buildUpdateAttributes;
    actual.buildTaskAttributes = (...args) => {
        mockFirstBoundaryCalls.buildTaskAttributes.push(args);
        return buildTaskAttributes(...args);
    };
    actual.buildUpdateAttributes = (...args) => {
        mockFirstBoundaryCalls.buildUpdateAttributes.push(args);
        return buildUpdateAttributes(...args);
    };
    return actual;
});

jest.mock('../../../modules/tasks/operations/subtasks', () => {
    const actual = jest.requireActual(
        '../../../modules/tasks/operations/subtasks'
    );
    const updateSubtasks = actual.updateSubtasks;
    actual.updateSubtasks = (...args) => {
        mockFirstBoundaryCalls.updateSubtasks.push(args);
        return updateSubtasks(...args);
    };
    return actual;
});

jest.mock('../../../modules/tasks/operations/tags', () => {
    const actual = jest.requireActual('../../../modules/tasks/operations/tags');
    const updateTaskTags = actual.updateTaskTags;
    actual.updateTaskTags = (...args) => {
        mockFirstBoundaryCalls.updateTaskTags.push(args);
        return updateTaskTags(...args);
    };
    return actual;
});

const {
    EARLY_LEGACY_DENIALS,
} = require('../../../modules/planner/legacyWriteGate');
const {
    defineLegacyIngressSuite,
} = require('../../helpers/legacyIngressHarness');
const request = require('supertest');
const fs = require('fs');
const app = require('../../../app');
const {
    Task,
    TaskAttachment,
    User,
    Project,
    Tag,
    Note,
} = require('../../../models');
const permissionsService = require('../../../services/permissionsService');
const { createTestUser } = require('../../helpers/testUtils');

const capabilities = new Set([
    'auth.register',
    'task.legacy_create',
    'task.legacy_update',
    'task.purge',
    'task.attachment.upload',
    'task.attachment.delete',
    'project.create',
    'project.update',
    'project.purge',
    'goal.create',
    'goal.update',
    'goal.purge',
    'area.create',
    'area.update',
    'area.purge',
    'tag.create',
    'tag.update',
    'tag.delete',
    'note.update_without_planner_cas',
    'note.delete',
    'profile.planner_fields.overwrite',
    'api_token.general.create',
    'api_token.general.delete',
]);
const rows = EARLY_LEGACY_DENIALS.filter(
    (row) =>
        capabilities.has(row.capability) &&
        !row.path.endsWith('/registration-status')
);
const malformedCapabilities = new Set([
    'auth.register',
    'task.legacy_create',
    'task.legacy_update',
    'profile.planner_fields.overwrite',
]);

defineLegacyIngressSuite({
    name: 'core-ingress',
    rows,
    expectedCount: 54,
    malformedRows: rows.filter(
        (row) =>
            malformedCapabilities.has(row.capability) && row.method !== 'PUT'
    ),
});

beforeEach(() => {
    mockMulterMiddlewareCalls.length = 0;
    for (const calls of Object.values(mockFirstBoundaryCalls)) calls.length = 0;
});

function createBoundarySpies() {
    return [
        jest.spyOn(Task, 'findOne'),
        jest.spyOn(Task, 'findByPk'),
        jest.spyOn(Task, 'create'),
        jest.spyOn(Task, 'update'),
        jest.spyOn(TaskAttachment, 'findOne'),
        jest.spyOn(TaskAttachment, 'count'),
        jest.spyOn(TaskAttachment, 'create'),
        jest.spyOn(User, 'findOne'),
        jest.spyOn(User, 'findByPk'),
        jest.spyOn(User, 'create'),
        jest.spyOn(User, 'update'),
        jest.spyOn(Project, 'findOne'),
        jest.spyOn(Project, 'create'),
        jest.spyOn(Project, 'update'),
        jest.spyOn(permissionsService, 'getAccess'),
        jest.spyOn(fs, 'existsSync'),
        jest.spyOn(fs, 'mkdirSync'),
        jest.spyOn(fs, 'createWriteStream'),
        jest.spyOn(fs.promises, 'unlink'),
    ];
}

function expectNoFirstBoundaryWork(spies) {
    for (const sideEffect of spies) expect(sideEffect).not.toHaveBeenCalled();
    expect(mockMulterMiddlewareCalls).toEqual([]);
    for (const calls of Object.values(mockFirstBoundaryCalls)) {
        expect(calls).toEqual([]);
    }
}

function restoreAll(spies) {
    for (const spy of spies) spy.mockRestore();
}

async function loginOwner(email, uid) {
    const owner = await createTestUser({ email, uid });
    global.seedLifePlannerReadinessForOwner(owner);
    const agent = request.agent(app);
    await agent
        .post('/api/login')
        .send({ email: owner.email, password: 'password123' })
        .expect(200);
    return agent;
}

describe('JSON first-boundary writes stop before parsing or dispatch', () => {
    let agent;

    beforeEach(async () => {
        agent = await loginOwner(
            'json-deny-owner@example.com',
            'json-deny-owner'
        );
    });

    const firstBoundaryWrites = [
        {
            method: 'post',
            path: '/api/task',
            capability: 'task.legacy_create',
        },
        {
            method: 'post',
            path: '/api/v1/task',
            capability: 'task.legacy_create',
        },
        {
            method: 'patch',
            path: '/api/task/00000000-0000-4000-8000-000000002101',
            capability: 'task.legacy_update',
        },
        {
            method: 'patch',
            path: '/api/v1/task/00000000-0000-4000-8000-000000002101',
            capability: 'task.legacy_update',
        },
        {
            method: 'patch',
            path: '/api/profile',
            capability: 'profile.planner_fields.overwrite',
        },
        {
            method: 'patch',
            path: '/api/v1/profile',
            capability: 'profile.planner_fields.overwrite',
        },
        {
            method: 'post',
            path: '/api/register',
            capability: 'auth.register',
        },
        {
            method: 'post',
            path: '/api/v1/register',
            capability: 'auth.register',
        },
        {
            method: 'get',
            path: '/api/verify-email?token=x',
            capability: 'auth.register',
        },
        {
            method: 'get',
            path: '/api/v1/verify-email?token=x',
            capability: 'auth.register',
        },
    ];

    test.each(
        firstBoundaryWrites.flatMap((row) => [
            ['valid JSON', row],
            ['malformed JSON', row],
        ])
    )(
        '%s $method $path is denied before body, model, service, or file work',
        async (payloadKind, row) => {
            const spies = createBoundarySpies();
            try {
                let probe = agent[row.method](row.path).set(
                    'Content-Type',
                    'application/json'
                );
                probe =
                    payloadKind === 'valid JSON'
                        ? probe.send({
                              name: 'syntactically valid',
                              email: 'blocked@example.com',
                              password: 'valid-password-123',
                          })
                        : probe.send('{"');

                const response = await probe.expect(403);
                expect(response.body).toEqual({
                    code: 'ABILITY_DENIED',
                    capability: row.capability,
                });
                expectNoFirstBoundaryWork(spies);
            } finally {
                restoreAll(spies);
            }
        }
    );
});

describe('route matching mirrors Express dispatch', () => {
    let agent;

    beforeEach(async () => {
        agent = await loginOwner(
            'route-shape-owner@example.com',
            'route-shape-owner'
        );
    });

    test.each([
        ['/api/task?source=blocked', 'task.legacy_create'],
        ['/api/v1/task?source=blocked', 'task.legacy_create'],
        ['/api/task/', 'task.legacy_create'],
        ['/api/v1/task/', 'task.legacy_create'],
        ['/api//task', 'task.legacy_create'],
        ['/api/v1//task', 'task.legacy_create'],
        ['/API/TASK', 'task.legacy_create'],
        ['/API/V1/TASK', 'task.legacy_create'],
    ])(
        'POST %s is denied when Express dispatches it',
        async (path, capability) => {
            const spies = createBoundarySpies();
            try {
                const response = await agent
                    .post(path)
                    .set('Content-Type', 'application/json')
                    .send({ name: 'blocked' })
                    .expect(403);
                expect(response.body).toEqual({
                    code: 'ABILITY_DENIED',
                    capability,
                });
                expectNoFirstBoundaryWork(spies);
            } finally {
                restoreAll(spies);
            }
        }
    );

    test.each([
        '/api/task/blocked%20uid',
        '/api/v1/task/blocked%20uid',
        '/api/task/blocked%2Fuid',
        '/api/v1/task/blocked%2Fuid',
    ])('PATCH %s denies a percent-encoded dynamic parameter', async (path) => {
        const spies = createBoundarySpies();
        try {
            const response = await agent
                .patch(path)
                .set('Content-Type', 'application/json')
                .send({ name: 'blocked' })
                .expect(403);
            expect(response.body).toEqual({
                code: 'ABILITY_DENIED',
                capability: 'task.legacy_update',
            });
            expectNoFirstBoundaryWork(spies);
        } finally {
            restoreAll(spies);
        }
    });

    test.each(['/api/task/%E0%A4%A', '/api/v1/task/%E0%A4%A'])(
        'PATCH %s rejects malformed encoding in a matched parameter',
        async (path) => {
            const spies = createBoundarySpies();
            try {
                const response = await agent
                    .patch(path)
                    .set('Content-Type', 'application/json')
                    .send({ name: 'not parsed' })
                    .expect(400);
                expect(response.body).toEqual({
                    code: 'INVALID_PATH_ENCODING',
                });
                expectNoFirstBoundaryWork(spies);
            } finally {
                restoreAll(spies);
            }
        }
    );

    test.each([
        ['patch', '/api/task//00000000-0000-4000-8000-000000002101'],
        ['patch', '/api/v1/task//00000000-0000-4000-8000-000000002101'],
        ['post', '/api///task'],
        ['post', '/api/v1///task'],
        ['post', '/api/task//'],
        ['post', '/api/v1/task//'],
        ['post', '/api/%74ask'],
        ['post', '/api/v1/%74ask'],
        ['post', '/%61pi/task'],
        ['post', '/%61pi/v1/task'],
    ])('%s %s remains a non-route', async (method, path) => {
        const response = await agent[method](path)
            .set('Content-Type', 'application/json')
            .send({ name: 'not dispatched' })
            .expect(404);
        expect(response.body).not.toMatchObject({ code: 'ABILITY_DENIED' });
        expect(mockMulterMiddlewareCalls).toEqual([]);
        for (const calls of Object.values(mockFirstBoundaryCalls)) {
            expect(calls).toEqual([]);
        }
    });

    test.each(['/%ZZ/task', '/%ZZ/v1/task'])(
        'POST %s passes the denial gate and keeps the historical malformed-static response',
        async (path) => {
            const response = await agent
                .post(path)
                .set('Content-Type', 'application/json')
                .send({ name: 'not dispatched' })
                .expect(400);
            expect(response.body).not.toMatchObject({
                code: 'ABILITY_DENIED',
            });
            expect(mockMulterMiddlewareCalls).toEqual([]);
            for (const calls of Object.values(mockFirstBoundaryCalls)) {
                expect(calls).toEqual([]);
            }
        }
    );
});

describe('multipart writes stop before Multer storage and handlers', () => {
    let agent;

    beforeEach(async () => {
        agent = await loginOwner(
            'attachment-deny-owner@example.com',
            'attachment-deny-owner'
        );
    });

    const multipartWrites = [
        {
            method: 'post',
            path: '/api/upload/task-attachment',
            field: 'file',
            capability: 'task.attachment.upload',
        },
        {
            method: 'post',
            path: '/api/v1/upload/task-attachment',
            field: 'file',
            capability: 'task.attachment.upload',
        },
        {
            method: 'delete',
            path: '/api/tasks/00000000-0000-4000-8000-000000002116/attachments/00000000-0000-4000-8000-000000002117',
            field: 'file',
            capability: 'task.attachment.delete',
        },
        {
            method: 'delete',
            path: '/api/v1/tasks/00000000-0000-4000-8000-000000002116/attachments/00000000-0000-4000-8000-000000002117',
            field: 'file',
            capability: 'task.attachment.delete',
        },
        {
            method: 'post',
            path: '/api/upload/project-image',
            field: 'image',
            capability: 'project.update',
        },
        {
            method: 'post',
            path: '/api/v1/upload/project-image',
            field: 'image',
            capability: 'project.update',
        },
    ];

    test.each(
        multipartWrites.flatMap((row) => [
            ['valid multipart', row],
            ['malformed multipart', row],
        ])
    )(
        '%s $method $path is denied before Multer, file, model, or permission work',
        async (payloadKind, row) => {
            const spies = createBoundarySpies();
            try {
                let probe = agent[row.method](row.path);
                if (payloadKind === 'valid multipart') {
                    probe = probe
                        .field(
                            'taskUid',
                            '00000000-0000-4000-8000-000000002116'
                        )
                        .attach(row.field, Buffer.from('blocked upload'), {
                            filename:
                                row.field === 'image'
                                    ? 'blocked.png'
                                    : 'blocked.txt',
                            contentType:
                                row.field === 'image'
                                    ? 'image/png'
                                    : 'text/plain',
                        });
                } else {
                    probe = probe
                        .set(
                            'Content-Type',
                            'multipart/form-data; boundary=planner-broken'
                        )
                        .send(
                            '--planner-broken\r\n' +
                                `Content-Disposition: form-data; name="${row.field}"; filename="broken.bin"\r\n` +
                                'Content-Type: application/octet-stream\r\n\r\n' +
                                'unterminated'
                        );
                }

                const response = await probe.expect(403);
                expect(response.body).toEqual({
                    code: 'ABILITY_DENIED',
                    capability: row.capability,
                });
                expectNoFirstBoundaryWork(spies);
            } finally {
                restoreAll(spies);
            }
        }
    );
});

describe('admitted note creation cannot smuggle a denied tag creation', () => {
    let agent;
    let owner;

    beforeEach(async () => {
        owner = await createTestUser({
            email: 'note-tag-deny-owner@example.com',
            uid: 'note-tag-deny-owner',
        });
        global.seedLifePlannerReadinessForOwner(owner);
        agent = request.agent(app);
        await agent
            .post('/api/login')
            .send({ email: owner.email, password: 'password123' })
            .expect(200);
    });

    test.each(['/api/note', '/api/v1/note'])(
        'POST %s rejects a missing tag before creating the note or tag',
        async (route) => {
            const beforeNotes = await Note.count();
            const beforeTags = await Tag.count();
            const findOrCreate = jest.spyOn(Tag, 'findOrCreate');
            try {
                const response = await agent
                    .post(route)
                    .send({
                        title: 'No smuggled tag',
                        content: 'blocked before persistence',
                        tags: ['brand-new-tag'],
                    })
                    .expect(403);

                expect(response.body).toEqual({
                    code: 'ABILITY_DENIED',
                    capability: 'tag.create',
                });
                expect(findOrCreate).not.toHaveBeenCalled();
                expect(await Note.count()).toBe(beforeNotes);
                expect(await Tag.count()).toBe(beforeTags);
            } finally {
                findOrCreate.mockRestore();
            }
        }
    );

    test.each(['/api/note', '/api/v1/note'])(
        'POST %s may attach an existing owner tag without creating another',
        async (route) => {
            await Tag.create({ name: 'existing-note-tag', user_id: owner.id });
            const beforeTags = await Tag.count();
            const response = await agent
                .post(route)
                .send({
                    title: 'Existing tag is safe',
                    content: 'allowed note creation',
                    tags: ['existing-note-tag'],
                })
                .expect(201);

            expect(response.body.Tags.map((tag) => tag.name)).toEqual([
                'existing-note-tag',
            ]);
            expect(await Tag.count()).toBe(beforeTags);
        }
    );
});
