import {
    useCallback,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
} from 'react';
import type { PlannerContextEnvelope } from '../entities/PlannerContext';
import {
    getPlannerContext,
    type PlannerContextScopeLookup,
} from '../utils/plannerService';
import { getCurrentUser } from '../utils/userUtils';
import { ownerLocalDate } from '../utils/ownerTime';
export interface PlannerMutationContextState {
    context: PlannerContextEnvelope | null;
    loading: boolean;
    error: string | null;
    needsReload: boolean;
    reload(): Promise<PlannerContextEnvelope>;
}
type ContextSnapshot = Omit<PlannerMutationContextState, 'reload'> & {
    key: string;
};
const emptySnapshot = (key: string, loading: boolean): ContextSnapshot => ({
    key,
    context: null,
    loading,
    error: null,
    needsReload: false,
});
const contextIdentity = (
    scope: string,
    owner: ReturnType<typeof getCurrentUser>
) => JSON.stringify([scope, owner?.uid ?? null, owner?.timezone ?? null]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
const isUid = (value: unknown): value is string =>
    typeof value === 'string' && value.length > 0 && value.length <= 255;
const isHash = (value: unknown): value is string =>
    typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const isInstant = (value: unknown): value is string =>
    typeof value === 'string' && Number.isFinite(Date.parse(value));
const isLabel = (value: unknown): value is string =>
    typeof value === 'string' && value.trim().length > 0;
const isNullableText = (value: unknown) =>
    value === null || typeof value === 'string';
const isNullableUid = (value: unknown) => value === null || isUid(value);
const hasUniqueRows = (
    value: unknown,
    validate: (row: Record<string, unknown>) => boolean
): value is Array<Record<string, unknown>> => {
    if (!Array.isArray(value)) return false;
    const uids = new Set<string>();
    return value.every((row: unknown) => {
        if (
            !isRecord(row) ||
            !isUid(row.uid) ||
            uids.has(row.uid) ||
            !validate(row)
        )
            return false;
        uids.add(row.uid);
        return true;
    });
};

// Validate the seal and fields consumed by the lifecycle pages before exposing CAS.
// Other planner schemas remain owned by their existing transport/domain boundaries.
export function validatePlannerMutationContext(
    context: unknown,
    target: PlannerContextScopeLookup | undefined,
    requestedDay: string,
    timezone: string
): void {
    const invalid = () => {
        throw new Error('PLANNER_CONTEXT_INVALID');
    };
    if (
        !isRecord(context) ||
        context.contract_version !== 1 ||
        !isHash(context.context_etag) ||
        context.etag !== `"context:${context.context_etag}"` ||
        context.from !== requestedDay ||
        context.to !== requestedDay ||
        !isRecord(context.settings)
    )
        return invalid();
    if (context.settings.timezone !== timezone)
        throw new Error('OWNER_TIMEZONE_CONTEXT_MISMATCH');
    const life = context.settings.life_planner;
    if (
        !isRecord(life) ||
        !isRecord(life.area_balance_targets) ||
        !isRecord(life.goal_cadences) ||
        !Array.isArray(context.virtual_containers) ||
        !Array.isArray(context.warnings)
    )
        return invalid();
    const scopeRow = (row: Record<string, unknown>, label: 'name' | 'title') =>
        isLabel(row[label]) &&
        isHash(row.scope_etag) &&
        isNullableText(row.color) &&
        (row.archived_at === null || isInstant(row.archived_at));
    if (
        !hasUniqueRows(
            context.projects,
            (row) =>
                scopeRow(row, 'name') &&
                isNullableText(row.description) &&
                isNullableUid(row.area_uid) &&
                isNullableUid(row.goal_uid) &&
                (row.due_date_at === null || isInstant(row.due_date_at)) &&
                (row.priority === null ||
                    (typeof row.priority === 'number' &&
                        Number.isInteger(row.priority) &&
                        row.priority >= 0 &&
                        row.priority <= 2)) &&
                typeof row.status === 'string'
        ) ||
        !hasUniqueRows(
            context.goals,
            (row) =>
                scopeRow(row, 'title') &&
                isNullableText(row.why) &&
                isNullableUid(row.area_uid) &&
                (row.horizon === 'season' || row.horizon === 'year') &&
                (row.strategy_horizon_years === null ||
                    row.strategy_horizon_years === 1 ||
                    row.strategy_horizon_years === 3 ||
                    row.strategy_horizon_years === 5) &&
                (row.target_date === null || isInstant(row.target_date)) &&
                typeof row.status === 'string'
        ) ||
        !hasUniqueRows(
            context.areas,
            (row) => scopeRow(row, 'name') && isNullableText(row.description)
        ) ||
        !hasUniqueRows(context.tasks, (row) => isLabel(row.name)) ||
        !hasUniqueRows(
            context.blocks,
            (row) =>
                isInstant(row.start_at) &&
                (row.kind === 'task' ||
                    row.kind === 'rest' ||
                    row.kind === 'fixed_event') &&
                (row.lock_policy === 'flexible' ||
                    row.lock_policy === 'protected' ||
                    row.lock_policy === 'locked') &&
                (row.task == null ||
                    (isRecord(row.task) && isLabel(row.task.name)))
        )
    )
        return invalid();
    if (target) {
        const rows =
            target.type === 'project'
                ? context.projects
                : target.type === 'goal'
                  ? context.goals
                  : context.areas;
        const matches = rows.filter((row) => row.uid === target.uid);
        if (
            matches.length !== 1 ||
            (!target.archived && matches[0].archived_at !== null)
        )
            return invalid();
    }
}
export function usePlannerMutationContext(
    target?: PlannerContextScopeLookup | null,
    inventory = Boolean(target)
): PlannerMutationContextState {
    const [, refreshOwner] = useState(0);
    useEffect(() => {
        const refresh = () => refreshOwner((current) => current + 1);
        const storage = (event: StorageEvent) => {
            if (event.key === null || event.key === 'currentUser') refresh();
        };
        window.addEventListener('userLoggedIn', refresh);
        window.addEventListener('currentUserChanged', refresh);
        window.addEventListener('storage', storage);
        return () => {
            window.removeEventListener('userLoggedIn', refresh);
            window.removeEventListener('currentUserChanged', refresh);
            window.removeEventListener('storage', storage);
        };
    }, []);
    const mounted = useRef(true),
        generation = useRef(0),
        scopeKey =
            target === undefined
                ? 'all-active'
                : target === null
                  ? 'paused'
                  : `${target.type}:${target.uid}:${target.archived}`,
        key = contextIdentity(
            inventory ? 'inventory:' + scopeKey : scopeKey,
            getCurrentUser()
        ),
        [snapshot, setSnapshot] = useState(() =>
            emptySnapshot(key, target !== null)
        );
    const activeKey = useRef(key);
    useLayoutEffect(() => {
        activeKey.current = key;
    }, [key]);
    const reload = useCallback(async () => {
        const owner = getCurrentUser();
        if (
            !mounted.current ||
            activeKey.current !== key ||
            contextIdentity(
                inventory ? 'inventory:' + scopeKey : scopeKey,
                owner
            ) !== key
        )
            throw new Error('PLANNER_CONTEXT_LOAD_SUPERSEDED');
        if (target === null) throw new Error('PLANNER_SCOPE_ROUTE_NOT_READY');
        const request = ++generation.current;
        const ownerUid = owner?.uid,
            ownerTimezone = owner?.timezone,
            sameOwner = () => {
                const current = getCurrentUser();
                return (
                    current?.uid === ownerUid &&
                    current?.timezone === ownerTimezone
                );
            };
        setSnapshot(emptySnapshot(key, true));
        try {
            if (!owner?.uid || !owner.timezone)
                throw new Error('OWNER_TIMEZONE_REQUIRED');
            if (!sameOwner()) throw new Error('PLANNER_CONTEXT_OWNER_CHANGED');
            const today = ownerLocalDate(new Date(), owner.timezone),
                next = await getPlannerContext({
                    ...(inventory ? { withBacklog: true } : {}),
                    from: today,
                    to: today,
                    ...(target === undefined
                        ? { includeArchived: false as const }
                        : { scope: target }),
                });
            if (!sameOwner()) throw new Error('PLANNER_CONTEXT_OWNER_CHANGED');
            validatePlannerMutationContext(next, target, today, owner.timezone);
            if (
                !mounted.current ||
                request !== generation.current ||
                activeKey.current !== key
            )
                throw new Error('PLANNER_CONTEXT_LOAD_SUPERSEDED');
            setSnapshot({ ...emptySnapshot(key, false), context: next });
            return next;
        } catch (caught) {
            if (
                mounted.current &&
                request === generation.current &&
                activeKey.current === key &&
                sameOwner()
            ) {
                setSnapshot({
                    ...emptySnapshot(key, false),
                    error:
                        caught instanceof Error
                            ? caught.message
                            : 'Planner context failed',
                    needsReload: true,
                });
            }
            throw caught;
        } finally {
            if (
                mounted.current &&
                request === generation.current &&
                activeKey.current === key &&
                !sameOwner()
            )
                setSnapshot(emptySnapshot(key, false));
        }
    }, [key]);
    useEffect(() => {
        mounted.current = true;
        if (target !== null) void reload().catch(() => undefined);
        else {
            generation.current++;
            setSnapshot(emptySnapshot(key, false));
        }
        return () => {
            generation.current++;
            mounted.current = false;
        };
    }, [reload, key]);
    const current =
        snapshot.key === key ? snapshot : emptySnapshot(key, target !== null);
    return {
        context: current.context,
        loading: current.loading,
        error: current.error,
        needsReload: current.needsReload,
        reload,
    };
}
