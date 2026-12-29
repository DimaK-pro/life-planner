'use strict';

const { getConfig } = require('../../config/config');
const { AppError } = require('../../shared/errors');

class AbilityDeniedError extends AppError {
    constructor(capability) {
        super('ABILITY_DENIED', 403, 'ABILITY_DENIED');
        this.status = 403;
        this.capability = capability;
    }

    toJSON() {
        return {
            code: this.code,
            capability: this.capability,
        };
    }
}

const DENIED_LIFE_PLANNER_CAPABILITIES = Object.freeze([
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

function denial(method, path, capability) {
    return Object.freeze({
        method,
        path,
        segments: Object.freeze(path.split('/').filter(Boolean)),
        capability,
    });
}

const v1Pair = (method, path, capability) => [
    denial(method, path, capability),
    denial(method, path.replace('/api/', '/api/v1/'), capability),
];

const EARLY_LEGACY_DENIALS = Object.freeze([
    ...v1Pair('GET', '/api/registration-status', 'auth.register'),
    denial('POST', '/api/task', 'task.legacy_create'),
    denial('DELETE', '/api/task/:uid', 'task.purge'),
    denial('PATCH', '/api/task/:uid', 'task.legacy_update'),
    denial('POST', '/api/v1/task', 'task.legacy_create'),
    denial('PATCH', '/api/v1/task/:uid', 'task.legacy_update'),
    denial('DELETE', '/api/v1/task/:uid', 'task.purge'),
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
    denial('PUT', '/caldav/:user/tasks/:uid', 'caldav.use'),
    denial('DELETE', '/caldav/:user/tasks/:uid', 'caldav.use'),
    denial('PUT', '/caldav/:user/projects/:projectUid/:uid', 'caldav.use'),
    denial('DELETE', '/caldav/:user/projects/:projectUid/:uid', 'caldav.use'),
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
    denial('GET', '/api/mcp/status', 'mcp.default'),
    denial('GET', '/api/mcp/config', 'mcp.default'),
    denial('GET', '/api/mcp/tools', 'mcp.default'),
    denial('GET', '/api/v1/mcp/status', 'mcp.default'),
    denial('GET', '/api/v1/mcp/config', 'mcp.default'),
    denial('GET', '/api/v1/mcp/tools', 'mcp.default'),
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
    denial('GET', '/.well-known/oauth-protected-resource', 'oidc.use'),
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

const DENIED_SET = new Set(DENIED_LIFE_PLANNER_CAPABILITIES);
const DENIAL_MARK = Symbol.for('lifePlanner.canonicalDenialsInstalled.v1');
const EARLY_DENIAL_MIDDLEWARE_SEAL = Symbol(
    'lifePlanner.earlyDenialMiddlewareSeal'
);
const GUARD_MANIFEST = Symbol.for('lifePlanner.directGuardManifest.v1');
const REGEXP_SPECIALS = /[.*+?^${}()|[\]\\]/g;

function escapeRegExp(value) {
    return value.replace(REGEXP_SPECIALS, '\\$&');
}

function compileDenial(row) {
    const apiBoundaryIndex =
        row.segments[0] === 'api' ? (row.segments[1] === 'v1' ? 1 : 0) : -1;
    let source = '^';

    for (const [index, segment] of row.segments.entries()) {
        const separator =
            index > 0 && index === apiBoundaryIndex + 1 ? '/{1,2}' : '/';
        source += separator;
        source += segment.startsWith(':') ? '([^/]+)' : escapeRegExp(segment);
    }

    return Object.freeze({
        row,
        expression: new RegExp(`${source}/?$`, 'i'),
    });
}

const COMPILED_DENIALS = Object.freeze(EARLY_LEGACY_DENIALS.map(compileDenial));

function requestPath(req) {
    if (typeof req.path === 'string') return req.path;
    return String(req.originalUrl || req.url || '').split('?', 1)[0];
}

function findDenial(method, path) {
    const effectiveMethod = method === 'HEAD' ? 'GET' : method;

    for (const candidate of COMPILED_DENIALS) {
        if (candidate.row.method !== effectiveMethod) continue;
        const match = candidate.expression.exec(path);
        if (!match) continue;

        try {
            for (const parameter of match.slice(1))
                decodeURIComponent(parameter);
        } catch (_error) {
            return { encodingError: true };
        }
        return { row: candidate.row };
    }
    return null;
}

function createEarlyLifePlannerDenyMiddleware({ lifePlannerEnabled }) {
    function earlyLifePlannerDeny(req, res, next) {
        if (!lifePlannerEnabled) return next();

        const result = findDenial(
            String(req.method || '').toUpperCase(),
            requestPath(req)
        );
        if (!result) return next();
        if (result.encodingError) {
            return res.status(400).json({ code: 'INVALID_PATH_ENCODING' });
        }
        return res.status(403).json({
            code: 'ABILITY_DENIED',
            capability: result.row.capability,
        });
    }

    Object.defineProperty(earlyLifePlannerDeny, EARLY_DENIAL_MIDDLEWARE_SEAL, {
        value: Object.freeze({
            middleware: earlyLifePlannerDeny,
            lifePlannerEnabled: lifePlannerEnabled === true,
            capabilities: DENIED_LIFE_PLANNER_CAPABILITIES,
            denials: EARLY_LEGACY_DENIALS,
        }),
        configurable: false,
        enumerable: false,
        writable: false,
    });

    return earlyLifePlannerDeny;
}

function assertKnownCapability(capability) {
    if (typeof capability !== 'string' || !DENIED_SET.has(capability)) {
        throw new TypeError('UNKNOWN_LIFE_PLANNER_CAPABILITY');
    }
}

function assertLifePlannerCapabilityAllowed(capability) {
    assertKnownCapability(capability);
    if (getConfig().lifePlannerEnabled) {
        throw new AbilityDeniedError(capability);
    }
}

function denyLifePlannerCapability(capability) {
    assertKnownCapability(capability);
    return function lifePlannerCapabilityGate(_req, res, next) {
        try {
            assertLifePlannerCapabilityAllowed(capability);
            return next();
        } catch (error) {
            return res.status(error.status).json({
                code: error.code,
                capability: error.capability,
            });
        }
    };
}

function isMountedCanonicalDenialMiddleware(app, middleware) {
    const seal = middleware?.[EARLY_DENIAL_MIDDLEWARE_SEAL];
    return (
        Boolean(seal) &&
        seal.middleware === middleware &&
        seal.lifePlannerEnabled === true &&
        seal.capabilities === DENIED_LIFE_PLANNER_CAPABILITIES &&
        seal.denials === EARLY_LEGACY_DENIALS &&
        Array.isArray(app?._router?.stack) &&
        app._router.stack.some((layer) => layer?.handle === middleware)
    );
}

function markCanonicalLifePlannerDenialsInstalled(app, middleware) {
    if (!app?.locals) throw new TypeError('EXPRESS_APP_REQUIRED');
    if (!isMountedCanonicalDenialMiddleware(app, middleware)) {
        throw new Error('CANONICAL_DENIALS_NOT_INSTALLED');
    }

    app.locals[DENIAL_MARK] = Object.freeze({
        middleware,
        seal: middleware[EARLY_DENIAL_MIDDLEWARE_SEAL],
    });
}

function assertCanonicalLifePlannerDenialsInstalled(app) {
    const installed = app?.locals?.[DENIAL_MARK];
    if (
        !installed ||
        installed.seal !==
            installed.middleware?.[EARLY_DENIAL_MIDDLEWARE_SEAL] ||
        !isMountedCanonicalDenialMiddleware(app, installed.middleware)
    ) {
        throw new Error('CANONICAL_DENIALS_NOT_INSTALLED');
    }
}

function installLifePlannerMethodGuards(target, capabilityByMethod) {
    if (
        (typeof target !== 'object' && typeof target !== 'function') ||
        target === null
    ) {
        throw new TypeError('GUARD_TARGET_REQUIRED');
    }

    const manifest = {};
    for (const [method, capability] of Object.entries(capabilityByMethod)) {
        assertKnownCapability(capability);
        const original = target[method];
        if (typeof original !== 'function') {
            throw new TypeError(`UNKNOWN_GUARD_METHOD:${method}`);
        }
        const descriptor = Object.getOwnPropertyDescriptor(target, method);
        Object.defineProperty(target, method, {
            configurable: descriptor?.configurable ?? true,
            enumerable: descriptor?.enumerable ?? true,
            writable: descriptor?.writable ?? true,
            value: function lifePlannerGuardedMethod(...args) {
                assertLifePlannerCapabilityAllowed(capability);
                return original.apply(this, args);
            },
        });
        manifest[method] = capability;
    }
    Object.defineProperty(target, GUARD_MANIFEST, {
        value: Object.freeze(manifest),
        configurable: false,
    });
    return target;
}

function installLifePlannerFunctionGuard(fn, capability) {
    if (typeof fn !== 'function') {
        throw new TypeError('GUARD_FUNCTION_REQUIRED');
    }
    assertKnownCapability(capability);

    function lifePlannerGuardedFunction(...args) {
        assertLifePlannerCapabilityAllowed(capability);
        return fn.apply(this, args);
    }

    Object.defineProperty(lifePlannerGuardedFunction, GUARD_MANIFEST, {
        value: Object.freeze({ '<call>': capability }),
    });
    return lifePlannerGuardedFunction;
}

function getLifePlannerGuardManifest(target) {
    return target?.[GUARD_MANIFEST] || null;
}

module.exports = {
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
};
