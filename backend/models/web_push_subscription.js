'use strict';
const { DataTypes } = require('sequelize');

module.exports = (sequelize) => {
    const WebPushSubscription = sequelize.define(
        'WebPushSubscription',
        {
            id: {
                type: DataTypes.INTEGER,
                primaryKey: true,
                autoIncrement: true,
            },
            uid: { type: DataTypes.UUID, allowNull: false },
            user_id: { type: DataTypes.INTEGER, allowNull: false },
            endpoint_hash: {
                type: DataTypes.STRING(64),
                allowNull: false,
                validate: { is: /^[0-9a-f]{64}$/ },
            },
            subscription_ciphertext: { type: DataTypes.TEXT, allowNull: false },
            subscription_iv: { type: DataTypes.STRING(16), allowNull: false },
            subscription_auth_tag: {
                type: DataTypes.STRING(24),
                allowNull: false,
            },
            crypto_version: {
                type: DataTypes.INTEGER,
                allowNull: false,
                defaultValue: 1,
                validate: { isIn: [[1]] },
            },
            version: {
                type: DataTypes.INTEGER,
                allowNull: false,
                defaultValue: 1,
                validate: { isInt: true, min: 1 },
            },
            revoked_at: {
                type: DataTypes.DATE,
                allowNull: true,
                defaultValue: null,
            },
        },
        {
            tableName: 'web_push_subscriptions',
            underscored: true,
            timestamps: true,
            indexes: [
                {
                    name: 'web_push_subscriptions_uid_unique',
                    unique: true,
                    fields: ['uid'],
                },
                {
                    name: 'web_push_subscriptions_owner_active_endpoint_unique',
                    unique: true,
                    fields: ['user_id', 'endpoint_hash'],
                    where: { revoked_at: null },
                },
                {
                    name: 'web_push_subscriptions_owner_active',
                    fields: ['user_id', 'revoked_at', 'uid'],
                },
            ],
        }
    );
    return WebPushSubscription;
};
