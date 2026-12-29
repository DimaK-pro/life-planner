import type { PlannerContextEnvelope } from '../entities/PlannerContext';
import type { Task } from '../entities/Task';
import type { PlannerOperation } from './plannerService';

// Keep the same representation for UI and MCP. No extra copy of a series.
const advance = /^lp-show-(0|[1-9]\d{0,2})d$/i;
const lead = (name: string) => {
    const n = Number(advance.exec(name)?.[1]);
    return n <= 365 ? n : null;
};
export const reminderTag = (name: string) =>
    name.toLowerCase() === 'payment' || lead(name) !== null;

export function readReminder(names: string[]) {
    const payment = names.some((name) => name.toLowerCase() === 'payment');
    const choices = names.map(lead).filter((n): n is number => n !== null);
    const days = choices.length ? Math.max(...choices) : payment ? 14 : null;
    return { payment, days };
}

export function reminderNames(names: string[], days: number | null) {
    if (days !== null && (!Number.isInteger(days) || days < 0 || days > 365))
        throw new RangeError('INVALID_LEAD_DAYS');
    return [
        // Keep legacy calendar links when changing the lead on an existing
        // task. New tasks only need a lead, regardless of what they are for.
        ...names.filter((name) =>
            days === null ? !reminderTag(name) : lead(name) === null
        ),
        ...(days !== null ? [`lp-show-${days}d`] : []),
    ];
}

// Reconcile the task list (which may be paginated) with today's complete context.
// The daily queue owns completion of an occurrence. Keep the parent in All.
export function reminderTaskIds(context: PlannerContextEnvelope | null) {
    if (!Array.isArray(context?.due_reminders)) return new Set<string>();
    return new Set(
        (context.tasks ?? [])
            .filter(
                (row) =>
                    row.due_date &&
                    !row.archived_at &&
                    !row.completion_based &&
                    (row.state === 'open' || row.state === 'waiting') &&
                    readReminder(row.tag_names ?? []).days !== null
            )
            .map((row) => row.uid)
    );
}
export const taskHasReminder = (task: Task) =>
    !!task.due_date &&
    !task.completion_based &&
    readReminder(
        (task.tags ?? task.secondary_tags ?? []).map((tag) => tag.name)
    ).days !== null;

export function completeDeadline(
    task: { uid: string; planner_revision: number },
    row: { recurring: boolean; local_date: string }
): PlannerOperation {
    return row.recurring
        ? {
              type: 'occurrence_complete',
              task_uid: task.uid,
              expected_revision: task.planner_revision,
              occurrence_local_date: row.local_date,
          }
        : {
              type: 'task_lifecycle',
              uid: task.uid,
              expected_revision: task.planner_revision,
              action: 'set_state',
              state: 'done',
          };
}
