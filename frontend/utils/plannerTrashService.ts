import type { Task } from '../entities/Task';
import type { Project } from '../entities/Project';
import type { Goal } from '../entities/Goal';
import type { Area } from '../entities/Area';
import type {
    PlannerProjectScope,
    PlannerGoalScope,
    PlannerAreaScope,
} from '../entities/PlannerContext';
import { fetchProjects } from './projectsService';
import { fetchGoals } from './goalsService';
import { fetchAreas } from './areasService';
import { getPlannerContext, PlannerHttpError } from './plannerService';
import { getCurrentUser } from './userUtils';
import { ownerLocalDate } from './ownerTime';
import { readArchiveJson } from './archiveFilter';
import { validatePlannerMutationContext } from '../hooks/usePlannerMutationContext';
export type PlannerTrashKind = 'tasks' | 'projects' | 'goals' | 'areas';
export type PlannerTrashRow = Task | Project | Goal | Area;
export type PlannerTrashHydratedRow =
    | Task
    | PlannerProjectScope
    | PlannerGoalScope
    | PlannerAreaScope;
export interface PlannerTrashPage<T extends PlannerTrashRow = PlannerTrashRow> {
    rows: T[];
    nextOffset: number | null;
}
const requireOwner = () => {
    const owner = getCurrentUser();
    if (!owner?.uid) throw new Error('TRASH_OWNER_REQUIRED');
    if (!owner.timezone) throw new Error('OWNER_TIMEZONE_REQUIRED');
    return { uid: owner.uid, timezone: owner.timezone };
};
const assertOwner = (owner: ReturnType<typeof requireOwner>) => {
    const current = getCurrentUser();
    if (current?.uid !== owner.uid) throw new Error('TRASH_OWNER_CHANGED');
    if (current.timezone !== owner.timezone)
        throw new Error('OWNER_TIMEZONE_CONTEXT_MISMATCH');
};
export async function fetchPlannerTrashPage(
    kind: PlannerTrashKind,
    offset = 0,
    limit = 25
): Promise<PlannerTrashPage> {
    if (
        !Number.isInteger(offset) ||
        offset < 0 ||
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 50
    )
        throw new Error('TRASH_PAGE_INVALID');
    const owner = requireOwner(),
        request = { offset, limit: limit + 1 };
    let rows: PlannerTrashRow[];
    if (kind === 'tasks') {
        const data = await readArchiveJson(
            `tasks?archive=only&offset=${offset}&limit=${limit + 1}`
        );
        rows = data?.tasks;
    } else if (kind === 'projects')
        rows = await fetchProjects('all', '', 'only', request);
    else if (kind === 'goals')
        rows = await fetchGoals(undefined, 'only', request);
    else if (kind === 'areas') rows = await fetchAreas('only', request);
    else throw new Error('TRASH_KIND_INVALID');
    assertOwner(owner);
    if (!Array.isArray(rows)) throw new Error('ARCHIVE_ROWS_INVALID');
    return {
        rows: rows.slice(0, limit),
        nextOffset: rows.length > limit ? offset + limit : null,
    };
}
export async function hydratePlannerTrashRow(
    kind: PlannerTrashKind,
    row: PlannerTrashRow
): Promise<PlannerTrashHydratedRow> {
    const owner = requireOwner();
    if (
        !row.uid ||
        !row.archived_at ||
        !Number.isFinite(Date.parse(row.archived_at))
    )
        throw new Error('ARCHIVED_ROW_REQUIRED');
    if (kind === 'tasks') {
        const task = row as Task;
        if (
            !Number.isInteger(task.planner_revision) ||
            task.planner_revision! < 1
        )
            throw new Error('ARCHIVED_TASK_CAS_REQUIRED');
        assertOwner(owner);
        return task;
    }
    const type =
        kind === 'projects'
            ? 'project'
            : kind === 'goals'
              ? 'goal'
              : kind === 'areas'
                ? 'area'
                : null;
    if (!type) throw new Error('TRASH_KIND_INVALID');
    const day = ownerLocalDate(new Date(), owner.timezone),
        scope = { type, uid: row.uid, archived: true } as const;
    const context = await getPlannerContext({ from: day, to: day, scope });
    assertOwner(owner);
    validatePlannerMutationContext(context, scope, day, owner.timezone);
    const candidates =
        kind === 'projects'
            ? context.projects
            : kind === 'goals'
              ? context.goals
              : context.areas;
    const matches = candidates.filter((candidate) => candidate.uid === row.uid);
    if (matches.length !== 1)
        throw new Error('ARCHIVED_SCOPE_CANONICAL_NOT_FOUND');
    if (!matches[0].archived_at)
        throw new PlannerHttpError(
            409,
            'STALE_VERSION',
            'Archived scope changed. Reload Trash.'
        );
    return matches[0];
}
