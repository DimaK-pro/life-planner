const { Task, sequelize } = require('../../../models');
const { Op } = require('sequelize');
const moment = require('moment-timezone');
const {
    getSafeTimezone,
    getTodayBoundsInUTC,
} = require('../../../utils/timezone-utils');
const { getTaskIncludeConfigLight } = require('./query-builders');
const permissionsService = require('../../../services/permissionsService');
const { getConfig } = require('../../../config/config');
const {
    OPEN_TASK_STATUSES,
    ACTIVE_TASK_STATUSES,
    DONE_TASK_STATUSES,
    ALL_CANONICAL_TASK_STATUSES,
    buildCanonicalTaskReadWhere,
} = require('../../planner/domain/lifecycleState');

// Statuses that indicate a task is in the "today plan" (actively being worked on)
// Used to exclude from overdue/due-today sections to avoid duplicates
const TODAY_PLAN_STATUSES = getConfig().lifePlannerEnabled
    ? Object.freeze(
          ACTIVE_TASK_STATUSES.filter(
              (status) => status !== Task.STATUS.NOT_STARTED
          )
      )
    : [
          Task.STATUS.IN_PROGRESS,
          Task.STATUS.WAITING,
          Task.STATUS.PLANNED,
          'in_progress',
          'waiting',
          'planned',
      ];

// Helper to check if a task is in the today plan based on status
function isTaskInTodayPlan(task) {
    return TODAY_PLAN_STATUSES.includes(task.status);
}

function plannerOwnerId(taskWhere) {
    return getConfig().lifePlannerEnabled ? (taskWhere?.user_id ?? null) : null;
}

async function buildProjectAccessSQL(userId, permissionCache) {
    if (getConfig().lifePlannerEnabled) {
        if (!Number.isSafeInteger(userId) || userId < 1) {
            throw new TypeError('A valid owner user ID is required');
        }
        return ` AND projects.user_id = ${userId} AND projects.archived_at IS NULL`;
    }

    const projectWhere = await permissionsService.ownershipOrPermissionWhere(
        'project',
        userId,
        permissionCache
    );
    if (!projectWhere || !projectWhere[Op.or]) return '';

    const conditions = [];
    projectWhere[Op.or].forEach((condition) => {
        if (condition.user_id) {
            conditions.push(`projects.user_id = ${condition.user_id}`);
        }
        if (condition.uid && condition.uid[Op.in]) {
            const uids = condition.uid[Op.in]
                .map((uid) => `'${uid}'`)
                .join(',');
            if (uids) conditions.push(`projects.uid IN (${uids})`);
        }
    });

    return conditions.length > 0 ? ` AND (${conditions.join(' OR ')})` : '';
}

function projectDateComparison(operator, bound) {
    const iso = bound.toISOString();
    return getConfig().lifePlannerEnabled
        ? `datetime(projects.due_date_at) ${operator} datetime('${iso}')`
        : `projects.due_date_at ${operator} '${iso}'`;
}

async function countTotalOpenTasks(visibleTasksWhere) {
    return await Task.count({
        where: {
            [Op.and]: [
                visibleTasksWhere,
                {
                    status: getConfig().lifePlannerEnabled
                        ? { [Op.in]: OPEN_TASK_STATUSES }
                        : { [Op.ne]: Task.STATUS.DONE },
                    parent_task_id: null,
                    recurring_parent_id: null,
                },
            ],
        },
        raw: true,
    });
}

async function countTasksPendingOverMonth(visibleTasksWhere) {
    const oneMonthAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    return await Task.count({
        where: {
            [Op.and]: [
                visibleTasksWhere,
                {
                    status: getConfig().lifePlannerEnabled
                        ? { [Op.in]: OPEN_TASK_STATUSES }
                        : { [Op.ne]: Task.STATUS.DONE },
                    created_at: { [Op.lt]: oneMonthAgo },
                    parent_task_id: null,
                    recurring_parent_id: null,
                },
            ],
        },
        raw: true,
    });
}

async function fetchTasksInProgress(visibleTasksWhere) {
    const now = new Date();
    return await Task.findAll({
        where: {
            [Op.and]: [
                visibleTasksWhere,
                {
                    status: getConfig().lifePlannerEnabled
                        ? Task.STATUS.IN_PROGRESS
                        : {
                              [Op.in]: [Task.STATUS.IN_PROGRESS, 'in_progress'],
                          },
                    parent_task_id: null,
                    recurring_parent_id: null,
                },
                // Exclude tasks deferred to the future
                {
                    [Op.or]: [
                        { defer_until: null },
                        { defer_until: { [Op.lte]: now } },
                    ],
                },
            ],
        },
        include: getTaskIncludeConfigLight(plannerOwnerId(visibleTasksWhere)),
        order: [
            ['priority', 'DESC'],
            ['due_date', 'ASC'],
            ['project_id', 'ASC'],
        ],
    });
}

async function fetchTodayPlanTasks(visibleTasksWhere, somedayExcludedIds = []) {
    const now = new Date();
    const todayPlanStatuses = TODAY_PLAN_STATUSES;

    const excludedStatuses = [
        Task.STATUS.NOT_STARTED,
        Task.STATUS.DONE,
        Task.STATUS.ARCHIVED,
        Task.STATUS.CANCELLED,
        'not_started',
        'done',
        'archived',
        'cancelled',
    ];

    const statusFilter = {
        status: getConfig().lifePlannerEnabled
            ? { [Op.in]: todayPlanStatuses }
            : {
                  [Op.in]: todayPlanStatuses,
                  [Op.notIn]: excludedStatuses,
              },
        parent_task_id: null,
    };
    if (somedayExcludedIds.length > 0) {
        statusFilter.id = { [Op.notIn]: somedayExcludedIds };
    }

    const tasks = await Task.findAll({
        where: {
            [Op.and]: [
                visibleTasksWhere,
                statusFilter,
                // Exclude tasks deferred to the future
                {
                    [Op.or]: [
                        { defer_until: null },
                        { defer_until: { [Op.lte]: now } },
                    ],
                },
                // Include non-recurring tasks, recurring parents, and recurring instances
                {
                    [Op.or]: [
                        {
                            // Non-recurring tasks
                            [Op.and]: [
                                {
                                    [Op.or]: [
                                        { recurrence_type: 'none' },
                                        { recurrence_type: null },
                                        { recurrence_type: '' },
                                    ],
                                },
                                { recurring_parent_id: null },
                            ],
                        },
                        {
                            // Recurring parent tasks
                            [Op.and]: [
                                { recurrence_type: { [Op.ne]: 'none' } },
                                { recurrence_type: { [Op.ne]: null } },
                                { recurrence_type: { [Op.ne]: '' } },
                                { recurring_parent_id: null },
                            ],
                        },
                        {
                            // Recurring instances (not parents)
                            recurring_parent_id: { [Op.ne]: null },
                        },
                    ],
                },
            ],
        },
        include: getTaskIncludeConfigLight(plannerOwnerId(visibleTasksWhere)),
        order: [
            ['priority', 'DESC'],
            ['due_date', 'ASC'],
            ['project_id', 'ASC'],
        ],
    });

    // Deduplicate: exclude recurring parents that already have instances in the list
    const parentIdsWithInstances = new Set(
        tasks
            .filter((t) => t.recurring_parent_id)
            .map((t) => t.recurring_parent_id)
    );

    return tasks.filter(
        (t) =>
            !parentIdsWithInstances.has(t.id) || t.recurring_parent_id !== null
    );
}

async function fetchTasksDueToday(
    visibleTasksWhere,
    userTimezone,
    userId,
    somedayExcludedIds = [],
    permissionCache = null
) {
    const safeTimezone = getSafeTimezone(userTimezone);
    const todayBounds = getTodayBoundsInUTC(safeTimezone);

    const projectAccessSQL = await buildProjectAccessSQL(
        userId,
        permissionCache
    );

    const dueTodayFilter = {
        status: getConfig().lifePlannerEnabled
            ? {
                  [Op.in]: OPEN_TASK_STATUSES,
                  [Op.notIn]: TODAY_PLAN_STATUSES,
              }
            : {
                  [Op.notIn]: [
                      Task.STATUS.DONE,
                      Task.STATUS.ARCHIVED,
                      Task.STATUS.CANCELLED,
                      'done',
                      'archived',
                      'cancelled',
                      ...TODAY_PLAN_STATUSES,
                  ],
              },
        parent_task_id: null,
        recurring_parent_id: null,
        [Op.or]: [
            {
                due_date: {
                    [Op.and]: [
                        { [Op.gte]: todayBounds.start },
                        { [Op.lte]: todayBounds.end },
                    ],
                },
            },
            sequelize.literal(`EXISTS (
          SELECT 1 FROM projects
          WHERE projects.id = Task.project_id
          AND ${projectDateComparison('>=', todayBounds.start)}
          AND ${projectDateComparison('<=', todayBounds.end)}${projectAccessSQL}
        )`),
        ],
    };
    if (somedayExcludedIds.length > 0) {
        dueTodayFilter.id = { [Op.notIn]: somedayExcludedIds };
    }

    return await Task.findAll({
        where: {
            [Op.and]: [visibleTasksWhere, dueTodayFilter],
        },
        include: getTaskIncludeConfigLight(plannerOwnerId(visibleTasksWhere)),
        order: [
            ['priority', 'DESC'],
            ['due_date', 'ASC'],
            ['project_id', 'ASC'],
        ],
    });
}

async function fetchOverdueTasks(
    visibleTasksWhere,
    userTimezone,
    userId,
    somedayExcludedIds = [],
    permissionCache = null
) {
    const safeTimezone = getSafeTimezone(userTimezone);
    const todayBounds = getTodayBoundsInUTC(safeTimezone);

    const projectAccessSQL = await buildProjectAccessSQL(
        userId,
        permissionCache
    );

    const overdueFilter = {
        status: getConfig().lifePlannerEnabled
            ? {
                  [Op.in]: OPEN_TASK_STATUSES,
                  [Op.notIn]: TODAY_PLAN_STATUSES,
              }
            : {
                  [Op.notIn]: [
                      Task.STATUS.DONE,
                      Task.STATUS.ARCHIVED,
                      Task.STATUS.CANCELLED,
                      'done',
                      'archived',
                      'cancelled',
                      ...TODAY_PLAN_STATUSES,
                  ],
              },
        parent_task_id: null,
        recurring_parent_id: null,
        [Op.or]: [
            { due_date: { [Op.lt]: todayBounds.start } },
            sequelize.literal(`EXISTS (
          SELECT 1 FROM projects
          WHERE projects.id = Task.project_id
          AND ${projectDateComparison('<', todayBounds.start)}${projectAccessSQL}
        )`),
        ],
    };
    if (somedayExcludedIds.length > 0) {
        overdueFilter.id = { [Op.notIn]: somedayExcludedIds };
    }

    return await Task.findAll({
        where: {
            [Op.and]: [visibleTasksWhere, overdueFilter],
        },
        include: getTaskIncludeConfigLight(plannerOwnerId(visibleTasksWhere)),
        order: [
            ['priority', 'DESC'],
            ['due_date', 'ASC'],
            ['project_id', 'ASC'],
        ],
    });
}

async function fetchSomedayTaskIds(userId) {
    return await sequelize
        .query(
            `SELECT DISTINCT task_id FROM tasks_tags
       JOIN tags ON tasks_tags.tag_id = tags.id
       WHERE tags.name = 'someday' AND tags.user_id = ?`,
            {
                replacements: [userId],
                type: sequelize.QueryTypes.SELECT,
            }
        )
        .then((results) => results.map((r) => r.task_id));
}

async function fetchSomedayExcludedTaskIds(userId, ordinaryTaskWhere = null) {
    const directTaskIds = await fetchSomedayTaskIds(userId);
    const somedayProjectSql =
        ordinaryTaskWhere === null
            ? `SELECT DISTINCT project_id FROM projects_tags
         JOIN tags ON projects_tags.tag_id = tags.id
         WHERE tags.name = 'someday' AND tags.user_id = ?`
            : `SELECT DISTINCT projects_tags.project_id FROM projects_tags
         JOIN tags ON projects_tags.tag_id = tags.id
         JOIN projects AS tagged_projects
           ON tagged_projects.id = projects_tags.project_id
         WHERE tags.name = 'someday'
           AND tags.user_id = ?
           AND tagged_projects.user_id = ?
           AND tagged_projects.user_id = tags.user_id
           AND tagged_projects.archived_at IS NULL`;

    const somedayProjectIds = await sequelize
        .query(somedayProjectSql, {
            replacements:
                ordinaryTaskWhere === null ? [userId] : [userId, userId],
            type: sequelize.QueryTypes.SELECT,
        })
        .then((results) => results.map((r) => r.project_id));

    if (somedayProjectIds.length === 0) {
        return directTaskIds;
    }

    const projectTaskIds = await Task.findAll({
        where:
            ordinaryTaskWhere === null
                ? { project_id: { [Op.in]: somedayProjectIds } }
                : {
                      [Op.and]: [
                          buildCanonicalTaskReadWhere(ordinaryTaskWhere),
                          { project_id: { [Op.in]: somedayProjectIds } },
                      ],
                  },
        attributes: ['id'],
        raw: true,
    }).then((tasks) => tasks.map((t) => t.id));

    return [...new Set([...directTaskIds, ...projectTaskIds])];
}

async function fetchNonProjectTasks(
    visibleTasksWhere,
    excludedTaskIds,
    somedayTaskIds,
    limit = null
) {
    const exclusionIds = [...excludedTaskIds, ...somedayTaskIds];
    const filters = {
        status: {
            [Op.in]: getConfig().lifePlannerEnabled
                ? ACTIVE_TASK_STATUSES
                : [Task.STATUS.NOT_STARTED, Task.STATUS.WAITING],
        },
        [Op.or]: [{ project_id: null }, { project_id: '' }],
        parent_task_id: null,
        recurring_parent_id: null,
    };

    if (exclusionIds.length > 0) {
        filters.id = { [Op.notIn]: exclusionIds };
    }

    const queryOptions = {
        where: {
            [Op.and]: [visibleTasksWhere, filters],
        },
        include: getTaskIncludeConfigLight(plannerOwnerId(visibleTasksWhere)),
        order: [
            ['priority', 'DESC'],
            ['due_date', 'ASC'],
            ['project_id', 'ASC'],
        ],
    };

    if (limit && Number.isInteger(limit)) {
        queryOptions.limit = limit;
    }

    return await Task.findAll(queryOptions);
}

async function fetchProjectTasks(
    visibleTasksWhere,
    excludedTaskIds,
    somedayTaskIds,
    limit = null
) {
    const exclusionIds = [...excludedTaskIds, ...somedayTaskIds];
    const filters = {
        status: {
            [Op.in]: getConfig().lifePlannerEnabled
                ? ACTIVE_TASK_STATUSES
                : [Task.STATUS.NOT_STARTED, Task.STATUS.WAITING],
        },
        project_id: { [Op.not]: null, [Op.ne]: '' },
        parent_task_id: null,
        recurring_parent_id: null,
    };

    if (exclusionIds.length > 0) {
        filters.id = { [Op.notIn]: exclusionIds };
    }

    const queryOptions = {
        where: {
            [Op.and]: [visibleTasksWhere, filters],
        },
        include: getTaskIncludeConfigLight(plannerOwnerId(visibleTasksWhere)),
        order: [
            ['priority', 'DESC'],
            ['due_date', 'ASC'],
            ['project_id', 'ASC'],
        ],
    };

    if (limit && Number.isInteger(limit)) {
        queryOptions.limit = limit;
    }

    return await Task.findAll(queryOptions);
}

async function fetchSomedayFallbackTasks(
    userId,
    usedTaskIds,
    somedayTaskIds,
    limit = null,
    ordinaryTaskWhere = null
) {
    if (somedayTaskIds.length === 0) {
        return [];
    }

    const queryOptions = {
        where: {
            [Op.and]: [
                ordinaryTaskWhere || { user_id: userId },
                {
                    user_id: userId,
                    status: {
                        [Op.in]: getConfig().lifePlannerEnabled
                            ? ACTIVE_TASK_STATUSES
                            : [Task.STATUS.NOT_STARTED, Task.STATUS.WAITING],
                    },
                    parent_task_id: null,
                    recurring_parent_id: null,
                },
            ],
        },
        include: getTaskIncludeConfigLight(
            ordinaryTaskWhere === null ? null : userId
        ),
        order: [
            ['priority', 'DESC'],
            ['due_date', 'ASC'],
            ['project_id', 'ASC'],
        ],
    };

    if (usedTaskIds.length > 0) {
        queryOptions.where.id = {
            [Op.notIn]: usedTaskIds,
            [Op.in]: somedayTaskIds,
        };
    } else {
        queryOptions.where.id = {
            [Op.in]: somedayTaskIds,
        };
    }

    if (limit && Number.isInteger(limit)) {
        queryOptions.limit = limit;
    }

    return await Task.findAll(queryOptions);
}

async function fetchTasksCompletedToday(
    userId,
    userTimezone,
    ordinaryTaskWhere = null
) {
    const safeTimezone = getSafeTimezone(userTimezone);
    const todayBounds = getTodayBoundsInUTC(safeTimezone);

    // Fetch regular completed tasks (exclude habit tasks — those are captured via RecurringCompletion)
    const regularCompletedTasks = await Task.findAll({
        where: {
            [Op.and]: [
                ordinaryTaskWhere || { user_id: userId },
                {
                    user_id: userId,
                    status: getConfig().lifePlannerEnabled
                        ? { [Op.in]: DONE_TASK_STATUSES }
                        : Task.STATUS.DONE,
                    parent_task_id: null,
                    recurring_parent_id: null,
                    habit_mode: false,
                    completed_at: {
                        [Op.gte]: todayBounds.start,
                        [Op.lte]: todayBounds.end,
                    },
                },
            ],
        },
        include: getTaskIncludeConfigLight(
            ordinaryTaskWhere === null ? null : userId
        ),
    });

    // Fetch recurring tasks completed today via recurring_completions table
    const { RecurringCompletion } = require('../../../models');
    const recurringCompletions = await RecurringCompletion.findAll({
        where: {
            completed_at: {
                [Op.gte]: todayBounds.start,
                [Op.lte]: todayBounds.end,
            },
            skipped: false,
        },
        include: [
            {
                model: Task,
                as: 'Task',
                where: {
                    [Op.and]: [
                        ordinaryTaskWhere || { user_id: userId },
                        {
                            parent_task_id: null,
                            ...(ordinaryTaskWhere === null
                                ? {}
                                : {
                                      status: {
                                          [Op.in]: ALL_CANONICAL_TASK_STATUSES,
                                      },
                                  }),
                        },
                    ],
                },
                include: getTaskIncludeConfigLight(
                    ordinaryTaskWhere === null ? null : userId
                ),
            },
        ],
    });

    // Extract the tasks from recurring completions and add completed_at and status
    const recurringCompletedTasks = recurringCompletions.map((rc) => {
        const task = rc.Task;
        // Add virtual completed_at and status for display purposes
        task.dataValues.completed_at = rc.completed_at;
        task.dataValues.status = Task.STATUS.DONE;
        // Also set the direct property to ensure it's accessible
        task.status = Task.STATUS.DONE;
        task.completed_at = rc.completed_at;
        return task;
    });

    // Combine both lists
    const allCompletedTasks = [
        ...regularCompletedTasks,
        ...recurringCompletedTasks,
    ];

    // Sort by completed_at DESC
    allCompletedTasks.sort((a, b) => {
        const aTime = a.completed_at || a.dataValues.completed_at;
        const bTime = b.completed_at || b.dataValues.completed_at;
        return new Date(bTime) - new Date(aTime);
    });

    return allCompletedTasks;
}

module.exports = {
    countTotalOpenTasks,
    countTasksPendingOverMonth,
    fetchTasksInProgress,
    fetchTodayPlanTasks,
    fetchTasksDueToday,
    fetchOverdueTasks,
    fetchSomedayTaskIds,
    fetchSomedayExcludedTaskIds,
    fetchNonProjectTasks,
    fetchProjectTasks,
    fetchSomedayFallbackTasks,
    fetchTasksCompletedToday,
};
