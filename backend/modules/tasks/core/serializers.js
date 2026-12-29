const {
    getSafeTimezone,
    processDueDateForResponse,
    processDeferUntilForResponse,
} = require('../../../utils/timezone-utils');
const {
    getTaskTodayMoveCount,
    getTaskTodayMoveCounts,
} = require('../taskEventService');
const { Task, Person } = require('../../../models');
const { Op } = require('sequelize');
const { getConfig } = require('../../../config/config');
const { computeTaskEtag } = require('../../planner/domain/etag');
const {
    projectTaskState,
    buildCanonicalTaskReadWhere,
} = require('../../planner/domain/lifecycleState');

function serializerOrdinaryWhere(options) {
    const where = options.ordinaryTaskWhere || null;
    if (getConfig().lifePlannerEnabled && where === null) {
        throw new Error('ORDINARY_TASK_WHERE_REQUIRED');
    }
    return where;
}

// Sort tags alphabetically by name (case-insensitive)
function sortTags(tags) {
    if (!tags || !Array.isArray(tags)) return [];
    return [...tags].sort((a, b) =>
        a.name.toLowerCase().localeCompare(b.name.toLowerCase())
    );
}

function involvedPersonUids(rows) {
    const uids = [];
    for (const row of rows) {
        const plain = row?.toJSON ? row.toJSON() : row;
        if (!plain || typeof plain !== 'object') continue;
        if (Array.isArray(plain.involves)) uids.push(...plain.involves);
        if (Array.isArray(plain.Subtasks)) {
            uids.push(...involvedPersonUids(plain.Subtasks));
        }
    }
    return uids.filter((uid) => typeof uid === 'string' && uid.length > 0);
}

function flattenTaskRows(rows) {
    const flattened = [];
    for (const row of rows) {
        const plain = row?.toJSON ? row.toJSON() : row;
        if (!plain || typeof plain !== 'object') continue;
        flattened.push(plain);
        if (Array.isArray(plain.Subtasks)) {
            flattened.push(...flattenTaskRows(plain.Subtasks));
        }
    }
    return flattened;
}

async function loadRecurringParentUidMap(rows, ordinaryTaskWhere) {
    const parentIds = [
        ...new Set(
            flattenTaskRows(rows)
                .map((row) => row.recurring_parent_id)
                .filter(Boolean)
        ),
    ];
    const parentUidMap = {};
    if (parentIds.length === 0) return parentUidMap;
    const parents = await Task.findAll({
        where:
            ordinaryTaskWhere === null
                ? { id: { [Op.in]: parentIds } }
                : {
                      [Op.and]: [
                          buildCanonicalTaskReadWhere(ordinaryTaskWhere),
                          { id: { [Op.in]: parentIds } },
                      ],
                  },
        attributes: ['id', 'uid'],
        raw: true,
    });
    parents.forEach((parent) => {
        parentUidMap[parent.id] = parent.uid;
    });
    return parentUidMap;
}

async function loadOwnerInvolvedPersonUids(rows, options) {
    const ordinaryTaskWhere = serializerOrdinaryWhere(options);
    const candidates = [...new Set(involvedPersonUids(rows))];
    if (candidates.length === 0) return new Set();
    const people = await Person.findAll({
        where: {
            user_id: ordinaryTaskWhere.user_id,
            uid: { [Op.in]: candidates },
        },
        attributes: ['uid'],
        raw: true,
    });
    return new Set(people.map((person) => person.uid));
}

function plannerSafeLinkIds(row, plannerMode, ownerInvolvedPersonUids = null) {
    if (!plannerMode) return {};
    return {
        project_id: row.Project ? row.project_id : null,
        area_id: row.Area ? row.area_id : null,
        goal_id: row.Goal ? row.goal_id : null,
        assigned_to: row.AssignedTo ? row.assigned_to : null,
        involves: Array.isArray(row.involves)
            ? row.involves.filter((uid) => ownerInvolvedPersonUids.has(uid))
            : [],
    };
}

async function serializeTask(
    task,
    userTimezone = 'UTC',
    options = {},
    moveCountMap = null,
    parentUidMap = null,
    parentTaskMap = null,
    prebuiltOwnerInvolvedPersonUids = null
) {
    if (!task) {
        throw new Error('Task is null or undefined');
    }
    const taskJson = task.toJSON ? task.toJSON() : task;
    const plannerMode = getConfig().lifePlannerEnabled;
    const ordinaryTaskWhere = serializerOrdinaryWhere(options);
    const eventTaskWhere = plannerMode ? ordinaryTaskWhere : null;
    const plannerState = plannerMode ? projectTaskState(taskJson.status) : null;
    const ownerInvolvedPersonUids = plannerMode
        ? prebuiltOwnerInvolvedPersonUids ||
          (await loadOwnerInvolvedPersonUids([taskJson], options))
        : null;
    let safeRecurringParentUidMap = parentUidMap;
    if (plannerMode && safeRecurringParentUidMap === null) {
        safeRecurringParentUidMap = await loadRecurringParentUidMap(
            [taskJson],
            ordinaryTaskWhere
        );
    }

    const todayMoveCount = taskJson.is_virtual_occurrence
        ? 0
        : moveCountMap
          ? moveCountMap[task.id] || 0
          : await getTaskTodayMoveCount(task.id, eventTaskWhere);

    const safeTimezone = getSafeTimezone(userTimezone);

    const { Subtasks, ...taskWithoutSubtasks } = taskJson;

    let displayName = taskJson.name;
    if (
        !options.skipDisplayNameTransform &&
        !options.preserveOriginalName &&
        taskJson.recurrence_type &&
        taskJson.recurrence_type !== 'none' &&
        !taskJson.recurring_parent_id
    ) {
        switch (taskJson.recurrence_type) {
            case 'daily':
                displayName = 'Daily';
                break;
            case 'weekly':
                displayName = 'Weekly';
                break;
            case 'monthly':
                displayName = 'Monthly';
                break;
            case 'yearly':
                displayName = 'Yearly';
                break;
            default:
                displayName =
                    taskJson.recurrence_type.charAt(0).toUpperCase() +
                    taskJson.recurrence_type.slice(1);
        }
    }

    let recurringParentUid = null;
    if (taskJson.recurring_parent_id) {
        if (
            safeRecurringParentUidMap &&
            taskJson.recurring_parent_id in safeRecurringParentUidMap
        ) {
            recurringParentUid =
                safeRecurringParentUidMap[taskJson.recurring_parent_id] || null;
        } else if (!plannerMode) {
            const ordinaryTaskWhere = serializerOrdinaryWhere(options);
            const parentTask = await Task.findOne({
                where:
                    ordinaryTaskWhere === null
                        ? { id: taskJson.recurring_parent_id }
                        : {
                              [Op.and]: [
                                  buildCanonicalTaskReadWhere(
                                      ordinaryTaskWhere
                                  ),
                                  { id: taskJson.recurring_parent_id },
                              ],
                          },
                attributes: ['uid'],
            });
            recurringParentUid = parentTask?.uid || null;
        }
    }

    let parentTaskInfo = null;
    if (taskJson.parent_task_id) {
        if (parentTaskMap && taskJson.parent_task_id in parentTaskMap) {
            parentTaskInfo = parentTaskMap[taskJson.parent_task_id] || null;
        } else {
            const ordinaryTaskWhere = serializerOrdinaryWhere(options);
            const pt = taskJson.user_id
                ? await Task.findOne({
                      where:
                          ordinaryTaskWhere === null
                              ? {
                                    id: taskJson.parent_task_id,
                                    user_id: taskJson.user_id,
                                }
                              : {
                                    [Op.and]: [
                                        buildCanonicalTaskReadWhere(
                                            ordinaryTaskWhere
                                        ),
                                        { id: taskJson.parent_task_id },
                                    ],
                                },
                      attributes: ['id', 'uid', 'name'],
                  })
                : null;
            parentTaskInfo = pt
                ? { id: pt.id, uid: pt.uid, name: pt.name }
                : null;
        }
    }

    return {
        ...taskWithoutSubtasks,
        ...plannerSafeLinkIds(taskJson, plannerMode, ownerInvolvedPersonUids),
        ...(plannerMode
            ? {
                  parent_task_id: parentTaskInfo
                      ? taskJson.parent_task_id
                      : null,
                  recurring_parent_id: recurringParentUid
                      ? taskJson.recurring_parent_id
                      : null,
              }
            : {}),
        ...(plannerState === null
            ? {}
            : { status: plannerState, state: plannerState }),
        name: displayName,
        original_name: taskJson.name,
        uid: task.uid,
        project_uid: taskJson.Project?.uid || null,
        area_uid: taskJson.Area?.uid || null,
        goal_uid: taskJson.Goal?.uid || null,
        recurring_parent_uid: recurringParentUid,
        due_date: processDueDateForResponse(taskJson.due_date, safeTimezone),
        defer_until: processDeferUntilForResponse(
            taskJson.defer_until,
            safeTimezone
        ),
        archived_at: taskJson.archived_at
            ? new Date(taskJson.archived_at).toISOString()
            : null,
        tags: sortTags(taskJson.Tags),
        Project: taskJson.Project
            ? {
                  ...taskJson.Project,
                  uid: taskJson.Project.uid,
              }
            : null,
        Area: taskJson.Area
            ? {
                  ...taskJson.Area,
                  uid: taskJson.Area.uid,
              }
            : null,
        subtasks: Subtasks
            ? Subtasks.map((subtask) => {
                  const subtaskState = plannerMode
                      ? projectTaskState(subtask.status)
                      : null;
                  const subtaskRecurringParentUid = plannerMode
                      ? safeRecurringParentUidMap?.[
                            subtask.recurring_parent_id
                        ] || null
                      : null;
                  return {
                      ...subtask,
                      ...plannerSafeLinkIds(
                          subtask,
                          plannerMode,
                          ownerInvolvedPersonUids
                      ),
                      ...(plannerMode
                          ? {
                                parent_task_id:
                                    subtask.parent_task_id === taskJson.id
                                        ? subtask.parent_task_id
                                        : null,
                                recurring_parent_id: subtaskRecurringParentUid
                                    ? subtask.recurring_parent_id
                                    : null,
                                recurring_parent_uid: subtaskRecurringParentUid,
                            }
                          : {}),
                      ...(subtaskState === null
                          ? {}
                          : { status: subtaskState, state: subtaskState }),
                      uid: subtask.uid,
                      tags: sortTags(subtask.Tags),
                      due_date: processDueDateForResponse(
                          subtask.due_date,
                          safeTimezone
                      ),
                      defer_until: processDeferUntilForResponse(
                          subtask.defer_until,
                          safeTimezone
                      ),
                      completed_at: subtask.completed_at
                          ? subtask.completed_at instanceof Date
                              ? subtask.completed_at.toISOString()
                              : new Date(subtask.completed_at).toISOString()
                          : null,
                      archived_at: subtask.archived_at
                          ? new Date(subtask.archived_at).toISOString()
                          : null,
                  };
              })
            : [],
        completed_at: task.completed_at
            ? task.completed_at instanceof Date
                ? task.completed_at.toISOString()
                : new Date(task.completed_at).toISOString()
            : null,
        today_move_count: todayMoveCount,
        parent_task: parentTaskInfo,
        ...(plannerMode
            ? {
                  etag: computeTaskEtag({
                      uid: taskJson.uid,
                      planner_revision: Number(taskJson.planner_revision),
                  }),
              }
            : {}),
    };
}

async function serializeTasks(
    tasks,
    userTimezone = 'UTC',
    options = {},
    prebuiltMoveCountMap = null,
    prebuiltParentUidMap = null
) {
    if (!tasks || tasks.length === 0) {
        return [];
    }

    const plannerMode = getConfig().lifePlannerEnabled;
    const ordinaryTaskWhere = serializerOrdinaryWhere(options);
    const eventTaskWhere = plannerMode ? ordinaryTaskWhere : null;
    const ownerInvolvedPersonUids = plannerMode
        ? await loadOwnerInvolvedPersonUids(tasks, options)
        : null;

    const moveCountMap =
        prebuiltMoveCountMap !== null
            ? prebuiltMoveCountMap
            : await getTaskTodayMoveCounts(
                  tasks.map((t) => t.id),
                  eventTaskWhere
              );

    // Batch-fetch recurring parent UIDs to avoid per-task DB queries
    let parentUidMap = prebuiltParentUidMap;
    if (parentUidMap === null) {
        const parentIds = [
            ...new Set(
                (plannerMode ? flattenTaskRows(tasks) : tasks)
                    .filter((t) => t.recurring_parent_id)
                    .map((t) => t.recurring_parent_id)
            ),
        ];
        parentUidMap = {};
        if (parentIds.length > 0) {
            const parents = await Task.findAll({
                where:
                    ordinaryTaskWhere === null
                        ? { id: { [Op.in]: parentIds } }
                        : {
                              [Op.and]: [
                                  buildCanonicalTaskReadWhere(
                                      ordinaryTaskWhere
                                  ),
                                  { id: { [Op.in]: parentIds } },
                              ],
                          },
                attributes: ['id', 'uid'],
                raw: true,
            });
            parents.forEach((p) => {
                parentUidMap[p.id] = p.uid;
            });
        }
    }

    // Batch-fetch parent task info for subtasks to avoid per-task DB queries.
    // Scoped to the user IDs present in this task list to prevent cross-user info disclosure.
    const parentTaskIds = [
        ...new Set(
            tasks.filter((t) => t.parent_task_id).map((t) => t.parent_task_id)
        ),
    ];
    const parentTaskMap = {};
    if (parentTaskIds.length > 0) {
        const parentTasks = await Task.findAll({
            where:
                ordinaryTaskWhere === null
                    ? {
                          id: { [Op.in]: parentTaskIds },
                          user_id: {
                              [Op.in]: [
                                  ...new Set(
                                      tasks
                                          .map((t) => t.user_id)
                                          .filter(Boolean)
                                  ),
                              ],
                          },
                      }
                    : {
                          [Op.and]: [
                              buildCanonicalTaskReadWhere(ordinaryTaskWhere),
                              { id: { [Op.in]: parentTaskIds } },
                          ],
                      },
            attributes: ['id', 'uid', 'name'],
            raw: true,
        });
        parentTasks.forEach((p) => {
            parentTaskMap[p.id] = { id: p.id, uid: p.uid, name: p.name };
        });
    }

    return await Promise.all(
        tasks.map((task) =>
            serializeTask(
                task,
                userTimezone,
                options,
                moveCountMap,
                parentUidMap,
                parentTaskIds.length > 0 ? parentTaskMap : null,
                ownerInvolvedPersonUids
            )
        )
    );
}

async function buildMetricsResponse(metrics) {
    return {
        total_open_tasks: metrics.total_open_tasks,
        tasks_pending_over_month: metrics.tasks_pending_over_month,
        tasks_in_progress_count: metrics.tasks_in_progress_count,
        tasks_due_today_count: metrics.tasks_due_today.length,
        today_plan_tasks_count: metrics.today_plan_tasks.length,
        suggested_tasks_count: metrics.suggested_tasks.length,
        tasks_completed_today_count: metrics.tasks_completed_today.length,
        weekly_completions: metrics.weekly_completions,
    };
}

module.exports = {
    serializeTask,
    serializeTasks,
    buildMetricsResponse,
    sortTags,
    loadOwnerInvolvedPersonUids,
    loadRecurringParentUidMap,
    plannerSafeLinkIds,
};
