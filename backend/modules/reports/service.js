'use strict';

const { Op } = require('sequelize');
const moment = require('moment-timezone');
const { Task, Project, Area, InboxItem } = require('../../models');
const { getConfig } = require('../../config/config');
const { buildOrdinaryTaskWhere } = require('../planner/domain/archiveFilter');
const {
    OPEN_TASK_STATUSES,
    DONE_TASK_STATUSES,
} = require('../planner/domain/lifecycleState');

const STALE_DAYS = 14;

async function getGtdReport(userId, userTimezone = 'UTC') {
    const ordinaryTaskWhere = getConfig().lifePlannerEnabled
        ? buildOrdinaryTaskWhere({ ownerUserId: userId })
        : { user_id: userId };
    const [
        inboxCount,
        stalledProjects,
        waitingFor,
        actionDebt,
        completionTrends,
        areaBalance,
    ] = await Promise.all([
        computeInboxCount(userId),
        computeStalledProjects(userId, ordinaryTaskWhere),
        computeWaitingFor(userId),
        computeActionDebt(userId, ordinaryTaskWhere),
        computeCompletionTrends(userId, userTimezone, ordinaryTaskWhere),
        computeAreaBalance(userId, userTimezone, ordinaryTaskWhere),
    ]);

    return {
        weekly_review: {
            inbox_count: inboxCount,
            stalled_projects: stalledProjects,
            waiting_for: waitingFor,
        },
        project_health: actionDebt,
        completion_trends: completionTrends,
        area_balance: areaBalance,
    };
}

async function computeInboxCount(userId) {
    return InboxItem.count({
        where: { user_id: userId, status: 'added' },
    });
}

async function computeStalledProjects(userId, ordinaryTaskWhere) {
    const staleThreshold = moment().subtract(STALE_DAYS, 'days').toDate();
    const plannerMode = getConfig().lifePlannerEnabled;

    const projects = await Project.findAll({
        where: {
            user_id: userId,
            status: 'in_progress',
            ...(plannerMode ? { archived_at: null } : {}),
        },
        include: [
            {
                model: Area,
                attributes: ['name'],
                required: false,
                ...(plannerMode
                    ? { where: { user_id: userId, archived_at: null } }
                    : {}),
            },
        ],
        attributes: ['id', 'name', 'status', 'updated_at', 'area_id'],
        order: [['updated_at', 'ASC']],
    });

    const projectIds = projects.map((p) => p.id);
    if (projectIds.length === 0) return [];

    const recentTaskUpdates = await Task.findAll({
        where: {
            [Op.and]: [
                ordinaryTaskWhere,
                {
                    project_id: { [Op.in]: projectIds },
                    status: {
                        [Op.in]: plannerMode
                            ? OPEN_TASK_STATUSES
                            : [
                                  Task.STATUS.NOT_STARTED,
                                  Task.STATUS.IN_PROGRESS,
                              ],
                    },
                    updated_at: { [Op.gte]: staleThreshold },
                },
            ],
        },
        attributes: ['project_id'],
        raw: true,
    });

    const recentlyActiveProjectIds = new Set(
        recentTaskUpdates.map((t) => t.project_id)
    );

    return projects
        .filter((p) => !recentlyActiveProjectIds.has(p.id))
        .map((p) => ({
            id: p.id,
            name: p.name,
            area: p.Area ? p.Area.name : null,
            last_activity: p.updated_at,
            days_stale: moment().diff(moment(p.updated_at), 'days'),
        }));
}

async function computeWaitingFor(userId) {
    const plannerMode = getConfig().lifePlannerEnabled;
    const projects = await Project.findAll({
        where: {
            user_id: userId,
            status: 'waiting',
            ...(plannerMode ? { archived_at: null } : {}),
        },
        include: [
            {
                model: Area,
                attributes: ['name'],
                required: false,
                ...(plannerMode
                    ? { where: { user_id: userId, archived_at: null } }
                    : {}),
            },
        ],
        attributes: ['id', 'name', 'updated_at', 'area_id'],
        order: [['updated_at', 'ASC']],
    });

    return projects.map((p) => ({
        id: p.id,
        name: p.name,
        area: p.Area ? p.Area.name : null,
        waiting_since: p.updated_at,
        days_waiting: moment().diff(moment(p.updated_at), 'days'),
    }));
}

async function computeActionDebt(userId, ordinaryTaskWhere) {
    const plannerMode = getConfig().lifePlannerEnabled;
    const projects = await Project.findAll({
        where: {
            user_id: userId,
            status: { [Op.in]: ['in_progress', 'not_started', 'planned'] },
            ...(plannerMode ? { archived_at: null } : {}),
        },
        include: [
            {
                model: Area,
                attributes: ['name'],
                required: false,
                ...(plannerMode
                    ? { where: { user_id: userId, archived_at: null } }
                    : {}),
            },
        ],
        attributes: ['id', 'name', 'status', 'updated_at', 'area_id'],
        order: [['name', 'ASC']],
    });

    const total_projects = projects.length;
    const projectIds = projects.map((p) => p.id);
    if (projectIds.length === 0) return { action_debt: [], total_projects: 0 };

    const openTasks = await Task.findAll({
        where: {
            [Op.and]: [
                ordinaryTaskWhere,
                {
                    project_id: { [Op.in]: projectIds },
                    status: {
                        [Op.in]: plannerMode
                            ? OPEN_TASK_STATUSES
                            : [
                                  Task.STATUS.NOT_STARTED,
                                  Task.STATUS.IN_PROGRESS,
                              ],
                    },
                },
            ],
        },
        attributes: ['project_id'],
        raw: true,
    });

    const projectsWithTasks = new Set(openTasks.map((t) => t.project_id));

    const action_debt = projects
        .filter((p) => !projectsWithTasks.has(p.id))
        .map((p) => ({
            id: p.id,
            name: p.name,
            status: p.status,
            area: p.Area ? p.Area.name : null,
        }));

    return { action_debt, total_projects };
}

async function computeCompletionTrends(
    userId,
    userTimezone,
    ordinaryTaskWhere
) {
    const WEEKS = 8;
    const now = moment.tz(userTimezone);
    const rangeStart = now
        .clone()
        .subtract(WEEKS, 'weeks')
        .startOf('isoWeek')
        .utc()
        .toDate();
    const rangeEnd = now.clone().endOf('day').utc().toDate();

    const completedTasks = await Task.findAll({
        where: {
            [Op.and]: [
                ordinaryTaskWhere,
                {
                    status: getConfig().lifePlannerEnabled
                        ? { [Op.in]: DONE_TASK_STATUSES }
                        : Task.STATUS.DONE,
                    completed_at: { [Op.between]: [rangeStart, rangeEnd] },
                },
            ],
        },
        attributes: ['completed_at'],
        raw: true,
    });

    const weekMap = {};
    completedTasks.forEach((t) => {
        const weekKey = moment(t.completed_at)
            .tz(userTimezone)
            .startOf('isoWeek')
            .format('YYYY-MM-DD');
        weekMap[weekKey] = (weekMap[weekKey] || 0) + 1;
    });

    const weeks = [];
    for (let i = WEEKS - 1; i >= 0; i--) {
        const weekStart = now.clone().subtract(i, 'weeks').startOf('isoWeek');
        const weekKey = weekStart.format('YYYY-MM-DD');
        const isCurrentWeek = i === 0;
        const label = isCurrentWeek
            ? 'This week'
            : i === 1
              ? 'Last week'
              : `${i}w ago`;
        weeks.push({
            week: weekKey,
            label,
            count: weekMap[weekKey] || 0,
        });
    }

    return { weeks };
}

async function computeAreaBalance(userId, userTimezone, ordinaryTaskWhere) {
    const DAYS = 30;
    const plannerMode = getConfig().lifePlannerEnabled;
    const now = moment.tz(userTimezone);
    const rangeStart = now
        .clone()
        .subtract(DAYS, 'days')
        .startOf('day')
        .utc()
        .toDate();

    const areas = await Area.findAll({
        where: {
            user_id: userId,
            ...(plannerMode ? { archived_at: null } : {}),
        },
        attributes: ['id', 'name'],
        order: [['name', 'ASC']],
    });

    const areaIds = areas.map((a) => a.id);
    if (areaIds.length === 0) return [];

    const [completedTasks, openTasks] = await Promise.all([
        Task.findAll({
            where: {
                [Op.and]: [
                    ordinaryTaskWhere,
                    {
                        area_id: { [Op.in]: areaIds },
                        status: plannerMode
                            ? { [Op.in]: DONE_TASK_STATUSES }
                            : Task.STATUS.DONE,
                        completed_at: { [Op.gte]: rangeStart },
                    },
                ],
            },
            attributes: ['area_id'],
            raw: true,
        }),
        Task.findAll({
            where: {
                [Op.and]: [
                    ordinaryTaskWhere,
                    {
                        area_id: { [Op.in]: areaIds },
                        status: {
                            [Op.in]: plannerMode
                                ? OPEN_TASK_STATUSES
                                : [
                                      Task.STATUS.NOT_STARTED,
                                      Task.STATUS.IN_PROGRESS,
                                  ],
                        },
                    },
                ],
            },
            attributes: ['area_id'],
            raw: true,
        }),
    ]);

    const completedByArea = {};
    completedTasks.forEach((t) => {
        completedByArea[t.area_id] = (completedByArea[t.area_id] || 0) + 1;
    });

    const openByArea = {};
    openTasks.forEach((t) => {
        openByArea[t.area_id] = (openByArea[t.area_id] || 0) + 1;
    });

    return areas
        .filter(
            (a) => (completedByArea[a.id] || 0) + (openByArea[a.id] || 0) > 0
        )
        .map((a) => ({
            id: a.id,
            name: a.name,
            completed: completedByArea[a.id] || 0,
            open: openByArea[a.id] || 0,
        }));
}

module.exports = { getGtdReport };
