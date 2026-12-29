const fs = require('node:fs'),
    crypto = require('node:crypto'),
    sqlite3 = require('sqlite3');
const key = fs.readFileSync(process.argv[3]);
if (key.length !== 32) throw new Error('KEY_LENGTH');
const endpoint = 'https://push.example.test/real',
    iv = crypto.randomBytes(12),
    cipher = crypto.createCipheriv('aes-256-gcm', key, iv),
    plain = JSON.stringify({ endpoint, keys: { auth: 'a', p256dh: 'p' } }),
    encrypted = Buffer.concat([cipher.update(plain), cipher.final()]),
    values = [
        encrypted.toString('base64'),
        iv.toString('base64'),
        cipher.getAuthTag().toString('base64'),
    ],
    db = new sqlite3.Database(process.argv[2]);
db.all(
    "PRAGMA table_info('web_push_subscriptions')",
    (schemaError, columns) => {
        if (schemaError) throw schemaError;
        const full = columns.some(({ name }) => name === 'uid');
        const insert = (ownerId) => {
            const sql = full
                    ? 'INSERT INTO web_push_subscriptions(uid,user_id,endpoint_hash,subscription_ciphertext,subscription_iv,subscription_auth_tag,revoked_at,created_at,updated_at) VALUES(?,?,?,?,?,?,NULL,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)'
                    : 'INSERT INTO web_push_subscriptions(subscription_ciphertext,subscription_iv,subscription_auth_tag,revoked_at) VALUES(?,?,?,NULL)',
                params = full
                    ? [
                          crypto.randomUUID(),
                          ownerId,
                          crypto
                              .createHash('sha256')
                              .update(endpoint)
                              .digest('hex'),
                          ...values,
                      ]
                    : values;
            db.run(sql, params, (error) => {
                if (error) throw error;
                db.close((closeError) => {
                    if (closeError) throw closeError;
                });
            });
        };
        if (!full) return insert(null);
        db.get(
            'SELECT id FROM users ORDER BY id LIMIT 1',
            (ownerError, row) => {
                if (ownerError || !row)
                    throw ownerError || new Error('OWNER_REQUIRED');
                insert(row.id);
            }
        );
    }
);
