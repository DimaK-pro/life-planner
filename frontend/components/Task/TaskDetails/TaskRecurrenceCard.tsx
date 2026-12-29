import {
    plannerText,
    usePlannerLanguage,
} from '../../../utils/plannerTranslation';
import React, { useEffect, useRef, useState } from 'react';
import type { Task } from '../../../entities/Task';
import type { PlannerOperation } from '../../../utils/plannerService';
import {
    recurrenceDraftFromTask,
    recurrenceSetOperation,
    type RecurrenceDraft,
} from '../../../utils/taskPlannerAdapter';
import { TaskPreviewCancelled } from '../../../utils/taskMutationErrors';
import { getCurrentUser } from '../../../utils/userUtils';
import TaskRecurrenceSection from '../TaskForm/TaskRecurrenceSection';

type Phase = 'idle' | 'confirming_conversion' | 'previewing';
interface Props {
    task: Task;
    ownerTimezone: string;
    disabled?: boolean;
    onPreview: (operation: PlannerOperation) => void | Promise<void>;
}
interface Consent {
    operation: PlannerOperation;
    signature: string;
    ownerUid: string | null;
    identity: string;
}
const freezeOperation = (operation: PlannerOperation): PlannerOperation => {
    const copy = JSON.parse(JSON.stringify(operation));
    for (const value of Object.values(copy))
        if (value && typeof value === 'object') Object.freeze(value);
    return Object.freeze(copy);
};
const initialDraft = (task: Task, timezone: string): RecurrenceDraft | null => {
    if (!task.due_date) return null;
    try {
        return recurrenceDraftFromTask(
            {
                ...task,
                recurrence_type:
                    task.recurrence_type && task.recurrence_type !== 'none'
                        ? task.recurrence_type
                        : 'weekly',
            },
            timezone
        );
    } catch {
        return null;
    }
};
export default function TaskRecurrenceCard({
    task,
    ownerTimezone,
    disabled = false,
    onPreview,
}: Props) {
    usePlannerLanguage();

    const ownerUid = getCurrentUser()?.uid ?? null,
        identity = JSON.stringify([ownerUid, task.uid]);
    const signature = JSON.stringify([
        identity,
        task.planner_revision,
        task.due_date,
        task.completion_based,
        task.recurrence_type,
        task.recurrence_interval,
        task.recurrence_end_date,
        task.recurrence_weekdays,
        task.recurrence_weekday,
        task.recurrence_month_day,
        task.recurrence_week_of_month,
        ownerTimezone,
    ]);
    const [draft, setDraft] = useState<RecurrenceDraft | null>(() =>
            initialDraft(task, ownerTimezone)
        ),
        [phase, setPhase] = useState<Phase>('idle'),
        [error, setError] = useState<string | null>(null);
    const dirty = useRef(false),
        submitting = useRef(false),
        active = useRef<Consent | null>(null),
        mounted = useRef(true),
        previousIdentity = useRef(identity),
        latest = useRef({ identity, signature, disabled });
    latest.current = { identity, signature, disabled };
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);
    useEffect(() => {
        if (previousIdentity.current !== identity) {
            previousIdentity.current = identity;
            dirty.current = false;
            submitting.current = false;
            active.current = null;
            setPhase('idle');
            setError(null);
            setDraft(initialDraft(task, ownerTimezone));
            return;
        }
        if (
            active.current &&
            active.current.signature !== signature &&
            phase === 'confirming_conversion'
        ) {
            active.current = null;
            setPhase('idle');
            setError(
                plannerText(
                    'Task changed. Review recurrence and confirm again.'
                )
            );
        }
        if (!dirty.current && !active.current)
            setDraft(initialDraft(task, ownerTimezone));
    }, [identity, signature]); // Canonical refresh must preserve a user's unsaved recurrence draft.
    const owns = (consent: Consent) =>
        mounted.current &&
        latest.current.identity === consent.identity &&
        (getCurrentUser()?.uid ?? null) === consent.ownerUid;
    const preview = async (consent: Consent) => {
        if (
            submitting.current ||
            latest.current.disabled ||
            active.current !== consent ||
            !owns(consent) ||
            latest.current.signature !== consent.signature
        )
            return;
        submitting.current = true;
        setPhase('previewing');
        try {
            await onPreview(consent.operation);
            if (owns(consent)) dirty.current = false;
        } catch (caught) {
            if (owns(consent) && !(caught instanceof TaskPreviewCancelled))
                setError(
                    caught instanceof Error
                        ? caught.message
                        : plannerText('Unable to preview recurrence.')
                );
        } finally {
            if (owns(consent) && active.current === consent) {
                submitting.current = false;
                active.current = null;
                setPhase('idle');
            }
        }
    };
    const request = () => {
        if (latest.current.disabled || active.current || !draft) return;
        if ((getCurrentUser()?.uid ?? null) !== ownerUid) return;
        setError(null);
        try {
            const consent = {
                operation: freezeOperation(recurrenceSetOperation(task, draft)),
                signature,
                ownerUid,
                identity,
            };
            active.current = consent;
            dirty.current = true;
            if (task.completion_based) setPhase('confirming_conversion');
            else void preview(consent);
        } catch (caught) {
            setError(
                caught instanceof Error
                    ? caught.message
                    : plannerText('Unable to preview recurrence.')
            );
        }
    };
    const confirm = () => {
        const consent = active.current;
        if (
            !consent ||
            phase !== 'confirming_conversion' ||
            latest.current.disabled
        )
            return;
        if (!owns(consent) || consent.signature !== latest.current.signature) {
            active.current = null;
            setPhase('idle');
            return;
        }
        setPhase('previewing');
        void preview(consent);
    };
    if (!task.due_date || !draft)
        return (
            <section className="border-b border-gray-200 py-4 dark:border-gray-700">
                <p>
                    {plannerText(
                        'Set a due date before adding calendar recurrence.'
                    )}
                </p>
            </section>
        );
    return (
        <section className="space-y-3 border-b border-gray-200 py-4 dark:border-gray-700">
            <TaskRecurrenceSection
                value={draft}
                anchorDate={task.due_date}
                ownerTimezone={ownerTimezone}
                disabled={disabled || phase !== 'idle'}
                onChange={(value) => {
                    if (latest.current.disabled || active.current) return;
                    dirty.current = true;
                    setDraft(value);
                    setError(null);
                }}
            />
            {error && (
                <p
                    role="alert"
                    className="text-sm text-red-600 dark:text-red-400"
                >
                    {error}
                </p>
            )}
            <button
                type="button"
                disabled={disabled || phase !== 'idle'}
                className="rounded-lg bg-blue-600 px-3 py-2 text-sm text-white hover:bg-blue-700 disabled:opacity-50"
                onClick={request}
            >
                {plannerText('Preview recurrence')}
            </button>
            {phase === 'confirming_conversion' && (
                <div
                    role="dialog"
                    aria-modal="true"
                    aria-label={plannerText(
                        'Convert completion-based recurrence?'
                    )}
                    className="space-y-3 rounded-lg border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-900"
                >
                    <p className="text-sm text-gray-700 dark:text-gray-300">
                        {plannerText(
                            'This legacy rule runs after completion. Convert it to calendar recurrence?'
                        )}
                    </p>
                    <div className="flex flex-wrap gap-2">
                        <button
                            type="button"
                            disabled={disabled}
                            className="rounded-lg border border-gray-300 px-3 py-2 text-sm dark:border-gray-700"
                            onClick={() => {
                                if (
                                    latest.current.disabled ||
                                    phase !== 'confirming_conversion'
                                )
                                    return;
                                active.current = null;
                                setPhase('idle');
                            }}
                        >
                            {plannerText('Cancel')}
                        </button>
                        <button
                            type="button"
                            disabled={disabled}
                            className="rounded-lg bg-blue-600 px-3 py-2 text-sm text-white disabled:opacity-50"
                            onClick={confirm}
                        >
                            {plannerText('Convert to calendar recurrence')}
                        </button>
                    </div>
                </div>
            )}
        </section>
    );
}
