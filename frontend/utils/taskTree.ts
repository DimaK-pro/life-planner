import type { Task } from '../entities/Task';
import type {
    PlannerContextEnvelope,
    PlannerContextTask,
} from '../entities/PlannerContext';
import { isTaskActive, isTaskCompleted } from '../constants/taskStatus';
import { member } from './plannerFocus';

type Context = PlannerContextEnvelope | null | undefined;
type Node = Pick<
    Task,
    'uid' | 'name' | 'parent_task_uid' | 'parent_task' | 'id' | 'parent_task_id'
>;

// Project responses nest children. Keep one versioned row per task so that a
// change to a child cannot be overwritten by its parent's original snapshot.
export function flattenTasks(rows: Task[]) {
    const seen = new Set<string | number | Task>();
    const flat: Task[] = [];
    function visit(task: Task, parent?: Task) {
        const key = task.uid ?? task.id ?? task;
        if (seen.has(key)) return;
        seen.add(key);
        const { subtasks, ...row } = task;
        if (parent?.uid && !row.parent_task_uid)
            row.parent_task_uid = parent.uid;
        flat.push(row);
        subtasks?.forEach((child) => visit(child, row));
    }
    rows.forEach((row) => visit(row));
    return flat;
}

export function matchesProjectStatus(
    t: Task,
    filter: 'active' | 'all' | 'completed'
) {
    return (
        !t.archived_at &&
        (filter === 'all' ||
            (filter === 'active'
                ? isTaskActive(t.status)
                : isTaskCompleted(t.status)))
    );
}

// The paginated list may return only roots. Extra project memberships and
// deeper children are visible in the owner's planner projection. Keep the
// real revision for state previews, and open the full card for other edits.
function projectedRow(t: PlannerContextTask): Task {
    return {
        uid: t.uid,
        name: t.name,
        parent_task_uid: t.parent_task_uid,
        project_uid: t.project_uid ?? undefined,
        area_uid: t.area_uid ?? undefined,
        status: t.state,
        priority: t.priority ?? undefined,
        due_date: t.due_date ?? undefined,
        completed_at: t.completed_at,
        estimated_minutes: t.estimated_minutes,
        planner_revision: t.planner_revision,
        etag: t.etag,
        recurrence_type: t.recurrence_type as Task['recurrence_type'],
    };
}
export function withLinkedTasks(rows: Task[], c: Context, projectUid?: string) {
    if (!c) return rows;
    const entries = new Map(c.tasks.map((t) => [t.uid, t]));
    const relevant = projectUid
        ? rows.filter((row) => {
              const entry = row.uid && entries.get(row.uid);
              return (
                  !entry ||
                  !entry.parent_task_uid ||
                  !entry.project_uid ||
                  member(c, entry, projectUid)
              );
          })
        : rows;
    const seen = new Set(relevant.map((t) => t.uid));
    const extra = c.tasks.filter(
        (t) =>
            !seen.has(t.uid) &&
            !t.archived_at &&
            (projectUid ? member(c, t, projectUid) : !!t.parent_task_uid)
    );
    return [...relevant, ...extra.map(projectedRow)];
}

export function parentName(context: Context, uid?: string | null) {
    if (!context?.tasks || !uid) return;
    const parent = context.tasks.find(
        (row) => row.uid === uid
    )?.parent_task_uid;
    if (parent && parent !== uid)
        return context.tasks.find((t) => t.uid === parent)?.name;
}

export type Branch = {
    depth: number;
    last: boolean;
    count: number;
    parent?: string;
};
// Sorting/filtering happens first. Only tree views reorder the visible rows.
// A hidden parent is named, never reinserted into search or the journal.
export function taskTree<T extends Node>(
    rows: T[],
    context: Context,
    nested = true
) {
    const catalog = new Map(context?.tasks?.map((t) => [t.uid, t]));
    const byUid = new Map(rows.filter((t) => t.uid).map((t) => [t.uid, t]));
    const byId = new Map(rows.filter((t) => t.id).map((t) => [t.id, t]));
    const children = new Map<T, T[]>(),
        names = new Map<T, string | undefined>();
    const roots: T[] = [];
    for (const t of rows) {
        const uid =
            t.parent_task_uid ??
            t.parent_task?.uid ??
            (t.uid ? catalog.get(t.uid)?.parent_task_uid : null);
        const parent = uid
            ? byUid.get(uid)
            : t.parent_task_id
              ? byId.get(t.parent_task_id)
              : undefined;
        if (parent !== t)
            names.set(
                t,
                parent?.name ??
                    (uid ? catalog.get(uid)?.name : undefined) ??
                    t.parent_task?.name
            );
        if (!nested || !parent || parent === t) roots.push(t);
        else {
            const group = children.get(parent) ?? [];
            group.push(t);
            children.set(parent, group);
        }
    }
    const result: { task: T; branch: Branch }[] = [];
    const visited = new Set<T>();
    function visit(task: T, depth = 0, last = true) {
        if (visited.has(task)) return;
        visited.add(task);
        const group = children.get(task) ?? [];
        result.push({
            task,
            branch: {
                depth,
                last,
                count: group.length,
                parent: names.get(task),
            },
        });
        group.forEach((child, i) =>
            visit(child, depth + 1, i === group.length - 1)
        );
    }
    roots.forEach((t) => visit(t));
    // Keep malformed cyclic rows reachable exactly once.
    rows.forEach((t) => visit(t));
    return result;
}
