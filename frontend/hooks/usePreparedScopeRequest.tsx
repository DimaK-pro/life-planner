import { useCallback, useEffect, useRef, useState } from 'react';
import {
    ScopePostCommitError,
    type PreparedScopeOperations,
} from '../utils/scopePlannerAdapter';
import { PlannerHttpError, isPlannerConflict } from '../utils/plannerService';
type Phase = 'idle' | 'preparing' | 'ready' | 'applying';
export class ScopeApplyOutcomeUnknown extends Error {
    readonly cause: unknown;
    readonly idempotencyKey: string;
    readonly targetUids: readonly string[];
    constructor(cause: unknown, prepared: PreparedScopeOperations) {
        super('SCOPE_APPLY_OUTCOME_UNKNOWN');
        this.name = 'ScopeApplyOutcomeUnknown';
        this.cause = cause;
        this.idempotencyKey = prepared.idempotencyKey;
        this.targetUids = Object.freeze(
            prepared.changes.flatMap((change) =>
                'uid' in change && typeof change.uid === 'string'
                    ? [change.uid]
                    : []
            )
        );
    }
}
export interface PreparedScopeController<P extends PreparedScopeOperations, T> {
    prepared: P | null;
    choices: Record<string, 'keep' | 'cancel'>;
    busy: boolean;
    error: string | null;
    needsReload: boolean;
    backLocked: boolean;
    request(factory: () => Promise<P>): Promise<T | null>;
    choose(key: string, value: 'keep' | 'cancel'): void;
    applyNow(): Promise<void>;
    reloadNow(): Promise<void>;
    back(): void;
    isApplying(): boolean;
    requiresReload(): boolean;
}
interface Options<P extends PreparedScopeOperations, T> {
    apply(prepared: P, choices: Record<string, 'keep' | 'cancel'>): Promise<T>;
    onStale(caught: unknown): Promise<void>;
}
export function usePreparedScopeRequest<P extends PreparedScopeOperations, T>({
    apply,
    onStale,
}: Options<P, T>): PreparedScopeController<P, T> {
    const [prepared, setPreparedState] = useState<P | null>(null),
        preparedRef = useRef<P | null>(null),
        [choices, setChoicesState] = useState<
            Record<string, 'keep' | 'cancel'>
        >({}),
        choicesRef = useRef<Record<string, 'keep' | 'cancel'>>({}),
        [busy, setBusy] = useState(false),
        [error, setError] = useState<string | null>(null),
        [needsReload, setNeedsReloadState] = useState(false),
        needsReloadRef = useRef(false),
        [backLocked, setBackLockedState] = useState(false),
        ambiguousRef = useRef(false),
        ambiguousCauseRef = useRef<unknown>(null),
        staleCauseRef = useRef<unknown>(null),
        postCommitRef = useRef<ScopePostCommitError<T> | null>(null),
        phase = useRef<Phase>('idle'),
        mounted = useRef(true),
        generation = useRef(0),
        pending = useRef<{
            resolve(value: T | null): void;
            reject(error: unknown): void;
            token: number;
        } | null>(null);
    const onStaleRef = useRef(onStale);
    onStaleRef.current = onStale;
    const setPrepared = (value: P | null) => {
            preparedRef.current = value;
            if (mounted.current) setPreparedState(value);
        },
        setChoices = (value: Record<string, 'keep' | 'cancel'>) => {
            choicesRef.current = value;
            if (mounted.current) setChoicesState(value);
        },
        setPhase = (value: Phase) => {
            phase.current = value;
            if (mounted.current)
                setBusy(value === 'preparing' || value === 'applying');
        };
    const setAmbiguous = (value: boolean, cause: unknown = null) => {
        ambiguousRef.current = value;
        ambiguousCauseRef.current = value ? cause : null;
        if (mounted.current)
            setBackLockedState(value || postCommitRef.current !== null);
    };
    const finish = useCallback((value: T | null, error?: unknown) => {
        const waiter = pending.current;
        pending.current = null;
        generation.current++;
        phase.current = 'idle';
        preparedRef.current = null;
        choicesRef.current = {};
        ambiguousRef.current = false;
        ambiguousCauseRef.current = null;
        if (mounted.current) {
            setPreparedState(null);
            setChoicesState({});
            setBusy(false);
            setBackLockedState(false);
        }
        if (waiter) {
            if (error === undefined) waiter.resolve(value);
            else waiter.reject(error);
        }
    }, []);
    const setNeedsReload = useCallback((value: boolean) => {
        needsReloadRef.current = value;
        if (mounted.current) setNeedsReloadState(value);
    }, []);
    const recover = useCallback(
        async (caught: unknown): Promise<boolean> => {
            if (!isPlannerConflict(caught)) return false;
            staleCauseRef.current = caught;
            let message = 'Scope changed. Fresh values loaded; preview again.';
            try {
                await onStaleRef.current(caught);
                setNeedsReload(false);
            } catch (refreshError) {
                setNeedsReload(true);
                message = `Scope changed, but reload failed: ${refreshError instanceof Error ? refreshError.message : 'unknown reload error'}. Reload before editing again.`;
            }
            if (mounted.current) setError(message);
            return true;
        },
        [setNeedsReload]
    );
    const request = useCallback(
        (factory: () => Promise<P>): Promise<T | null> => {
            if (needsReloadRef.current || ambiguousRef.current)
                throw new Error('SCOPE_RELOAD_REQUIRED');
            if (phase.current !== 'idle' || pending.current)
                throw new Error('SCOPE_PREVIEW_ALREADY_OPEN');
            staleCauseRef.current = null;
            postCommitRef.current = null;
            setAmbiguous(false);
            const token = ++generation.current;
            setPhase('preparing');
            if (mounted.current) {
                setError(null);
                setChoices({});
            }
            return new Promise<T | null>((resolve, reject) => {
                pending.current = { resolve, reject, token };
                void factory().then(
                    (value) => {
                        if (
                            !mounted.current ||
                            generation.current !== token ||
                            pending.current?.token !== token
                        )
                            return;
                        setPrepared(value);
                        setPhase('ready');
                    },
                    async (caught) => {
                        if (
                            generation.current !== token ||
                            pending.current?.token !== token
                        )
                            return;
                        if (await recover(caught)) {
                            finish(null);
                            return;
                        }
                        if (mounted.current)
                            setError(
                                caught instanceof Error
                                    ? caught.message
                                    : 'Unable to preview'
                            );
                        finish(null, caught);
                    }
                );
            });
        },
        [finish, recover]
    );
    const applyNow = useCallback(async () => {
        const frozen = preparedRef.current,
            waiter = pending.current;
        if (
            !frozen ||
            !waiter ||
            phase.current !== 'ready' ||
            needsReloadRef.current
        )
            return;
        setPhase('applying');
        if (mounted.current) setError(null);
        try {
            const result = await apply(frozen, choicesRef.current);
            finish(result);
        } catch (caught) {
            if (caught instanceof ScopePostCommitError) {
                const committed = caught as ScopePostCommitError<T>;
                staleCauseRef.current = null;
                postCommitRef.current = committed;
                if (mounted.current) setBackLockedState(true);
                if (committed.deferReconcile) {
                    if (!mounted.current) {
                        postCommitRef.current = null;
                        finish(null, committed);
                        return;
                    }
                    setPrepared(null);
                    setChoices({});
                    setPhase('idle');
                    setNeedsReload(true);
                    setError(
                        `Scope committed, but owner publication failed: ${committed.cause instanceof Error ? committed.cause.message : 'unknown error'}. Reload retries publication for the same committed target.`
                    );
                    return;
                }
                try {
                    const result = await committed.reconcile();
                    postCommitRef.current = null;
                    setNeedsReload(false);
                    finish(result);
                } catch (reloadError) {
                    if (!mounted.current) {
                        postCommitRef.current = null;
                        finish(null, committed);
                        return;
                    }
                    setPrepared(null);
                    setChoices({});
                    setPhase('idle');
                    setNeedsReload(true);
                    setError(
                        `Scope committed, but exact committed target reload failed: ${reloadError instanceof Error ? reloadError.message : 'unknown error'}. Reload before editing again.`
                    );
                }
                return;
            }
            const definitive =
                caught instanceof PlannerHttpError &&
                caught.status >= 400 &&
                caught.status < 500 &&
                caught.status !== 408;
            if (!mounted.current) {
                finish(
                    null,
                    definitive
                        ? caught
                        : new ScopeApplyOutcomeUnknown(caught, frozen)
                );
                return;
            }
            if (await recover(caught)) {
                finish(null);
                return;
            }
            if (definitive) {
                setError(
                    caught instanceof Error ? caught.message : 'Change rejected'
                );
                finish(null, caught);
                return;
            }
            setAmbiguous(true, caught);
            setPhase('ready');
            setError(
                caught instanceof Error
                    ? `${caught.message}. Outcome is unknown; only Retry may apply the same frozen request.`
                    : 'Outcome is unknown; retry the same frozen request'
            );
        }
    }, [apply, finish, recover, setNeedsReload]);
    const reloadNow = useCallback(async () => {
        if (phase.current !== 'idle') return;
        const committed = postCommitRef.current;
        if (committed) {
            setPhase('preparing');
            if (mounted.current) setError(null);
            try {
                const result = await committed.reconcile();
                postCommitRef.current = null;
                setNeedsReload(false);
                finish(result);
            } catch (caught) {
                setNeedsReload(true);
                if (mounted.current)
                    setError(
                        `Reload failed for exact committed target: ${caught instanceof Error ? caught.message : 'unknown error'}. Reload before editing again.`
                    );
            } finally {
                if (pending.current) setPhase('idle');
            }
            return;
        }
        if (staleCauseRef.current === null) return;
        setPhase('preparing');
        if (mounted.current) setError(null);
        try {
            await onStaleRef.current(staleCauseRef.current);
            setNeedsReload(false);
        } catch (caught) {
            setNeedsReload(true);
            if (mounted.current)
                setError(
                    `Reload failed: ${caught instanceof Error ? caught.message : 'unknown error'}. Reload before editing again.`
                );
        } finally {
            setPhase('idle');
        }
    }, [finish, setNeedsReload]);
    const choose = useCallback((key: string, value: 'keep' | 'cancel') => {
            if (phase.current !== 'ready' || ambiguousRef.current) return;
            setChoices({ ...choicesRef.current, [key]: value });
        }, []),
        back = useCallback(() => {
            if (postCommitRef.current || ambiguousRef.current) return;
            if (phase.current === 'preparing' || phase.current === 'ready')
                finish(null);
        }, [finish]),
        isApplying = useCallback(() => phase.current === 'applying', []),
        requiresReload = useCallback(
            () => needsReloadRef.current || ambiguousRef.current,
            []
        );
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            if (phase.current !== 'applying') {
                const committed = postCommitRef.current,
                    ambiguous =
                        ambiguousRef.current && preparedRef.current
                            ? new ScopeApplyOutcomeUnknown(
                                  ambiguousCauseRef.current,
                                  preparedRef.current
                              )
                            : null;
                postCommitRef.current = null;
                if (committed) finish(null, committed);
                else if (ambiguous) finish(null, ambiguous);
                else finish(null);
            }
        };
    }, [finish]);
    return {
        prepared,
        choices,
        busy,
        error,
        needsReload,
        backLocked,
        request,
        choose,
        applyNow,
        reloadNow,
        back,
        isApplying,
        requiresReload,
    };
}
