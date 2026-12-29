'use strict';

const { PlannerError } = require('./errors');

const DIMENSIONS = Object.freeze(['project', 'goal', 'area']);
const MAX_TASK_DEPTH = 100;
const emptyLineage = Object.freeze({
    project: null,
    goal: null,
    area: null,
});

function fail(code) {
    throw new PlannerError(422, code);
}

function assertOwned(row, ownerUserId) {
    if (!row || row.user_id !== ownerUserId) fail('INVALID_LINEAGE');
}

function assertLoadedId(row, expectedId) {
    if (!row || row.id !== expectedId) fail('INVALID_LINEAGE');
}

function assertTaskNode(
    row,
    ownerUserId,
    requirePlanningActive,
    allowHabit = false
) {
    assertOwned(row, ownerUserId);
    if (row.id == null || typeof row.uid !== 'string' || row.uid.length === 0) {
        fail('INVALID_LINEAGE');
    }
    if (row.habit_mode && !allowHabit) fail('HABIT_NOT_PLANNABLE');
    if (requirePlanningActive && row.archived_at != null) {
        fail('TASK_NOT_SCHEDULABLE');
    }
}

function assertPlanningScope(row, ownerUserId, requirePlanningActive) {
    assertOwned(row, ownerUserId);
    if (typeof row.uid !== 'string' || row.uid.length === 0) {
        fail('INVALID_LINEAGE');
    }
    if (requirePlanningActive && row.archived_at != null) {
        fail('ARCHIVED_SCOPE');
    }
}

async function resolveEffectiveLineage({
    task,
    loadParentById,
    loadProjectById,
    loadGoalById,
    loadAreaById,
    ownerUserId,
    requirePlanningActive,
    allowHabitAncestors = false,
}) {
    if (
        ![loadParentById, loadProjectById, loadGoalById, loadAreaById].every(
            (loader) => typeof loader === 'function'
        ) ||
        typeof requirePlanningActive !== 'boolean' ||
        task == null
    ) {
        fail('INVALID_LINEAGE');
    }

    const selected = { project: null, goal: null, area: null };
    const visited = new Set();
    let cursor = task;
    let depth = 0;

    while (cursor != null) {
        depth += 1;
        if (depth > MAX_TASK_DEPTH || visited.has(cursor.id)) {
            fail('INVALID_LINEAGE');
        }
        assertTaskNode(
            cursor,
            ownerUserId,
            requirePlanningActive,
            depth > 1 && allowHabitAncestors
        );
        visited.add(cursor.id);

        for (const dimension of DIMENSIONS) {
            const id = cursor[`${dimension}_id`];
            if (selected[dimension] === null && id != null) {
                selected[dimension] = {
                    id,
                    inherited_from_task_uid: cursor.uid,
                };
            }
        }

        if (cursor.parent_task_id == null) break;
        const parentId = cursor.parent_task_id;
        cursor = await loadParentById(parentId);
        assertLoadedId(cursor, parentId);
    }

    let project = null;
    if (selected.project) {
        project = await loadProjectById(selected.project.id);
        assertLoadedId(project, selected.project.id);
        assertPlanningScope(project, ownerUserId, requirePlanningActive);
        if (project.is_template) fail('TEMPLATE_NOT_PLANNABLE');
        if (selected.goal === null && project.goal_id != null) {
            selected.goal = {
                id: project.goal_id,
                inherited_from_task_uid:
                    selected.project.inherited_from_task_uid,
            };
        }
        if (selected.area === null && project.area_id != null) {
            selected.area = {
                id: project.area_id,
                inherited_from_task_uid:
                    selected.project.inherited_from_task_uid,
            };
        }
    }

    let goal = null;
    if (selected.goal) {
        goal = await loadGoalById(selected.goal.id);
        assertLoadedId(goal, selected.goal.id);
        assertPlanningScope(goal, ownerUserId, requirePlanningActive);
        if (selected.area === null && goal.area_id != null) {
            selected.area = {
                id: goal.area_id,
                inherited_from_task_uid: selected.goal.inherited_from_task_uid,
            };
        }
    }

    let area = null;
    if (selected.area) {
        area = await loadAreaById(selected.area.id);
        assertLoadedId(area, selected.area.id);
        assertPlanningScope(area, ownerUserId, requirePlanningActive);
    }

    if (!project && !goal && !area) return emptyLineage;

    return Object.freeze({
        project: project
            ? Object.freeze({
                  uid: project.uid,
                  inherited_from_task_uid:
                      selected.project.inherited_from_task_uid,
              })
            : null,
        goal: goal
            ? Object.freeze({
                  uid: goal.uid,
                  inherited_from_task_uid:
                      selected.goal.inherited_from_task_uid,
              })
            : null,
        area: area
            ? Object.freeze({
                  uid: area.uid,
                  inherited_from_task_uid:
                      selected.area.inherited_from_task_uid,
              })
            : null,
    });
}

module.exports = { emptyLineage, resolveEffectiveLineage };
