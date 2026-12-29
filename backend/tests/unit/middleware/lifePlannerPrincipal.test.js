'use strict';

const {
    createRequireLifePlannerOwnerSession,
    createCurrentUserPrincipalGate,
    markLifePlannerPrincipalPartitionInstalled,
    assertLifePlannerPrincipalPartitionInstalled,
} = require('../../../middleware/lifePlannerPrincipal');

function createResponse() {
    const response = {
        status: jest.fn(),
        json: jest.fn(),
    };
    response.status.mockReturnValue(response);
    response.json.mockReturnValue(response);
    return response;
}

function createRequest(overrides = {}) {
    return {
        headers: {},
        session: {},
        ...overrides,
    };
}

function createBoundary(
    readiness = {
        ownerUserId: 7,
        ownerUid: 'owner-uid',
        sqliteVersion: '3.42.0',
    }
) {
    const getReadiness = jest.fn(() => readiness);
    return {
        getReadiness,
        middleware: createRequireLifePlannerOwnerSession({ getReadiness }),
    };
}

test('requires a readiness reader', () => {
    expect(() =>
        createRequireLifePlannerOwnerSession({ getReadiness: null })
    ).toThrow(new TypeError('READINESS_READER_REQUIRED'));
});

test('no readiness returns 503 before inspecting authentication', () => {
    const { middleware, getReadiness } = createBoundary(null);
    const request = createRequest({
        headers: { authorization: 'Bearer tt_forbidden' },
        session: { userId: 7 },
    });
    const response = createResponse();
    const next = jest.fn();

    expect(middleware(request, response, next)).toBe(response);
    expect(getReadiness).toHaveBeenCalledTimes(1);
    expect(response.status).toHaveBeenCalledWith(503);
    expect(response.json).toHaveBeenCalledWith({ code: 'NOT_READY' });
    expect(next).not.toHaveBeenCalled();
});

test.each([
    'Bearer tt_exact_purpose',
    'Bearer tt_',
    'Bearer other-api-token',
    'Bearer eyJhbGciOiJSUzI1NiJ9.payload.signature',
])(
    'non-empty Authorization %p is denied before the session',
    (authorization) => {
        const { middleware } = createBoundary();
        const request = createRequest({
            headers: { authorization },
            session: { userId: 7 },
        });
        const response = createResponse();
        const next = jest.fn();

        expect(middleware(request, response, next)).toBe(response);
        expect(response.status).toHaveBeenCalledWith(403);
        expect(response.json).toHaveBeenCalledWith({ code: 'ABILITY_DENIED' });
        expect(next).not.toHaveBeenCalled();
    }
);

test('a later duplicate Authorization value cannot hide behind an empty first value', () => {
    const { middleware } = createBoundary();
    const request = createRequest({
        headers: { authorization: '' },
        headersDistinct: {
            authorization: ['', 'Bearer tt_hidden_duplicate'],
        },
        rawHeaders: [
            'Authorization',
            '',
            'Authorization',
            'Bearer tt_hidden_duplicate',
        ],
        session: { userId: 7 },
    });
    const response = createResponse();
    const next = jest.fn();

    expect(middleware(request, response, next)).toBe(response);
    expect(response.status).toHaveBeenCalledWith(403);
    expect(response.json).toHaveBeenCalledWith({ code: 'ABILITY_DENIED' });
    expect(next).not.toHaveBeenCalled();
});

test('rawHeaders fallback finds Authorization names case-insensitively', () => {
    const { middleware } = createBoundary();
    const request = createRequest({
        rawHeaders: ['authorization', '', 'AUTHORIZATION', 'Bearer hidden'],
        session: { userId: 7 },
    });
    const response = createResponse();
    const next = jest.fn();

    expect(middleware(request, response, next)).toBe(response);
    expect(response.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
});

test.each([
    ['normalized array', { headers: { authorization: ['', 'Bearer hidden'] } }],
    ['unknown normalized value', { headers: { authorization: null } }],
    [
        'unknown distinct value',
        {
            headers: {},
            headersDistinct: { authorization: { value: 'Bearer hidden' } },
        },
    ],
])('%s fails closed', (_label, headerShape) => {
    const { middleware } = createBoundary();
    const request = createRequest({
        ...headerShape,
        session: { userId: 7 },
    });
    const response = createResponse();
    const next = jest.fn();

    expect(middleware(request, response, next)).toBe(response);
    expect(response.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
});

test.each([
    ['missing', {}],
    ['empty', { authorization: '' }],
    ['whitespace', { authorization: '   ' }],
])(
    '%s Authorization does not disqualify an owner session',
    (_label, headers) => {
        const { middleware } = createBoundary();
        const request = createRequest({
            headers,
            session: { userId: 7 },
        });
        const response = createResponse();
        const next = jest.fn();

        expect(middleware(request, response, next)).toBeUndefined();
        expect(next).toHaveBeenCalledTimes(1);
        expect(response.status).not.toHaveBeenCalled();
    }
);

test.each([undefined, null, '7', 0, -1, 7.5, Number.MAX_SAFE_INTEGER + 1])(
    'session identity %p returns 401 without model lookup',
    (userId) => {
        const { middleware } = createBoundary();
        const request = createRequest({ session: { userId } });
        const response = createResponse();
        const next = jest.fn();

        expect(middleware(request, response, next)).toBe(response);
        expect(response.status).toHaveBeenCalledWith(401);
        expect(response.json).toHaveBeenCalledWith({
            code: 'AUTHENTICATION_REQUIRED',
        });
        expect(next).not.toHaveBeenCalled();
    }
);

test('an inherited session identity is not accepted', () => {
    const { middleware } = createBoundary();
    const session = Object.create({ userId: 7 });
    const request = createRequest({ session });
    const response = createResponse();
    const next = jest.fn();

    expect(middleware(request, response, next)).toBe(response);
    expect(response.status).toHaveBeenCalledWith(401);
    expect(response.json).toHaveBeenCalledWith({
        code: 'AUTHENTICATION_REQUIRED',
    });
    expect(next).not.toHaveBeenCalled();
});

test('a different valid session owner is denied', () => {
    const { middleware } = createBoundary();
    const request = createRequest({ session: { userId: 8 } });
    const response = createResponse();
    const next = jest.fn();

    expect(middleware(request, response, next)).toBe(response);
    expect(response.status).toHaveBeenCalledWith(403);
    expect(response.json).toHaveBeenCalledWith({ code: 'ABILITY_DENIED' });
    expect(next).not.toHaveBeenCalled();
});

test('the ready owner session delegates without synthesizing currentUser', () => {
    const { middleware, getReadiness } = createBoundary();
    const request = createRequest({ session: { userId: 7 } });
    const response = createResponse();
    const next = jest.fn();

    expect(middleware(request, response, next)).toBeUndefined();
    expect(getReadiness).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledTimes(1);
    expect(request).not.toHaveProperty('currentUser');
    expect(response.status).not.toHaveBeenCalled();
});

test('readiness is read again for every request', () => {
    let readiness = {
        ownerUserId: 7,
        ownerUid: 'first-owner',
        sqliteVersion: '3.42.0',
    };
    const getReadiness = jest.fn(() => readiness);
    const middleware = createRequireLifePlannerOwnerSession({ getReadiness });
    const next = jest.fn();

    middleware(
        createRequest({ session: { userId: 7 } }),
        createResponse(),
        next
    );
    readiness = {
        ownerUserId: 8,
        ownerUid: 'second-owner',
        sqliteVersion: '3.42.0',
    };
    middleware(
        createRequest({ session: { userId: 8 } }),
        createResponse(),
        next
    );

    expect(getReadiness).toHaveBeenCalledTimes(2);
    expect(next).toHaveBeenCalledTimes(2);
});

test('the disabled current-user gate is a read-free pass-through', () => {
    const getReadiness = jest.fn(() => null);
    const gate = createCurrentUserPrincipalGate({
        lifePlannerEnabled: false,
        getReadiness,
    });
    const next = jest.fn();

    expect(
        gate(
            createRequest({
                headers: { authorization: 'Bearer still-baseline-compatible' },
            }),
            createResponse(),
            next
        )
    ).toBeUndefined();
    expect(next).toHaveBeenCalledTimes(1);
    expect(getReadiness).not.toHaveBeenCalled();
});

test('the enabled current-user gate enforces the owner boundary', () => {
    const getReadiness = jest.fn(() => ({
        ownerUserId: 7,
        ownerUid: 'owner-uid',
        sqliteVersion: '3.42.0',
    }));
    const gate = createCurrentUserPrincipalGate({
        lifePlannerEnabled: true,
        getReadiness,
    });
    const response = createResponse();

    gate(createRequest(), response, jest.fn());

    expect(response.status).toHaveBeenCalledWith(401);
    expect(response.json).toHaveBeenCalledWith({
        code: 'AUTHENTICATION_REQUIRED',
    });
});

test('partition assertion fails until the Express app is marked', () => {
    const app = { locals: {} };

    expect(() => assertLifePlannerPrincipalPartitionInstalled(app)).toThrow(
        'PRINCIPAL_PARTITION_NOT_INSTALLED'
    );
    expect(markLifePlannerPrincipalPartitionInstalled(app)).toBeUndefined();
    expect(() =>
        assertLifePlannerPrincipalPartitionInstalled(app)
    ).not.toThrow();
});

test.each([null, {}, { locals: null }])(
    'cannot mark a non-Express app shape %p',
    (app) => {
        expect(() => markLifePlannerPrincipalPartitionInstalled(app)).toThrow(
            new TypeError('EXPRESS_APP_REQUIRED')
        );
    }
);

test('the principal boundary dependency graph contains no models', () => {
    const entry =
        require.cache[
            require.resolve('../../../middleware/lifePlannerPrincipal')
        ];
    const visited = new Set();
    const modelDependencies = [];
    const visit = (loadedModule) => {
        if (!loadedModule || visited.has(loadedModule.id)) return;
        visited.add(loadedModule.id);
        if (/[\\/]models(?:[\\/]|\.js$)/.test(loadedModule.filename)) {
            modelDependencies.push(loadedModule.filename);
        }
        for (const child of loadedModule.children) visit(child);
    };

    visit(entry);

    expect(modelDependencies).toEqual([]);
});

const dedicatedConfig = require('../../../jest.life-planner.config');
const resetProbe = jest.fn();

test('dedicated Jest delegates exact-path mock reset to planner setup', () => {
    expect(dedicatedConfig).toMatchObject({
        clearMocks: true,
        resetMocks: false,
        restoreMocks: true,
    });
});

test('non-exempt planner test can install persistent and one-shot implementations', () => {
    resetProbe.mockImplementation(() => 'persistent');
    resetProbe.mockImplementationOnce(() => 'one-shot');
    expect(resetProbe).not.toHaveBeenCalled();
});

test('non-exempt planner setup clears both implementations before the next test', () => {
    expect(resetProbe).not.toHaveBeenCalled();
    expect(resetProbe()).toBeUndefined();
});
