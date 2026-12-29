import {
    plannerText,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import React, { useEffect, useRef, useState } from 'react';
import {
    applyPlannerChanges,
    applyPreparedPlannerAttempt,
    preparePlannerAttempt,
    previewPlannerChanges,
    type PlannerOperation,
    type PreparedPlannerAttempt,
    type PlannerApplyResult,
} from '../../utils/plannerService';
import {
    fetchPlannerTrashPage,
    hydratePlannerTrashRow,
    type PlannerTrashKind,
    type PlannerTrashRow,
    type PlannerTrashHydratedRow,
} from '../../utils/plannerTrashService';
import { getCurrentUser } from '../../utils/userUtils';
import { useStore } from '../../store/useStore';
import type { Task } from '../../entities/Task';
import type { Area } from '../../entities/Area';
import {
    materializeScopeEffect,
    materializeTaskEffect,
    terminalEffect,
} from '../../utils/plannerEffectMapper';
import {
    publishTaskEstimateRows,
    readTaskEstimate,
} from '../Task/TaskEstimateCard';
import { readScopeLifecycleContext } from '../Scope/ScopeLifecycleActions';
import {
    afterScopeCommit,
    assertScopeOwner,
    deepFreeze,
} from '../../utils/scopePlannerAdapter';
import {
    requestRouteOwnedPreparedScope,
    usePreparedScopeRequestLocked,
    usePreparedScopeRouteOwner,
} from '../Planner/PreparedScopeRequestHost';
const KINDS = ['tasks', 'projects', 'goals', 'areas'] as const;
const scopeType = {
    projects: 'project',
    goals: 'goal',
    areas: 'area',
} as const;
type Pages = Record<
    PlannerTrashKind,
    { rows: PlannerTrashRow[]; nextOffset: number | null }
>;
const empty = (): Pages => ({
    tasks: { rows: [], nextOffset: null },
    projects: { rows: [], nextOffset: null },
    goals: { rows: [], nextOffset: null },
    areas: { rows: [], nextOffset: null },
});
const label = (row: { name?: string; title?: string }) =>
    row.name ?? row.title ?? plannerText('Archived item');
interface Attempt {
    kind: PlannerTrashKind;
    uid: string;
    label: string;
    preimage: PlannerTrashHydratedRow;
    request: PreparedPlannerAttempt;
}
const HASH = /^[0-9a-f]{64}$/;
const validateReceipt = (attempt: Attempt, result: PlannerApplyResult) => {
    if (result.request_id !== attempt.request.idempotencyKey)
        throw new Error('TRASH_RECEIPT_MISMATCH');
    const task = attempt.kind === 'tasks',
        effect = terminalEffect(
            result,
            task
                ? 'task'
                : scopeType[attempt.kind as Exclude<PlannerTrashKind, 'tasks'>],
            attempt.uid,
            [task ? 'task_lifecycle' : 'scope_lifecycle']
        );
    if (effect.after?.archived_at !== null)
        throw new Error('TRASH_RECEIPT_STATE_INVALID');
    if (task) {
        const expected = (attempt.preimage as Task).planner_revision!,
            status = effect.after.status;
        if (
            effect.after.planner_revision !== expected + 1 ||
            typeof status !== 'number' ||
            !Number.isInteger(status) ||
            ![0, 1, 2, 4, 5, 6].includes(status)
        )
            throw new Error('TRASH_RECEIPT_REVISION_INVALID');
    } else {
        const expected = (attempt.preimage as { scope_etag: string })
            .scope_etag;
        if (
            effect.expected_etag !== expected ||
            typeof effect.after.etag !== 'string' ||
            !HASH.test(effect.after.etag) ||
            effect.after.etag === expected
        )
            throw new Error('TRASH_RECEIPT_ETAG_INVALID');
    }
};
const validLaterTask = (row: Task, uid: string, minimum: number) => {
    const revision = row.planner_revision;
    const statusValid =
        typeof row.status === 'number'
            ? Number.isInteger(row.status) && row.status >= 0 && row.status <= 6
            : [
                  'open',
                  'waiting',
                  'done',
                  'cancelled',
                  'not_started',
                  'in_progress',
                  'planned',
                  'archived',
              ].includes(row.status);
    if (
        row.uid !== uid ||
        !Number.isSafeInteger(revision) ||
        revision! < minimum ||
        typeof row.etag !== 'string' ||
        !/^"task:[0-9a-f]{64}:([1-9]\d*)"$/.test(row.etag) ||
        row.etag.slice(row.etag.lastIndexOf(':') + 1, -1) !==
            String(revision) ||
        !statusValid ||
        (row.archived_at !== null &&
            (typeof row.archived_at !== 'string' ||
                !Number.isFinite(Date.parse(row.archived_at))))
    )
        throw new Error('TRASH_TASK_RECONCILIATION_INVALID');
    return row;
};
const reconcile = async (
    entry: {
        ownerUid: string;
        attempt: Attempt;
        committed: PlannerApplyResult;
    },
    assertCurrent: () => void
): Promise<Task | undefined> => {
    const attempt = entry.attempt!,
        result = entry.committed!;
    validateReceipt(attempt, result);
    if (attempt.kind === 'tasks') {
        let observed: Task | undefined;
        try {
            return await materializeTaskEffect({
                result,
                uid: attempt.uid,
                types: ['task_lifecycle'],
                expectedRevision: (attempt.preimage as Task).planner_revision!,
                current: [attempt.preimage as Task],
                read: async (uid) => {
                    observed = await readTaskEstimate(uid);
                    assertCurrent();
                    if (
                        observed.planner_revision ===
                            (attempt.preimage as Task).planner_revision! + 1 &&
                        observed.archived_at !== null
                    )
                        throw new Error(
                            'TRASH_TASK_REACTIVATION_STATE_INVALID'
                        );
                    return observed;
                },
            });
        } catch (caught) {
            const minimum = (attempt.preimage as Task).planner_revision! + 2;
            if (
                !(caught instanceof Error) ||
                caught.message !== 'TASK_REFETCH_CAS_FAILED' ||
                !observed
            )
                throw caught;
            return validLaterTask(observed, attempt.uid, minimum);
        }
    }
    let observed:
        | Awaited<ReturnType<typeof readScopeLifecycleContext>>
        | undefined;
    try {
        await materializeScopeEffect({
            result,
            target: scopeType[attempt.kind],
            uid: attempt.uid,
            types: ['scope_lifecycle'],
            expectedEtag: (attempt.preimage as { scope_etag: string })
                .scope_etag,
            current: [attempt.preimage as Area],
            read: async () => {
                observed = await readScopeLifecycleContext({
                    ownerUid: entry.ownerUid,
                    scopeType:
                        scopeType[
                            attempt.kind as Exclude<PlannerTrashKind, 'tasks'>
                        ],
                    uid: attempt.uid,
                    archived: true,
                });
                assertCurrent();
                return observed.scope as unknown as Area;
            },
        });
    } catch (caught) {
        // Receipt proves the earlier commit; this independently validated exact context is current read-only state. Hashes have no ordering.
        if (
            !(caught instanceof Error) ||
            caught.message !== 'SCOPE_REFETCH_ETAG_MISMATCH' ||
            !observed
        )
            throw caught;
    }
    return undefined;
};
const buttonClass =
    'rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-700 hover:bg-gray-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-50 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-800';
const TrashPage: React.FC = () => {
    usePlannerLanguage();

    const ownerUid = getCurrentUser()?.uid ?? '',
        [pages, setPages] = useState<Pages>(empty),
        [pagesOwner, setPagesOwner] = useState(ownerUid),
        [busy, setBusy] = useState(false),
        [error, setError] = useState<string | null>(null),
        [readFailed, setReadFailed] = useState(false),
        mounted = useRef(true),
        identity = useRef(ownerUid),
        activation = useRef(false),
        reading = useRef(false),
        generation = useRef(0),
        registryLocked = usePreparedScopeRequestLocked();
    identity.current = ownerUid;
    const assertRoute = (owner: string) => {
        assertScopeOwner(owner);
        if (!mounted.current || identity.current !== owner)
            throw new Error('TRASH_ROUTE_RELOAD_UNAVAILABLE');
    };
    const reloadAll = async (force = false) => {
        if (reading.current && !force) return;
        const token = ++generation.current,
            owner = identity.current,
            timezone = getCurrentUser()?.timezone;
        reading.current = true;
        setBusy(true);
        setError(null);
        try {
            assertRoute(owner);
            const values = await Promise.all(
                KINDS.map((kind) => fetchPlannerTrashPage(kind, 0))
            );
            assertRoute(owner);
            if (
                generation.current !== token ||
                getCurrentUser()?.timezone !== timezone
            )
                throw new Error('TRASH_SESSION_CHANGED');
            setPages(
                Object.fromEntries(
                    KINDS.map((kind, index) => [kind, values[index]])
                ) as Pages
            );
            setPagesOwner(owner);
            setReadFailed(false);
        } catch (caught) {
            if (
                mounted.current &&
                identity.current === owner &&
                generation.current === token
            ) {
                setError(
                    `Trash reload failed: ${caught instanceof Error ? caught.message : plannerText('unknown error')}. Reload before reactivating.`
                );
                setReadFailed(true);
            }
            throw caught;
        } finally {
            if (generation.current === token) {
                reading.current = false;
                if (mounted.current) setBusy(false);
            }
        }
    };
    const loadMore = async (kind: PlannerTrashKind) => {
        if (reading.current || pages[kind].nextOffset === null) return;
        reading.current = true;
        setBusy(true);
        setError(null);
        const owner = identity.current,
            token = generation.current;
        try {
            assertRoute(owner);
            const value = await fetchPlannerTrashPage(
                kind,
                pages[kind].nextOffset!
            );
            assertRoute(owner);
            if (token !== generation.current) return;
            setPages((current) => ({
                ...current,
                [kind]: {
                    rows: [...current[kind].rows, ...value.rows],
                    nextOffset: value.nextOffset,
                },
            }));
        } catch (caught) {
            if (mounted.current && identity.current === owner) {
                setError(
                    caught instanceof Error
                        ? caught.message
                        : plannerText('Unable to load more Trash rows')
                );
                setReadFailed(true);
            }
        } finally {
            if (generation.current === token) {
                reading.current = false;
                if (mounted.current) setBusy(false);
            }
        }
    };
    useEffect(() => {
        mounted.current = true;
        void reloadAll().catch(() => undefined);
        return () => {
            mounted.current = false;
            generation.current++;
            reading.current = false;
        };
    }, [ownerUid]);
    const publishCanonical = (value: {
        row: Task | undefined;
        attempt: Attempt;
    }) => {
        assertScopeOwner(ownerUid);
        if (value.row) {
            const store = useStore.getState().tasksStore,
                rows = store.tasks,
                current = rows.find((task) => task.uid === value.attempt.uid),
                expected = (value.attempt.preimage as Task).planner_revision!;
            if (!current) store.setTasks([...rows, value.row]);
            else if (
                current.planner_revision === expected ||
                (current.planner_revision === value.row.planner_revision &&
                    current.etag === value.row.etag)
            )
                store.setTasks(
                    publishTaskEstimateRows(
                        rows,
                        value.attempt.uid,
                        expected,
                        value.row
                    )
                );
        }
        if (value.attempt.kind !== 'tasks') {
            const kind = value.attempt.kind;
            useStore.setState((state) => ({
                [`${kind}Store`]: {
                    ...state[`${kind}Store`],
                    hasLoaded: false,
                },
            }));
        }
        assertScopeOwner(ownerUid);
    };
    usePreparedScopeRouteOwner<{ row: Task | undefined; attempt: Attempt }>({
        mounted,
        key: 'trash',
        matches: (prepared) =>
            'kind' in prepared &&
            KINDS.includes(prepared.kind as PlannerTrashKind),
        publish: async (value) => {
            await reloadAll(true);
            publishCanonical(value);
        },
        reload: async () => {
            await reloadAll(true);
        },
    });
    const begin = async (kind: PlannerTrashKind, row: PlannerTrashRow) => {
        if (
            activation.current ||
            registryLocked ||
            reading.current ||
            readFailed
        )
            return;
        activation.current = true;
        setBusy(true);
        setError(null);
        const owner = ownerUid;
        try {
            await requestRouteOwnedPreparedScope({
                routeKey: 'trash',
                mounted,
                factory: async () => {
                    assertRoute(owner);
                    const canonical = await hydratePlannerTrashRow(kind, row);
                    assertRoute(owner);
                    if (
                        !canonical.uid ||
                        canonical.uid !== row.uid ||
                        !canonical.archived_at
                    )
                        throw new Error('TRASH_TARGET_CHANGED');
                    const operation: PlannerOperation =
                        kind === 'tasks'
                            ? {
                                  type: 'task_lifecycle',
                                  uid: canonical.uid,
                                  expected_revision: (canonical as Task)
                                      .planner_revision!,
                                  action: 'reactivate',
                              }
                            : {
                                  type: 'scope_lifecycle',
                                  scope_type: scopeType[kind],
                                  uid: canonical.uid,
                                  expected_etag: (
                                      canonical as { scope_etag: string }
                                  ).scope_etag,
                                  action: 'reactivate',
                              };
                    const request = await preparePlannerAttempt(
                        { changes: [operation] },
                        {
                            preview: previewPlannerChanges,
                            newRequestId: () => crypto.randomUUID(),
                        }
                    );
                    return deepFreeze({
                        ...request,
                        kind,
                        uid: canonical.uid,
                        preimage: structuredClone(canonical),
                        label: label(canonical),
                    });
                },
                apply: async (prepared, choices) => {
                    const result = await applyPreparedPlannerAttempt(
                            prepared,
                            choices,
                            { apply: applyPlannerChanges }
                        ),
                        attempt = {
                            kind: prepared.kind,
                            uid: prepared.uid,
                            preimage:
                                prepared.preimage as PlannerTrashHydratedRow,
                            label: prepared.label,
                            request: prepared,
                        };
                    validateReceipt(attempt, result);
                    const canonical = async () => {
                        assertScopeOwner(owner);
                        return reconcile(
                            { ownerUid: owner, attempt, committed: result },
                            () => assertScopeOwner(owner)
                        );
                    };
                    return afterScopeCommit(
                        [prepared.uid],
                        async () => ({ row: await canonical(), attempt }),
                        async () => ({ row: await canonical(), attempt })
                    );
                },
                onCommitted: Object.assign(
                    async (value: {
                        row: Task | undefined;
                        attempt: Attempt;
                    }) => {
                        assertRoute(owner);
                        await reloadAll(true);
                        publishCanonical(value);
                    },
                    { afterAuthoritativeReload: publishCanonical }
                ),
                onStale: async () => {
                    assertRoute(owner);
                    await reloadAll(true);
                },
            });
        } catch (caught) {
            if (mounted.current && identity.current === owner)
                setError(
                    caught instanceof Error
                        ? caught.message
                        : plannerText('Unable to reactivate')
                );
        } finally {
            activation.current = false;
            if (mounted.current) setBusy(false);
        }
    };
    const visible = pagesOwner === ownerUid ? pages : empty(),
        disabled = busy || registryLocked || readFailed;
    return (
        <main className="lp-lib-page lp-archive mx-auto max-w-5xl px-4 py-6 text-gray-900 dark:text-gray-100">
            <h1 className="text-2xl font-semibold">{plannerText('Trash')}</h1>
            {error && <p role="alert">{error}</p>}
            {KINDS.map((kind) => (
                <section key={kind} className="lp-archive-group">
                    <h2 className="lp-lib-section mt-5 capitalize">
                        {plannerText(
                            {
                                tasks: 'Tasks',
                                projects: 'Projects',
                                goals: 'Goals',
                                areas: 'Areas',
                            }[kind]
                        )}
                        <span>
                            {visible[kind].rows.length}
                            {visible[kind].nextOffset !== null ? '+' : ''}
                        </span>
                    </h2>
                    {visible[kind].rows.map((row) => (
                        <div key={row.uid} className="lp-archive-line">
                            <span>{label(row)}</span>
                            <button
                                type="button"
                                className={buttonClass}
                                disabled={disabled}
                                onClick={() => void begin(kind, row)}
                            >
                                {plannerText('Reactivate')}{' '}
                                <span className="sr-only">{label(row)}</span>
                            </button>
                        </div>
                    ))}
                    {visible[kind].nextOffset !== null && (
                        <button
                            type="button"
                            className={buttonClass}
                            disabled={busy}
                            onClick={() => void loadMore(kind)}
                        >
                            {plannerText('Load more')}{' '}
                            {plannerText(
                                {
                                    tasks: 'Tasks',
                                    projects: 'Projects',
                                    goals: 'Goals',
                                    areas: 'Areas',
                                }[kind]
                            )}
                        </button>
                    )}
                </section>
            ))}
            {readFailed && (
                <button
                    type="button"
                    className={buttonClass}
                    disabled={busy}
                    onClick={() => void reloadAll().catch(() => undefined)}
                >
                    {plannerText('Reload Trash')}
                </button>
            )}
        </main>
    );
};
export default TrashPage;
