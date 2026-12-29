'use strict';

const { Area, Project, Goal, Task, sequelize } = require('../../models');
const { Op } = require('sequelize');
const BaseRepository = require('../../shared/database/BaseRepository');
const { getConfig } = require('../../config/config');
const {
    aggregateTaskLifecycleRows,
    buildCanonicalTaskReadWhere,
} = require('../planner/domain/lifecycleState');

const PUBLIC_ATTRIBUTES = ['uid', 'name', 'description', 'color'];
const LIST_ATTRIBUTES = [
    'id',
    'uid',
    'name',
    'description',
    'color',
    'archived_at',
];

class AreasRepository extends BaseRepository {
    constructor() {
        super(Area);
    }

    /**
     * Find all areas for a user with counts of associated projects, goals, and tasks.
     */
    async findAllByUser(
        userId,
        archivedAtWhere = {},
        ordinaryTaskWhere = { user_id: userId }
    ) {
        const plannerMode = getConfig().lifePlannerEnabled;
        const readableTaskWhere = plannerMode
            ? buildCanonicalTaskReadWhere(ordinaryTaskWhere)
            : ordinaryTaskWhere;
        const areas = await this.model.findAll({
            where: { user_id: userId, ...archivedAtWhere },
            attributes: LIST_ATTRIBUTES,
            order: [['name', 'ASC']],
        });

        if (areas.length === 0) return [];

        const areaIds = areas.map((a) => a.id);

        const [projectCounts, goalCounts, taskCounts] = await Promise.all([
            Project.findAll({
                where: {
                    area_id: { [Op.in]: areaIds },
                    user_id: userId,
                    ...(plannerMode ? { archived_at: null } : {}),
                },
                attributes: [
                    'area_id',
                    [sequelize.fn('COUNT', sequelize.col('id')), 'count'],
                ],
                group: ['area_id'],
                raw: true,
            }),
            Goal.findAll({
                where: {
                    area_id: { [Op.in]: areaIds },
                    user_id: userId,
                    ...(plannerMode ? { archived_at: null } : {}),
                },
                attributes: [
                    'area_id',
                    [sequelize.fn('COUNT', sequelize.col('id')), 'count'],
                ],
                group: ['area_id'],
                raw: true,
            }),
            Task.findAll({
                where: {
                    ...readableTaskWhere,
                    area_id: { [Op.in]: areaIds },
                    parent_task_id: null,
                },
                attributes: plannerMode
                    ? [
                          'area_id',
                          'status',
                          [sequelize.fn('COUNT', sequelize.col('id')), 'count'],
                      ]
                    : [
                          'area_id',
                          [sequelize.fn('COUNT', sequelize.col('id')), 'count'],
                      ],
                group: plannerMode ? ['area_id', 'status'] : ['area_id'],
                raw: true,
            }),
        ]);

        const projectMap = {};
        projectCounts.forEach((r) => {
            projectMap[r.area_id] = parseInt(r.count, 10);
        });
        const goalMap = {};
        goalCounts.forEach((r) => {
            goalMap[r.area_id] = parseInt(r.count, 10);
        });
        const taskRowsByArea = new Map(areaIds.map((id) => [id, []]));
        for (const row of taskCounts) {
            taskRowsByArea.get(row.area_id).push(row);
        }

        return areas.map((area) => {
            const taskRows = taskRowsByArea.get(area.id);
            const lifecycle = plannerMode
                ? aggregateTaskLifecycleRows(taskRows)
                : null;
            return {
                ...area.toJSON(),
                projects_count: projectMap[area.id] || 0,
                goals_count: goalMap[area.id] || 0,
                tasks_count: plannerMode
                    ? lifecycle.total
                    : Number(taskRows[0]?.count || 0),
                ...(plannerMode ? { task_status: lifecycle } : {}),
            };
        });
    }

    /**
     * Find an area by UID for a specific user.
     */
    async findByUid(userId, uid) {
        return this.model.findOne({
            where: {
                uid,
                user_id: userId,
            },
        });
    }

    /**
     * Find an area by UID with public attributes only.
     */
    async findByUidPublic(userId, uid) {
        const plannerMode = getConfig().lifePlannerEnabled;
        return this.model.findOne({
            where: {
                uid,
                user_id: userId,
                ...(plannerMode ? { archived_at: null } : {}),
            },
            attributes: PUBLIC_ATTRIBUTES,
        });
    }

    /**
     * Create a new area for a user.
     */
    async createForUser(userId, { name, description, color }) {
        return this.model.create({
            name,
            description: description || '',
            color: color || null,
            user_id: userId,
        });
    }
}

module.exports = new AreasRepository();
module.exports.PUBLIC_ATTRIBUTES = PUBLIC_ATTRIBUTES;
