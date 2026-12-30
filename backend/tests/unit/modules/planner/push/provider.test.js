const { mkdtemp, readFile } = require('node:fs/promises');
const { EventEmitter } = require('node:events');
const http = require('node:http');
const path = require('node:path');
const os = require('node:os');
const {
    createPushProvider,
    requestOnce,
} = require('../../../../../modules/planner/push/provider');
const {
    validatePushEndpoint,
} = require('../../../../../modules/planner/push/endpointPolicy');

test('deterministic sink is test-only and stores no subscription secret', async () => {
    const directory = await mkdtemp(
        path.join(os.tmpdir(), 'life-planner-push-')
    );
    const sinkPath = path.join(directory, 'push.jsonl');
    expect(() =>
        createPushProvider({
            nodeEnv: 'production',
            sinkPath,
            webPush: {},
            validate: jest.fn(),
        })
    ).toThrow('TEST_PUSH_SINK_FORBIDDEN');
    const validate = jest.fn(async () => ({
        addresses: ['93.184.216.34'],
    }));
    const provider = createPushProvider({
        nodeEnv: 'test',
        sinkPath,
        webPush: {},
        validate,
    });
    await provider.send(
        {
            endpoint: 'https://push.example.test/sub-1',
            keys: { auth: 'secret-a', p256dh: 'secret-p' },
            approved_addresses: ['93.184.216.34'],
        },
        { block_uid: 'block-1', title: 'Practice' }
    );
    expect(await readFile(sinkPath, 'utf8')).toBe(
        '{"block_uid":"block-1","title":"Practice"}\n'
    );
    expect(validate).toHaveBeenCalledTimes(1);
});
function requestHarness(statusCode, { autoEnd = true } = {}) {
    const httpsRequest = jest.fn((_url, options, callback) => {
        const request = new EventEmitter();
        request.setTimeout = jest.fn((_, handler) => {
            request.requestTimeout = handler;
        });
        request.destroy = jest.fn((error) =>
            queueMicrotask(() => request.emit('error', error))
        );
        request.end = () => {
            const response = new EventEmitter();
            response.statusCode = statusCode;
            response.resume = jest.fn();
            response.setTimeout = jest.fn((_, handler) => {
                response.responseTimeout = handler;
            });
            response.destroy = jest.fn((error) =>
                queueMicrotask(() => response.emit('error', error))
            );
            request.response = response;
            callback(response);
            if (autoEnd) queueMicrotask(() => response.emit('end'));
        };
        request.options = options;
        return request;
    });
    return httpsRequest;
}
test('real provider pins the approved connect address and makes exactly one request', async () => {
    const validate = jest.fn(async () => ({
        addresses: ['93.184.216.34'],
    }));
    const webPush = {
        generateRequestDetails: jest.fn(() => ({
            endpoint: 'https://push.example.test/x',
            method: 'POST',
            headers: {},
            body: Buffer.from('sealed'),
        })),
    };
    const httpsRequest = requestHarness(201);
    const provider = createPushProvider({
        nodeEnv: 'test',
        sinkPath: '',
        webPush,
        validate,
        httpsRequest,
    });
    const subscription = {
        endpoint: 'https://push.example.test/x',
        keys: { auth: 'a', p256dh: 'p' },
        approved_addresses: ['93.184.216.34'],
    };
    await provider.send(subscription, {
        block_uid: 'block-1',
        title: 'Practice',
    });
    expect(validate).toHaveBeenCalledWith(subscription.endpoint);
    expect(httpsRequest).toHaveBeenCalledTimes(1);
    const lookup = httpsRequest.mock.calls[0][1].agent.options.lookup;
    const callback = jest.fn();
    lookup('push.example.test', {}, callback);
    expect(callback).toHaveBeenCalledWith(null, '93.184.216.34', 4);
});
test('requires the destination to match the validated subscription', async () => {
    const httpsRequest = requestHarness(201);
    const provider = createPushProvider({
        nodeEnv: 'test',
        webPush: {
            generateRequestDetails: () => ({
                endpoint: 'https://other.example.test/x',
            }),
        },
        validate: async () => ({ addresses: ['93.184.216.34'] }),
        httpsRequest,
    });
    await expect(
        provider.send({ endpoint: 'https://push.example.test/x' }, {})
    ).rejects.toThrow('PUSH_ENDPOINT_MISMATCH');
    expect(httpsRequest).not.toHaveBeenCalled();
});
test('a rotated public pool is revalidated and pinned once, without following redirects', async () => {
    const subscription = {
        endpoint: 'https://push.example.test/x',
        keys: { auth: 'a', p256dh: 'p' },
        approved_addresses: ['93.184.216.34'],
    };
    const webPush = {
        generateRequestDetails: jest.fn(() => ({
            endpoint: subscription.endpoint,
            method: 'POST',
            headers: {},
            body: Buffer.alloc(0),
        })),
    };
    const resolve = jest.fn(async () => ['93.184.216.35', '93.184.216.36']);
    const validate = (endpoint) =>
        validatePushEndpoint(endpoint, {
            allowedHosts: new Set(['push.example.test']),
            resolve,
        });
    const rotatedRequest = requestHarness(201);
    const rotated = createPushProvider({
        nodeEnv: 'test',
        webPush,
        httpsRequest: rotatedRequest,
        validate,
    });
    await expect(rotated.send(subscription, {})).resolves.toEqual({
        statusCode: 201,
    });
    expect(rotatedRequest).toHaveBeenCalledTimes(1);
    const [url, options] = rotatedRequest.mock.calls[0];
    expect(url).toBe(subscription.endpoint);
    const callback = jest.fn();
    options.agent.options.lookup('push.example.test', { all: true }, callback);
    expect(callback).toHaveBeenCalledWith(null, [
        { address: '93.184.216.35', family: 4 },
    ]);
    expect(resolve).toHaveBeenCalledTimes(1);
    const redirectRequest = requestHarness(302);
    const redirect = createPushProvider({
        nodeEnv: 'test',
        webPush,
        httpsRequest: redirectRequest,
        validate,
    });
    await expect(redirect.send(subscription, {})).rejects.toThrow(
        'PUSH_REDIRECT_FORBIDDEN'
    );
    expect(redirectRequest).toHaveBeenCalledTimes(1);
});
test.each([
    ['unavailable', null],
    ['empty', []],
    ['private', ['127.0.0.1']],
    ['mixed', ['93.184.216.34', '::1']],
])('never uses a cached IP when current DNS is %s', async (_, addresses) => {
    const httpsRequest = requestHarness(201);
    const provider = createPushProvider({
        nodeEnv: 'test',
        webPush: {},
        httpsRequest,
        validate: (endpoint) =>
            validatePushEndpoint(endpoint, {
                allowedHosts: new Set(['push.example.test']),
                resolve: async () => {
                    if (!addresses) throw new Error('DNS unavailable');
                    return addresses;
                },
            }),
    });
    await expect(
        provider.send(
            {
                endpoint: 'https://push.example.test/x',
                approved_addresses: ['93.184.216.34'],
            },
            {}
        )
    ).rejects.toMatchObject({ code: 'INVALID_PUSH_ENDPOINT' });
    expect(httpsRequest).not.toHaveBeenCalled();
});
test.each([
    [
        'request-error',
        (request) =>
            request.emit(
                'error',
                Object.assign(new Error('socket reset'), { code: 'ECONNRESET' })
            ),
        'socket reset',
    ],
    [
        'request-timeout',
        (request) => request.requestTimeout(),
        'PUSH_REQUEST_TIMEOUT',
    ],
    [
        'response-error',
        (request) =>
            request.response.emit('error', new Error('response reset')),
        'response reset',
    ],
    [
        'response-timeout',
        (request) => request.response.responseTimeout(),
        'PUSH_RESPONSE_TIMEOUT',
    ],
    [
        'response-aborted',
        (request) => request.response.emit('aborted'),
        'PUSH_RESPONSE_ABORTED',
    ],
    [
        'response-close-before-end',
        (request) => request.response.emit('close'),
        'PUSH_RESPONSE_CLOSED',
    ],
])('settles exactly once on %s', async (_label, trigger, message) => {
    const subscription = {
        endpoint: 'https://push.example.test/x',
        keys: { auth: 'a', p256dh: 'p' },
        approved_addresses: ['93.184.216.34'],
    };
    const webPush = {
        generateRequestDetails: jest.fn(() => ({
            endpoint: subscription.endpoint,
            method: 'POST',
            headers: {},
            body: Buffer.alloc(0),
        })),
    };
    const httpsRequest = requestHarness(201, { autoEnd: false });
    const provider = createPushProvider({
        nodeEnv: 'test',
        webPush,
        httpsRequest,
        validate: async () => ({ addresses: ['93.184.216.34'] }),
    });
    const promise = provider.send(subscription, {});
    await new Promise(setImmediate);
    const request = httpsRequest.mock.results[0].value;
    trigger(request);
    request.emit('error', new Error('late request error'));
    request.response?.emit('end');
    await expect(promise).rejects.toMatchObject({ message });
    expect(httpsRequest).toHaveBeenCalledTimes(1);
});
test('real ClientRequest/IncomingMessage completes once and a stalled socket times out once', async () => {
    let requests = 0;
    let stall = false;
    const server = http.createServer((_request, response) => {
        requests += 1;
        if (stall) return;
        response.writeHead(201);
        response.end();
    });
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    try {
        const port = server.address().port;
        const subscription = {
            endpoint: 'https://push.example.test/x',
            keys: { auth: 'a', p256dh: 'p' },
            approved_addresses: ['93.184.216.34'],
        };
        const webPush = {
            generateRequestDetails: jest.fn(() => ({
                endpoint: subscription.endpoint,
                method: 'POST',
                headers: {},
                body: Buffer.alloc(0),
            })),
        };
        const realRequest = (_url, options, callback) =>
            http.request(
                { ...options, agent: false, hostname: '127.0.0.1', port },
                callback
            );
        const provider = createPushProvider({
            nodeEnv: 'test',
            webPush,
            httpsRequest: realRequest,
            requestTimeoutMs: 25,
            validate: async () => ({ addresses: ['93.184.216.34'] }),
        });
        await expect(provider.send(subscription, {})).resolves.toEqual({
            statusCode: 201,
        });
        expect(requests).toBe(1);
        stall = true;
        const stalled = provider.send(subscription, {});
        await expect(stalled).rejects.toMatchObject({
            message: 'PUSH_REQUEST_TIMEOUT',
            ambiguous: true,
        });
        expect(requests).toBe(2);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});

test.each([201, 410])(
    'settles HTTP %i once when Node detaches the response socket before end',
    async (statusCode) => {
        const httpsRequest = requestHarness(statusCode, { autoEnd: false });
        const details = {
            endpoint: 'https://push.example.test/x',
            method: 'POST',
            headers: {},
            body: Buffer.alloc(0),
        };
        const pending = requestOnce({
            details,
            httpsRequest,
            address: '93.184.216.34',
        });
        const request = httpsRequest.mock.results[0].value;
        const response = request.response;
        // At end, IncomingMessage can have already returned its socket to the agent.
        response.socket = null;
        response.setTimeout = http.IncomingMessage.prototype.setTimeout;
        expect(() => response.emit('end')).not.toThrow();
        response.emit('close');
        request.emit('error', new Error('late request error'));
        await expect(pending).resolves.toEqual({ statusCode });
        expect(httpsRequest).toHaveBeenCalledTimes(1);
    }
);

test('a real keep-alive response completes without retrying when the socket returns to its pool', async () => {
    let count = 0;
    const server = http.createServer((_req, res) => {
        count++;
        res.writeHead(201, { 'Content-Length': '0' });
        res.end();
    });
    const agent = new http.Agent({ keepAlive: true });
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    try {
        const { port } = server.address();
        const result = await requestOnce({
            details: {
                endpoint: 'https://push.example.test/x',
                method: 'POST',
                headers: {},
                body: Buffer.alloc(0),
            },
            address: '127.0.0.1',
            httpsRequest: (_url, options, done) =>
                http.request(
                    { ...options, agent, hostname: '127.0.0.1', port },
                    done
                ),
        });
        expect(result).toEqual({ statusCode: 201 });
        expect(count).toBe(1);
    } finally {
        agent.destroy();
        await new Promise((resolve) => server.close(resolve));
    }
});
