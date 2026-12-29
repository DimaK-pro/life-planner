const migration = require('../../migrations/20260901000004-create-web-push-subscriptions');
const { createMigrationTestDb } = require('../helpers/migrationTestDb');
const { QueryTypes } = require('sequelize');

test('creates the exact encrypted-subscription table and indexes', async () => {
    const db = await createMigrationTestDb();
    await migration.up(db.queryInterface, require('sequelize'));
    const [columns] = await db.sequelize.query(
        "PRAGMA table_info('web_push_subscriptions')"
    );
    expect(columns.map((column) => column.name)).toEqual([
        'id',
        'uid',
        'user_id',
        'endpoint_hash',
        'subscription_ciphertext',
        'subscription_iv',
        'subscription_auth_tag',
        'crypto_version',
        'version',
        'revoked_at',
        'created_at',
        'updated_at',
    ]);
    const [indexes] = await db.sequelize.query(
        "PRAGMA index_list('web_push_subscriptions')"
    );
    expect(indexes.map(({ name, unique }) => ({ name, unique }))).toEqual(
        expect.arrayContaining([
            { name: 'web_push_subscriptions_uid_unique', unique: 1 },
            {
                name: 'web_push_subscriptions_owner_active_endpoint_unique',
                unique: 1,
            },
            { name: 'web_push_subscriptions_owner_active', unique: 0 },
        ])
    );
    const foreignKeys = await db.sequelize.query(
        "PRAGMA foreign_key_list('web_push_subscriptions')",
        { type: QueryTypes.SELECT }
    );
    expect(foreignKeys).toEqual(
        expect.arrayContaining([
            expect.objectContaining({
                from: 'user_id',
                table: 'users',
                on_delete: 'RESTRICT',
            }),
        ])
    );
    await db.close();
});
test('is safe after fresh-start model sync has already created the table', async () => {
    const db = await createMigrationTestDb();
    await migration.up(db.queryInterface, require('sequelize'));
    await expect(
        migration.up(db.queryInterface, require('sequelize'))
    ).resolves.toBeUndefined();
    const [indexes] = await db.sequelize.query(
        "PRAGMA index_list('web_push_subscriptions')"
    );
    expect(indexes.map(({ name }) => name)).toEqual(
        expect.arrayContaining([
            'web_push_subscriptions_uid_unique',
            'web_push_subscriptions_owner_active_endpoint_unique',
            'web_push_subscriptions_owner_active',
        ])
    );
    await db.close();
});
test('normalizes a fresh model-synced subscription table to the canonical catalog', async () => {
    const db = await createMigrationTestDb();
    await db.sequelize.query(`CREATE TABLE web_push_subscriptions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        uid UUID NOT NULL,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        endpoint_hash VARCHAR(64) NOT NULL,
        subscription_ciphertext TEXT NOT NULL,
        subscription_iv VARCHAR(16) NOT NULL,
        subscription_auth_tag VARCHAR(24) NOT NULL,
        crypto_version INTEGER NOT NULL DEFAULT '1',
        version INTEGER NOT NULL DEFAULT '1',
        revoked_at DATETIME NULL,
        created_at DATETIME NOT NULL,
        updated_at DATETIME NOT NULL
    )`);
    await migration.up(db.queryInterface, require('sequelize'));
    const [columns] = await db.sequelize.query(
        "PRAGMA table_info('web_push_subscriptions')"
    );
    expect(
        Object.fromEntries(columns.map(({ name, type }) => [name, type]))
    ).toMatchObject({
        uid: 'CHAR(36)',
        endpoint_hash: 'CHAR(64)',
        subscription_iv: 'CHAR(16)',
        subscription_auth_tag: 'CHAR(24)',
    });
    const [[catalog]] = await db.sequelize.query(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name='web_push_subscriptions'"
    );
    expect(catalog.sql).toContain('CHECK (crypto_version = 1)');
    expect(catalog.sql).toContain('CHECK (version >= 1)');
    const foreignKeys = await db.sequelize.query(
        "PRAGMA foreign_key_list('web_push_subscriptions')",
        { type: QueryTypes.SELECT }
    );
    expect(foreignKeys.find(({ from }) => from === 'user_id').on_delete).toBe(
        'RESTRICT'
    );
    await db.close();
});
test('allows re-enrollment after revoke but only one active endpoint identity', async () => {
    const db = await createMigrationTestDb();
    await migration.up(db.queryInterface, require('sequelize'));
    await db.sequelize.query('PRAGMA foreign_keys=OFF');
    const insert = (uid) =>
        db.sequelize.query(
            "INSERT INTO web_push_subscriptions(uid,user_id,endpoint_hash,subscription_ciphertext,subscription_iv,subscription_auth_tag,created_at,updated_at) VALUES(?,1,?,'x',?, ?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
            {
                replacements: [
                    uid,
                    'c'.repeat(64),
                    'a'.repeat(16),
                    'b'.repeat(24),
                ],
            }
        );
    await insert('00000000-0000-4000-8000-0000000000a4');
    await db.sequelize.query(
        "UPDATE web_push_subscriptions SET revoked_at=CURRENT_TIMESTAMP,version=2 WHERE uid='00000000-0000-4000-8000-0000000000a4'"
    );
    await expect(
        insert('00000000-0000-4000-8000-0000000000a5')
    ).resolves.toBeTruthy();
    await expect(
        insert('00000000-0000-4000-8000-0000000000a6')
    ).rejects.toThrow();
    await db.close();
});
