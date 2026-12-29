const {
    decodeSubscriptionKey,
    encryptSubscription,
    decryptSubscription,
} = require('../../../../../modules/planner/push/crypto');

test('encrypts and authenticates a subscription with a 32-byte key', () => {
    const key = Buffer.alloc(32, 7);
    const encrypted = encryptSubscription(
        {
            endpoint: 'https://push.example.test/x',
            keys: { p256dh: 'p', auth: 'a' },
        },
        key
    );
    expect(encrypted).toMatchObject({ crypto_version: 1 });
    expect(decryptSubscription(encrypted, key).endpoint).toBe(
        'https://push.example.test/x'
    );
    expect(() =>
        decryptSubscription(
            {
                ...encrypted,
                subscription_auth_tag: Buffer.alloc(16).toString('base64'),
            },
            key
        )
    ).toThrow('PUSH_SUBSCRIPTION_DECRYPT_FAILED');
});
test.each([Buffer.alloc(31), Buffer.alloc(33)])(
    'rejects key length %s',
    (key) => {
        expect(() =>
            encryptSubscription(
                {
                    endpoint: 'https://push.example.test/x',
                    keys: { p256dh: 'p', auth: 'a' },
                },
                key
            )
        ).toThrow('WEB_PUSH_SUBSCRIPTION_KEY_LENGTH');
    }
);
test('rejects non-canonical or empty base64 configuration', () => {
    expect(() => decodeSubscriptionKey('not base64')).toThrow(
        'WEB_PUSH_SUBSCRIPTION_KEY_BASE64'
    );
    expect(() => decodeSubscriptionKey('')).toThrow(
        'WEB_PUSH_SUBSCRIPTION_KEY_BASE64'
    );
    expect(
        decodeSubscriptionKey(Buffer.alloc(32, 9).toString('base64'))
    ).toHaveLength(32);
});
