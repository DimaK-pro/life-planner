#!/usr/bin/env node
const fs = require('node:fs'),
    crypto = require('node:crypto'),
    sqlite3 = require('sqlite3');
const db = process.argv[2],
    key = fs.readFileSync(process.argv[3]);
if (key.length !== 32) throw new Error('KEY_LENGTH');
const handle = new sqlite3.Database(db, sqlite3.OPEN_READONLY, (error) => {
    if (error) throw error;
    handle.get(
        'SELECT subscription_ciphertext,subscription_iv,subscription_auth_tag FROM web_push_subscriptions WHERE revoked_at IS NULL ORDER BY rowid LIMIT 1',
        (err, row) => {
            if (err) throw err;
            if (!row)
                return handle.close((closeError) => {
                    if (closeError) throw closeError;
                    process.stdout.write('zero-active-subscriptions\n');
                });
            const d = crypto.createDecipheriv(
                'aes-256-gcm',
                key,
                Buffer.from(row.subscription_iv, 'base64')
            );
            d.setAuthTag(Buffer.from(row.subscription_auth_tag, 'base64'));
            const value = JSON.parse(
                Buffer.concat([
                    d.update(
                        Buffer.from(row.subscription_ciphertext, 'base64')
                    ),
                    d.final(),
                ])
            );
            if (
                !/^https:/.test(value.endpoint) ||
                !value.keys?.auth ||
                !value.keys?.p256dh
            )
                throw new Error('INVALID_SUBSCRIPTION');
            handle.close((closeError) => {
                if (closeError) throw closeError;
                process.stdout.write('decrypted-active-subscription\n');
            });
        }
    );
});
