const crypto = require('node:crypto');
const { Op } = require('sequelize');

function validateSubscriptionKey(key) {
    if (!Buffer.isBuffer(key) || key.length !== 32)
        throw new Error('WEB_PUSH_SUBSCRIPTION_KEY_LENGTH');
    return key;
}
function decodeSubscriptionKey(value) {
    if (
        typeof value !== 'string' ||
        value.length === 0 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(value)
    ) {
        throw new Error('WEB_PUSH_SUBSCRIPTION_KEY_BASE64');
    }
    const key = Buffer.from(value, 'base64');
    if (key.toString('base64') !== value)
        throw new Error('WEB_PUSH_SUBSCRIPTION_KEY_BASE64');
    return validateSubscriptionKey(key);
}
function encryptSubscription(subscription, key) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv(
        'aes-256-gcm',
        validateSubscriptionKey(key),
        iv
    );
    const plaintext = JSON.stringify({
        endpoint: subscription.endpoint,
        keys: {
            auth: subscription.keys.auth,
            p256dh: subscription.keys.p256dh,
        },
        approved_addresses: [...(subscription.approved_addresses || [])].sort(),
    });
    const ciphertext = Buffer.concat([
        cipher.update(plaintext, 'utf8'),
        cipher.final(),
    ]);
    return {
        subscription_ciphertext: ciphertext.toString('base64'),
        subscription_iv: iv.toString('base64'),
        subscription_auth_tag: cipher.getAuthTag().toString('base64'),
        crypto_version: 1,
    };
}
function decryptSubscription(row, key) {
    try {
        const decipher = crypto.createDecipheriv(
            'aes-256-gcm',
            validateSubscriptionKey(key),
            Buffer.from(row.subscription_iv, 'base64')
        );
        decipher.setAuthTag(Buffer.from(row.subscription_auth_tag, 'base64'));
        return JSON.parse(
            Buffer.concat([
                decipher.update(
                    Buffer.from(row.subscription_ciphertext, 'base64')
                ),
                decipher.final(),
            ]).toString('utf8')
        );
    } catch {
        throw new Error('PUSH_SUBSCRIPTION_DECRYPT_FAILED');
    }
}
module.exports = {
    decodeSubscriptionKey,
    encryptSubscription,
    decryptSubscription,
    validateSubscriptionKey,
};
