import {
    plannerText,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import React, {
    useCallback,
    useEffect,
    useRef,
    useState,
    useSyncExternalStore,
} from 'react';
import { Link, useInRouterContext } from 'react-router-dom';
import type { ScheduleBlock } from '../../entities/ScheduleBlock';
import type {
    ContextSeal,
    PlannerContextTask,
} from '../../entities/PlannerContext';
import {
    ownerWallTimeToInstant,
    type LocalDisambiguation,
} from '../../utils/ownerTime';
import {
    PlannerHttpError,
    applyPlannerChanges,
    applyPreparedPlannerAttempt,
    isPlannerConflict,
    preparePlannerAttempt,
    previewPlannerChanges,
    type PlannerOperation,
} from '../../utils/plannerService';
import { getCurrentUser } from '../../utils/userUtils';
import {
    applyBlockCreateAttempt,
    beginBlockCreateAttempt,
    discardBlockCreateAttempt,
    getBlockCreateAttemptSnapshot,
    recoverBlockCreateAttempt,
    setBlockCreateChoice,
    subscribeBlockCreateAttempts,
    type BlockCreateDraft,
} from '../../utils/blockCreateAttemptRegistry';
import {
    requestRouteOwnedPreparedScope,
    usePreparedScopeRequestLocked,
} from '../Planner/PreparedScopeRequestHost';
import PlannerPreviewDialog from '../Planner/PlannerPreviewDialog';
import LockBadge from './LockBadge';

const blockTimeRange = (block: ScheduleBlock, timeZone: string) => {
    const start = localInput(block.start_at, timeZone);
    const end = localInput(block.end_at, timeZone);
    const format = new Intl.DateTimeFormat(
        document.documentElement.lang || navigator.language,
        {
            timeZone,
            month: 'short',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            hourCycle: 'h23',
        }
    );
    const endLabel =
        start.slice(0, 10) === end.slice(0, 10)
            ? end.slice(11, 16)
            : format.format(new Date(block.end_at));
    return format.format(new Date(block.start_at)) + ' – ' + endLabel;
};

export const moveOperation = (
    b: ScheduleBlock,
    start_at: string,
    end_at: string
): PlannerOperation => ({
    type: 'block_move',
    uid: b.uid,
    expected_version: b.version,
    start_at,
    end_at,
});
export const resizeOperation = (
    b: ScheduleBlock,
    start_at: string,
    end_at: string
): PlannerOperation => ({
    type: 'block_resize',
    uid: b.uid,
    expected_version: b.version,
    start_at,
    end_at,
});
export const outcomeOperation = (
    b: ScheduleBlock,
    outcome: 'done' | 'not_done' | null
): PlannerOperation => ({
    type: 'block_outcome',
    uid: b.uid,
    expected_version: b.version,
    outcome,
});
export const stateOperation = (b: ScheduleBlock): PlannerOperation => ({
    type: b.state === 'cancelled' ? 'block_restore' : 'block_cancel',
    uid: b.uid,
    expected_version: b.version,
});
export const notificationOperation = (b: ScheduleBlock): PlannerOperation => ({
    type: 'block_notification',
    uid: b.uid,
    expected_version: b.version,
    notification_mode: b.notification_mode === 'muted' ? 'default' : 'muted',
});
export const lockOperation = (
    b: ScheduleBlock,
    lock_policy: ScheduleBlock['lock_policy']
): PlannerOperation => ({
    type: 'block_lock_change',
    uid: b.uid,
    expected_version: b.version,
    lock_policy,
    ...(b.lock_policy === 'locked' && lock_policy !== 'locked'
        ? { manual_unlock_confirmed: true }
        : {}),
});

const focusableSelector =
    'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
const dialogKeys = (
    event: React.KeyboardEvent<HTMLElement>,
    root: HTMLElement | null,
    busy: boolean,
    nested: boolean,
    onClose: () => void
) => {
    if (nested) return;
    if (event.key === 'Escape' && !busy) {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
    }
    if (event.key !== 'Tab' || !root) return;
    const controls = Array.from(
        root.querySelectorAll<HTMLElement>(focusableSelector)
    );
    if (!controls.length) {
        event.preventDefault();
        root.focus();
        return;
    }
    const first = controls[0],
        last = controls.at(-1)!;
    if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
    }
};
const localInput = (instant: string, timezone: string) => {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
    }).formatToParts(new Date(instant));
    const get = (type: string) =>
        parts.find((part) => part.type === type)?.value ?? '';
    return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`;
};

export interface MoveDraft {
    uid: string;
    version: number;
    start: string;
    end: string;
}
interface Props {
    parentName?: string;
    initialMove?: MoveDraft | null;
    block: ScheduleBlock;
    ownerTimezone: string;
    impactLabels?: Readonly<Record<string, string>>;
    now?: Date;
    onReload(): Promise<unknown>;
    onClose(): void;
}
const BlockEditor: React.FC<Props> = ({
    parentName,
    initialMove,
    block,
    ownerTimezone,
    impactLabels: _impactLabels,
    now = new Date(),
    onReload,
    onClose,
}) => {
    usePlannerLanguage();

    void _impactLabels;
    const routed = useInRouterContext();
    const taskLink = '/task/' + encodeURIComponent(block.task_uid);
    const [mode, setMode] = useState<'view' | 'move' | 'resize'>('view');
    const [start, setStart] = useState(
        localInput(block.start_at, ownerTimezone)
    );
    const [end, setEnd] = useState(localInput(block.end_at, ownerTimezone));
    const panel = useRef<HTMLElement>(null),
        closeButton = useRef<HTMLButtonElement>(null),
        trigger = useRef<HTMLElement | null>(null),
        mounted = useRef(true),
        operationBusy = useRef(false),
        dispatchStarted = useRef(false),
        staleNoticeUid = useRef<string | null>(null),
        renderedBlockUid = useRef(block.uid);
    renderedBlockUid.current = block.uid;
    const requestLocked = usePreparedScopeRequestLocked();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [confirmUnlock, setConfirmUnlock] = useState(false);
    const [startDisambiguation, setStartDisambiguation] =
            useState<LocalDisambiguation>('reject'),
        [endDisambiguation, setEndDisambiguation] =
            useState<LocalDisambiguation>('reject');
    const [ambiguousStart, setAmbiguousStart] = useState(false),
        [ambiguousEnd, setAmbiguousEnd] = useState(false);
    useEffect(() => {
        mounted.current = true;
        trigger.current =
            document.activeElement instanceof HTMLElement
                ? document.activeElement
                : null;
        closeButton.current?.focus();
        return () => {
            mounted.current = false;
            trigger.current?.focus();
        };
    }, []);
    useEffect(() => {
        const retainStaleNotice = staleNoticeUid.current === block.uid;
        if (retainStaleNotice) staleNoticeUid.current = null;
        operationBusy.current = false;
        const move =
            initialMove?.uid === block.uid &&
            initialMove.version === block.version &&
            block.state === 'scheduled' &&
            block.lock_policy === 'flexible'
                ? initialMove
                : null;
        setStart(move?.start ?? localInput(block.start_at, ownerTimezone));
        setEnd(move?.end ?? localInput(block.end_at, ownerTimezone));
        setMode(move ? 'move' : 'view');
        setBusy(false);
        if (!retainStaleNotice) setError(null);
    }, [
        block.uid,
        block.version,
        block.start_at,
        block.end_at,
        ownerTimezone,
        initialMove,
        block.state,
        block.lock_policy,
    ]);
    const ensureRouteOwner = (ownerUid: string) => {
            if (!mounted.current)
                throw new Error('BLOCK_EDITOR_ROUTE_DETACHED');
            if (getCurrentUser()?.uid !== ownerUid)
                throw new Error('BLOCK_EDITOR_OWNER_CHANGED');
        },
        reloadRoute = async (ownerUid: string) => {
            ensureRouteOwner(ownerUid);
            await onReload();
            ensureRouteOwner(ownerUid);
        };
    const begin = async (next: PlannerOperation) => {
        if (operationBusy.current || requestLocked) return;
        operationBusy.current = true;
        dispatchStarted.current = false;
        staleNoticeUid.current = null;
        const ownerUid = getCurrentUser()?.uid;
        if (!ownerUid) {
            operationBusy.current = false;
            if (mounted.current) setError('BLOCK_EDITOR_OWNER_REQUIRED');
            return;
        }
        setBusy(true);
        setError(null);
        try {
            await requestRouteOwnedPreparedScope({
                capturedOwnerUid: ownerUid,
                mounted,
                factory: () => {
                    ensureRouteOwner(ownerUid);
                    return preparePlannerAttempt(
                        { changes: [next] },
                        {
                            preview: (request) =>
                                previewPlannerChanges(request, ownerUid),
                            newRequestId: () => crypto.randomUUID(),
                        }
                    );
                },
                apply: (prepared, choices) => {
                    dispatchStarted.current = true;
                    return applyPreparedPlannerAttempt(prepared, choices, {
                        apply: (request) =>
                            applyPlannerChanges(request, ownerUid),
                    });
                },
                onCommitted: async () => {
                    await reloadRoute(ownerUid);
                    ensureRouteOwner(ownerUid);
                },
                onStale: async () => {
                    staleNoticeUid.current = block.uid;
                    await reloadRoute(ownerUid);
                    ensureRouteOwner(ownerUid);
                    if (renderedBlockUid.current !== block.uid) return;
                    setError(
                        dispatchStarted.current
                            ? plannerText(
                                  'Calendar changed. Fresh values loaded.'
                              )
                            : plannerText(
                                  'Calendar changed. Fresh values loaded; preview again.'
                              )
                    );
                },
                targetUids: () => [block.uid],
            });
        } catch (caught) {
            if (mounted.current && getCurrentUser()?.uid === ownerUid)
                setError(
                    caught instanceof Error
                        ? caught.message
                        : plannerText('Unable to apply planner change')
                );
        } finally {
            operationBusy.current = false;
            if (mounted.current && getCurrentUser()?.uid === ownerUid)
                setBusy(false);
        }
    };
    const close = () => {
        staleNoticeUid.current = null;
        onClose();
    };
    const resolveWall = (
        value: string,
        choice: LocalDisambiguation,
        setAmbiguous: (value: boolean) => void
    ): string | null => {
        try {
            const instant = ownerWallTimeToInstant(
                value,
                ownerTimezone,
                choice
            );
            setAmbiguous(false);
            return instant;
        } catch (caught) {
            if (
                caught instanceof Error &&
                caught.message === 'OWNER_TIME_DST_AMBIGUOUS'
            ) {
                setAmbiguous(true);
                return null;
            }
            throw caught;
        }
    };
    const previewTimes = () => {
        try {
            const first = resolveWall(
                    start,
                    startDisambiguation,
                    setAmbiguousStart
                ),
                last = resolveWall(end, endDisambiguation, setAmbiguousEnd);
            if (!first || !last) {
                setError(
                    plannerText(
                        'Choose each ambiguous start or end occurrence independently.'
                    )
                );
                return;
            }
            if (Date.parse(last) <= Date.parse(first)) {
                setError(plannerText('End must be after start'));
                return;
            }
            void begin(
                mode === 'resize'
                    ? resizeOperation(block, first, last)
                    : moveOperation(block, first, last)
            );
        } catch (caught) {
            setError(
                caught instanceof Error
                    ? caught.message
                    : plannerText('Invalid owner time')
            );
        }
    };
    const surfaceLocked = busy || requestLocked;
    return (
        <aside
            ref={panel}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label={plannerText('Edit schedule block')}
            aria-busy={surfaceLocked}
            onKeyDown={(event) =>
                dialogKeys(
                    event,
                    panel.current,
                    surfaceLocked,
                    requestLocked || confirmUnlock,
                    close
                )
            }
            className="lp-block-editor fixed inset-y-16 right-0 z-40 w-full max-w-sm border-l border-gray-200 bg-white p-4 transition-[opacity,transform] duration-150 dark:border-gray-700 dark:bg-gray-800"
        >
            <button
                className="lp-dismiss-event"
                ref={closeButton}
                type="button"
                disabled={surfaceLocked}
                onClick={close}
                aria-label={plannerText('Close block editor')}
            >
                ×
            </button>
            {parentName && (
                <span className="lp-parent-path">↳ {parentName}</span>
            )}
            <h2>
                {block.task?.name ??
                    plannerText(block.kind === 'rest' ? 'Rest' : 'Fixed event')}
            </h2>
            {block.task_uid &&
                !surfaceLocked &&
                (routed ? (
                    <Link className="block text-sm underline" to={taskLink}>
                        {plannerText('Open linked task')}
                    </Link>
                ) : (
                    <a className="block text-sm underline" href={taskLink}>
                        {plannerText('Open linked task')}
                    </a>
                ))}
            <time
                dateTime={block.start_at}
                title={
                    localInput(block.start_at, ownerTimezone) +
                    '–' +
                    localInput(block.end_at, ownerTimezone)
                }
            >
                {blockTimeRange(block, ownerTimezone)}
            </time>
            <LockBadge policy={block.lock_policy} />
            <div className="lp-event-actions">
                {block.lock_policy === 'locked' ? (
                    <button
                        type="button"
                        disabled={surfaceLocked}
                        onClick={() => setConfirmUnlock(true)}
                    >
                        {plannerText('Unlock block')}
                    </button>
                ) : (
                    <>
                        <button
                            type="button"
                            disabled={surfaceLocked}
                            className="lp-reschedule"
                            aria-pressed={mode === 'move'}
                            onClick={() => setMode('move')}
                        >
                            {plannerText('Move block')}
                        </button>
                        <button
                            type="button"
                            disabled={surfaceLocked}
                            className="lp-reschedule"
                            aria-pressed={mode === 'resize'}
                            onClick={() => setMode('resize')}
                        >
                            {plannerText('Resize block')}
                        </button>
                        {block.lock_policy !== 'protected' && (
                            <button
                                type="button"
                                disabled={surfaceLocked}
                                onClick={() =>
                                    void begin(
                                        lockOperation(block, 'protected')
                                    )
                                }
                            >
                                {plannerText('Protect block')}
                            </button>
                        )}
                        <button
                            type="button"
                            disabled={surfaceLocked}
                            onClick={() =>
                                void begin(lockOperation(block, 'locked'))
                            }
                        >
                            {plannerText('Lock block')}
                        </button>
                        {block.lock_policy === 'protected' && (
                            <button
                                type="button"
                                disabled={surfaceLocked}
                                onClick={() =>
                                    void begin(lockOperation(block, 'flexible'))
                                }
                            >
                                {plannerText('Make flexible')}
                            </button>
                        )}
                    </>
                )}
            </div>
            {mode !== 'view' && (
                <fieldset disabled={surfaceLocked}>
                    <label>
                        {plannerText('Start')}
                        <input
                            type="datetime-local"
                            value={start}
                            onChange={(event) => {
                                setStart(event.target.value);
                                setStartDisambiguation('reject');
                                setAmbiguousStart(false);
                            }}
                        />
                    </label>
                    <label>
                        {plannerText('End')}
                        <input
                            type="datetime-local"
                            value={end}
                            onChange={(event) => {
                                setEnd(event.target.value);
                                setEndDisambiguation('reject');
                                setAmbiguousEnd(false);
                            }}
                        />
                    </label>
                    {ambiguousStart && (
                        <fieldset>
                            <legend>{plannerText('Start occurrence')}</legend>
                            <label>
                                <input
                                    type="radio"
                                    aria-label={plannerText(
                                        'Earlier start occurrence'
                                    )}
                                    checked={startDisambiguation === 'earlier'}
                                    onChange={() =>
                                        setStartDisambiguation('earlier')
                                    }
                                />
                                {plannerText('Earlier')}
                            </label>
                            <label>
                                <input
                                    type="radio"
                                    aria-label={plannerText(
                                        'Later start occurrence'
                                    )}
                                    checked={startDisambiguation === 'later'}
                                    onChange={() =>
                                        setStartDisambiguation('later')
                                    }
                                />
                                {plannerText('Later')}
                            </label>
                        </fieldset>
                    )}
                    {ambiguousEnd && (
                        <fieldset>
                            <legend>{plannerText('End occurrence')}</legend>
                            <label>
                                <input
                                    type="radio"
                                    aria-label={plannerText(
                                        'Earlier end occurrence'
                                    )}
                                    checked={endDisambiguation === 'earlier'}
                                    onChange={() =>
                                        setEndDisambiguation('earlier')
                                    }
                                />
                                {plannerText('Earlier')}
                            </label>
                            <label>
                                <input
                                    type="radio"
                                    aria-label={plannerText(
                                        'Later end occurrence'
                                    )}
                                    checked={endDisambiguation === 'later'}
                                    onChange={() =>
                                        setEndDisambiguation('later')
                                    }
                                />
                                {plannerText('Later')}
                            </label>
                        </fieldset>
                    )}
                    <button
                        className="lp-primary"
                        type="button"
                        onClick={previewTimes}
                    >
                        {plannerText('Preview changes')}
                    </button>
                </fieldset>
            )}
            <div className="lp-event-options">
                {block.lock_policy !== 'locked' && (
                    <button
                        type="button"
                        disabled={surfaceLocked}
                        className="lp-state-action"
                        onClick={() => void begin(stateOperation(block))}
                    >
                        {block.state === 'cancelled'
                            ? plannerText('Restore block')
                            : plannerText('Cancel block')}
                    </button>
                )}
                <button
                    type="button"
                    disabled={surfaceLocked}
                    onClick={() => void begin(notificationOperation(block))}
                >
                    {block.notification_mode === 'muted'
                        ? plannerText('Unmute reminder')
                        : plannerText('Mute reminder')}
                </button>
            </div>
            {block.state === 'scheduled' &&
                Date.parse(block.start_at) <= now.getTime() && (
                    <div className="lp-event-result">
                        <h3>{plannerText('Result')}</h3>
                        <div className="lp-switch">
                            {(['done', 'not_done', null] as const).map(
                                (value) => (
                                    <button
                                        type="button"
                                        disabled={surfaceLocked}
                                        key={value ?? 'unconfirmed'}
                                        aria-pressed={
                                            (block.outcome ?? null) === value
                                        }
                                        onClick={() =>
                                            void begin(
                                                outcomeOperation(block, value)
                                            )
                                        }
                                    >
                                        {value === 'done'
                                            ? plannerText('Done')
                                            : value === 'not_done'
                                              ? plannerText('Not done')
                                              : plannerText('Unconfirmed')}
                                    </button>
                                )
                            )}
                        </div>
                    </div>
                )}
            {confirmUnlock && (
                <div role="dialog" aria-label={plannerText('Unlock block?')}>
                    <p>
                        {plannerText(
                            'Locked scheduling must be unlocked as a separate change.'
                        )}
                    </p>
                    <button
                        type="button"
                        disabled={surfaceLocked}
                        onClick={() => setConfirmUnlock(false)}
                    >
                        {plannerText('Keep locked')}
                    </button>
                    <button
                        type="button"
                        disabled={surfaceLocked}
                        onClick={() => {
                            setConfirmUnlock(false);
                            void begin(lockOperation(block, 'protected'));
                        }}
                    >
                        {plannerText('Preview unlock')}
                    </button>
                </div>
            )}
            {error && <p role="alert">{error}</p>}
        </aside>
    );
};

export function useBlockCreateAttemptSnapshot(ownerUid: string | null) {
    const subscribe = useCallback(
            (listener: () => void) =>
                ownerUid
                    ? subscribeBlockCreateAttempts(ownerUid, listener)
                    : () => undefined,
            [ownerUid]
        ),
        read = useCallback(
            () => getBlockCreateAttemptSnapshot(ownerUid),
            [ownerUid]
        );
    return useSyncExternalStore(subscribe, read, read);
}
export interface NewBlockEditorProps {
    ownerUid: string;
    initialDate: string;
    initialStartLocal?: string;
    initialEndLocal?: string;
    initialTaskUid?: string | null;
    ownerTimezone: string;
    context: ContextSeal;
    tasks: PlannerContextTask[];
    impactLabels?: Readonly<Record<string, string>>;
    onReload(
        uid: string,
        startLocalDate: string
    ): Promise<ScheduleBlock | null>;
    onClose(): void;
    onExistingBlock?(block: ScheduleBlock): void;
}
const lockLabels = {
    flexible: 'Можно двигать',
    protected: 'Спросить меня',
    locked: 'Зафиксировать',
} as const;

// Use the sealed draft even if a pending confirmation outlives the route.
function reservationLabel(draft: Readonly<BlockCreateDraft>, name: string) {
    const fmt = new Intl.DateTimeFormat('ru-RU', {
        timeZone: draft.ownerTimezone,
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
    });
    const first = fmt.format(new Date(draft.startAt));
    const last =
        draft.startLocal.slice(0, 10) === draft.endLocal.slice(0, 10)
            ? draft.endLocal.slice(11, 16)
            : fmt.format(new Date(draft.endAt));
    return [name, first + '–' + last, lockLabels[draft.lockPolicy]].join(' · ');
}

export const NewBlockEditor: React.FC<NewBlockEditorProps> = ({
    ownerUid,
    initialDate,
    initialStartLocal,
    initialEndLocal,
    initialTaskUid,
    ownerTimezone,
    context,
    tasks,
    impactLabels,
    onReload,
    onClose,
    onExistingBlock,
}) => {
    usePlannerLanguage();

    const snapshot = useBlockCreateAttemptSnapshot(ownerUid),
        entry = snapshot.entry,
        seed = entry?.draft,
        eligibleTasks = tasks.filter(
            (task) =>
                (task.state === 'open' || task.state === 'waiting') &&
                task.archived_at === null &&
                task.scheduling_eligible
        );
    const [uid, setUid] = useState(() => seed?.uid ?? crypto.randomUUID());
    const [kind, setKind] = useState<BlockCreateDraft['kind']>(
        seed?.kind ?? 'task'
    );
    const [taskUid, setTaskUid] = useState(
        seed?.taskUid ??
            (initialTaskUid
                ? eligibleTasks.find((t) => t.uid === initialTaskUid)?.uid
                : eligibleTasks[0]?.uid) ??
            ''
    );
    const selectedTask = eligibleTasks.find((task) => task.uid === taskUid);
    const recurring = Boolean(
        selectedTask?.recurrence_type && selectedTask.recurrence_type !== 'none'
    );
    const [occurrence, setOccurrence] = useState(
        seed?.occurrenceLocalDate ?? initialDate
    );
    const [start, setStart] = useState(
            seed?.startLocal ?? initialStartLocal ?? `${initialDate}T09:00`
        ),
        [end, setEnd] = useState(
            seed?.endLocal ?? initialEndLocal ?? `${initialDate}T09:30`
        ),
        [lockPolicy, setLockPolicy] = useState<
            'flexible' | 'protected' | 'locked'
        >(seed?.lockPolicy ?? 'flexible'),
        [localError, setLocalError] = useState<string | null>(null),
        [startDisambiguation, setStartDisambiguation] =
            useState<LocalDisambiguation>(
                seed?.startDisambiguation ?? 'reject'
            ),
        [endDisambiguation, setEndDisambiguation] =
            useState<LocalDisambiguation>(seed?.endDisambiguation ?? 'reject'),
        [ambiguousStart, setAmbiguousStart] = useState(false),
        [ambiguousEnd, setAmbiguousEnd] = useState(false);
    const panel = useRef<HTMLElement>(null),
        closeButton = useRef<HTMLButtonElement>(null),
        trigger = useRef<HTMLElement | null>(null),
        automaticPrepare = useRef<string | null>(null),
        automaticRecovery = useRef<string | null>(null),
        completedRecovery = useRef(false);
    useEffect(() => {
        trigger.current =
            document.activeElement instanceof HTMLElement
                ? document.activeElement
                : null;
        closeButton.current?.focus();
        return () => trigger.current?.focus();
    }, []);
    const wall = (
            value: string,
            choice: LocalDisambiguation,
            setAmbiguous: (value: boolean) => void
        ) => {
            try {
                const result = ownerWallTimeToInstant(
                    value,
                    ownerTimezone,
                    choice
                );
                setAmbiguous(false);
                return result;
            } catch (caught) {
                if (
                    caught instanceof Error &&
                    caught.message === 'OWNER_TIME_DST_AMBIGUOUS'
                ) {
                    setAmbiguous(true);
                    return null;
                }
                throw caught;
            }
        },
        adopt = (draft: Readonly<BlockCreateDraft>) => {
            setUid(draft.uid);
            setKind(draft.kind);
            setTaskUid(draft.taskUid);
            setOccurrence(draft.occurrenceLocalDate ?? draft.initialDate);
            setStart(draft.startLocal);
            setEnd(draft.endLocal);
            setLockPolicy(draft.lockPolicy);
            setStartDisambiguation(draft.startDisambiguation);
            setEndDisambiguation(draft.endDisambiguation);
        };
    const begin = async () => {
        if (entry) return;
        let startAt: string | null, endAt: string | null;
        try {
            startAt = wall(start, startDisambiguation, setAmbiguousStart);
            endAt = wall(end, endDisambiguation, setAmbiguousEnd);
        } catch (caught) {
            setLocalError(
                caught instanceof Error
                    ? caught.message
                    : plannerText('Invalid owner time')
            );
            return;
        }
        if (!startAt || !endAt) {
            setLocalError(
                plannerText(
                    'Choose each ambiguous start or end occurrence independently.'
                )
            );
            return;
        }
        if (Date.parse(endAt) <= Date.parse(startAt)) {
            setLocalError(plannerText('End must be after start'));
            return;
        }
        if (!taskUid || !eligibleTasks.some((task) => task.uid === taskUid)) {
            setLocalError(
                plannerText('Choose an eligible open or waiting task anchor')
            );
            return;
        }
        if (recurring && !occurrence) {
            setLocalError(plannerText('Choose the original recurrence date'));
            return;
        }
        setLocalError(null);
        try {
            await beginBlockCreateAttempt(ownerUid, {
                uid,
                initialDate,
                ownerTimezone,
                context,
                kind,
                taskUid,
                ...(recurring ? { occurrenceLocalDate: occurrence } : {}),
                startLocal: start,
                endLocal: end,
                startAt,
                endAt,
                lockPolicy,
                startDisambiguation,
                endDisambiguation,
            });
        } catch (caught) {
            if (
                caught instanceof PlannerHttpError &&
                caught.code === 'INVALID_RECURRENCE_OCCURRENCE'
            ) {
                setLocalError(
                    plannerText(
                        'Choose an original recurrence date within the next 14 days.'
                    )
                );
            } else if (!isPlannerConflict(caught))
                setLocalError(
                    caught instanceof Error
                        ? caught.message
                        : plannerText('Unable to preview')
                );
        }
    };
    const recover = useCallback(async () => {
        try {
            const result = await recoverBlockCreateAttempt(ownerUid, onReload);
            if (!result) return;
            if (result.kind === 'preview-collision') {
                completedRecovery.current = false;
                adopt(result.draft);
                setLocalError(
                    plannerText(
                        'Calendar reloaded; draft retained with a fresh block identity.'
                    )
                );
                return;
            }
            if (result.kind === 'preview-stale') {
                completedRecovery.current = false;
                adopt(result.draft);
                setLocalError(
                    plannerText(
                        'Calendar changed. Fresh context loaded; preview the retained draft again.'
                    )
                );
                return;
            }
            if (!completedRecovery.current) {
                completedRecovery.current = true;
                onClose();
                if (result.kind === 'existing-occurrence')
                    onExistingBlock?.(result.block);
            }
        } catch {
            /* registry snapshot owns the exact visible recovery error */
        }
    }, [onClose, onExistingBlock, onReload, ownerUid]);
    useEffect(() => {
        if (!entry || entry.phase !== 'preparing' || entry.prepared) return;
        const key = `${entry.attemptId}:prepare`;
        if (automaticPrepare.current === key) return;
        automaticPrepare.current = key;
        void beginBlockCreateAttempt(
            ownerUid,
            entry.draft as BlockCreateDraft
        ).catch(() => undefined);
    }, [entry, ownerUid]);
    useEffect(() => {
        if (
            !entry ||
            (entry.phase !== 'committed-reload' &&
                entry.phase !== 'definitive-reload')
        )
            return;
        const key = `${entry.attemptId}:${entry.phase}`;
        if (automaticRecovery.current === key) return;
        automaticRecovery.current = key;
        void recover();
    }, [entry, recover]);
    const previewOpen = Boolean(
            entry?.prepared &&
                (entry.phase === 'ready' ||
                    entry.phase === 'applying' ||
                    entry.phase === 'ambiguous')
        ),
        busy = entry?.phase === 'preparing' || entry?.phase === 'applying',
        fieldsLocked = entry !== null,
        closeLocked = Boolean(
            entry &&
                (entry.dispatched ||
                    entry.phase === 'definitive-reload' ||
                    entry.phase === 'committed-reload')
        ),
        close = () => {
            if (entry && !discardBlockCreateAttempt(ownerUid)) return;
            onClose();
        },
        apply = async () => {
            try {
                await applyBlockCreateAttempt(ownerUid);
            } catch {
                /* registry snapshot exposes the retry or recovery state */
            }
        },
        recoveryLabel =
            entry?.phase === 'ambiguous'
                ? plannerText('Retry exact block create')
                : plannerText('Reload calendar'),
        error = entry?.message ?? localError;
    return (
        <aside
            ref={panel}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label={plannerText('Add schedule block')}
            aria-busy={busy}
            onKeyDown={(event) =>
                dialogKeys(
                    event,
                    panel.current,
                    Boolean(busy),
                    previewOpen,
                    close
                )
            }
            className="lp-block-editor fixed inset-y-16 right-0 z-40 w-full max-w-sm border-l border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-800"
        >
            <button
                ref={closeButton}
                type="button"
                disabled={Boolean(busy) || closeLocked}
                onClick={close}
            >
                {plannerText('Close')}
            </button>
            <h2>{plannerText('Add schedule block')}</h2>
            <label>
                {plannerText('Kind')}
                <select
                    disabled={fieldsLocked}
                    value={kind}
                    onChange={(event) =>
                        setKind(event.target.value as typeof kind)
                    }
                >
                    <option value="task">{plannerText('Task')}</option>
                    <option value="fixed_event">
                        {plannerText('Fixed event')}
                    </option>
                    <option value="rest">{plannerText('Rest')}</option>
                </select>
            </label>
            <label>
                {kind === 'task'
                    ? plannerText('Task')
                    : plannerText('Task anchor')}
                <select
                    aria-label={
                        kind === 'task'
                            ? plannerText('Task')
                            : plannerText('Task anchor')
                    }
                    disabled={fieldsLocked}
                    value={taskUid}
                    onChange={(event) => setTaskUid(event.target.value)}
                >
                    <option value="">{plannerText('Choose task')}</option>
                    {eligibleTasks.map((task) => (
                        <option key={task.uid} value={task.uid}>
                            {task.name}
                        </option>
                    ))}
                </select>
            </label>
            {recurring && (
                <label>
                    {plannerText('Original recurrence date')}
                    <input
                        disabled={fieldsLocked}
                        type="date"
                        value={occurrence}
                        onChange={(event) => setOccurrence(event.target.value)}
                    />
                </label>
            )}
            <label>
                {plannerText('Start')}
                <input
                    disabled={fieldsLocked}
                    type="datetime-local"
                    value={start}
                    onChange={(event) => {
                        setStart(event.target.value);
                        setStartDisambiguation('reject');
                        setAmbiguousStart(false);
                    }}
                />
            </label>
            <label>
                {plannerText('End')}
                <input
                    disabled={fieldsLocked}
                    type="datetime-local"
                    value={end}
                    onChange={(event) => {
                        setEnd(event.target.value);
                        setEndDisambiguation('reject');
                        setAmbiguousEnd(false);
                    }}
                />
            </label>
            {ambiguousStart && (
                <fieldset disabled={fieldsLocked}>
                    <legend>{plannerText('Start occurrence')}</legend>
                    <label>
                        <input
                            type="radio"
                            aria-label={plannerText('Earlier start occurrence')}
                            checked={startDisambiguation === 'earlier'}
                            onChange={() => setStartDisambiguation('earlier')}
                        />
                        {plannerText('Earlier')}
                    </label>
                    <label>
                        <input
                            type="radio"
                            aria-label={plannerText('Later start occurrence')}
                            checked={startDisambiguation === 'later'}
                            onChange={() => setStartDisambiguation('later')}
                        />
                        {plannerText('Later')}
                    </label>
                </fieldset>
            )}
            {ambiguousEnd && (
                <fieldset disabled={fieldsLocked}>
                    <legend>{plannerText('End occurrence')}</legend>
                    <label>
                        <input
                            type="radio"
                            aria-label={plannerText('Earlier end occurrence')}
                            checked={endDisambiguation === 'earlier'}
                            onChange={() => setEndDisambiguation('earlier')}
                        />
                        {plannerText('Earlier')}
                    </label>
                    <label>
                        <input
                            type="radio"
                            aria-label={plannerText('Later end occurrence')}
                            checked={endDisambiguation === 'later'}
                            onChange={() => setEndDisambiguation('later')}
                        />
                        {plannerText('Later')}
                    </label>
                </fieldset>
            )}
            <label>
                {plannerText('Lock policy')}
                <select
                    disabled={fieldsLocked}
                    value={lockPolicy}
                    onChange={(event) =>
                        setLockPolicy(
                            event.target.value as
                                | 'flexible'
                                | 'protected'
                                | 'locked'
                        )
                    }
                >
                    <option value="flexible">{lockLabels.flexible}</option>
                    <option value="protected">{lockLabels.protected}</option>
                    <option value="locked">{lockLabels.locked}</option>
                </select>
            </label>
            <button
                type="button"
                disabled={fieldsLocked}
                className="lp-primary"
                onClick={() => void begin()}
            >
                {plannerText('Preview new block')}
            </button>
            {entry &&
                (entry.phase === 'ambiguous' ||
                    entry.phase === 'committed-reload' ||
                    entry.phase === 'definitive-reload') && (
                    <button
                        type="button"
                        disabled={Boolean(busy)}
                        onClick={() => void recover()}
                    >
                        {recoveryLabel}
                    </button>
                )}
            {error && <p role="alert">{error}</p>}
            {previewOpen && entry?.prepared && (
                <PlannerPreviewDialog
                    open
                    title={plannerText('Confirm new block')}
                    preview={entry.prepared.preview}
                    labels={{
                        ...impactLabels,
                        [entry.draft.uid]: reservationLabel(
                            entry.draft,
                            tasks.find(
                                (task) => task.uid === entry.draft.taskUid
                            )?.name ??
                                impactLabels?.[entry.draft.taskUid] ??
                                plannerText('Task')
                        ),
                    }}
                    choices={entry.choices as Record<string, 'keep' | 'cancel'>}
                    busy={Boolean(busy)}
                    backDisabled={entry.dispatched}
                    backMessage="This block create was dispatched. Retry the exact UID and receipt; Back cannot start another block."
                    onChoice={(choiceUid, value) =>
                        setBlockCreateChoice(ownerUid, choiceUid, value)
                    }
                    onApply={apply}
                    onClose={() => {
                        discardBlockCreateAttempt(ownerUid);
                    }}
                />
            )}
        </aside>
    );
};

export default BlockEditor;
