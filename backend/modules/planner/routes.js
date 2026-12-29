'use strict';

const express = require('express');
const { requireAuth } = require('../../middleware/auth');
const { csrfMiddleware } = require('../../middleware/csrf');
const {
    createRequireLifePlannerOwnerSession,
} = require('../../middleware/lifePlannerPrincipal');
const {
    getLifePlannerReadiness,
    requireLifePlannerReady,
} = require('./readiness');
const controller = require('./controller');
const { createPushRoutes } = require('./push/routes');
const { getPushRuntime } = require('./push/runtime');

const PLANNER_PATHS = Object.freeze({
    context: '/api/planner/context',
    preview: '/api/planner/changes/preview',
    apply: '/api/planner/changes/apply',
    mcpToken: '/api/planner/mcp-token',
    pushKey: '/api/planner/push-key',
    pushSubscriptions: '/api/planner/push-subscriptions',
    pushTest: '/api/planner/push-test',
});
const PLANNER_ROUTE_PATHS = Object.freeze({
    context: '/context',
    preview: '/changes/preview',
    apply: '/changes/apply',
    mcpToken: '/mcp-token',
    pushKey: '/push-key',
    pushSubscriptions: '/push-subscriptions',
    pushTest: '/push-test',
});
const DECLARED_PLANNER_PATHS = new Set(Object.values(PLANNER_PATHS));
const MCP_TOKEN_ITEM_PATH = /^\/api\/planner\/mcp-token\/[^/]+$/;
const PUSH_SUBSCRIPTION_ITEM_PATH =
    /^\/api\/planner\/push-subscriptions\/[^/]+$/;
const PLANNER_METHOD_BY_PATH = new Map([
    [PLANNER_PATHS.context, new Set(['GET'])],
    [PLANNER_PATHS.preview, new Set(['POST'])],
    [PLANNER_PATHS.apply, new Set(['POST'])],
    [PLANNER_PATHS.mcpToken, new Set(['GET', 'POST'])],
    [PLANNER_PATHS.pushKey, new Set(['GET'])],
    [PLANNER_PATHS.pushSubscriptions, new Set(['GET', 'POST'])],
    [PLANNER_PATHS.pushTest, new Set(['POST'])],
]);
const PLANNER_NAMESPACE = /^\/api\/planner(?:\/|$)/i;

function isPlannerDeclaredPath(pathname) {
    return (
        typeof pathname === 'string' &&
        (DECLARED_PLANNER_PATHS.has(pathname) ||
            MCP_TOKEN_ITEM_PATH.test(pathname) ||
            PUSH_SUBSCRIPTION_ITEM_PATH.test(pathname))
    );
}

function isPlannerNamespacePath(pathname) {
    return typeof pathname === 'string' && PLANNER_NAMESPACE.test(pathname);
}

function isPlannerDeclaredRequest(method, pathname) {
    if (MCP_TOKEN_ITEM_PATH.test(pathname)) return method === 'DELETE';
    if (PUSH_SUBSCRIPTION_ITEM_PATH.test(pathname)) return method === 'DELETE';
    return PLANNER_METHOD_BY_PATH.get(pathname)?.has(method) === true;
}

function plannerNotFound(_req, res) {
    return res.status(404).json({
        error: 'Not Found',
        message: 'The requested resource could not be found.',
    });
}

function createPlannerNamespaceGuard() {
    return function plannerNamespaceGuard(req, res, next) {
        if (!isPlannerNamespacePath(req.path)) return next();
        if (isPlannerDeclaredRequest(req.method, req.path)) return next();
        return plannerNotFound(req, res);
    };
}

function createPlannerRouter({ getReadiness = getLifePlannerReadiness } = {}) {
    const router = express.Router({ caseSensitive: true, strict: true });
    const requireOwnerSession = createRequireLifePlannerOwnerSession({
        getReadiness,
    });
    const guards = [requireLifePlannerReady, requireOwnerSession, requireAuth];

    // Express aliases HEAD to GET unless an explicit HEAD route exists.
    router.head(PLANNER_ROUTE_PATHS.context, plannerNotFound);
    router.get(PLANNER_ROUTE_PATHS.context, ...guards, controller.context);
    router.post(PLANNER_ROUTE_PATHS.preview, ...guards, controller.preview);
    router.post(PLANNER_ROUTE_PATHS.apply, ...guards, controller.apply);
    router.get(
        PLANNER_ROUTE_PATHS.mcpToken,
        ...guards,
        controller.listMcpToken
    );
    router.post(
        PLANNER_ROUTE_PATHS.mcpToken,
        ...guards,
        csrfMiddleware,
        controller.issueMcpTokenHttp
    );
    router.delete(
        `${PLANNER_ROUTE_PATHS.mcpToken}/:id`,
        ...guards,
        csrfMiddleware,
        controller.revokeMcpTokenHttp
    );
    const pushController = Object.fromEntries(
        ['key', 'list', 'create', 'revoke', 'test'].map((name) => [
            name,
            (req, res, next) =>
                getPushRuntime().controller[name](req, res, next),
        ])
    );
    const pass = (_req, _res, next) => next();
    const protectedPushRouter = express.Router({
        caseSensitive: true,
        strict: true,
    });
    protectedPushRouter.use(...guards);
    protectedPushRouter.use(
        createPushRoutes({
            requireOwner: pass,
            requireCsrf: pass,
            controller: pushController,
        })
    );
    router.use((req, res, next) => {
        const fullPath = `/api/planner${req.path}`;
        if (!isPlannerDeclaredRequest(req.method, fullPath)) return next();
        return protectedPushRouter(req, res, next);
    });

    // The factory is mounted at /api/planner; keep every unmatched child closed.
    router.use(plannerNotFound);
    router.use(controller.sendPlannerError);
    router.use((error, _req, res, next) =>
        Number.isInteger(error.status) &&
        error.status >= 400 &&
        error.status < 600 &&
        typeof (error.code || error.message) === 'string'
            ? res
                  .status(error.status)
                  .json({ code: error.code || error.message })
            : next(error)
    );
    return router;
}

module.exports = {
    PLANNER_PATHS,
    isPlannerDeclaredPath,
    isPlannerNamespacePath,
    isPlannerDeclaredRequest,
    createPlannerNamespaceGuard,
    createPlannerRouter,
};
