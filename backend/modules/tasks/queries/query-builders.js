const {
    Task,
    Tag,
    Project,
    Area,
    Goal,
    Person,
    sequelize,
} = require('../../../models');
const { Op, QueryTypes } = require('sequelize');
const permissionsService = require('../../../services/permissionsService');
const { getConfig } = require('../../../config/config');
const {
    buildOrdinaryTaskWhere,
} = require('../../planner/domain/archiveFilter');
const {
    taskStatusesForFilter,
    buildCanonicalTaskReadWhere,
} = require('../../planner/domain/lifecycleState');
const {
    getSafeTimezone,
    getUpcomingRangeInUTC,
    getTodayBoundsInUTC,
} = require('../../../utils/timezone-utils');

function plannerLifecycleFilter(params) {
    if (
        params.status !== undefined &&
        params.status !== null &&
        params.status !== ''
    ) {
        return params.status;
    }
    if (params.type === 'waiting') return 'waiting';
    if (
        params.client_side_filtering === true ||
        params.client_side_filtering === 'true'
    ) {
        return 'all';
    }
    return 'active';
}

function activeOwnerScopeWhere(ordinaryTaskWhere) {
    if (ordinaryTaskWhere === null) return undefined;
    return {
        user_id: ordinaryTaskWhere.user_id,
        archived_at: null,
    };
}

function scopedTaskLinkIncludes(scopeWhere, ownerUserId) {
    if (!scopeWhere) return [];
    return [
        {
            model: Project,
            attributes: ['id', 'name', 'status', 'uid'],
            where: scopeWhere,
            required: false,
        },
        {
            model: Area,
            attributes: ['id', 'name', 'uid', 'color'],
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
            where: { user_id: ownerUserId },
            required: false,
        },
    ];
}

async function filterTasksByParams(
    params,
    userId,
    userTimezone,
    permissionCache = null,
    suppliedOrdinaryTaskWhere = null
) {
    const plannerMode = getConfig().lifePlannerEnabled;
    const ordinaryTaskWhere = plannerMode
        ? suppliedOrdinaryTaskWhere ||
          buildOrdinaryTaskWhere({
              ownerUserId: userId,
              archive: params.archive || 'active',
          })
        : null;
    const scopeWhere = activeOwnerScopeWhere(ordinaryTaskWhere);
    const tagScopeWhere = scopeWhere ? { user_id: userId } : undefined;
    const ownedOrShared = ordinaryTaskWhere
        ? ordinaryTaskWhere
        : await permissionsService.ownershipOrPermissionWhere(
              'task',
              userId,
              permissionCache
          );
    if (params.type === 'upcoming') {
        params = { ...params };
        delete params.search;
    }
    const includeSubtasks =
        params.include_subtasks === true || params.include_subtasks === 'true';
    let whereClause = {
        ...(includeSubtasks ? {} : { parent_task_id: null }),
    };

    whereClause[Op.or] = [
        {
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
            [Op.and]: [
                { recurrence_type: { [Op.ne]: 'none' } },
                { recurrence_type: { [Op.ne]: null } },
                { recurrence_type: { [Op.ne]: '' } },
                { recurring_parent_id: null },
                {
                    [Op.or]: [
                        { due_date: null },
                        {
                            due_date: {
                                [Op.gte]: new Date(
                                    new Date().setHours(0, 0, 0, 0)
                                ),
                            },
                        },
                    ],
                },
            ],
        },
        {
            [Op.and]: [
                { recurring_parent_id: { [Op.ne]: null } },
                {
                    [Op.or]: [
                        { due_date: null },
                        {
                            due_date: {
                                [Op.gte]: new Date(
                                    new Date().setHours(0, 0, 0, 0)
                                ),
                            },
                        },
                    ],
                },
            ],
        },
    ];
    let includeClause = [
        {
            model: Tag,
            attributes: ['id', 'name', 'uid', 'color'],
            through: { attributes: [] },
            where: tagScopeWhere,
            required: false,
        },
        {
            model: Project,
            attributes: ['id', 'name', 'status', 'uid'],
            where: scopeWhere,
            required: false,
        },
        {
            model: Area,
            attributes: ['id', 'name', 'uid', 'color'],
            where: scopeWhere,
            required: false,
        },
        ...(scopeWhere
            ? [
                  {
                      model: Goal,
                      as: 'Goal',
                      attributes: ['id', 'uid', 'title', 'status'],
                      where: scopeWhere,
                      required: false,
                  },
              ]
            : []),
        {
            model: Task,
            as: 'Subtasks',
            where: ordinaryTaskWhere
                ? buildCanonicalTaskReadWhere(ordinaryTaskWhere)
                : undefined,
            include: [
                {
                    model: Tag,
                    attributes: ['id', 'name', 'uid', 'color'],
                    through: { attributes: [] },
                    where: tagScopeWhere,
                    required: false,
                },
                ...scopedTaskLinkIncludes(scopeWhere, userId),
            ],
            required: false,
            separate: true, // Required for order to work with associations
            order: [
                ['order', 'ASC'],
                ['created_at', 'ASC'],
            ],
        },
        {
            model: Person,
            as: 'AssignedTo',
            attributes: ['uid', 'name', 'color', 'relationship_type'],
            where: scopeWhere ? { user_id: userId } : undefined,
            required: false,
        },
    ];

    switch (params.type) {
        case 'today': {
            const safeTimezone = getSafeTimezone(userTimezone);
            const todayBounds = getTodayBoundsInUTC(safeTimezone);
            const now = new Date();

            // Tasks in today view are those with active statuses (in_progress, planned, waiting)
            const todayPlanStatuses = [
                Task.STATUS.IN_PROGRESS,
                Task.STATUS.WAITING,
                Task.STATUS.PLANNED,
                'in_progress',
                'waiting',
                'planned',
            ];

            // Exclude tasks deferred to the future
            const notDeferredCondition = {
                [Op.or]: [
                    { defer_until: null },
                    { defer_until: { [Op.lte]: now } },
                ],
            };

            whereClause[Op.or] = [
                {
                    // Non-recurring tasks with active status
                    [Op.and]: [
                        {
                            [Op.or]: [
                                { recurrence_type: 'none' },
                                { recurrence_type: null },
                                { recurrence_type: '' },
                            ],
                        },
                        { recurring_parent_id: null },
                        { status: { [Op.in]: todayPlanStatuses } },
                        notDeferredCondition,
                    ],
                },
                {
                    // Recurring parent tasks with active status
                    [Op.and]: [
                        { recurrence_type: { [Op.ne]: 'none' } },
                        { recurrence_type: { [Op.ne]: null } },
                        { recurrence_type: { [Op.ne]: '' } },
                        { recurring_parent_id: null },
                        { status: { [Op.in]: todayPlanStatuses } },
                        notDeferredCondition,
                    ],
                },
                {
                    // Recurring instances due today
                    [Op.and]: [
                        { recurring_parent_id: { [Op.ne]: null } },
                        {
                            due_date: {
                                [Op.between]: [
                                    todayBounds.start,
                                    todayBounds.end,
                                ],
                            },
                        },
                        notDeferredCondition,
                    ],
                },
            ];
            break;
        }
        case 'upcoming': {
            const safeTimezone = getSafeTimezone(userTimezone);
            const upcomingRange = getUpcomingRangeInUTC(safeTimezone, 7);

            whereClause = {
                ...(includeSubtasks ? {} : { parent_task_id: null }),
                [Op.or]: [
                    {
                        // Non-recurring tasks with due dates in the next 7 days
                        [Op.and]: [
                            { recurring_parent_id: null },
                            {
                                [Op.or]: [
                                    { recurrence_type: 'none' },
                                    { recurrence_type: null },
                                ],
                            },
                            {
                                due_date: {
                                    [Op.between]: [
                                        upcomingRange.start,
                                        upcomingRange.end,
                                    ],
                                },
                            },
                        ],
                    },
                    {
                        // Non-recurring tasks with defer_until dates in the next 7 days
                        [Op.and]: [
                            { recurring_parent_id: null },
                            {
                                [Op.or]: [
                                    { recurrence_type: 'none' },
                                    { recurrence_type: null },
                                ],
                            },
                            {
                                defer_until: {
                                    [Op.between]: [
                                        upcomingRange.start,
                                        upcomingRange.end,
                                    ],
                                },
                            },
                        ],
                    },
                    {
                        // All recurring parent tasks
                        [Op.and]: [
                            { recurring_parent_id: null },
                            { recurrence_type: { [Op.ne]: 'none' } },
                            { recurrence_type: { [Op.ne]: null } },
                        ],
                    },
                ],
            };

            if (params.status === 'done' || params.status === 'completed') {
                whereClause.status = {
                    [Op.in]: [
                        Task.STATUS.DONE,
                        Task.STATUS.ARCHIVED,
                        'done',
                        'archived',
                    ],
                };
            } else if (params.status === 'active') {
                whereClause.status = {
                    [Op.notIn]: [
                        Task.STATUS.DONE,
                        Task.STATUS.ARCHIVED,
                        Task.STATUS.CANCELLED,
                        'done',
                        'archived',
                        'cancelled',
                    ],
                };
            } else if (!params.client_side_filtering) {
                whereClause.status = { [Op.notIn]: [Task.STATUS.DONE, 'done'] };
            }
            break;
        }
        case 'next':
            whereClause.due_date = null;
            whereClause.project_id = null;
            whereClause.status = { [Op.notIn]: [Task.STATUS.DONE, 'done'] };
            break;
        case 'inbox':
            whereClause[Op.or] = [{ due_date: null }, { project_id: null }];
            whereClause.status = { [Op.notIn]: [Task.STATUS.DONE, 'done'] };
            break;
        case 'someday':
            whereClause.recurring_parent_id = null;
            whereClause.due_date = null;
            whereClause.status = { [Op.notIn]: [Task.STATUS.DONE, 'done'] };
            break;
        case 'waiting':
            whereClause.status = Task.STATUS.WAITING;
            break;
        case 'all':
            if (params.status === 'done' || params.status === 'completed') {
                whereClause.status = {
                    [Op.in]: [
                        Task.STATUS.DONE,
                        Task.STATUS.ARCHIVED,
                        'done',
                        'archived',
                    ],
                };
            } else if (params.status === 'active') {
                whereClause.status = {
                    [Op.notIn]: [
                        Task.STATUS.DONE,
                        Task.STATUS.ARCHIVED,
                        Task.STATUS.CANCELLED,
                        'done',
                        'archived',
                        'cancelled',
                    ],
                };
            } else if (params.status === 'all') {
                // No status filter - return tasks of all statuses
            } else if (!params.client_side_filtering) {
                whereClause.status = { [Op.notIn]: [Task.STATUS.DONE, 'done'] };
            }
            break;
        default:
            if (!params.include_instances) {
                whereClause.recurring_parent_id = null;
            }
            if (params.status === 'done' || params.status === 'completed') {
                whereClause.status = {
                    [Op.in]: [
                        Task.STATUS.DONE,
                        Task.STATUS.ARCHIVED,
                        'done',
                        'archived',
                    ],
                };
            } else if (params.status === 'active') {
                whereClause.status = {
                    [Op.notIn]: [
                        Task.STATUS.DONE,
                        Task.STATUS.ARCHIVED,
                        Task.STATUS.CANCELLED,
                        'done',
                        'archived',
                        'cancelled',
                    ],
                };
            } else if (params.status === 'all') {
                // No status filter - return tasks of all statuses
            } else if (!params.client_side_filtering) {
                whereClause.status = { [Op.notIn]: [Task.STATUS.DONE, 'done'] };
            }
    }

    let tagFilteredTaskIds = null;

    if (params.priority) {
        whereClause.priority = Task.getPriorityValue(params.priority);
    }

    let orderClause = [['created_at', 'DESC']];

    if (params.type === 'inbox') {
        orderClause = [['created_at', 'DESC']];
    }

    if (params.order_by) {
        const [orderColumn, orderDirection = 'asc'] =
            params.order_by.split(':');
        const allowedColumns = [
            'created_at',
            'updated_at',
            'name',
            'priority',
            'status',
            'due_date',
            'completed_at',
        ];

        if (!allowedColumns.includes(orderColumn)) {
            throw new Error('Invalid order column specified.');
        }

        if (orderColumn === 'due_date') {
            orderClause = [
                [
                    sequelize.literal(
                        'CASE WHEN Task.due_date IS NULL THEN 1 ELSE 0 END'
                    ),
                    'ASC',
                ],
                ['due_date', orderDirection.toUpperCase()],
            ];
        } else {
            orderClause = [[orderColumn, orderDirection.toUpperCase()]];
        }
    }

    if (params.tag) {
        const tagOwnerClause = ordinaryTaskWhere
            ? 'AND tags.user_id = :tagOwnerUserId'
            : '';
        const taggedTaskIds = await sequelize.query(
            `SELECT DISTINCT tasks_tags.task_id
             FROM tasks_tags
             INNER JOIN tags ON tags.id = tasks_tags.tag_id
             WHERE tags.name = :tagName
             ${tagOwnerClause}`,
            {
                replacements: {
                    tagName: params.tag,
                    ...(ordinaryTaskWhere ? { tagOwnerUserId: userId } : {}),
                },
                type: QueryTypes.SELECT,
            }
        );

        tagFilteredTaskIds = taggedTaskIds.map((row) => row.task_id);

        if (tagFilteredTaskIds.length === 0) {
            return [];
        }
    }

    if (tagFilteredTaskIds) {
        whereClause.id = {
            ...(whereClause.id || {}),
            [Op.in]: tagFilteredTaskIds,
        };
    }

    if (params.project_uid) {
        const project = await Project.findOne({
            where: {
                uid: params.project_uid,
                ...(ordinaryTaskWhere
                    ? { user_id: userId, archived_at: null }
                    : {}),
            },
        });
        if (project) {
            whereClause.project_id = project.id;
        } else if (ordinaryTaskWhere) {
            return [];
        }
    } else if (params.project_id) {
        if (ordinaryTaskWhere) {
            const project = await Project.findOne({
                where: {
                    id: params.project_id,
                    user_id: userId,
                    archived_at: null,
                },
                attributes: ['id'],
            });
            if (!project) return [];
            whereClause.project_id = project.id;
        } else {
            whereClause.project_id = params.project_id;
        }
    }

    if (params.area_uid) {
        const area = await Area.findOne({
            where: {
                uid: params.area_uid,
                ...(ordinaryTaskWhere
                    ? { user_id: userId, archived_at: null }
                    : {}),
            },
        });
        if (area) {
            whereClause.area_id = area.id;
        } else if (ordinaryTaskWhere) {
            return [];
        }
    } else if (params.area_id) {
        if (ordinaryTaskWhere) {
            const area = await Area.findOne({
                where: {
                    id: params.area_id,
                    user_id: userId,
                    archived_at: null,
                },
                attributes: ['id'],
            });
            if (!area) return [];
            whereClause.area_id = area.id;
        } else {
            whereClause.area_id = params.area_id;
        }
    }

    if (params.assigned_to) {
        if (ordinaryTaskWhere) {
            const assignee = await Person.findOne({
                where: { uid: params.assigned_to, user_id: userId },
                attributes: ['uid'],
            });
            if (!assignee) return [];
        }
        whereClause.assigned_to = params.assigned_to;
    }

    const finalWhereClause = {
        [Op.and]: [
            ownedOrShared,
            whereClause,
            ...(ordinaryTaskWhere
                ? [
                      {
                          status: {
                              [Op.in]: taskStatusesForFilter(
                                  plannerLifecycleFilter(params)
                              ),
                          },
                      },
                  ]
                : []),
        ],
    };

    return await Task.findAll({
        where: finalWhereClause,
        include: includeClause,
        order: orderClause,
        distinct: true,
    });
}

function getTaskIncludeConfig(ownerUserId = null) {
    const scopeWhere =
        ownerUserId === null
            ? undefined
            : { user_id: ownerUserId, archived_at: null };
    return [
        {
            model: Tag,
            attributes: ['id', 'name', 'uid', 'color'],
            through: { attributes: [] },
            where: ownerUserId === null ? undefined : { user_id: ownerUserId },
            required: false,
        },
        {
            model: Project,
            attributes: ['id', 'name', 'status', 'uid'],
            where: scopeWhere,
            required: false,
        },
        {
            model: Area,
            attributes: ['id', 'name', 'uid', 'color'],
            where: scopeWhere,
            required: false,
        },
        ...(scopeWhere
            ? [
                  {
                      model: Goal,
                      as: 'Goal',
                      attributes: ['id', 'uid', 'title', 'status'],
                      where: scopeWhere,
                      required: false,
                  },
              ]
            : []),
        {
            model: Task,
            as: 'Subtasks',
            where:
                ownerUserId === null
                    ? undefined
                    : buildCanonicalTaskReadWhere({
                          user_id: ownerUserId,
                          habit_mode: false,
                          archived_at: null,
                      }),
            include: [
                {
                    model: Tag,
                    attributes: ['id', 'name', 'uid', 'color'],
                    through: { attributes: [] },
                    where:
                        ownerUserId === null
                            ? undefined
                            : { user_id: ownerUserId },
                    required: false,
                },
                ...scopedTaskLinkIncludes(scopeWhere, ownerUserId),
            ],
            required: false,
            separate: true, // Required for order to work with associations
            order: [
                ['order', 'ASC'],
                ['created_at', 'ASC'],
            ],
        },
        {
            model: Person,
            as: 'AssignedTo',
            attributes: ['uid', 'name', 'color', 'relationship_type'],
            where: ownerUserId === null ? undefined : { user_id: ownerUserId },
            required: false,
        },
    ];
}

// Lightweight include config for dashboard lists (no subtasks needed)
function getTaskIncludeConfigLight(ownerUserId = null) {
    const scopeWhere =
        ownerUserId === null
            ? undefined
            : { user_id: ownerUserId, archived_at: null };
    return [
        {
            model: Tag,
            attributes: ['id', 'name', 'uid', 'color'],
            through: { attributes: [] },
            where: ownerUserId === null ? undefined : { user_id: ownerUserId },
            required: false,
        },
        {
            model: Project,
            attributes: ['id', 'name', 'status', 'uid'],
            where: scopeWhere,
            required: false,
        },
        {
            model: Area,
            attributes: ['id', 'name', 'uid', 'color'],
            where: scopeWhere,
            required: false,
        },
        ...(ownerUserId === null
            ? []
            : [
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
                      where: { user_id: ownerUserId },
                      required: false,
                  },
              ]),
    ];
}

module.exports = {
    filterTasksByParams,
    getTaskIncludeConfig,
    getTaskIncludeConfigLight,
};
