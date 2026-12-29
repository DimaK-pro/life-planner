import {
    plannerText,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import React, { useEffect, useRef, useState } from 'react';
import { readReminder } from '../../utils/dueReminders';
import type {
    DeepReadonly,
    PlannerEffect,
    PlannerPreview,
} from '../../utils/plannerService';
type Choice = 'keep' | 'cancel';
const focusableControls = (element: HTMLElement) =>
    Array.from(
        element.querySelectorAll<HTMLElement>(
            'button,input,select,textarea,a[href],[tabindex]'
        )
    ).filter(
        (control) =>
            !control.matches(':disabled,[hidden],[type="hidden"]') &&
            control.tabIndex >= 0
    );
const targetNames = {
    task: 'task',
    project: 'project',
    goal: 'goal',
    area: 'area',
    schedule_block: 'schedule block',
    settings: 'settings',
    agreement: 'agreement',
    recurring_occurrence: 'Recurring task',
    inbox_item: 'Inbox item',
};
function deadlineDetails(effect: DeepReadonly<PlannerEffect>) {
    const after = effect.after;
    if (!after || effect.target_type !== 'task') return '';
    const details: string[] = [];
    if (effect.type === 'recurrence_change' && effect.action === 'set') {
        const unit =
            after.recurrence_type === 'daily'
                ? 'Interval in days'
                : after.recurrence_type === 'weekly'
                  ? 'Interval in weeks'
                  : 'Interval in months';
        if (typeof after.recurrence_interval === 'number')
            details.push(plannerText(unit) + ' · ' + after.recurrence_interval);
        if (
            after.recurrence_type === 'monthly' &&
            typeof after.recurrence_month_day === 'number'
        )
            details.push(
                plannerText('Day of month') + ' · ' + after.recurrence_month_day
            );
        if (after.recurrence_type === 'monthly_last_day')
            details.push(plannerText('Monthly on last day'));
    }
    if (
        (effect.type === 'task_create' || effect.type === 'task_update') &&
        Array.isArray(after.tag_names) &&
        after.due_date
    ) {
        const { days } = readReminder(
            after.tag_names.filter(
                (name): name is string => typeof name === 'string'
            )
        );
        if (days !== null)
            details.push(
                days === 0
                    ? plannerText('On the due date')
                    : plannerText('Days ahead') + ' · ' + days
            );
    }
    return details.join(' / ');
}
const describeEffect = (
    effect: DeepReadonly<PlannerEffect>,
    choice?: Choice
) => {
    if (effect.type === 'block_cancel')
        return choice === 'keep'
            ? plannerText('Keep unchanged')
            : plannerText('Cancel');
    if (effect.type === 'task_lifecycle' || effect.type === 'scope_lifecycle') {
        if (effect.after?.archived_at && !effect.before?.archived_at)
            return plannerText('Archive');
        if (effect.before?.archived_at && effect.after?.archived_at === null)
            return plannerText('Reactivate');
    }
    if (effect.type === 'recurrence_change')
        return effect.action === 'stop'
            ? plannerText('Stop repeating')
            : plannerText('Update repeat rule');
    return (
        (
            {
                task_create: plannerText('Create'),
                occurrence_complete: plannerText('Complete this occurrence'),
                inbox_capture: plannerText('Save to Inbox'),
                block_create: plannerText('Schedule'),
                scope_create: plannerText('Create'),
                block_move: plannerText('Move'),
                block_resize: plannerText('Resize'),
                block_outcome: plannerText('Update outcome'),
                block_lock: plannerText('Update protection'),
            } as Record<string, string>
        )[effect.type] ?? plannerText('Update')
    );
};
export interface PlannerPreviewDialogProps {
    open: boolean;
    title: string;
    preview: DeepReadonly<PlannerPreview>;
    labels?: Readonly<Record<string, string>>;
    choices: Record<string, Choice>;
    busy: boolean;
    onChoice(uid: string, value: Choice): void;
    onApply(): Promise<void>;
    onClose(): void;
    backDisabled?: boolean;
    backMessage?: string;
    applyLabel?: string;
    error?: string;
}
const PlannerPreviewDialog: React.FC<PlannerPreviewDialogProps> = ({
    open,
    title,
    preview,
    labels = {},
    choices,
    busy,
    onChoice,
    onApply,
    onClose,
    applyLabel,
    backDisabled = false,
    backMessage,
    error,
}) => {
    usePlannerLanguage();

    const panel = useRef<HTMLDivElement>(null),
        trigger = useRef<HTMLElement | null>(null),
        applyActivation = useRef(false),
        openSession = useRef<object | null>(null),
        sealedActivation = useRef(false),
        frozenView = useRef<Pick<
            PlannerPreviewDialogProps,
            'title' | 'preview' | 'labels' | 'choices'
        > | null>(null),
        [sealed, setSealed] = useState(false),
        [applyError, setApplyError] = useState<string>(),
        closeLocked = sealed || backDisabled;
    useEffect(() => {
        if (!open) {
            frozenView.current = null;
            sealedActivation.current = false;
            setSealed(false);
            setApplyError(undefined);
            return;
        }
        const session = {};
        openSession.current = session;
        applyActivation.current = false;
        trigger.current =
            document.activeElement instanceof HTMLElement
                ? document.activeElement
                : null;
        queueMicrotask(() => {
            if (openSession.current !== session || !panel.current) return;
            (focusableControls(panel.current)[0] ?? panel.current).focus();
        });
        return () => {
            if (openSession.current === session) openSession.current = null;
            trigger.current?.focus();
            trigger.current = null;
        };
    }, [open]);
    useEffect(() => {
        if (!open) return;
        const key = (event: KeyboardEvent) => {
            if (
                event.key === 'Escape' &&
                !busy &&
                !closeLocked &&
                !sealedActivation.current
            ) {
                event.preventDefault();
                onClose();
                return;
            }
            if (event.key !== 'Tab' || !panel.current) return;
            const focusable = focusableControls(panel.current);
            if (!focusable.length) {
                event.preventDefault();
                panel.current.focus();
                return;
            }
            const first = focusable[0],
                last = focusable[focusable.length - 1];
            if (!focusable.includes(document.activeElement as HTMLElement)) {
                event.preventDefault();
                (event.shiftKey ? last : first).focus();
            } else if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first.focus();
            }
        };
        document.addEventListener('keydown', key);
        return () => document.removeEventListener('keydown', key);
    }, [busy, closeLocked, open, onClose]);
    if (!open) return null;
    const shown = frozenView.current ?? { title, preview, labels, choices };
    const options = Object.entries(shown.preview.protected_options ?? {}),
        blockUids = Array.from(
            new Set([
                ...options.map(([uid]) => uid),
                ...shown.preview.normalized_effects
                    .filter((effect) => effect.target_type === 'schedule_block')
                    .map((effect) => effect.uid),
            ])
        ),
        effectLabel = (uid: string) =>
            shown.labels?.[uid] ??
            `Affected schedule block ${blockUids.indexOf(uid) + 1}`,
        retained = shown.preview.normalized_effects.filter(
            (effect) => effect.type === 'block_retained'
        ),
        changedEffects = shown.preview.normalized_effects.filter(
            (effect) => effect.type !== 'block_retained'
        ),
        openDescendants = Array.from(
            new Set(
                shown.preview.normalized_effects.flatMap((effect) =>
                    Array.isArray(effect.open_descendant_uids)
                        ? effect.open_descendant_uids.filter(
                              (uid): uid is string => typeof uid === 'string'
                          )
                        : []
                )
            )
        );
    const complete = options.every(
        ([uid]) =>
            shown.choices[uid] === 'keep' || shown.choices[uid] === 'cancel'
    );
    const close = () => {
        if (!busy && !closeLocked && !sealedActivation.current) onClose();
    };
    return (
        <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="planner-preview-title"
            aria-busy={busy}
            className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4"
        >
            <div
                ref={panel}
                tabIndex={-1}
                className="max-h-[85vh] w-full max-w-lg overflow-auto rounded-lg bg-white p-5 text-gray-900 shadow-xl dark:bg-gray-800 dark:text-gray-100"
            >
                <div className="flex items-center justify-between">
                    <h2
                        id="planner-preview-title"
                        className="text-lg font-semibold"
                    >
                        {shown.title}
                    </h2>
                    <button
                        type="button"
                        aria-label={plannerText('Close preview')}
                        disabled={busy || closeLocked}
                        onClick={close}
                        className="h-8 w-8 rounded-lg text-gray-500 hover:bg-gray-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50 dark:text-gray-400 dark:hover:bg-gray-700"
                    >
                        ×
                    </button>
                </div>
                <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">
                    {plannerText('Actions')} ·{' '}
                    {shown.preview.summary.operation_count}
                    {' / '}
                    {plannerText('Changes')} ·{' '}
                    {shown.preview.summary.effect_count}
                </p>
                {changedEffects.length > 0 && (
                    <ul
                        aria-label={plannerText('Planned effects')}
                        className="mt-4 list-disc pl-5 text-sm"
                    >
                        {changedEffects.map((effect, index) => {
                            const detail = deadlineDetails(effect);
                            return (
                                <li key={`${effect.uid}-${index}`}>
                                    {effect.type === 'block_cancel' &&
                                    shown.preview.protected_options?.[
                                        effect.uid
                                    ] &&
                                    !shown.choices[effect.uid]
                                        ? plannerText(
                                              'Choose whether to keep or cancel'
                                          )
                                        : describeEffect(
                                              effect,
                                              shown.choices[effect.uid]
                                          )}{' '}
                                    ·{' '}
                                    {effect.target_type === 'schedule_block'
                                        ? effectLabel(effect.uid)
                                        : (shown.labels?.[effect.uid] ??
                                          `Affected ${targetNames[effect.target_type] ?? 'item'} ${index + 1}`)}
                                    {detail && (
                                        <span className="block text-xs text-gray-600 dark:text-gray-300">
                                            {detail}
                                        </span>
                                    )}
                                </li>
                            );
                        })}
                    </ul>
                )}
                {retained.length > 0 && (
                    <section className="mt-4">
                        <h3 className="font-medium">
                            {plannerText('Locked blocks stay unchanged')}
                        </h3>
                        <ul>
                            {retained.map((effect) => (
                                <li key={effect.uid}>
                                    {effectLabel(effect.uid)}
                                </li>
                            ))}
                        </ul>
                    </section>
                )}
                {openDescendants.length > 0 && (
                    <section className="mt-4 text-sm">
                        <h3 className="font-medium">
                            {plannerText('Open subtasks stay unchanged')}
                        </h3>
                        <ul>
                            {openDescendants.map((uid, index) => (
                                <li key={uid}>
                                    {shown.labels?.[uid] ??
                                        `Open subtask ${index + 1}`}
                                </li>
                            ))}
                        </ul>
                    </section>
                )}
                {options.length > 0 && (
                    <fieldset
                        disabled={busy || closeLocked}
                        aria-label={plannerText('Protected block choices')}
                        className="mt-4 text-sm"
                    >
                        <legend className="font-medium">
                            {plannerText('Protected block choices')}
                        </legend>
                        {options.map(([uid]) => {
                            const title = effectLabel(uid);
                            return (
                                <div key={uid} className="mt-2">
                                    <span className="block mb-1">{title}</span>
                                    <label className="mr-4 inline-flex items-center gap-2">
                                        <input
                                            aria-label={`Keep ${title}`}
                                            type="radio"
                                            name={uid}
                                            checked={
                                                shown.choices[uid] === 'keep'
                                            }
                                            onChange={() => {
                                                if (
                                                    !busy &&
                                                    !closeLocked &&
                                                    !sealedActivation.current
                                                )
                                                    onChoice(uid, 'keep');
                                            }}
                                        />
                                        {plannerText('Keep')}
                                    </label>
                                    <label className="inline-flex items-center gap-2">
                                        <input
                                            aria-label={`Cancel ${title}`}
                                            type="radio"
                                            name={uid}
                                            checked={
                                                shown.choices[uid] === 'cancel'
                                            }
                                            onChange={() => {
                                                if (
                                                    !busy &&
                                                    !closeLocked &&
                                                    !sealedActivation.current
                                                )
                                                    onChoice(uid, 'cancel');
                                            }}
                                        />
                                        {plannerText('Cancel')}
                                    </label>
                                </div>
                            );
                        })}
                    </fieldset>
                )}
                {closeLocked && (
                    <p
                        role="status"
                        className="mt-4 text-sm text-gray-600 dark:text-gray-300"
                    >
                        {backMessage ??
                            plannerText(
                                'The attempt is sealed. Retry uses the same frozen choices and request; Back cannot create a new attempt.'
                            )}
                    </p>
                )}
                {(error || applyError) && (
                    <p
                        role="alert"
                        className="mt-3 text-sm text-red-600 dark:text-red-400"
                    >
                        {error || applyError}
                    </p>
                )}
                <div className="mt-5 flex justify-end gap-2">
                    <button
                        type="button"
                        disabled={busy || closeLocked}
                        onClick={close}
                        className="rounded-lg bg-gray-200 px-3 py-2 text-sm text-gray-700 hover:bg-gray-300 disabled:opacity-50 dark:bg-gray-700 dark:text-gray-200 dark:hover:bg-gray-600"
                    >
                        {plannerText('Back')}
                    </button>
                    <button
                        type="button"
                        disabled={busy || !complete}
                        onClick={() => {
                            if (applyActivation.current || busy || !complete)
                                return;
                            applyActivation.current = true;
                            sealedActivation.current = true;
                            frozenView.current ??= {
                                title,
                                preview,
                                labels: { ...labels },
                                choices: { ...choices },
                            };
                            setSealed(true);
                            setApplyError(undefined);
                            const session = openSession.current;
                            void (async () => {
                                try {
                                    await onApply();
                                } catch (cause) {
                                    if (
                                        session &&
                                        openSession.current === session
                                    )
                                        setApplyError(
                                            cause instanceof Error
                                                ? cause.message
                                                : plannerText(
                                                      'Unable to confirm the result. Retry the same changes.'
                                                  )
                                        );
                                } finally {
                                    if (
                                        session &&
                                        openSession.current === session
                                    )
                                        applyActivation.current = false;
                                }
                            })();
                        }}
                        className="rounded-lg bg-blue-600 px-3 py-2 text-sm text-white hover:bg-blue-700 disabled:opacity-50"
                    >
                        {applyLabel ?? plannerText('Apply changes')}
                    </button>
                </div>
            </div>
        </div>
    );
};
export default PlannerPreviewDialog;
