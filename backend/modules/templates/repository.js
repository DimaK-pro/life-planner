'use strict';

const BaseRepository = require('../../shared/database/BaseRepository');
const { Op } = require('sequelize');
const { Project, Task, Tag, Area, Goal, sequelize } = require('../../models');
const {
    buildCanonicalTaskReadWhere,
} = require('../planner/domain/lifecycleState');
const { getTaskIncludesWithSubtasks } = require('../tasks/utils/constants');

function activeOwnerScope(ordinaryTaskWhere) {
    return {
        user_id: ordinaryTaskWhere.user_id,
        archived_at: null,
    };
}

function rootTemplateTaskWhere(ordinaryTaskWhere) {
    return {
        [Op.and]: [
            buildCanonicalTaskReadWhere(ordinaryTaskWhere),
            { parent_task_id: null, recurring_parent_id: null },
        ],
    };
}

class TemplatesRepository extends BaseRepository {
    constructor() {
        super(Project);
    }

    async findAllTemplates(userId, ordinaryTaskWhere = null) {
        if (ordinaryTaskWhere) {
            const scopeWhere = activeOwnerScope(ordinaryTaskWhere);
            return this.model.findAll({
                where: { user_id: userId, is_template: true },
                include: [
                    {
                        model: Task,
                        required: false,
                        attributes: ['id', 'status'],
                        where: rootTemplateTaskWhere(ordinaryTaskWhere),
                    },
                    {
                        model: Area,
                        required: false,
                        attributes: ['id', 'uid', 'name', 'color'],
                        where: scopeWhere,
                    },
                    {
                        model: Goal,
                        as: 'Goal',
                        required: false,
                        attributes: ['id', 'uid', 'title'],
                        where: scopeWhere,
                    },
                    {
                        model: Tag,
                        attributes: ['id', 'name', 'uid', 'color'],
                        through: { attributes: [] },
                        where: { user_id: userId },
                        required: false,
                    },
                ],
                order: [['name', 'ASC']],
            });
        }

        return this.model.findAll({
            where: { user_id: userId, is_template: true },
            include: [
                {
                    model: Task,
                    required: false,
                    attributes: ['id', 'status'],
                    where: { parent_task_id: null, recurring_parent_id: null },
                },
                {
                    model: Area,
                    required: false,
                    attributes: ['id', 'uid', 'name', 'color'],
                },
                {
                    model: Tag,
                    attributes: ['id', 'name', 'uid', 'color'],
                    through: { attributes: [] },
                },
            ],
            order: [['name', 'ASC']],
        });
    }

    async findTemplateByUid(uid, ordinaryTaskWhere = null) {
        if (ordinaryTaskWhere) {
            const ownerUserId = ordinaryTaskWhere.user_id;
            const scopeWhere = activeOwnerScope(ordinaryTaskWhere);
            return this.model.findOne({
                where: {
                    uid,
                    is_template: true,
                    user_id: ownerUserId,
                },
                include: [
                    {
                        model: Task,
                        required: false,
                        where: rootTemplateTaskWhere(ordinaryTaskWhere),
                        include: getTaskIncludesWithSubtasks(ordinaryTaskWhere),
                    },
                    {
                        model: Area,
                        required: false,
                        attributes: ['id', 'uid', 'name'],
                        where: scopeWhere,
                    },
                    {
                        model: Goal,
                        as: 'Goal',
                        required: false,
                        attributes: ['id', 'uid', 'title'],
                        where: scopeWhere,
                    },
                    {
                        model: Tag,
                        attributes: ['id', 'name', 'uid', 'color'],
                        through: { attributes: [] },
                        where: { user_id: ownerUserId },
                        required: false,
                    },
                ],
            });
        }

        return this.model.findOne({
            where: { uid, is_template: true },
            include: [
                {
                    model: Task,
                    required: false,
                    where: { parent_task_id: null, recurring_parent_id: null },
                    include: [
                        {
                            model: Tag,
                            attributes: ['id', 'name', 'uid', 'color'],
                            through: { attributes: [] },
                            required: false,
                        },
                        {
                            model: Task,
                            as: 'Subtasks',
                            required: false,
                            include: [
                                {
                                    model: Tag,
                                    attributes: ['id', 'name', 'uid', 'color'],
                                    through: { attributes: [] },
                                    required: false,
                                },
                            ],
                        },
                    ],
                },
                {
                    model: Area,
                    required: false,
                    attributes: ['id', 'uid', 'name'],
                },
                {
                    model: Goal,
                    as: 'Goal',
                    required: false,
                    attributes: ['id', 'uid', 'title'],
                },
                {
                    model: Tag,
                    attributes: ['id', 'name', 'uid', 'color'],
                    through: { attributes: [] },
                },
            ],
        });
    }

    async findByUid(uid) {
        return this.model.findOne({
            where: { uid },
            attributes: ['id', 'uid', 'user_id', 'is_template'],
        });
    }

    async findTagsByNames(userId, tagNames) {
        return Tag.findAll({ where: { user_id: userId, name: tagNames } });
    }

    async createTag(name, userId) {
        return Tag.create({ name, user_id: userId });
    }

    async incrementCloneCount(templateId) {
        return this.model.increment('clone_count', {
            where: { id: templateId },
        });
    }

    async countByUser(userId) {
        return this.model.count({
            where: { user_id: userId, is_template: true },
        });
    }
}

module.exports = new TemplatesRepository();
