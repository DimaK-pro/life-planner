'use strict';

const {
    EARLY_LEGACY_DENIALS,
} = require('../../../modules/planner/legacyWriteGate');
const {
    defineLegacyIngressSuite,
} = require('../../helpers/legacyIngressHarness');
const request = require('supertest');
const app = require('../../../app');
const { requireAuth } = require('../../../middleware/auth');
const { createTestUser } = require('../../helpers/testUtils');

const capabilities = new Set([
    'mcp.default',
    'telegram.use',
    'ai_assistant.use',
    'share.use',
    'oidc.use',
    'admin.user.create',
    'admin.user.update',
    'admin.user.delete',
    'admin.registration.toggle',
    'admin.role.set',
]);
const rows = EARLY_LEGACY_DENIALS.filter(
    (row) =>
        capabilities.has(row.capability) ||
        row.path.endsWith('/registration-status')
);

defineLegacyIngressSuite({
    name: 'auth-runtime-ingress',
    rows,
    expectedCount: 67,
});

test.each(['/api/registration-status', '/api/v1/registration-status'])(
    'Life Planner denies registration discovery at %s without authentication',
    async (path) => {
        const response = await request(app).get(path).expect(403);
        expect(response.body).toEqual({
            code: 'ABILITY_DENIED',
            capability: 'auth.register',
        });
    }
);

test('Life Planner neither exposes OAuth metadata nor advertises its discovery URL', async () => {
    const previousOidcEnabled = process.env.OIDC_ENABLED;
    const previousBaseUrl = process.env.BASE_URL;
    process.env.OIDC_ENABLED = 'true';
    process.env.BASE_URL = 'https://planner.example.test';

    try {
        const metadataResponse = await request(app)
            .get('/.well-known/oauth-protected-resource')
            .expect(403);
        expect(metadataResponse.body).toEqual({
            code: 'ABILITY_DENIED',
            capability: 'oidc.use',
        });
        expect(metadataResponse.headers).not.toHaveProperty('www-authenticate');

        const authResponse = {
            set: jest.fn(),
            status: jest.fn(),
            json: jest.fn(),
        };
        authResponse.set.mockReturnValue(authResponse);
        authResponse.status.mockReturnValue(authResponse);
        authResponse.json.mockReturnValue(authResponse);
        const next = jest.fn();

        await requireAuth({ headers: {} }, authResponse, next);

        expect(next).not.toHaveBeenCalled();
        expect(authResponse.status).toHaveBeenCalledWith(401);
        expect(authResponse.json).toHaveBeenCalledWith({
            error: 'Authentication required',
        });
        expect(authResponse.set).not.toHaveBeenCalled();
    } finally {
        if (previousOidcEnabled === undefined) {
            delete process.env.OIDC_ENABLED;
        } else {
            process.env.OIDC_ENABLED = previousOidcEnabled;
        }
        if (previousBaseUrl === undefined) {
            delete process.env.BASE_URL;
        } else {
            process.env.BASE_URL = previousBaseUrl;
        }
    }
});

describe('GET denials also cover Express HEAD dispatch', () => {
    let agent;

    beforeEach(async () => {
        const owner = await createTestUser({
            email: 'head-deny-owner@example.com',
            uid: 'head-deny-owner',
        });
        global.seedLifePlannerReadinessForOwner(owner);
        agent = request.agent(app);
        await agent
            .post('/api/login')
            .send({ email: owner.email, password: 'password123' })
            .expect(200);
    });

    test.each(['/api/mcp/status', '/api/v1/mcp/status'])(
        'HEAD %s is denied at the same boundary as GET',
        async (path) => {
            const expectedBody = JSON.stringify({
                code: 'ABILITY_DENIED',
                capability: 'mcp.default',
            });
            const response = await agent.head(path).expect(403);
            expect(response.headers['content-type']).toMatch(
                /^application\/json/
            );
            expect(response.headers['content-length']).toBe(
                String(Buffer.byteLength(expectedBody))
            );
        }
    );
});
