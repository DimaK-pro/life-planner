#!/usr/bin/env node
const fs = require('node:fs'),
    crypto = require('node:crypto'),
    sqlite3 = require('sqlite3');
const db = process.argv[2],
    key = fs.readFileSync(process.argv[3]).subarray(0, 32);
if (key.length !== 32) throw new Error('CALDAV_KEY_LENGTH');
const handle = new sqlite3.Database(db, sqlite3.OPEN_READONLY, (error) => {
    if (error) throw error;
    handle.get(
        'SELECT password_encrypted FROM caldav_remote_calendars ORDER BY rowid LIMIT 1',
        (err, row) => {
            if (err) throw err;
            if (!row)
                return handle.close((closeError) => {
                    if (closeError) throw closeError;
                    process.stdout.write('zero-caldav-credentials\n');
                });
            const value = JSON.parse(row.password_encrypted),
                decipher = crypto.createDecipheriv(
                    'aes-256-gcm',
                    key,
                    Buffer.from(value.iv, 'hex')
                );
            decipher.setAuthTag(Buffer.from(value.authTag, 'hex'));
            const plain =
                decipher.update(value.encrypted, 'hex', 'utf8') +
                decipher.final('utf8');
            if (!plain) throw new Error('EMPTY_CALDAV_CREDENTIAL');
            handle.close((closeError) => {
                if (closeError) throw closeError;
                process.stdout.write('decrypted-caldav-credential\n');
            });
        }
    );
});
