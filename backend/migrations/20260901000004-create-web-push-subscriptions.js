'use strict';

module.exports = {
    async up(queryInterface) {
        const { sequelize } = queryInterface;
        await sequelize.transaction(async (transaction) => {
            const [tables] = await sequelize.query(
                "SELECT name FROM sqlite_master WHERE type='table' AND name='web_push_subscriptions'",
                { transaction }
            );
            const target =
                tables.length === 0
                    ? 'web_push_subscriptions'
                    : 'web_push_subscriptions_canonical_build';
            await sequelize.query(
                `
      CREATE TABLE ${target} (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        uid CHAR(36) NOT NULL,
        user_id INTEGER NOT NULL REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT,
        endpoint_hash CHAR(64) NOT NULL,
        subscription_ciphertext TEXT NOT NULL,
        subscription_iv CHAR(16) NOT NULL,
        subscription_auth_tag CHAR(24) NOT NULL,
        crypto_version INTEGER NOT NULL DEFAULT 1 CHECK (crypto_version = 1),
        version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
        revoked_at DATETIME NULL DEFAULT NULL,
        created_at DATETIME NOT NULL,
        updated_at DATETIME NOT NULL
      )
    `,
                { transaction }
            );
            if (tables.length !== 0) {
                await sequelize.query(
                    `INSERT INTO ${target}(id,uid,user_id,endpoint_hash,subscription_ciphertext,subscription_iv,subscription_auth_tag,crypto_version,version,revoked_at,created_at,updated_at)
                     SELECT id,uid,user_id,endpoint_hash,subscription_ciphertext,subscription_iv,subscription_auth_tag,crypto_version,version,revoked_at,created_at,updated_at
                     FROM web_push_subscriptions`,
                    { transaction }
                );
                await sequelize.query('DROP TABLE web_push_subscriptions', {
                    transaction,
                });
                await sequelize.query(
                    `ALTER TABLE ${target} RENAME TO web_push_subscriptions`,
                    { transaction }
                );
            }
            await sequelize.query(
                'CREATE UNIQUE INDEX web_push_subscriptions_uid_unique ON web_push_subscriptions(uid)',
                { transaction }
            );
            await sequelize.query(
                'CREATE UNIQUE INDEX web_push_subscriptions_owner_active_endpoint_unique ON web_push_subscriptions(user_id, endpoint_hash) WHERE revoked_at IS NULL',
                { transaction }
            );
            await sequelize.query(
                'CREATE INDEX web_push_subscriptions_owner_active ON web_push_subscriptions(user_id, revoked_at, uid)',
                { transaction }
            );
            await sequelize.query(
                "CREATE UNIQUE INDEX IF NOT EXISTS life_planner_external_receipt_actor_resource_uid_unique ON actions(actor_user_id, resource_type, resource_uid) WHERE resource_type = 'life_planner_external_receipt'",
                { transaction }
            );
        });
    },
    async down(queryInterface) {
        await queryInterface.sequelize.transaction(async (transaction) => {
            await queryInterface.sequelize.query(
                'DROP INDEX IF EXISTS life_planner_external_receipt_actor_resource_uid_unique',
                { transaction }
            );
            await queryInterface.sequelize.query(
                'DROP TABLE IF EXISTS web_push_subscriptions',
                { transaction }
            );
        });
    },
};
