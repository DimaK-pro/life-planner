const {
    createEndpointResolver,
    validatePushEndpoint,
} = require('../../../../../modules/planner/push/endpointPolicy');

test.each([
    'http://push.example.test/x',
    'https://user@push.example.test/x',
    'https://127.0.0.1/x',
    'https://169.254.169.254/x',
    'https://not-allowed.example.test/x',
])('rejects endpoint %s', async (endpoint) => {
    const resolve = jest.fn(async () => ['93.184.216.34']);
    await expect(
        validatePushEndpoint(endpoint, {
            allowedHosts: new Set(['push.example.test']),
            resolve,
        })
    ).rejects.toMatchObject({ code: 'INVALID_PUSH_ENDPOINT' });
});
test.each([
    '0.0.0.1',
    '10.0.0.1',
    '100.64.0.1',
    '127.0.0.1',
    '169.254.1.2',
    '192.0.2.1',
    '192.31.196.1',
    '192.52.193.1',
    '192.88.99.2',
    '192.168.1.2',
    '192.175.48.1',
    '198.18.0.1',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
    '240.0.0.1',
    '::1',
    'fc00::1',
    'fe80::1',
    'ff02::1',
    'ff00::1',
    '2001:db8::1',
    '100::1',
    '2001::1',
    '2001:5::1',
    '2001:10::1',
    '2001:20::1',
    '2001:2::1',
    '64:ff9b::7f00:1',
    '64:ff9b:1::1',
    '100:0:0:1::1',
    '3ffe::1',
    '3fff::1',
    '4000::1',
    '5f00::1',
    '2002:0a00:1::1',
])('rejects resolved non-public address %s', async (address) => {
    await expect(
        validatePushEndpoint('https://push.example.test/x', {
            allowedHosts: new Set(['push.example.test']),
            resolve: async () => [address],
        })
    ).rejects.toMatchObject({ code: 'INVALID_PUSH_ENDPOINT' });
});
test('accepts one exact allowlisted host with only public addresses', async () => {
    await expect(
        validatePushEndpoint('https://push.example.test/x', {
            allowedHosts: new Set(['push.example.test']),
            resolve: async () => ['93.184.216.34'],
        })
    ).resolves.toEqual({
        endpoint: 'https://push.example.test/x',
        hostname: 'push.example.test',
        addresses: ['93.184.216.34'],
    });
});
test.each([
    [['93.184.216.34']],
    [['2606:4700:4700::1111']],
    [['93.184.216.34', '2606:4700:4700::1111']],
])('accepts public-only A, AAAA, and mixed answer sets', async (addresses) => {
    await expect(
        validatePushEndpoint('https://push.example.test/x', {
            allowedHosts: new Set(['push.example.test']),
            resolve: async () => addresses,
        })
    ).resolves.toEqual(
        expect.objectContaining({ addresses: [...addresses].sort() })
    );
});
test.each([
    [['93.184.216.34', '127.0.0.1']],
    [['2606:4700:4700::1111', '3ffe::1']],
])(
    'rejects the entire mixed answer set when any address is non-global',
    async (addresses) => {
        await expect(
            validatePushEndpoint('https://push.example.test/x', {
                allowedHosts: new Set(['push.example.test']),
                resolve: async () => addresses,
            })
        ).rejects.toMatchObject({ code: 'INVALID_PUSH_ENDPOINT' });
    }
);
test('canonicalizes equivalent URL spelling and rejects fragments', async () => {
    const input = {
        allowedHosts: new Set(['push.example.test']),
        resolve: async () => ['93.184.216.34'],
    };
    await expect(
        validatePushEndpoint('https://PUSH.EXAMPLE.TEST:443/x', input)
    ).resolves.toEqual(
        expect.objectContaining({ endpoint: 'https://push.example.test/x' })
    );
    await expect(
        validatePushEndpoint('https://push.example.test/x#secret', input)
    ).rejects.toMatchObject({ code: 'INVALID_PUSH_ENDPOINT' });
});
test('deterministic DNS mapping is test-only and exact-host', async () => {
    expect(() =>
        createEndpointResolver({
            nodeEnv: 'production',
            mapping: 'push.example.test=93.184.216.34',
        })
    ).toThrow('TEST_PUSH_DNS_FORBIDDEN');
    const resolve = createEndpointResolver({
        nodeEnv: 'test',
        mapping: 'push.example.test=93.184.216.34',
    });
    await expect(resolve('push.example.test')).resolves.toEqual([
        '93.184.216.34',
    ]);
    await expect(resolve('other.example.test')).rejects.toThrow(
        'TEST_PUSH_DNS_HOST_MISMATCH'
    );
});
