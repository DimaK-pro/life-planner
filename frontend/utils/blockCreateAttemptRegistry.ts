import type { ScheduleBlock } from '../entities/ScheduleBlock';
import type { ContextSeal } from '../entities/PlannerContext';
import {
    PlannerHttpError,
    applyPlannerChanges,
    applyPreparedPlannerAttempt,
    isPlannerConflict,
    preparePlannerAttempt,
    previewPlannerChanges,
    type PlannerApplyResult,
    type PlannerOperation,
    type PreparedPlannerAttempt,
} from './plannerService';
import { ownerLocalDate, type LocalDisambiguation } from './ownerTime';
import { getCurrentUser } from './userUtils';
export type BlockCreateKind = 'task' | 'fixed_event' | 'rest';
export type BlockCreateAttemptPhase =
    | 'preparing'
    | 'ready'
    | 'applying'
    | 'ambiguous'
    | 'committed-reload'
    | 'definitive-reload';
export interface BlockCreateDraft {
    uid: string;
    initialDate: string;
    ownerTimezone: string;
    context: ContextSeal;
    kind: BlockCreateKind;
    taskUid: string;
    occurrenceLocalDate?: string;
    startLocal: string;
    endLocal: string;
    startAt: string;
    endAt: string;
    lockPolicy: 'flexible' | 'protected' | 'locked';
    startDisambiguation: LocalDisambiguation;
    endDisambiguation: LocalDisambiguation;
}
interface Entry {
    attemptId: string;
    ownerUid: string;
    draft: Readonly<BlockCreateDraft>;
    phase: BlockCreateAttemptPhase;
    prepared?: PreparedPlannerAttempt;
    choices: Record<string, 'keep' | 'cancel'>;
    sealedChoices?: Readonly<Record<string, 'keep' | 'cancel'>>;
    preparePromise?: Promise<PreparedPlannerAttempt>;
    applyPromise?: Promise<PlannerApplyResult>;
    recoveryPromise?: Promise<BlockCreateRecovery>;
    receipt?: PlannerApplyResult;
    error?: unknown;
    dispatched: boolean;
    collisionBeforeApply: boolean;
}
export interface BlockCreateAttemptView {
    attemptId: string;
    draft: Readonly<BlockCreateDraft>;
    phase: BlockCreateAttemptPhase;
    prepared: PreparedPlannerAttempt | null;
    choices: Readonly<Record<string, 'keep' | 'cancel'>>;
    dispatched: boolean;
    collisionBeforeApply: boolean;
    message: string | null;
}
export interface BlockCreateAttemptSnapshot {
    version: number;
    ownerUid: string | null;
    entry: BlockCreateAttemptView | null;
}
export type BlockCreateRecovery =
    | { kind: 'committed' | 'existing-occurrence'; block: ScheduleBlock }
    | {
          kind: 'preview-collision' | 'preview-stale' | 'definitive-no-commit';
          draft: Readonly<BlockCreateDraft>;
      };
export class BlockCreateAttemptLocked extends Error {
    constructor() {
        super('BLOCK_CREATE_ATTEMPT_LOCKED');
        this.name = 'BlockCreateAttemptLocked';
    }
}
const entries = new Map<string, Entry>(),
    listeners = new Map<string, Set<() => void>>(),
    snapshots = new Map<string, BlockCreateAttemptSnapshot>();
let version = 0;
const EMPTY = Object.freeze({
    version: 0,
    ownerUid: null,
    entry: null,
}) as BlockCreateAttemptSnapshot;
const message = (entry: Entry) =>
    entry.error instanceof Error
        ? entry.error.message
        : entry.phase === 'ambiguous'
          ? 'Block create outcome is unknown. Retry uses the exact UID, context, choices, and idempotency key.'
          : entry.phase === 'committed-reload'
            ? 'Block committed. Reload its exact UID before closing.'
            : entry.phase === 'definitive-reload'
              ? 'Calendar changed. Authoritative reload is required before this attempt may be released.'
              : null;
const view = (entry: Entry): BlockCreateAttemptView =>
    Object.freeze({
        attemptId: entry.attemptId,
        draft: entry.draft,
        phase: entry.phase,
        prepared: entry.prepared ?? null,
        choices: Object.freeze({ ...entry.choices }),
        dispatched: entry.dispatched,
        collisionBeforeApply: entry.collisionBeforeApply,
        message: message(entry),
    });
const snapshotFor = (ownerUid: string | null): BlockCreateAttemptSnapshot => {
    if (!ownerUid) return EMPTY;
    let current = snapshots.get(ownerUid);
    if (!current) {
        current = Object.freeze({ version, ownerUid, entry: null });
        snapshots.set(ownerUid, current);
    }
    return current;
};
const emit = (ownerUid: string) => {
    version++;
    const next = Object.freeze({
        version,
        ownerUid,
        entry: entries.has(ownerUid) ? view(entries.get(ownerUid)!) : null,
    });
    snapshots.set(ownerUid, next);
    for (const listener of listeners.get(ownerUid) ?? []) listener();
};
const clear = (entry: Entry) => {
    if (entries.get(entry.ownerUid) === entry) {
        entries.delete(entry.ownerUid);
        emit(entry.ownerUid);
    }
};
const operation = (draft: Readonly<BlockCreateDraft>): PlannerOperation => ({
    type: 'block_create',
    uid: draft.uid,
    task_uid: draft.taskUid,
    kind: draft.kind,
    start_at: draft.startAt,
    end_at: draft.endAt,
    lock_policy: draft.lockPolicy,
    notification_mode: 'default',
    expected_absent: true,
    ...(draft.occurrenceLocalDate
        ? { occurrence_local_date: draft.occurrenceLocalDate }
        : {}),
});
const same = (left: Readonly<BlockCreateDraft>, right: BlockCreateDraft) =>
        JSON.stringify(left) === JSON.stringify(right),
    keys = (value: Readonly<Record<string, unknown>>) =>
        Object.keys(value).sort(),
    sameKeys = (
        left: Readonly<Record<string, unknown>>,
        right: Readonly<Record<string, unknown>>
    ) => JSON.stringify(keys(left)) === JSON.stringify(keys(right));
const recoveryDate = (draft: Readonly<BlockCreateDraft>) => {
    const value = draft.startLocal.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value))
        throw new Error('BLOCK_CREATE_RECOVERY_DATE_REQUIRED');
    return value;
};
const previewUidCollision = (caught: unknown) =>
        caught instanceof PlannerHttpError &&
        caught.status === 409 &&
        caught.code === 'BLOCK_UID_EXISTS',
    definitiveApplyFailure = (caught: unknown) =>
        caught instanceof PlannerHttpError &&
        caught.status >= 400 &&
        caught.status < 500 &&
        caught.status !== 408;
const assertBlockCreateOwner = (ownerUid: string) => {
        if (getCurrentUser()?.uid !== ownerUid)
            throw new Error('BLOCK_CREATE_OWNER_CHANGED');
    },
    ownerChanged = (caught: unknown) =>
        caught instanceof Error &&
        (caught.message === 'BLOCK_CREATE_OWNER_CHANGED' ||
            caught.name === 'PlannerOwnerChanged' ||
            caught.message === 'PLANNER_OWNER_CHANGED');
export const subscribeBlockCreateAttempts = (
    ownerUid: string,
    listener: () => void
) => {
    let set = listeners.get(ownerUid);
    if (!set) {
        set = new Set();
        listeners.set(ownerUid, set);
    }
    set.add(listener);
    return () => {
        set!.delete(listener);
        if (set!.size === 0) listeners.delete(ownerUid);
    };
};
export const getBlockCreateAttemptSnapshot = (ownerUid: string | null) =>
    snapshotFor(ownerUid);
export const __resetBlockCreateAttemptsForTests = () => {
    entries.clear();
    snapshots.clear();
    version++;
    for (const [, set] of listeners) for (const listener of set) listener();
};
const prepareBlockCreateEntry = (
    entry: Entry
): Promise<PreparedPlannerAttempt> => {
    assertBlockCreateOwner(entry.ownerUid);
    if (entry.preparePromise) return entry.preparePromise;
    const pending = preparePlannerAttempt(
        {
            changes: [operation(entry.draft)],
            context: entry.draft.context as ContextSeal,
        },
        {
            preview: (request) =>
                previewPlannerChanges(request, entry.ownerUid),
            newRequestId: () => crypto.randomUUID(),
        }
    ).then(
        (prepared) => {
            if (entries.get(entry.ownerUid) === entry) {
                entry.prepared = prepared;
                entry.phase = 'ready';
                entry.error = undefined;
                emit(entry.ownerUid);
            }
            assertBlockCreateOwner(entry.ownerUid);
            return prepared;
        },
        (caught) => {
            if (entries.get(entry.ownerUid) === entry) {
                if (isPlannerConflict(caught)) {
                    entry.phase = 'definitive-reload';
                    entry.collisionBeforeApply = previewUidCollision(caught);
                    entry.error = caught;
                    emit(entry.ownerUid);
                } else if (ownerChanged(caught)) {
                    entry.phase = entry.prepared ? 'ready' : 'preparing';
                    entry.error = caught;
                    emit(entry.ownerUid);
                } else clear(entry);
            }
            throw caught;
        }
    );
    entry.preparePromise = pending;
    void pending
        .finally(() => {
            if (entry.preparePromise === pending)
                entry.preparePromise = undefined;
        })
        .catch(() => undefined);
    return pending;
};
export function beginBlockCreateAttempt(
    ownerUid: string,
    draft: BlockCreateDraft
): Promise<PreparedPlannerAttempt> {
    if (!ownerUid || !draft.uid || !draft.taskUid)
        throw new Error('BLOCK_CREATE_OWNER_TARGET_REQUIRED');
    assertBlockCreateOwner(ownerUid);
    const existing = entries.get(ownerUid);
    if (existing) {
        if (!same(existing.draft, draft)) throw new BlockCreateAttemptLocked();
        if (existing.phase === 'preparing')
            return prepareBlockCreateEntry(existing);
        if (existing.phase === 'ready' && existing.prepared)
            return Promise.resolve(existing.prepared);
        throw new BlockCreateAttemptLocked();
    }
    const captured = Object.freeze(
            structuredClone(draft)
        ) as Readonly<BlockCreateDraft>,
        entry: Entry = {
            attemptId: crypto.randomUUID(),
            ownerUid,
            draft: captured,
            phase: 'preparing',
            choices: {},
            dispatched: false,
            collisionBeforeApply: false,
        };
    entries.set(ownerUid, entry);
    emit(ownerUid);
    return prepareBlockCreateEntry(entry);
}
export function setBlockCreateChoice(
    ownerUid: string,
    uid: string,
    value: 'keep' | 'cancel'
) {
    assertBlockCreateOwner(ownerUid);
    const entry = entries.get(ownerUid);
    if (
        !entry ||
        entry.phase !== 'ready' ||
        !entry.prepared ||
        entry.dispatched
    )
        throw new BlockCreateAttemptLocked();
    if (
        !Object.prototype.hasOwnProperty.call(
            entry.prepared.preview.protected_options,
            uid
        )
    )
        throw new Error('BLOCK_CREATE_CHOICE_UNKNOWN');
    entry.choices = { ...entry.choices, [uid]: value };
    emit(ownerUid);
}
export function discardBlockCreateAttempt(ownerUid: string): boolean {
    assertBlockCreateOwner(ownerUid);
    const entry = entries.get(ownerUid);
    if (!entry) return true;
    if (
        entry.dispatched ||
        entry.phase === 'definitive-reload' ||
        entry.phase === 'committed-reload'
    )
        return false;
    if (entry.phase === 'preparing' || entry.phase === 'ready') {
        clear(entry);
        return true;
    }
    return false;
}
export function applyBlockCreateAttempt(
    ownerUid: string
): Promise<PlannerApplyResult> {
    assertBlockCreateOwner(ownerUid);
    const entry = entries.get(ownerUid);
    if (!entry || !entry.prepared) throw new BlockCreateAttemptLocked();
    if (entry.applyPromise) return entry.applyPromise;
    if (entry.phase !== 'ready' && entry.phase !== 'ambiguous')
        throw new BlockCreateAttemptLocked();
    if (!entry.sealedChoices) {
        if (!sameKeys(entry.prepared.preview.protected_options, entry.choices))
            return Promise.reject(new Error('PROTECTED_CHOICES_INCOMPLETE'));
        entry.sealedChoices = Object.freeze(structuredClone(entry.choices));
    }
    const frozen = entry.prepared,
        sealed = entry.sealedChoices as Record<string, 'keep' | 'cancel'>;
    entry.dispatched = true;
    entry.phase = 'applying';
    entry.error = undefined;
    emit(ownerUid);
    const pending = applyPreparedPlannerAttempt(frozen, sealed, {
        apply: (request) => applyPlannerChanges(request, ownerUid),
    }).then(
        (receipt) => {
            if (entries.get(ownerUid) === entry) {
                entry.receipt = receipt;
                entry.phase = 'committed-reload';
                entry.error = undefined;
                emit(ownerUid);
            }
            assertBlockCreateOwner(ownerUid);
            return receipt;
        },
        (caught) => {
            if (entries.get(ownerUid) === entry) {
                entry.error = caught;
                entry.phase = definitiveApplyFailure(caught)
                    ? 'definitive-reload'
                    : 'ambiguous';
                entry.collisionBeforeApply = false;
                emit(ownerUid);
            }
            throw caught;
        }
    );
    entry.applyPromise = pending;
    void pending
        .finally(() => {
            if (entry.applyPromise === pending) entry.applyPromise = undefined;
        })
        .catch(() => undefined);
    return pending;
}
export function recoverBlockCreateAttempt(
    ownerUid: string,
    reload: (
        uid: string,
        startLocalDate: string
    ) => Promise<ScheduleBlock | null>
): Promise<BlockCreateRecovery | null> {
    assertBlockCreateOwner(ownerUid);
    const entry = entries.get(ownerUid);
    if (!entry) return Promise.resolve(null);
    if (entry.recoveryPromise) return entry.recoveryPromise;
    const pending = (async (): Promise<BlockCreateRecovery> => {
        try {
            if (entry.phase === 'ambiguous') {
                await applyBlockCreateAttempt(ownerUid);
                assertBlockCreateOwner(ownerUid);
            }
            if (entry.phase === 'committed-reload') {
                assertBlockCreateOwner(ownerUid);
                const exact = await reload(
                    entry.draft.uid,
                    recoveryDate(entry.draft)
                );
                assertBlockCreateOwner(ownerUid);
                if (!exact || exact.uid !== entry.draft.uid)
                    throw new Error('BLOCK_CREATE_COMMITTED_TARGET_MISSING');
                clear(entry);
                return { kind: 'committed', block: exact };
            }
            if (entry.phase === 'definitive-reload') {
                assertBlockCreateOwner(ownerUid);
                if (
                    entry.error instanceof PlannerHttpError &&
                    entry.error.code === 'OCCURRENCE_ALREADY_MATERIALIZED'
                ) {
                    const details = entry.error.details as {
                        existing_block_uid?: string;
                        existing_start_at?: string;
                    } | null;
                    if (
                        details?.existing_block_uid &&
                        details.existing_start_at
                    ) {
                        const date = ownerLocalDate(
                            new Date(details.existing_start_at),
                            entry.draft.ownerTimezone
                        );
                        const block = await reload(
                            details.existing_block_uid,
                            date
                        );
                        assertBlockCreateOwner(ownerUid);
                        if (block) {
                            clear(entry);
                            return { kind: 'existing-occurrence', block };
                        }
                    }
                }
                await reload(entry.draft.uid, recoveryDate(entry.draft));
                assertBlockCreateOwner(ownerUid);
                const retained = entry.draft,
                    beforeDispatch = !entry.dispatched,
                    collision = entry.collisionBeforeApply;
                clear(entry);
                if (beforeDispatch && collision)
                    return {
                        kind: 'preview-collision',
                        draft: Object.freeze({
                            ...retained,
                            uid: crypto.randomUUID(),
                        }),
                    };
                if (beforeDispatch)
                    return { kind: 'preview-stale', draft: retained };
                return { kind: 'definitive-no-commit', draft: retained };
            }
            throw new BlockCreateAttemptLocked();
        } catch (caught) {
            if (entries.get(ownerUid) === entry) {
                entry.error = caught;
                emit(ownerUid);
            }
            throw caught;
        }
    })();
    entry.recoveryPromise = pending;
    void pending
        .finally(() => {
            if (entry.recoveryPromise === pending)
                entry.recoveryPromise = undefined;
        })
        .catch(() => undefined);
    return pending;
}
