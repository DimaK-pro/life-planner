const express = require('express');
const request = require('supertest');

const mockList = jest.fn((_req, res) =>
    res.set('ETag', 'set-router').json({ subscriptions: [] })
);
const mockPass = (_req, _res, next) => next();

jest.mock('../../../modules/planner/readiness', () => ({
    getLifePlannerReadiness: () => ({ ownerUserId: 1 }),
    requireLifePlannerReady: mockPass,
}));
jest.mock('../../../middleware/lifePlannerPrincipal', () => ({
    createRequireLifePlannerOwnerSession: () => mockPass,
}));
jest.mock('../../../middleware/auth', () => ({ requireAuth: mockPass }));
jest.mock('../../../middleware/csrf', () => ({ csrfMiddleware: mockPass }));
jest.mock('../../../modules/planner/controller', () => ({
    context: mockPass,
    preview: mockPass,
    apply: mockPass,
    listMcpToken: mockPass,
    issueMcpTokenHttp: mockPass,
    revokeMcpTokenHttp: mockPass,
    sendPlannerError: (error, _req, res, _next) =>
        res.status(500).json({ code: error.message }),
}));
jest.mock('../../../modules/planner/push/runtime', () => ({
    getPushRuntime: () => ({
        controller: {
            key: mockPass,
            list: mockList,
            create: mockPass,
            revoke: mockPass,
            test: mockPass,
        },
    }),
}));

const {
    createPlannerRouter,
    isPlannerDeclaredPath,
    isPlannerDeclaredRequest,
} = require('../../../modules/planner/routes');

test('installed runtime list handler is reachable through the real planner router', async () => {
    const app = express();
    app.use((req, _res, next) => {
        req.currentUser = { id: 1, uid: 'owner' };
        next();
    });
    app.use('/api/planner', createPlannerRouter());
    const response = await request(app)
        .get('/api/planner/push-subscriptions')
        .expect(200)
        .expect('ETag', 'set-router');
    expect(response.body).toEqual({ subscriptions: [] });
    expect(mockList).toHaveBeenCalledTimes(1);
});

test('push paths extend the closed planner namespace without declaring OPTIONS or aliases', async () => {
    expect(isPlannerDeclaredRequest('GET', '/api/planner/push-key')).toBe(true);
    expect(
        isPlannerDeclaredRequest('POST', '/api/planner/push-subscriptions')
    ).toBe(true);
    expect(
        isPlannerDeclaredRequest(
            'DELETE',
            '/api/planner/push-subscriptions/00000000-0000-4000-8000-0000000000a1'
        )
    ).toBe(true);
    expect(isPlannerDeclaredRequest('POST', '/api/planner/push-test')).toBe(
        true
    );
    expect(isPlannerDeclaredPath('/api/planner/push-key')).toBe(true);
    expect(isPlannerDeclaredRequest('OPTIONS', '/api/planner/push-key')).toBe(
        false
    );
    expect(isPlannerDeclaredRequest('HEAD', '/api/planner/push-key')).toBe(
        false
    );
    expect(isPlannerDeclaredPath('/API/PLANNER/push-key')).toBe(false);
    expect(isPlannerDeclaredPath('/api/planner/push-key/')).toBe(false);

    const app = express();
    app.use('/api/planner', createPlannerRouter());
    await request(app).head('/api/planner/push-subscriptions').expect(404);
    expect(mockList).not.toHaveBeenCalled();
});
