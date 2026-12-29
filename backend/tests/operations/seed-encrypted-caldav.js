const fs = require('node:fs'),
    crypto = require('node:crypto'),
    sqlite3 = require('sqlite3');
const key = fs.readFileSync(process.argv[3]).subarray(0, 32),
    iv = crypto.randomBytes(16),
    cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
let encrypted = cipher.update('caldav-fixture-password', 'utf8', 'hex');
encrypted += cipher.final('hex');
const envelope = JSON.stringify({
        iv: iv.toString('hex'),
        encrypted,
        authTag: cipher.getAuthTag().toString('hex'),
    }),
    db = new sqlite3.Database(process.argv[2]);
db.all('PRAGMA table_info(caldav_remote_calendars)', (schemaError, rows) => {
    if (schemaError) throw schemaError;
    const columns = new Set(rows.map((row) => row.name)),
        fixtureTimestamp = '2026-09-01T00:00:00.000Z',
        supportedValues = {
            user_id: undefined,
            name: 'Recovery fixture',
            server_url: 'https://caldav.example.invalid',
            calendar_path: '/recovery-fixture',
            username: 'recovery-fixture',
            password_encrypted: envelope,
            created_at: fixtureTimestamp,
            updated_at: fixtureTimestamp,
        },
        unsupportedMandatory = rows
            .filter(
                (row) =>
                    row.notnull === 1 &&
                    row.dflt_value === null &&
                    row.pk === 0 &&
                    !Object.prototype.hasOwnProperty.call(
                        supportedValues,
                        row.name
                    )
            )
            .map((row) => row.name)
            .sort();
    if (unsupportedMandatory.length) {
        return db.close((closeError) => {
            if (closeError) throw closeError;
            throw new Error(
                `CALDAV_FIXTURE_MANDATORY_COLUMN_UNSUPPORTED:${unsupportedMandatory.join(',')}`
            );
        });
    }
    const insert = (userId) => {
        const values = { ...supportedValues, user_id: userId },
            names = Object.keys(values).filter((name) => columns.has(name));
        db.run(
            `INSERT INTO caldav_remote_calendars(${names.join(',')}) VALUES(${names.map(() => '?').join(',')})`,
            names.map((name) => values[name]),
            (error) => {
                if (error) throw error;
                db.close((closeError) => {
                    if (closeError) throw closeError;
                });
            }
        );
    };
    if (!columns.has('user_id')) return insert(undefined);
    db.get('SELECT id FROM users ORDER BY id LIMIT 1', (ownerError, owner) => {
        if (ownerError) throw ownerError;
        if (!Number.isSafeInteger(owner?.id))
            throw new Error('CALDAV_FIXTURE_OWNER_REQUIRED');
        insert(owner.id);
    });
});
