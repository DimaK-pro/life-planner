import {
    plannerText,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import React, { useEffect, useRef, useState } from 'react';
import type { Area } from '../../entities/Area';
import { getCurrentUser } from '../../utils/userUtils';
import { ownerLocalDate } from '../../utils/ownerTime';
import { validatePlannerMutationContext } from '../../hooks/usePlannerMutationContext';
import {
    materializeScopeEffect,
    terminalEffect,
} from '../../utils/plannerEffectMapper';
import type {
    PlannerAreaScope,
    PlannerGoalScope,
    PlannerProjectScope,
    PlannerContextEnvelope,
} from '../../entities/PlannerContext';
import {
    PlannerHttpError,
    preparePlannerAttempt,
    previewPlannerChanges,
    applyPlannerChanges,
    applyPreparedPlannerAttempt,
    getPlannerContext,
    type PreparedPlannerAttempt,
    type PlannerApplyResult,
} from '../../utils/plannerService';
import {
    afterScopeCommit,
    assertScopeOwner,
    ScopePostCommitError,
} from '../../utils/scopePlannerAdapter';
import {
    requestRouteOwnedPreparedScope,
    usePreparedScopeRequestLocked,
    usePreparedScopeRouteOwner,
} from '../Planner/PreparedScopeRequestHost';
import ScopeBlockerList, { type ScopeBlockers } from './ScopeBlockerList';
export type ScopeLifecycleType = 'project' | 'goal' | 'area';
export type ScopeLifecycleScope =
    | PlannerProjectScope
    | PlannerGoalScope
    | PlannerAreaScope;
export interface ScopeLifecycleActionsProps {
    scopeType: ScopeLifecycleType;
    uid: string;
    scopeEtag: string;
    archivedAt: string | null;
    labels: Record<string, string>;
    recoveryOnly?: boolean;
    onCommitted(
        scope: ScopeLifecycleScope,
        expectedEtag: string,
        context: PlannerContextEnvelope
    ): void | Promise<void>;
    onSettled?(scope: ScopeLifecycleScope): void | Promise<void>;
    onStale(): void | Promise<void>;
}
const isScopeNotEmpty = (caught: unknown): caught is PlannerHttpError =>
    caught instanceof PlannerHttpError &&
    caught.status === 422 &&
    caught.code === 'SCOPE_NOT_EMPTY';
const readBlockers = (caught: unknown): ScopeBlockers | null => {
    if (!isScopeNotEmpty(caught)) return null;
    const value = caught.details;
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return null;
    const fields = [
        'child_scope_uids',
        'task_uids',
        'block_uids',
        'settings_paths',
    ] as const;
    if (
        !fields.every(
            (key) =>
                Array.isArray((value as ScopeBlockers)[key]) &&
                (value as ScopeBlockers)[key].every(
                    (item) => typeof item === 'string'
                )
        )
    )
        return null;
    return structuredClone(value as ScopeBlockers);
};
const HASH = /^[0-9a-f]{64}$/;
const bucket = { project: 'projects', goal: 'goals', area: 'areas' } as const;
export const readScopeLifecycleContext = async (input: {
    ownerUid: string;
    scopeType: ScopeLifecycleType;
    uid: string;
    archived: boolean;
}): Promise<{
    context: PlannerContextEnvelope;
    scope: ScopeLifecycleScope;
}> => {
    const owner = getCurrentUser();
    if (!owner?.uid || owner.uid !== input.ownerUid || !owner.timezone)
        throw new Error('SCOPE_OWNER_TIMEZONE_REQUIRED');
    const timezone = owner.timezone,
        today = ownerLocalDate(new Date(), timezone);
    const context = await getPlannerContext({
        from: today,
        to: today,
        scope: {
            type: input.scopeType,
            uid: input.uid,
            archived: input.archived,
        },
    });
    if (
        getCurrentUser()?.uid !== input.ownerUid ||
        getCurrentUser()?.timezone !== timezone
    )
        throw new Error('SCOPE_SESSION_CHANGED');
    if (
        context.contract_version !== 1 ||
        !HASH.test(context.context_etag) ||
        context.etag !== `"context:${context.context_etag}"` ||
        context.from !== today ||
        context.to !== today ||
        context.settings.timezone !== timezone
    )
        throw new Error('SCOPE_CONTEXT_INVALID');
    validatePlannerMutationContext(
        context,
        { type: input.scopeType, uid: input.uid, archived: input.archived },
        today,
        timezone
    );
    const matches = context[bucket[input.scopeType]].filter(
        (row) => row.uid === input.uid
    );
    if (matches.length !== 1) throw new Error('SCOPE_CONTEXT_TARGET_MISSING');
    const scope = matches[0];
    if (
        !HASH.test(scope.scope_etag) ||
        (scope.archived_at !== null &&
            (typeof scope.archived_at !== 'string' ||
                !Number.isFinite(Date.parse(scope.archived_at)))) ||
        typeof ('title' in scope ? scope.title : scope.name) !== 'string'
    )
        throw new Error('SCOPE_CONTEXT_TARGET_INVALID');
    return { context, scope };
};
type ScopeLifecycleCommit = Awaited<
    ReturnType<typeof readScopeLifecycleContext>
> & { expectedEtag: string };
const validateReceipt = (
    entry: { scopeType: ScopeLifecycleType; scopeUid: string },
    result: PlannerApplyResult,
    attempt: {
        request: PreparedPlannerAttempt;
        preimage: { scope_etag: string };
        action: 'archive' | 'reactivate';
    }
) => {
    if (result.request_id !== attempt.request.idempotencyKey)
        throw new Error('SCOPE_RECEIPT_MISMATCH');
    const effect = terminalEffect(result, entry.scopeType, entry.scopeUid, [
        'scope_lifecycle',
    ]);
    if (
        effect.expected_etag !== attempt.preimage.scope_etag ||
        typeof effect.after?.etag !== 'string' ||
        !HASH.test(effect.after.etag) ||
        effect.after.etag === attempt.preimage.scope_etag ||
        (attempt.action === 'reactivate'
            ? effect.after.archived_at !== null
            : typeof effect.after.archived_at !== 'string' ||
              !Number.isFinite(Date.parse(effect.after.archived_at)))
    )
        throw new Error('SCOPE_RECEIPT_INVALID');
};
const buttonClass =
    'rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-700 hover:bg-gray-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-50 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-800';
const ScopeLifecycleActions: React.FC<ScopeLifecycleActionsProps> = ({
    scopeType,
    uid,
    scopeEtag,
    archivedAt,
    labels,
    onCommitted,
    onSettled,
    onStale,
    recoveryOnly = false,
}) => {
    usePlannerLanguage();

    const [busy, setBusy] = useState(false),
        [error, setError] = useState<string | null>(null),
        [blockers, setBlockers] = useState<ScopeBlockers | null>(null),
        mounted = useRef(true),
        activation = useRef(false),
        registryLocked = usePreparedScopeRequestLocked();
    const identity = useRef({
        ownerUid: getCurrentUser()?.uid,
        scopeType,
        uid,
        scopeEtag,
    });
    identity.current = {
        ownerUid: getCurrentUser()?.uid,
        scopeType,
        uid,
        scopeEtag,
    };
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);
    const publishScope = async (
        value: ScopeLifecycleCommit,
        reconcile: () => Promise<ScopeLifecycleCommit>
    ) => {
        try {
            await onCommitted(value.scope, value.expectedEtag, value.context);
        } catch (caught) {
            if (
                !(caught instanceof Error) ||
                caught.message !== 'SCOPE_CLIENT_CAS_FAILED'
            )
                throw caught;
            throw new ScopePostCommitError(caught, [uid], reconcile, {
                deferReconcile: true,
            });
        }
    };
    usePreparedScopeRouteOwner<ScopeLifecycleCommit>({
        mounted,
        key: `scope:${scopeType}:${uid}`,
        matches: (prepared) =>
            !('kind' in prepared) &&
            prepared.changes.some(
                (change) =>
                    change.type === 'scope_lifecycle' &&
                    change.scope_type === scopeType &&
                    change.uid === uid
            ),
        publish: async (value) => {
            if (value.scope.uid !== uid)
                throw new Error('SCOPE_SESSION_CHANGED');
            const ownerUid = getCurrentUser()?.uid ?? '';
            await publishScope(value, async () => {
                assertScopeOwner(ownerUid);
                if (!HASH.test(scopeEtag))
                    throw new Error('SCOPE_PRECONDITION_MISSING');
                return {
                    ...(await readScopeLifecycleContext({
                        ownerUid,
                        scopeType,
                        uid,
                        archived: true,
                    })),
                    expectedEtag: scopeEtag,
                };
            });
        },
        settle: onSettled ? (value) => onSettled(value.scope) : undefined,
        reload: async () => {
            await onStale();
        },
    });
    const begin = async () => {
        if (activation.current || registryLocked || recoveryOnly) return;
        activation.current = true;
        setBusy(true);
        setError(null);
        setBlockers(null);
        const ownerUid = getCurrentUser()?.uid ?? '',
            preimage = { uid, scope_etag: scopeEtag, archived_at: archivedAt },
            action = archivedAt
                ? ('reactivate' as const)
                : ('archive' as const);
        let reconcileCanonical:
            | (() => Promise<ScopeLifecycleCommit>)
            | undefined;
        const assertRoute = () => {
            assertScopeOwner(ownerUid);
            if (
                identity.current.scopeType !== scopeType ||
                identity.current.uid !== uid ||
                identity.current.ownerUid !== ownerUid
            )
                throw new Error('SCOPE_SESSION_CHANGED');
        };
        try {
            await requestRouteOwnedPreparedScope({
                routeKey: `scope:${scopeType}:${uid}`,
                mounted,
                factory: () => {
                    assertRoute();
                    if (!uid || uid.length > 255 || !HASH.test(scopeEtag))
                        throw new Error('SCOPE_PRECONDITION_MISSING');
                    return preparePlannerAttempt(
                        {
                            changes: [
                                {
                                    type: 'scope_lifecycle',
                                    scope_type: scopeType,
                                    uid,
                                    expected_etag: scopeEtag,
                                    action,
                                },
                            ],
                        },
                        {
                            preview: previewPlannerChanges,
                            newRequestId: () => crypto.randomUUID(),
                        }
                    );
                },
                apply: async (prepared, choices) => {
                    const result = await applyPreparedPlannerAttempt(
                        prepared,
                        choices,
                        { apply: applyPlannerChanges }
                    );
                    validateReceipt({ scopeType, scopeUid: uid }, result, {
                        request: prepared,
                        preimage,
                        action,
                    });
                    const canonical = async () => {
                        assertScopeOwner(ownerUid);
                        let observed:
                                | Awaited<
                                      ReturnType<
                                          typeof readScopeLifecycleContext
                                      >
                                  >
                                | undefined,
                            expectedEtag = preimage.scope_etag;
                        const clientEtag =
                            identity.current.ownerUid === ownerUid &&
                            identity.current.uid === uid &&
                            HASH.test(identity.current.scopeEtag)
                                ? identity.current.scopeEtag
                                : preimage.scope_etag;
                        try {
                            await materializeScopeEffect({
                                result,
                                target: scopeType,
                                uid,
                                types: ['scope_lifecycle'],
                                expectedEtag: preimage.scope_etag,
                                current: [preimage as Area],
                                read: async () => {
                                    observed = await readScopeLifecycleContext({
                                        ownerUid,
                                        scopeType,
                                        uid,
                                        archived: true,
                                    });
                                    return observed.scope as unknown as Area;
                                },
                            });
                        } catch (caught) {
                            if (
                                !(caught instanceof Error) ||
                                caught.message !==
                                    'SCOPE_REFETCH_ETAG_MISMATCH' ||
                                !observed
                            )
                                throw caught;
                            expectedEtag = clientEtag;
                        }
                        if (!observed) throw new Error('SCOPE_CONTEXT_MISSING');
                        return { ...observed, expectedEtag };
                    };
                    reconcileCanonical = canonical;
                    return afterScopeCommit([uid], canonical, canonical);
                },
                onCommitted: async (value) => {
                    assertRoute();
                    if (!reconcileCanonical)
                        throw new Error('SCOPE_CONTEXT_MISSING');
                    await publishScope(value, reconcileCanonical);
                },
                onSettled: onSettled
                    ? (value) => onSettled(value.scope)
                    : undefined,
                onStale: async () => {
                    assertRoute();
                    await onStale();
                    assertRoute();
                    if (mounted.current)
                        setError(
                            plannerText(
                                'Planner data changed; review the reloaded scope.'
                            )
                        );
                },
            });
        } catch (caught) {
            if (mounted.current && identity.current.ownerUid === ownerUid) {
                const detail = readBlockers(caught);
                setBlockers(detail);
                setError(
                    detail
                        ? null
                        : caught instanceof Error
                          ? caught.message
                          : plannerText('Unable to change scope')
                );
            }
        } finally {
            activation.current = false;
            if (mounted.current) setBusy(false);
        }
    };
    if (recoveryOnly) return null;
    return (
        <div
            className="lp-scope-life flex flex-wrap items-center gap-2"
            onClick={(event) => event.stopPropagation()}
            aria-busy={busy}
        >
            <button
                type="button"
                className={buttonClass}
                disabled={busy || registryLocked}
                onClick={() => void begin()}
            >
                {plannerText(
                    `${archivedAt ? 'Reactivate' : 'Archive'} ${scopeType}`
                )}
            </button>
            {archivedAt && (
                <p className="text-xs text-gray-500">
                    {plannerText(
                        'Reactivation restores picker eligibility only.'
                    )}
                </p>
            )}
            {blockers && (
                <ScopeBlockerList blockers={blockers} labels={labels} />
            )}
            {error && <p role="alert">{error}</p>}
        </div>
    );
};
export default ScopeLifecycleActions;
