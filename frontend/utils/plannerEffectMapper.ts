import type { Task } from '../entities/Task';
import type { Project } from '../entities/Project';
import type { Goal } from '../entities/Goal';
import type { Area } from '../entities/Area';
import type { PlannerAgreement } from '../entities/PlannerContext';
import {
    getStatusString,
    type TaskStatusString,
} from '../constants/taskStatus';
import type {
    PlannerApplyResult,
    PlannerEffect,
    PlannerEffectTarget,
} from './plannerService';

type NativeScope = Project | Goal | Area;
// Native entity declarations are extended by Task 2; validate server fields here.
type PlannerNativeTask = Task & { planner_revision?: unknown; etag?: unknown };
const record = (value: unknown): Readonly<Record<string, unknown>> => {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new Error('PLANNER_EFFECT_AFTER_MISSING');
    return value as Readonly<Record<string, unknown>>;
};
const text = (value: unknown, code: string): string => {
    if (typeof value !== 'string' || value.length === 0) throw new Error(code);
    return value;
};
const integer = (value: unknown, code: string): number => {
    if (!Number.isSafeInteger(value)) throw new Error(code);
    return value as number;
};
const PUBLIC_STATE_TO_NATIVE = Object.freeze({
    open: 'not_started',
    waiting: 'waiting',
    done: 'done',
    cancelled: 'cancelled',
} as const);
const NATIVE_STATUSES = new Set<TaskStatusString>([
    'not_started',
    'in_progress',
    'done',
    'archived',
    'waiting',
    'cancelled',
    'planned',
]);
function nativeStatus(value: unknown, code: string): TaskStatusString {
    if (
        typeof value === 'number' &&
        Number.isInteger(value) &&
        value >= 0 &&
        value <= 6
    )
        return getStatusString(value);
    if (
        typeof value === 'string' &&
        NATIVE_STATUSES.has(value as TaskStatusString)
    )
        return value as TaskStatusString;
    if (
        typeof value === 'string' &&
        Object.prototype.hasOwnProperty.call(PUBLIC_STATE_TO_NATIVE, value)
    )
        return PUBLIC_STATE_TO_NATIVE[
            value as keyof typeof PUBLIC_STATE_TO_NATIVE
        ];
    throw new Error(code);
}
const TASK_ETAG = /^"task:[0-9a-f]{64}:([1-9]\d*)"$/;
function authoritativeTaskEtag(value: unknown, revision: number): string {
    const etag = text(value, 'TASK_REFETCH_ETAG_MISSING'),
        match = TASK_ETAG.exec(etag);
    if (!match || match[1] !== String(revision))
        throw new Error('TASK_REFETCH_ETAG_INVALID');
    return etag;
}
export function terminalEffect(
    result: PlannerApplyResult,
    target: PlannerEffectTarget,
    uid: string,
    types: readonly string[]
): PlannerEffect {
    if (result.contract_version !== 1 || !Array.isArray(result.effects))
        throw new Error('PLANNER_APPLY_RESULT_INVALID');
    const matches = result.effects.filter(
        (effect) =>
            effect.target_type === target &&
            effect.uid === uid &&
            types.includes(effect.type)
    );
    if (matches.length !== 1)
        throw new Error(
            matches.length === 0
                ? 'PLANNER_EFFECT_MISSING'
                : 'PLANNER_EFFECT_AMBIGUOUS'
        );
    record(matches[0].after);
    return matches[0];
}
export async function materializeTaskEffect(input: {
    result: PlannerApplyResult;
    uid: string;
    types: readonly string[];
    expectedRevision: number | null;
    expectedTerminalRevision?: number;
    current: readonly Task[];
    read(uid: string): Promise<Task>;
}): Promise<Task & { planner_revision: number; etag: string }> {
    const effect = terminalEffect(input.result, 'task', input.uid, input.types),
        after = record(effect.after);
    const current = input.current.find((row) => row.uid === input.uid);
    if (
        input.expectedRevision === null
            ? current !== undefined
            : !current ||
              (current as PlannerNativeTask).planner_revision !==
                  input.expectedRevision
    )
        throw new Error('TASK_CLIENT_CAS_FAILED');
    const authoritative = (await input.read(input.uid)) as PlannerNativeTask;
    if (authoritative.uid !== input.uid)
        throw new Error('TASK_REFETCH_UID_MISMATCH');
    const revision = integer(
        authoritative.planner_revision,
        'TASK_REFETCH_REVISION_MISSING'
    );
    const expectedNext =
        input.expectedTerminalRevision ??
        (input.expectedRevision === null ? 1 : input.expectedRevision + 1);
    if (
        !Number.isSafeInteger(expectedNext) ||
        expectedNext < 1 ||
        (input.expectedRevision !== null &&
            expectedNext <= input.expectedRevision)
    )
        throw new Error('TASK_TERMINAL_REVISION_INVALID');
    if (revision !== expectedNext) throw new Error('TASK_REFETCH_CAS_FAILED');
    if (
        after.planner_revision !== undefined &&
        integer(after.planner_revision, 'TASK_EFFECT_REVISION_INVALID') !==
            revision
    )
        throw new Error('TASK_EFFECT_REVISION_MISMATCH');
    const status = nativeStatus(
        authoritative.status,
        'TASK_REFETCH_STATUS_INVALID'
    );
    if (
        after.status !== undefined &&
        nativeStatus(after.status, 'TASK_EFFECT_STATUS_INVALID') !== status
    )
        throw new Error('TASK_EFFECT_STATUS_MISMATCH');
    if (
        after.state !== undefined &&
        nativeStatus(after.state, 'TASK_EFFECT_STATE_INVALID') !== status
    )
        throw new Error('TASK_EFFECT_STATE_MISMATCH');
    const etag = authoritativeTaskEtag(authoritative.etag, revision);
    return { ...authoritative, status, planner_revision: revision, etag };
}
export async function materializeScopeEffect<T extends NativeScope>(input: {
    result: PlannerApplyResult;
    target: 'project' | 'goal' | 'area';
    uid: string;
    types: readonly string[];
    expectedEtag: string | null;
    current: readonly T[];
    read(uid: string): Promise<T>;
}): Promise<T> {
    const effect = terminalEffect(
            input.result,
            input.target,
            input.uid,
            input.types
        ),
        after = record(effect.after);
    const current = input.current.find((row) => row.uid === input.uid),
        currentEtag =
            current && 'scope_etag' in current
                ? (current as T & { scope_etag?: string }).scope_etag
                : undefined;
    if (
        input.expectedEtag === null
            ? current !== undefined
            : !current || currentEtag !== input.expectedEtag
    )
        throw new Error('SCOPE_CLIENT_CAS_FAILED');
    const authoritative = await input.read(input.uid);
    if (authoritative.uid !== input.uid)
        throw new Error('SCOPE_REFETCH_UID_MISMATCH');
    const scope_etag = text(after.etag, 'SCOPE_EFFECT_ETAG_MISSING');
    if (scope_etag === input.expectedEtag)
        throw new Error('SCOPE_EFFECT_ETAG_NOT_ADVANCED');
    const authoritativeEtag =
        'scope_etag' in authoritative
            ? (authoritative as T & { scope_etag?: string }).scope_etag
            : undefined;
    if (authoritativeEtag !== undefined && authoritativeEtag !== scope_etag)
        throw new Error('SCOPE_REFETCH_ETAG_MISMATCH');
    return { ...authoritative, scope_etag };
}
export async function materializeAgreementEffect(input: {
    result: PlannerApplyResult;
    uid: string;
    expectedEtag: string;
    current: PlannerAgreement;
    read(): Promise<PlannerAgreement | null>;
}): Promise<PlannerAgreement> {
    const effect = terminalEffect(input.result, 'agreement', input.uid, [
            'agreement_update',
        ]),
        after = record(effect.after);
    if (
        input.current.uid !== input.uid ||
        input.current.etag !== input.expectedEtag
    )
        throw new Error('AGREEMENT_CLIENT_CAS_FAILED');
    const authoritative = await input.read();
    if (!authoritative || authoritative.uid !== input.uid)
        throw new Error('AGREEMENT_REFETCH_UID_MISMATCH');
    const etag = text(after.etag, 'AGREEMENT_EFFECT_ETAG_MISSING');
    if (etag === input.expectedEtag || authoritative.etag !== etag)
        throw new Error('AGREEMENT_EFFECT_CAS_FAILED');
    return authoritative;
}
