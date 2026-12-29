'use strict';

const {
    Goal,
    Area,
    Project,
    Task,
    Person,
    sequelize,
} = require('../../models');
const { Op } = require('sequelize');
const { getConfig } = require('../../config/config');
const { buildOrdinaryTaskWhere } = require('../planner/domain/archiveFilter');
const {
    aggregateTaskLifecycleRows,
    buildCanonicalTaskReadWhere,
} = require('../planner/domain/lifecycleState');

function scopedTaskLinkIncludes(scopeWhere, userId) {
    return [
        {
            model: Project,
            attributes: ['id', 'uid', 'name', 'status'],
            where: scopeWhere,
            required: false,
        },
        {
            model: Area,
            attributes: ['id', 'uid', 'name', 'color'],
            where: scopeWhere,
            required: false,
        },
        {
            model: Goal,
            as: 'Goal',
            attributes: ['id', 'uid', 'title', 'status'],
            where: scopeWhere,
            required: false,
        },
        {
            model: Person,
            as: 'AssignedTo',
            attributes: ['uid', 'name', 'color', 'relationship_type'],
            where: { user_id: userId },
            required: false,
        },
    ];
}

class GoalsRepository {
    async _attachCounts(
        goals,
        userId,
        ordinaryTaskWhere = { user_id: userId }
    ) {
        if (goals.length === 0) return [];

        const plannerMode = getConfig().lifePlannerEnabled;
        const readableTaskWhere = plannerMode
            ? buildCanonicalTaskReadWhere(ordinaryTaskWhere)
            : ordinaryTaskWhere;
        const goalIds = goals.map((goal) => goal.id);

        const [projectCounts, taskCounts] = await Promise.all([
            Project.findAll({
                where: {
                    goal_id: { [Op.in]: goalIds },
                    user_id: userId,
                    ...(plannerMode ? { archived_at: null } : {}),
                },
                attributes: [
                    'goal_id',
                    [sequelize.fn('COUNT', sequelize.col('id')), 'count'],
                ],
                group: ['goal_id'],
                raw: true,
            }),
            Task.findAll({
                where: {
                    ...readableTaskWhere,
                    goal_id: { [Op.in]: goalIds },
                    parent_task_id: null,
                },
                attributes: plannerMode
                    ? [
                          'goal_id',
                          'status',
                          [sequelize.fn('COUNT', sequelize.col('id')), 'count'],
                      ]
                    : [
                          'goal_id',
                          [sequelize.fn('COUNT', sequelize.col('id')), 'count'],
                      ],
                group: plannerMode ? ['goal_id', 'status'] : ['goal_id'],
                raw: true,
            }),
        ]);

        const projectMap = Object.fromEntries(
            projectCounts.map((row) => [row.goal_id, Number(row.count)])
        );
        const taskRowsByGoal = new Map(goalIds.map((id) => [id, []]));
        for (const row of taskCounts) {
            taskRowsByGoal.get(row.goal_id).push(row);
        }

        return goals.map((goal) => {
            const taskRows = taskRowsByGoal.get(goal.id);
            const lifecycle = plannerMode
                ? aggregateTaskLifecycleRows(taskRows)
                : null;
            const goalJson = goal.toJSON();
            if (plannerMode && !goalJson.Area) goalJson.area_id = null;
            return {
                ...goalJson,
                projects_count: projectMap[goal.id] || 0,
                tasks_count: plannerMode
                    ? lifecycle.total
                    : Number(taskRows[0]?.count || 0),
                ...(plannerMode ? { task_status: lifecycle } : {}),
            };
        });
    }

    async findAllByUser(
        userId,
        archivedAtWhere = {},
        ordinaryTaskWhere = { user_id: userId }
    ) {
        const goals = await Goal.findAll({
            where: { user_id: userId, ...archivedAtWhere },
            include: [
                {
                    model: Area,
                    attributes: ['id', 'uid', 'name', 'color'],
                    where: getConfig().lifePlannerEnabled
                        ? { user_id: userId, archived_at: null }
                        : undefined,
                    required: false,
                },
            ],
            order: [['title', 'ASC']],
        });
        return this._attachCounts(goals, userId, ordinaryTaskWhere);
    }

    async findAllByArea(
        userId,
        areaId,
        archivedAtWhere = {},
        ordinaryTaskWhere = { user_id: userId }
    ) {
        const goals = await Goal.findAll({
            where: { user_id: userId, area_id: areaId, ...archivedAtWhere },
            include: [
                {
                    model: Area,
                    attributes: ['id', 'uid', 'name', 'color'],
                    where: getConfig().lifePlannerEnabled
                        ? { user_id: userId, archived_at: null }
                        : undefined,
                    required: false,
                },
            ],
            order: [['title', 'ASC']],
        });
        return this._attachCounts(goals, userId, ordinaryTaskWhere);
    }

    async findByUid(userId, uid) {
        const plannerMode = getConfig().lifePlannerEnabled;
        const ordinaryTaskWhere = buildOrdinaryTaskWhere({
            ownerUserId: userId,
        });
        const readableTaskWhere = plannerMode
            ? buildCanonicalTaskReadWhere(ordinaryTaskWhere)
            : ordinaryTaskWhere;
        const scopeWhere = {
            user_id: userId,
            archived_at: null,
        };
        const taskAttributes = [
            'id',
            'uid',
            'name',
            'status',
            'priority',
            'due_date',
            'project_id',
            'area_id',
        ];
        return Goal.findOne({
            where: plannerMode
                ? { uid, user_id: userId, archived_at: null }
                : { uid, user_id: userId },
            include: [
                {
                    model: Area,
                    attributes: ['id', 'uid', 'name', 'color'],
                    where: plannerMode
                        ? { user_id: userId, archived_at: null }
                        : undefined,
                    required: false,
                },
                {
                    model: Project,
                    as: 'Projects',
                    where: plannerMode
                        ? { user_id: userId, archived_at: null }
                        : { user_id: userId },
                    required: false,
                    attributes: ['id', 'uid', 'name', 'status', 'color'],
                },
                {
                    model: Task,
                    as: 'Tasks',
                    where: plannerMode
                        ? { ...readableTaskWhere, parent_task_id: null }
                        : { user_id: userId },
                    required: false,
                    attributes: plannerMode
                        ? [
                              ...taskAttributes,
                              'goal_id',
                              'assigned_to',
                              'involves',
                              'archived_at',
                          ]
                        : taskAttributes,
                    include: plannerMode
                        ? [
                              {
                                  model: Task,
                                  as: 'Subtasks',
                                  where: readableTaskWhere,
                                  required: false,
                                  attributes: [
                                      ...taskAttributes,
                                      'goal_id',
                                      'assigned_to',
                                      'involves',
                                      'archived_at',
                                  ],
                                  include: scopedTaskLinkIncludes(
                                      scopeWhere,
                                      userId
                                  ),
                              },
                              ...scopedTaskLinkIncludes(scopeWhere, userId),
                          ]
                        : [],
                },
            ],
        });
    }

    async create(data) {
        return Goal.create(data);
    }

    async update(goal, data) {
        return goal.update(data);
    }

    async delete(goal) {
        return goal.destroy();
    }

    async countActiveByUser(userId) {
        return Goal.count({ where: { user_id: userId, status: 'active' } });
    }
}

module.exports = new GoalsRepository();
