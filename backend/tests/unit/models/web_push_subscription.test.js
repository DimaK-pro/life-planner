const { WebPushSubscription, User } = require('../../../models');

test('uses the exact table/defaults and owner association', async () => {
    const row = WebPushSubscription.build({
        uid: '00000000-0000-4000-8000-0000000000a3',
        user_id: 1,
        endpoint_hash: 'a'.repeat(64),
        subscription_ciphertext: 'ciphertext',
        subscription_iv: 'a'.repeat(16),
        subscription_auth_tag: 'b'.repeat(24),
    });
    await expect(row.validate()).resolves.toBe(row);
    expect(row.toJSON()).toMatchObject({
        crypto_version: 1,
        version: 1,
        revoked_at: null,
    });
    expect(WebPushSubscription.getTableName()).toBe('web_push_subscriptions');
    expect(WebPushSubscription.associations.User.target).toBe(User);
    expect(User.associations.WebPushSubscriptions.target).toBe(
        WebPushSubscription
    );
});
