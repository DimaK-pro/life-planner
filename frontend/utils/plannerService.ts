import { getApiPath } from '../config/paths';
import type {
    PlannerContextEnvelope,
    ContextSeal,
    DatedMode,
    RhythmWindow,
    TodayOverrideInput,
} from '../entities/PlannerContext';
import { getDefaultHeaders, getPostHeadersWithCsrf } from './authUtils';
import { getCurrentUser } from './userUtils';
export class PlannerOwnerChanged extends Error {
    readonly ownerUid: string;
    constructor(ownerUid: string) {
        super('PLANNER_OWNER_CHANGED');
        this.name = 'PlannerOwnerChanged';
        this.ownerUid = ownerUid;
    }
}
const assertPlannerOwner = (ownerUid?: string) => {
    if (ownerUid && getCurrentUser()?.uid !== ownerUid)
        throw new PlannerOwnerChanged(ownerUid);
};

type Nullable<T> = T | null;
type TaskFields = {
    name?: string;
    note?: Nullable<string>;
    priority?: number;
    due_date?: Nullable<string>;
    defer_until?: Nullable<string>;
    estimated_minutes?: Nullable<number>;
    parent_task_uid?: Nullable<string>;
    project_uid?: Nullable<string>;
    goal_uid?: Nullable<string>;
    area_uid?: Nullable<string>;
    tag_names?: string[];
};
type ScopeFields = {
    name?: string;
    description?: Nullable<string>;
    priority?: Nullable<number>;
    due_date_at?: Nullable<string>;
    area_uid?: Nullable<string>;
    goal_uid?: Nullable<string>;
    color?: Nullable<string>;
    title?: string;
    why?: Nullable<string>;
    horizon?: 'season' | 'year';
    strategy_horizon_years?: 1 | 3 | 5 | null;
    target_date?: Nullable<string>;
    status?: string;
};
type ScopeCreateFields = Omit<ScopeFields, 'status'>;
type RecurrenceFields = {
    recurrence_type?:
        | 'daily'
        | 'weekly'
        | 'monthly'
        | 'monthly_weekday'
        | 'monthly_last_day';
    recurrence_interval?: number;
    recurrence_end_date?: Nullable<string>;
    recurrence_weekday?: Nullable<number>;
    recurrence_weekdays?: Nullable<number[]>;
    recurrence_month_day?: Nullable<number>;
    recurrence_week_of_month?: Nullable<1 | 2 | 3 | 4 | 5 | -1>;
};
export type PlannerOperation =
    | ({
          type: 'task_create';
          uid: string;
          expected_absent: true;
      } & TaskFields & { name: string })
    | ({
          type: 'task_update';
          uid: string;
          expected_revision: number;
      } & TaskFields)
    | {
          type: 'task_lifecycle';
          uid: string;
          expected_revision: number;
          action: 'archive' | 'reactivate' | 'set_state';
          state?: 'open' | 'waiting' | 'done' | 'cancelled';
      }
    | ({
          type: 'recurrence_change';
          task_uid: string;
          expected_revision: number;
          action: 'set' | 'stop';
      } & RecurrenceFields)
    | {
          type: 'occurrence_complete';
          task_uid: string;
          expected_revision: number;
          occurrence_local_date: string;
      }
    | {
          type: 'inbox_capture';
          uid: string;
          title: string;
          content: string;
      }
    | ({
          type: 'scope_create';
          scope_type: 'project' | 'goal' | 'area';
          uid: string;
          expected_absent: true;
      } & ScopeCreateFields)
    | ({
          type: 'scope_update';
          scope_type: 'project' | 'goal' | 'area';
          uid: string;
          expected_etag: string;
      } & ScopeFields)
    | {
          type: 'scope_lifecycle';
          scope_type: 'project' | 'goal' | 'area';
          uid: string;
          expected_etag: string;
          action: 'archive' | 'reactivate';
      }
    | {
          type: 'block_create';
          uid: string;
          task_uid: string;
          kind: 'task' | 'fixed_event' | 'rest';
          start_at: string;
          end_at: string;
          lock_policy: 'flexible' | 'protected' | 'locked';
          notification_mode?: 'default' | 'muted';
          notification_lead_minutes?: number;
          occurrence_local_date?: string;
          expected_absent: true;
      }
    | {
          type: 'block_move' | 'block_resize';
          uid: string;
          expected_version: number;
          start_at: string;
          end_at: string;
          notification_lead_minutes?: number;
      }
    | {
          type: 'block_cancel' | 'block_restore';
          uid: string;
          expected_version: number;
      }
    | {
          type: 'block_outcome';
          uid: string;
          expected_version: number;
          outcome: 'done' | 'not_done' | null;
      }
    | {
          type: 'block_notification';
          uid: string;
          expected_version: number;
          notification_mode: 'default' | 'muted';
          notification_lead_minutes?: number;
      }
    | {
          type: 'block_lock_change';
          uid: string;
          expected_version: number;
          lock_policy: 'flexible' | 'protected' | 'locked';
          manual_unlock_confirmed?: true;
      }
    | {
          type: 'day_constraints';
          expected_settings_etag: string;
          timezone?: string;
          weekly_availability?: Record<string, Array<[string, string]>>;
          default_max_load_minutes?: number;
          today_override?: TodayOverrideInput | null;
      }
    | {
          type: 'planning_settings';
          expected_settings_etag: string;
          area_balance_targets?: Record<string, unknown>;
          goal_cadences?: Record<string, unknown>;
          weekly_rhythm?: RhythmWindow[];
          active_mode?: DatedMode | null;
      }
    | {
          type: 'agreement_ensure';
          expected_settings_etag: string;
          expected_pointer_absent: true;
          note_uid: string;
          initial_content: string;
      }
    | {
          type: 'agreement_update';
          note_uid: string;
          expected_note_etag: string;
          content: string;
      };
export type PlannerEffectTarget =
    | 'task'
    | 'project'
    | 'goal'
    | 'area'
    | 'schedule_block'
    | 'settings'
    | 'agreement'
    | 'recurring_occurrence'
    | 'inbox_item';
export interface PlannerEffect {
    type: string;
    target_type: PlannerEffectTarget;
    uid: string;
    before: Readonly<Record<string, unknown>> | null;
    after: Readonly<Record<string, unknown>> | null;
    [key: string]: unknown;
}
export interface PlannerPreview {
    preview_hash: string;
    impact_hash: string | null;
    summary: { operation_count: number; effect_count: number };
    protected_options: Record<
        string,
        { expected_version: number; choices: ReadonlyArray<'keep' | 'cancel'> }
    >;
    normalized_effects: PlannerEffect[];
    effects?: PlannerEffect[];
}
export interface PlannerApplyResult {
    contract_version: 1;
    request_id: string;
    effects: PlannerEffect[];
    context_etag: string | null;
}

export class PlannerHttpError extends Error {
    readonly status: number;
    readonly code: string;
    readonly details: unknown;
    constructor(
        status: number,
        code: string,
        message: string,
        details?: unknown
    ) {
        super(message);
        this.name = 'PlannerHttpError';
        this.status = status;
        this.code = code;
        this.details = details;
        Object.setPrototypeOf(this, new.target.prototype);
        Object.freeze(this);
    }
}
export const isPlannerConflict = (value: unknown): value is PlannerHttpError =>
    value instanceof PlannerHttpError &&
    (value.status === 409 || value.status === 412);
export async function recoverPlannerConflict(input: {
    error: unknown;
    rollback(): void;
    refetch(): Promise<void>;
    onConflict(error: PlannerHttpError): void;
}): Promise<boolean> {
    if (!isPlannerConflict(input.error)) return false;
    input.rollback();
    await input.refetch();
    input.onConflict(input.error);
    return true;
}
export type DeepReadonly<T> = T extends (...args: any[]) => any
    ? T
    : T extends readonly (infer U)[]
      ? readonly DeepReadonly<U>[]
      : T extends object
        ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
        : T;
export const deepFreezePlannerValue = <T>(input: T): DeepReadonly<T> => {
    if (input && typeof input === 'object' && !Object.isFrozen(input)) {
        for (const value of Object.values(input as Record<string, unknown>))
            deepFreezePlannerValue(value);
        Object.freeze(input);
    }
    return input as DeepReadonly<T>;
};
export interface PreparedPlannerAttempt {
    readonly changes: DeepReadonly<PlannerOperation[]>;
    readonly context: DeepReadonly<ContextSeal> | undefined;
    readonly preview: DeepReadonly<PlannerPreview>;
    readonly idempotencyKey: string;
}
const assertMutationCasValues = (changes: PlannerOperation[]) => {
    if (!Array.isArray(changes)) throw new Error('PLANNER_CAS_INVALID');
    for (const operation of changes)
        for (const field of ['expected_revision', 'expected_version'] as const)
            if (Object.prototype.hasOwnProperty.call(operation, field)) {
                const value = (operation as unknown as Record<string, unknown>)[
                    field
                ];
                if (
                    typeof value !== 'number' ||
                    !Number.isSafeInteger(value) ||
                    value < 1 ||
                    value >= Number.MAX_SAFE_INTEGER
                )
                    throw new Error('PLANNER_CAS_INVALID');
            }
};
export async function preparePlannerAttempt(
    input: { changes: PlannerOperation[]; context?: ContextSeal },
    deps: {
        preview(input: {
            changes: PlannerOperation[];
            context?: ContextSeal;
        }): Promise<PlannerPreview>;
        newRequestId(): string;
    } = {
        preview: previewPlannerChanges,
        newRequestId: () => crypto.randomUUID(),
    }
): Promise<PreparedPlannerAttempt> {
    assertMutationCasValues(input.changes);
    const changes = deepFreezePlannerValue(structuredClone(input.changes)),
        context =
            input.context === undefined
                ? undefined
                : deepFreezePlannerValue(structuredClone(input.context));
    const preview = await deps.preview({
        changes: changes as PlannerOperation[],
        context: context as ContextSeal | undefined,
    });
    return deepFreezePlannerValue({
        changes,
        context,
        preview: deepFreezePlannerValue(structuredClone(preview)),
        idempotencyKey: deps.newRequestId(),
    });
}
const rawSortedKeys = (value: Readonly<Record<string, unknown>>) =>
    Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
const sealedApplyChoices = new WeakMap<
    PreparedPlannerAttempt,
    DeepReadonly<Record<string, 'keep' | 'cancel'>>
>();
export async function applyPreparedPlannerAttempt(
    attempt: PreparedPlannerAttempt,
    protectedChoices: Record<string, 'keep' | 'cancel'>,
    deps: { apply: typeof applyPlannerChanges } = { apply: applyPlannerChanges }
): Promise<PlannerApplyResult> {
    if (
        JSON.stringify(rawSortedKeys(attempt.preview.protected_options)) !==
        JSON.stringify(rawSortedKeys(protectedChoices))
    )
        throw new Error('PROTECTED_CHOICES_INCOMPLETE');
    let sealed = sealedApplyChoices.get(attempt);
    if (!sealed) {
        sealed = deepFreezePlannerValue(structuredClone(protectedChoices));
        sealedApplyChoices.set(attempt, sealed);
    }
    return deps.apply({
        changes: attempt.changes as PlannerOperation[],
        context: attempt.context as ContextSeal | undefined,
        previewHash: attempt.preview.preview_hash,
        impactHash: attempt.preview.impact_hash,
        protectedChoices: sealed as Record<string, 'keep' | 'cancel'>,
        idempotencyKey: attempt.idempotencyKey,
    });
}
async function parse<T>(response: Response): Promise<T> {
    const raw = await response.text();
    let body: unknown = {};
    try {
        body = raw === '' ? {} : JSON.parse(raw);
    } catch {
        body = {};
    }
    if (!response.ok) {
        const error = body as {
            code?: unknown;
            message?: unknown;
            error?: unknown;
            details?: unknown;
        };
        const code =
            typeof error.code === 'string' ? error.code : 'PLANNER_HTTP_ERROR';
        const message =
            typeof error.message === 'string'
                ? error.message
                : typeof error.error === 'string'
                  ? error.error
                  : code;
        throw new PlannerHttpError(
            response.status,
            code,
            message,
            error.details
        );
    }
    return body as T;
}
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
function hydrateSettings(
    value: PlannerContextEnvelope['settings']
): PlannerContextEnvelope['settings'] {
    const life =
        value.life_planner ??
        ({} as PlannerContextEnvelope['settings']['life_planner']);
    return {
        ...value,
        timezone: value.timezone?.trim() || 'UTC',
        life_planner: {
            agreements_note_uid: life.agreements_note_uid ?? null,
            weekly_availability: Object.fromEntries(
                DAYS.map((day) => [day, life.weekly_availability?.[day] ?? []])
            ) as PlannerContextEnvelope['settings']['life_planner']['weekly_availability'],
            default_max_load_minutes: life.default_max_load_minutes ?? 0,
            today_override: life.today_override ?? null,
            weekly_rhythm: life.weekly_rhythm ?? [],
            active_mode: life.active_mode ?? null,
            area_balance_targets: life.area_balance_targets ?? {},
            goal_cadences: life.goal_cadences ?? {},
        },
    };
}
function wireBase(changes: PlannerOperation[], context?: ContextSeal) {
    assertMutationCasValues(changes);
    if (changes.length > 1 && !context)
        throw new Error('PLANNER_CONTEXT_REQUIRED_FOR_MULTI_OPERATION');
    return {
        contract_version: 1 as const,
        operations: changes,
        context_from: context?.from ?? null,
        context_to: context?.to ?? null,
        context_etag: context?.context_etag ?? null,
    };
}
export interface PlannerContextScopeLookup {
    type: 'project' | 'goal' | 'area';
    uid: string;
    archived: boolean;
}
export async function getPlannerContext(
    input: {
        withBacklog?: boolean;
        backlogCursor?: number;
        from: string;
        to: string;
        includeArchived?: false;
        scope?: PlannerContextScopeLookup;
    },
    expectedOwnerUid?: string
): Promise<PlannerContextEnvelope> {
    const query = new URLSearchParams({ from: input.from, to: input.to });
    if (input.backlogCursor !== undefined)
        query.set('query', 'backlog:' + input.backlogCursor);
    if (input.scope) {
        if (
            typeof input.scope.uid !== 'string' ||
            input.scope.uid.length < 1 ||
            input.scope.uid.length > 255
        )
            throw new Error('PLANNER_SCOPE_UID_REQUIRED');
        query.set('scope_type', input.scope.type);
        query.set('scope_uid', input.scope.uid);
        query.set('include_archived', String(input.scope.archived));
    } else query.set('include_archived', 'false');
    assertPlannerOwner(expectedOwnerUid);
    const response = await fetch(
        getApiPath(`planner/context?${query.toString()}`),
        { credentials: 'include', headers: getDefaultHeaders() }
    );
    assertPlannerOwner(expectedOwnerUid);
    const body = await parse<Omit<PlannerContextEnvelope, 'etag'>>(response);
    assertPlannerOwner(expectedOwnerUid);
    const etag = response.headers.get('etag');
    if (etag !== `"context:${body.context_etag}"`)
        throw new PlannerHttpError(
            502,
            'CONTEXT_ETAG_MISMATCH',
            'Context header and body differ'
        );
    const base = { ...body, settings: hydrateSettings(body.settings), etag };
    return input.withBacklog && base.backlog_paged
        ? loadTaskInventory(base, expectedOwnerUid ?? getCurrentUser()?.uid)
        : base;
}

// Keep the original calendar seal. Only the read model gets extra task rows.
// Editing uses the target task's own revision and a fresh server preview.
async function loadTaskInventory(
    base: PlannerContextEnvelope,
    owner?: string
): Promise<PlannerContextEnvelope> {
    if (!owner) throw new Error('PLANNER_OWNER_REQUIRED');
    const tasks = new Map(base.tasks.map((t) => [t.uid, t]));
    const free = new Set<string>();
    let cursor = 0;
    for (;;) {
        const part = await getPlannerContext(
            { from: base.from, to: base.to, backlogCursor: cursor },
            owner
        );
        const page = part.backlog_page;
        if (
            !page ||
            part.settings.timezone !== base.settings.timezone ||
            part.from !== base.from ||
            part.to !== base.to ||
            part.agreement?.etag !== base.agreement?.etag ||
            (page.next_cursor !== null &&
                (!Number.isSafeInteger(page.next_cursor) ||
                    page.next_cursor <= cursor))
        )
            throw new Error('Данные изменились. Обнови список задач.');
        for (const t of part.tasks) if (!tasks.has(t.uid)) tasks.set(t.uid, t);
        for (const uid of page.free_uids) free.add(uid);
        if (page.next_cursor === null) break;
        cursor = page.next_cursor;
    }
    assertPlannerOwner(owner);
    return { ...base, tasks: [...tasks.values()], availableBacklog: [...free] };
}
export function plannerImpactLabels(
    context: PlannerContextEnvelope
): Record<string, string> {
    const time = new Intl.DateTimeFormat(undefined, {
        timeZone: context.settings.timezone,
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
    });
    return Object.fromEntries([
        ...context.tasks.map((row) => [row.uid, row.name] as const),
        ...context.projects.map((row) => [row.uid, row.name] as const),
        ...context.goals.map((row) => [row.uid, row.title] as const),
        ...context.areas.map((row) => [row.uid, row.name] as const),
        ...context.blocks.map(
            (row) =>
                [
                    row.uid,
                    `${row.task?.name ?? (row.kind === 'rest' ? 'Rest' : 'Fixed event')} · ${time.format(new Date(row.start_at))} · ${row.lock_policy}`,
                ] as const
        ),
    ]);
}
export async function previewPlannerChanges(
    input: {
        changes: PlannerOperation[];
        context?: ContextSeal;
    },
    expectedOwnerUid?: string
): Promise<PlannerPreview> {
    const base = wireBase(input.changes, input.context);
    assertPlannerOwner(expectedOwnerUid);
    const headers = await getPostHeadersWithCsrf();
    assertPlannerOwner(expectedOwnerUid);
    const response = await fetch(getApiPath('planner/changes/preview'), {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify(base),
    });
    assertPlannerOwner(expectedOwnerUid);
    const parsed = await parse<PlannerPreview>(response);
    assertPlannerOwner(expectedOwnerUid);
    return parsed;
}
export async function applyPlannerChanges(
    input: {
        changes: PlannerOperation[];
        context?: ContextSeal;
        previewHash: string;
        impactHash: string | null;
        protectedChoices: Record<string, 'keep' | 'cancel'>;
        idempotencyKey: string;
    },
    expectedOwnerUid?: string
): Promise<PlannerApplyResult> {
    const base = wireBase(input.changes, input.context);
    assertPlannerOwner(expectedOwnerUid);
    const headers = await getPostHeadersWithCsrf();
    assertPlannerOwner(expectedOwnerUid);
    headers['Idempotency-Key'] = input.idempotencyKey;
    const body = {
        ...base,
        preview_hash: input.previewHash,
        impact_hash: input.impactHash,
        protected_choices: input.protectedChoices,
    };
    const response = await fetch(getApiPath('planner/changes/apply'), {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify(body),
    });
    assertPlannerOwner(expectedOwnerUid);
    const parsed = await parse<PlannerApplyResult>(response);
    assertPlannerOwner(expectedOwnerUid);
    return parsed;
}
