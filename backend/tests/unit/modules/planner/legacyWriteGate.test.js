'use strict';

const express = require('express');
const {
    DENIED_LIFE_PLANNER_CAPABILITIES,
    EARLY_LEGACY_DENIALS,
    createEarlyLifePlannerDenyMiddleware,
    assertLifePlannerCapabilityAllowed,
    denyLifePlannerCapability,
    installLifePlannerMethodGuards,
    installLifePlannerFunctionGuard,
    getLifePlannerGuardManifest,
    markCanonicalLifePlannerDenialsInstalled,
    assertCanonicalLifePlannerDenialsInstalled,
} = require('../../../../modules/planner/legacyWriteGate');

const EXPECTED_CAPABILITIES = Object.freeze([
    'auth.register',
    'task.legacy_create',
    'task.legacy_update',
    'task.purge',
    'task.subtasks.replace',
    'task.parent_status_cascade',
    'task.tags.replace',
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
    'backup.json',
    'caldav.use',
    'template.create',
    'template.save_project',
    'template.clone',
    'template.update',
    'template.delete',
    'template.marketplace_install',
    'habit.create',
    'habit.update',
    'habit.delete',
    'habit.completion.create',
    'habit.completion.delete',
    'mcp.default',
    'mcp.stdio',
    'telegram.use',
    'ai_assistant.use',
    'share.use',
    'oidc.use',
    'api_token.general.create',
    'api_token.general.delete',
    'admin.user.create',
    'admin.user.update',
    'admin.user.delete',
    'admin.registration.toggle',
    'admin.role.set',
    'scheduler.baseline',
    'caldav.scheduler',
    'telegram.poller',
    'service_worker.planner.offline',
    'hermes.block.locked_create',
    'hermes.block.locked_move',
    'hermes.block.locked_resize',
    'hermes.block.locked_cancel',
    'hermes.block.locked_restore',
    'hermes.block.unlock',
]);

const route = (method, path, capability) => [method, path, capability];
const v1Pair = (method, path, capability) => [
    route(method, path, capability),
    route(method, path.replace('/api/', '/api/v1/'), capability),
];

const ROUTE_FIXTURE_SEGMENTS = Object.freeze({
    ':uid': '00000000-0000-4000-8000-000000002101',
    ':projectUid': '00000000-0000-4000-8000-000000002102',
    ':taskUid': '00000000-0000-4000-8000-000000002116',
    ':attachmentUid': '00000000-0000-4000-8000-000000002117',
    ':user': 'owner@example.com',
    ':slug': 'provider',
    ':id': '1',
});

function fixtureRoutePath(routePath) {
    return routePath
        .split('/')
        .map((segment) => ROUTE_FIXTURE_SEGMENTS[segment] ?? segment)
        .join('/');
}

const EXPECTED_ROUTE_CONTRACT = Object.freeze([
    ...v1Pair('GET', '/api/registration-status', 'auth.register'),
    route('POST', '/api/task', 'task.legacy_create'),
    route('DELETE', '/api/task/:uid', 'task.purge'),
    route('PATCH', '/api/task/:uid', 'task.legacy_update'),
    route('POST', '/api/v1/task', 'task.legacy_create'),
    route('PATCH', '/api/v1/task/:uid', 'task.legacy_update'),
    route('DELETE', '/api/v1/task/:uid', 'task.purge'),
    ...v1Pair('POST', '/api/project', 'project.create'),
    ...v1Pair('PATCH', '/api/project/:uid', 'project.update'),
    ...v1Pair('DELETE', '/api/project/:uid', 'project.purge'),
    ...v1Pair('POST', '/api/goals', 'goal.create'),
    ...v1Pair('PATCH', '/api/goals/:uid', 'goal.update'),
    ...v1Pair('DELETE', '/api/goals/:uid', 'goal.purge'),
    ...v1Pair('POST', '/api/areas', 'area.create'),
    ...v1Pair('PATCH', '/api/areas/:uid', 'area.update'),
    ...v1Pair('DELETE', '/api/areas/:uid', 'area.purge'),
    ...v1Pair('POST', '/api/tag', 'tag.create'),
    ...v1Pair('PATCH', '/api/tag/:uid', 'tag.update'),
    ...v1Pair('DELETE', '/api/tag/:uid', 'tag.delete'),
    ...v1Pair('PATCH', '/api/note/:uid', 'note.update_without_planner_cas'),
    ...v1Pair('DELETE', '/api/note/:uid', 'note.delete'),
    ...v1Pair(
        'PUT',
        '/api/profile/today-settings',
        'profile.planner_fields.overwrite'
    ),
    ...v1Pair(
        'PUT',
        '/api/profile/sidebar-settings',
        'profile.planner_fields.overwrite'
    ),
    ...v1Pair('PATCH', '/api/profile', 'profile.planner_fields.overwrite'),
    ...v1Pair('POST', '/api/register', 'auth.register'),
    ...v1Pair('GET', '/api/verify-email', 'auth.register'),
    ...v1Pair('POST', '/api/upload/project-image', 'project.update'),
    ...v1Pair('POST', '/api/upload/task-attachment', 'task.attachment.upload'),
    ...v1Pair(
        'DELETE',
        '/api/tasks/:taskUid/attachments/:attachmentUid',
        'task.attachment.delete'
    ),
    ...v1Pair('POST', '/api/profile/api-keys', 'api_token.general.create'),
    ...v1Pair(
        'DELETE',
        '/api/profile/api-keys/:id',
        'api_token.general.delete'
    ),
    ...['export', 'import', 'validate'].flatMap((name) =>
        v1Pair('POST', `/api/backup/${name}`, 'backup.json')
    ),
    ...v1Pair('GET', '/api/backup/list', 'backup.json'),
    ...v1Pair('GET', '/api/backup/:uid/download', 'backup.json'),
    ...v1Pair('POST', '/api/backup/:uid/restore', 'backup.json'),
    ...v1Pair('DELETE', '/api/backup/:uid', 'backup.json'),
    route('PUT', '/caldav/:user/tasks/:uid', 'caldav.use'),
    route('DELETE', '/caldav/:user/tasks/:uid', 'caldav.use'),
    route('PUT', '/caldav/:user/projects/:projectUid/:uid', 'caldav.use'),
    route('DELETE', '/caldav/:user/projects/:projectUid/:uid', 'caldav.use'),
    ...[
        ['POST', '/api/caldav/calendars'],
        ['PUT', '/api/caldav/calendars/:id'],
        ['DELETE', '/api/caldav/calendars/:id'],
        ['POST', '/api/caldav/remote-calendars'],
        ['PUT', '/api/caldav/remote-calendars/:id'],
        ['DELETE', '/api/caldav/remote-calendars/:id'],
        ['POST', '/api/caldav/remote-calendars/test-connection'],
        ['POST', '/api/caldav/sync/calendars/:id'],
        ['POST', '/api/caldav/sync/all'],
        ['POST', '/api/caldav/conflicts/:id/resolve'],
    ].flatMap(([method, path]) => v1Pair(method, path, 'caldav.use')),
    ...v1Pair('POST', '/api/template', 'template.create'),
    ...v1Pair(
        'POST',
        '/api/project/:uid/save-as-template',
        'template.save_project'
    ),
    ...v1Pair('POST', '/api/template/:uid/clone', 'template.clone'),
    ...v1Pair('PATCH', '/api/template/:uid', 'template.update'),
    ...v1Pair('DELETE', '/api/template/:uid', 'template.delete'),
    ...v1Pair(
        'POST',
        '/api/marketplace/templates/:uid/install',
        'template.marketplace_install'
    ),
    ...v1Pair('POST', '/api/habits', 'habit.create'),
    ...v1Pair('POST', '/api/habits/:uid/complete', 'habit.completion.create'),
    ...v1Pair(
        'DELETE',
        '/api/habits/:uid/completions/:id',
        'habit.completion.delete'
    ),
    ...v1Pair('PUT', '/api/habits/:uid', 'habit.update'),
    ...v1Pair('DELETE', '/api/habits/:uid', 'habit.delete'),
    route('GET', '/api/mcp/status', 'mcp.default'),
    route('GET', '/api/mcp/config', 'mcp.default'),
    route('GET', '/api/mcp/tools', 'mcp.default'),
    route('GET', '/api/v1/mcp/status', 'mcp.default'),
    route('GET', '/api/v1/mcp/config', 'mcp.default'),
    route('GET', '/api/v1/mcp/tools', 'mcp.default'),
    ...v1Pair('POST', '/api/mcp', 'mcp.default'),
    ...['start-polling', 'stop-polling', 'setup', 'send-welcome'].flatMap(
        (name) => v1Pair('POST', `/api/telegram/${name}`, 'telegram.use')
    ),
    ...v1Pair('GET', '/api/telegram/polling-status', 'telegram.use'),
    ...[
        ['GET', '/api/ai-assistant/config'],
        ['GET', '/api/ai-assistant/daily-brief'],
        ['POST', '/api/ai-assistant/daily-brief'],
        ['GET', '/api/ai-assistant/task-insights/:uid'],
        ['PATCH', '/api/ai-assistant/task-insights/:uid/dismissed'],
        ['POST', '/api/ai-assistant/task-insights'],
        ['GET', '/api/ai-assistant/project-insights/:uid'],
        ['PATCH', '/api/ai-assistant/project-insights/:uid/dismissed'],
        ['POST', '/api/ai-assistant/project-insights'],
    ].flatMap(([method, path]) => v1Pair(method, path, 'ai_assistant.use')),
    ...['POST', 'DELETE', 'GET'].flatMap((method) =>
        v1Pair(method, '/api/shares', 'share.use')
    ),
    route('GET', '/.well-known/oauth-protected-resource', 'oidc.use'),
    ...[
        ['GET', '/api/oidc/providers'],
        ['GET', '/api/oidc/auth/:slug'],
        ['GET', '/api/oidc/callback/:slug'],
        ['POST', '/api/oidc/link/:slug'],
        ['DELETE', '/api/oidc/unlink/:id'],
        ['GET', '/api/oidc/identities'],
    ].flatMap(([method, path]) => v1Pair(method, path, 'oidc.use')),
    ...v1Pair('POST', '/api/admin/set-admin-role', 'admin.role.set'),
    ...v1Pair('POST', '/api/admin/users', 'admin.user.create'),
    ...v1Pair('PUT', '/api/admin/users/:id', 'admin.user.update'),
    ...v1Pair('DELETE', '/api/admin/users/:id', 'admin.user.delete'),
    ...v1Pair(
        'POST',
        '/api/admin/toggle-registration',
        'admin.registration.toggle'
    ),
]);

function responseDouble() {
    const res = { status: jest.fn(), json: jest.fn() };
    res.status.mockReturnValue(res);
    res.json.mockReturnValue(res);
    return res;
}

function callMiddleware(middleware, request) {
    const next = jest.fn();
    const res = responseDouble();
    middleware(request, res, next);
    return { next, res };
}

test('capability inventory is the exact frozen reviewed 60-item contract', () => {
    expect(DENIED_LIFE_PLANNER_CAPABILITIES).toEqual(EXPECTED_CAPABILITIES);
    expect(DENIED_LIFE_PLANNER_CAPABILITIES).toHaveLength(60);
    expect(new Set(DENIED_LIFE_PLANNER_CAPABILITIES).size).toBe(60);
    expect(Object.isFrozen(DENIED_LIFE_PLANNER_CAPABILITIES)).toBe(true);
});

test('route inventory is the exact frozen reviewed 181-row contract', () => {
    const actual = EARLY_LEGACY_DENIALS.map(({ method, path, capability }) => [
        method,
        path,
        capability,
    ]);

    expect(EXPECTED_ROUTE_CONTRACT).toHaveLength(181);
    expect(actual).toEqual(EXPECTED_ROUTE_CONTRACT);
    expect(EARLY_LEGACY_DENIALS).toHaveLength(181);
    expect(
        new Set(EARLY_LEGACY_DENIALS.map((row) => `${row.method} ${row.path}`))
            .size
    ).toBe(181);
    expect(Object.isFrozen(EARLY_LEGACY_DENIALS)).toBe(true);

    for (const row of EARLY_LEGACY_DENIALS) {
        expect(Object.keys(row)).toEqual([
            'method',
            'path',
            'segments',
            'capability',
        ]);
        expect(DENIED_LIFE_PLANNER_CAPABILITIES).toContain(row.capability);
        expect(Object.isFrozen(row)).toBe(true);
        expect(Object.isFrozen(row.segments)).toBe(true);
        expect(row.segments).toEqual(row.path.split('/').filter(Boolean));
    }
});

test.each(EXPECTED_ROUTE_CONTRACT)(
    'enabled early middleware directly denies %s %s as %s',
    (method, routePath, capability) => {
        const { next, res } = callMiddleware(
            createEarlyLifePlannerDenyMiddleware({
                lifePlannerEnabled: true,
            }),
            { method, path: fixtureRoutePath(routePath) }
        );

        expect(next).not.toHaveBeenCalled();
        expect(res.status).toHaveBeenCalledWith(403);
        expect(res.json).toHaveBeenCalledWith({
            code: 'ABILITY_DENIED',
            capability,
        });
    }
);

test('early denial wins synchronously without calling downstream middleware', () => {
    const { next, res } = callMiddleware(
        createEarlyLifePlannerDenyMiddleware({ lifePlannerEnabled: true }),
        {
            method: 'PATCH',
            path: '/api/task/00000000-0000-4000-8000-000000002101',
        }
    );

    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({
        code: 'ABILITY_DENIED',
        capability: 'task.legacy_update',
    });
});

test.each([
    [
        'static segment case',
        'PATCH',
        '/API/TaSk/00000000-0000-4000-8000-000000002101',
        'task.legacy_update',
    ],
    ['trailing slash', 'POST', '/API/TASK/', 'task.legacy_create'],
    [
        'encoded slash inside a parameter',
        'PATCH',
        '/api/task/%2F',
        'task.legacy_update',
    ],
    [
        'one extra slash at the API mount boundary',
        'POST',
        '/api//task',
        'task.legacy_create',
    ],
    [
        'one extra slash at the v1 API mount boundary',
        'POST',
        '/api/v1//task',
        'task.legacy_create',
    ],
    ['HEAD aliases denied GET', 'HEAD', '/API/BACKUP/LIST', 'backup.json'],
    ['HEAD aliases MCP GET', 'HEAD', '/api/mcp/status', 'mcp.default'],
    ['HEAD aliases Shares GET', 'HEAD', '/api/shares', 'share.use'],
])('matches Express semantics for %s', (_label, method, path, capability) => {
    const { next, res } = callMiddleware(
        createEarlyLifePlannerDenyMiddleware({ lifePlannerEnabled: true }),
        { method, path }
    );

    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({
        code: 'ABILITY_DENIED',
        capability,
    });
});

test.each([
    ['wrong method', 'GET', '/api/task'],
    ['HEAD does not alias POST', 'HEAD', '/api/task'],
    ['missing dynamic segment', 'PATCH', '/api/task'],
    ['extra segment', 'PATCH', '/api/task/uid/extra'],
    ['similar plural route', 'POST', '/api/tasks'],
    ['unrelated planner write', 'POST', '/api/planner/changes/apply'],
    ['prefixed path', 'POST', '/prefix/api/task'],
    ['suffixed static route', 'GET', '/api/backup/list/extra'],
    [
        'percent-encoded static segment',
        'PATCH',
        '/%61pi/task/00000000-0000-4000-8000-000000002101',
    ],
    [
        'malformed percent-encoding in a static segment',
        'PATCH',
        '/%ZZ/task/00000000-0000-4000-8000-000000002101',
    ],
    ['internal duplicate slash', 'PATCH', '/api/task//uid'],
    ['triple slash at API mount boundary', 'POST', '/api///task'],
    ['double trailing slash', 'POST', '/api/task//'],
])(
    'does not apply a broad prefix or suffix denial: %s',
    (_label, method, path) => {
        const { next, res } = callMiddleware(
            createEarlyLifePlannerDenyMiddleware({ lifePlannerEnabled: true }),
            { method, path }
        );

        expect(next).toHaveBeenCalledTimes(1);
        expect(res.status).not.toHaveBeenCalled();
        expect(res.json).not.toHaveBeenCalled();
    }
);

test.each(['/api/task/%E0%A4%A'])(
    'returns a stable 400 for malformed parameter encoding %s',
    (path) => {
        const { next, res } = callMiddleware(
            createEarlyLifePlannerDenyMiddleware({ lifePlannerEnabled: true }),
            { method: 'PATCH', path }
        );

        expect(next).not.toHaveBeenCalled();
        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith({
            code: 'INVALID_PATH_ENCODING',
        });
    }
);

test('baseline short-circuits before reading or decoding method and path', () => {
    const request = {};
    Object.defineProperties(request, {
        method: {
            enumerable: true,
            get() {
                throw new Error('METHOD_MUST_NOT_BE_READ');
            },
        },
        path: {
            enumerable: true,
            get() {
                throw new Error('PATH_MUST_NOT_BE_READ');
            },
        },
    });
    const { next, res } = callMiddleware(
        createEarlyLifePlannerDenyMiddleware({ lifePlannerEnabled: false }),
        request
    );

    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).not.toHaveBeenCalled();
});

test('known capabilities deny and unknown capabilities fail closed', () => {
    expect(() => assertLifePlannerCapabilityAllowed('task.purge')).toThrow(
        expect.objectContaining({
            status: 403,
            code: 'ABILITY_DENIED',
            capability: 'task.purge',
            message: 'ABILITY_DENIED',
        })
    );
    expect(() => assertLifePlannerCapabilityAllowed('not.registered')).toThrow(
        'UNKNOWN_LIFE_PLANNER_CAPABILITY'
    );

    const { next, res } = callMiddleware(
        denyLifePlannerCapability('task.purge'),
        { method: 'DELETE', path: '/not-used' }
    );
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({
        code: 'ABILITY_DENIED',
        capability: 'task.purge',
    });
});

test('method guard publishes a frozen exact manifest and denies before the original first instruction', () => {
    const firstInstruction = jest.fn();
    const target = installLifePlannerMethodGuards(
        { mutate: firstInstruction },
        { mutate: 'task.purge' }
    );
    const manifest = getLifePlannerGuardManifest(target);

    expect(manifest).toEqual({ mutate: 'task.purge' });
    expect(Object.isFrozen(manifest)).toBe(true);
    expect(Object.hasOwn(target, 'mutate')).toBe(true);
    expect(() => target.mutate('ignored')).toThrow(
        expect.objectContaining({
            code: 'ABILITY_DENIED',
            capability: 'task.purge',
        })
    );
    expect(firstInstruction).not.toHaveBeenCalled();
});

test('function guard denies synchronously before invoking the wrapped function', () => {
    const firstInstruction = jest.fn();
    const guarded = installLifePlannerFunctionGuard(
        firstInstruction,
        'mcp.stdio'
    );

    expect(getLifePlannerGuardManifest(guarded)).toEqual({
        '<call>': 'mcp.stdio',
    });
    expect(() => guarded('ignored')).toThrow(
        expect.objectContaining({
            code: 'ABILITY_DENIED',
            capability: 'mcp.stdio',
        })
    );
    expect(firstInstruction).not.toHaveBeenCalled();
});

test('installation marker accepts the exact enabled middleware only after it is mounted', () => {
    const app = express();
    const middleware = createEarlyLifePlannerDenyMiddleware({
        lifePlannerEnabled: true,
    });
    app.use(middleware);

    expect(() => assertCanonicalLifePlannerDenialsInstalled(app)).toThrow(
        'CANONICAL_DENIALS_NOT_INSTALLED'
    );
    expect(
        markCanonicalLifePlannerDenialsInstalled(app, middleware)
    ).toBeUndefined();
    expect(() => assertCanonicalLifePlannerDenialsInstalled(app)).not.toThrow();
});

test.each([
    [
        'missing middleware argument',
        () => {
            const app = express();
            const middleware = createEarlyLifePlannerDenyMiddleware({
                lifePlannerEnabled: true,
            });
            app.use(middleware);
            return { app, middleware: undefined };
        },
    ],
    [
        'disabled middleware',
        () => {
            const app = express();
            const middleware = createEarlyLifePlannerDenyMiddleware({
                lifePlannerEnabled: false,
            });
            app.use(middleware);
            return { app, middleware };
        },
    ],
    [
        'unmounted middleware',
        () => ({
            app: express(),
            middleware: createEarlyLifePlannerDenyMiddleware({
                lifePlannerEnabled: true,
            }),
        }),
    ],
    [
        'mounted lookalike without the exact route-capability seal',
        () => {
            const app = express();
            const genuine = createEarlyLifePlannerDenyMiddleware({
                lifePlannerEnabled: true,
            });
            const middleware = (req, res, next) => genuine(req, res, next);
            app.use(middleware);
            return { app, middleware };
        },
    ],
])('installation marker rejects %s', (_label, setup) => {
    const { app, middleware } = setup();

    expect(() =>
        markCanonicalLifePlannerDenialsInstalled(app, middleware)
    ).toThrow('CANONICAL_DENIALS_NOT_INSTALLED');
    expect(() => assertCanonicalLifePlannerDenialsInstalled(app)).toThrow(
        'CANONICAL_DENIALS_NOT_INSTALLED'
    );
});

test('installation assertion detects removal or replacement of the mounted middleware', () => {
    const app = express();
    const middleware = createEarlyLifePlannerDenyMiddleware({
        lifePlannerEnabled: true,
    });
    app.use(middleware);
    markCanonicalLifePlannerDenialsInstalled(app, middleware);

    const mountedLayer = app._router.stack.find(
        (layer) => layer.handle === middleware
    );
    expect(mountedLayer).toBeDefined();
    mountedLayer.handle = (req, res, next) => middleware(req, res, next);

    expect(() => assertCanonicalLifePlannerDenialsInstalled(app)).toThrow(
        'CANONICAL_DENIALS_NOT_INSTALLED'
    );
});
