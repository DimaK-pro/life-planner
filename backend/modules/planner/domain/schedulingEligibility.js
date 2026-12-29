'use strict';

const { PlannerError } = require('./errors');

const OPEN_TASK_STATUSES = Object.freeze([0, 1, 4, 6]);
const OPEN_TASK_STATUS_SET = new Set(OPEN_TASK_STATUSES);

function result(reason = null) {
    return Object.freeze({ eligible: reason === null, reason });
}

function evaluateTaskSchedulingEligibility({
    ownerUserId,
    task,
    ancestors,
    lineageComplete,
    effectiveScopes,
}) {
    if (
        !Number.isSafeInteger(ownerUserId) ||
        ownerUserId < 1 ||
        !task ||
        task.user_id !== ownerUserId
    )
        return result('TASK_OWNER');
    if (task.habit_mode === true) return result('HABIT_TASK');
    if (task.archived_at != null) return result('TASK_ARCHIVED');
    if (!OPEN_TASK_STATUS_SET.has(Number(task.status)))
        return result('TASK_TERMINAL');
    if (task.completion_based === true) return result('COMPLETION_BASED_TASK');
    const recurrenceType = task.recurrence_type ?? 'none';
    if (recurrenceType !== 'none' && task.due_date == null)
        return result('RECURRENCE_ANCHOR_REQUIRED');
    if (lineageComplete !== true || !Array.isArray(ancestors))
        return result('LINEAGE_INCOMPLETE');
    const seen = new Set([task.uid]);
    for (const ancestor of ancestors) {
        if (
            !ancestor ||
            typeof ancestor.uid !== 'string' ||
            seen.has(ancestor.uid)
        )
            return result('LINEAGE_INCOMPLETE');
        seen.add(ancestor.uid);
        if (ancestor.user_id !== ownerUserId) return result('ANCESTOR_OWNER');
        if (ancestor.archived_at != null) return result('ANCESTOR_ARCHIVED');
    }
    if (!Array.isArray(effectiveScopes)) return result('LINEAGE_INCOMPLETE');
    for (const scopeFact of effectiveScopes) {
        if (scopeFact.uid == null) continue;
        const scope = scopeFact.row;
        if (!scope) return result('SCOPE_MISSING');
        if (scope.user_id !== ownerUserId) return result('SCOPE_OWNER');
        if (scope.archived_at != null) return result('SCOPE_ARCHIVED');
        if (scopeFact.type === 'project' && scope.is_template === true)
            return result('TEMPLATE_PROJECT');
    }
    return result();
}

function isTaskSchedulingEligible(facts) {
    return evaluateTaskSchedulingEligibility(facts).eligible;
}

function assertTaskSchedulingEligible(facts) {
    const decision = evaluateTaskSchedulingEligibility(facts);
    if (!decision.eligible) {
        throw new PlannerError(422, 'TASK_NOT_SCHEDULABLE', {
            reason: decision.reason,
        });
    }
    return decision;
}

module.exports = {
    OPEN_TASK_STATUSES,
    evaluateTaskSchedulingEligibility,
    isTaskSchedulingEligible,
    assertTaskSchedulingEligible,
};
