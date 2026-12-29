'use strict';

const { randomUUID } = require('node:crypto');
const { DataTypes, Op, Sequelize } = require('sequelize');

const KINDS = Object.freeze(['task', 'fixed_event', 'rest']);
const STATES = Object.freeze(['scheduled', 'cancelled']);
const OUTCOMES = Object.freeze(['done', 'not_done']);
const LOCK_POLICIES = Object.freeze(['flexible', 'protected', 'locked']);
const NOTIFICATION_MODES = Object.freeze(['default', 'muted']);
const REMINDER_STATUSES = Object.freeze([
    'not_eligible',
    'muted',
    'pending',
    'attempting',
    'sent',
    'failed',
]);

module.exports = (sequelize) => {
    const ScheduleBlock = sequelize.define(
        'ScheduleBlock',
        {
            id: {
                type: DataTypes.INTEGER,
                primaryKey: true,
                autoIncrement: true,
            },
            uid: {
                type: DataTypes.TEXT,
                allowNull: false,
                defaultValue: randomUUID,
                validate: { isUUID: 4 },
            },
            user_id: {
                type: DataTypes.INTEGER,
                allowNull: false,
                references: { model: 'users', key: 'id' },
                onDelete: 'RESTRICT',
                onUpdate: 'CASCADE',
            },
            task_id: {
                type: DataTypes.INTEGER,
                allowNull: false,
                references: { model: 'tasks', key: 'id' },
                onDelete: 'RESTRICT',
                onUpdate: 'CASCADE',
            },
            recurrence_instance_key: {
                type: DataTypes.TEXT,
                allowNull: true,
                defaultValue: null,
            },
            kind: {
                type: DataTypes.TEXT,
                allowNull: false,
                defaultValue: 'task',
                validate: { isIn: [KINDS] },
            },
            start_at: { type: DataTypes.DATE, allowNull: false },
            end_at: { type: DataTypes.DATE, allowNull: false },
            state: {
                type: DataTypes.TEXT,
                allowNull: false,
                defaultValue: 'scheduled',
                validate: { isIn: [STATES] },
            },
            outcome: {
                type: DataTypes.TEXT,
                allowNull: true,
                defaultValue: null,
                validate: { isIn: [OUTCOMES] },
            },
            lock_policy: {
                type: DataTypes.TEXT,
                allowNull: false,
                defaultValue: 'flexible',
                validate: { isIn: [LOCK_POLICIES] },
            },
            notification_mode: {
                type: DataTypes.TEXT,
                allowNull: false,
                defaultValue: 'default',
                validate: { isIn: [NOTIFICATION_MODES] },
            },
            reminder_for_start_at: {
                type: DataTypes.DATE,
                allowNull: true,
                defaultValue: null,
            },
            reminder_due_at: {
                type: DataTypes.DATE,
                allowNull: true,
                defaultValue: null,
            },
            reminder_status: {
                type: DataTypes.TEXT,
                allowNull: false,
                defaultValue: 'not_eligible',
                validate: { isIn: [REMINDER_STATUSES] },
            },
            reminder_attempt_id: {
                type: DataTypes.TEXT,
                allowNull: true,
                defaultValue: null,
            },
            reminder_attempting_at: {
                type: DataTypes.DATE,
                allowNull: true,
                defaultValue: null,
            },
            reminder_attempted_at: {
                type: DataTypes.DATE,
                allowNull: true,
                defaultValue: null,
            },
            reminder_failure_reason: {
                type: DataTypes.TEXT,
                allowNull: true,
                defaultValue: null,
            },
            version: {
                type: DataTypes.INTEGER,
                allowNull: false,
                defaultValue: 1,
                validate: { isInt: true, min: 1 },
            },
            created_at: {
                type: DataTypes.DATE,
                allowNull: false,
                defaultValue: Sequelize.literal('CURRENT_TIMESTAMP'),
            },
            updated_at: {
                type: DataTypes.DATE,
                allowNull: false,
                defaultValue: Sequelize.literal('CURRENT_TIMESTAMP'),
            },
            cancelled_at: {
                type: DataTypes.DATE,
                allowNull: true,
                defaultValue: null,
            },
        },
        {
            tableName: 'schedule_blocks',
            timestamps: false,
            indexes: [
                {
                    name: 'schedule_blocks_uid_unique',
                    unique: true,
                    fields: ['uid'],
                },
                {
                    name: 'schedule_blocks_user_task_occurrence_unique',
                    unique: true,
                    fields: ['user_id', 'task_id', 'recurrence_instance_key'],
                    where: { recurrence_instance_key: { [Op.ne]: null } },
                },
                {
                    name: 'schedule_blocks_user_state_range',
                    fields: ['user_id', 'state', 'start_at', 'end_at'],
                },
                {
                    name: 'schedule_blocks_task_state_end',
                    fields: ['task_id', 'state', 'end_at'],
                },
                {
                    name: 'schedule_blocks_reminder_claim',
                    fields: ['reminder_status', 'reminder_due_at', 'start_at'],
                    where: {
                        reminder_status: {
                            [Op.in]: ['pending', 'attempting'],
                        },
                    },
                },
            ],
            validate: {
                completeStoredShape() {
                    const hasStart = Object.hasOwn(this.dataValues, 'start_at');
                    const hasEnd = Object.hasOwn(this.dataValues, 'end_at');

                    if (hasStart || hasEnd) {
                        const start = new Date(this.start_at).getTime();
                        const end = new Date(this.end_at).getTime();

                        if (!Number.isFinite(start) || !Number.isFinite(end)) {
                            throw new Error('BLOCK_INSTANT_REQUIRED');
                        }
                        if (start % 60000 !== 0 || end % 60000 !== 0) {
                            throw new Error('BLOCK_WHOLE_MINUTES_REQUIRED');
                        }
                        if (end - start < 60000 || end - start > 86400000) {
                            throw new Error('BLOCK_DURATION_INVALID');
                        }
                    }
                    if (
                        (this.state === 'scheduled') !==
                        (this.cancelled_at == null)
                    ) {
                        throw new Error('BLOCK_CANCEL_SHAPE_INVALID');
                    }
                    if (this.state === 'cancelled' && this.outcome !== null) {
                        throw new Error('BLOCK_CANCEL_SHAPE_INVALID');
                    }
                    if (
                        this.reminder_attempted_at != null &&
                        this.reminder_attempt_id == null
                    ) {
                        throw new Error('BLOCK_ATTEMPT_SHAPE_INVALID');
                    }
                },
            },
        }
    );

    Object.assign(ScheduleBlock, {
        KINDS,
        STATES,
        OUTCOMES,
        LOCK_POLICIES,
        NOTIFICATION_MODES,
        REMINDER_STATUSES,
    });

    return ScheduleBlock;
};
