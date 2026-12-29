import { ParentPath } from './ParentPath';
import React, { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type {
    DueReminder,
    PlannerContextEnvelope,
} from '../../entities/PlannerContext';
import { completeDeadline } from '../../utils/dueReminders';
import { getCurrentUser } from '../../utils/userUtils';
import {
    plannerText as p,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import {
    applyPlannerChanges,
    applyPreparedPlannerAttempt,
    isPlannerConflict,
    plannerImpactLabels,
    preparePlannerAttempt,
    previewPlannerChanges,
    type PreparedPlannerAttempt,
} from '../../utils/plannerService';
import PlannerPreviewDialog from '../Planner/PlannerPreviewDialog';
import { dateLabel } from './PlannerRows';
import './dueReminders.css';

interface Props {
    context: PlannerContextEnvelope;
    onReload: () => Promise<unknown>;
    taskUid?: string;
    disabled?: boolean;
}
type Choice = 'keep' | 'cancel';

export default function DueReminders({
    context,
    onReload,
    taskUid,
    disabled,
}: Props) {
    usePlannerLanguage();
    const owner = getCurrentUser()?.uid;
    const pending = useRef(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [choices, setChoices] = useState<Record<string, Choice>>({});
    const [attempt, setAttempt] = useState<{
        prepared: PreparedPlannerAttempt;
        owner: string;
        title: string;
    }>();
    const tasks = new Map(context.tasks.map((task) => [task.uid, task]));
    const rows = (context.due_reminders ?? []).filter(
        (row) =>
            tasks.has(row.task_uid) && (!taskUid || taskUid === row.task_uid)
    );
    const current = attempt?.owner === owner ? attempt : undefined;
    if (!owner || (!rows.length && !current && !error)) return null;

    const refresh = async () => {
        try {
            await onReload();
        } catch {
            setError(p('Refresh the list to check saved changes.'));
        }
    };
    async function preview(row: DueReminder) {
        const task = tasks.get(row.task_uid);
        if (!owner || !task || pending.current || disabled || current) return;
        pending.current = true;
        setBusy(true);
        setError('');
        try {
            const { from, to, context_etag } = context;
            const prepared = await preparePlannerAttempt(
                {
                    changes: [completeDeadline(task, row)],
                    context: { from, to, context_etag },
                },
                {
                    preview: (input) => previewPlannerChanges(input, owner),
                    newRequestId: () => crypto.randomUUID(),
                }
            );
            if (getCurrentUser()?.uid !== owner) return;
            setChoices({});
            setAttempt({
                prepared,
                owner,
                title: [
                    p('Complete task'),
                    task.name,
                    dateLabel(row.local_date, true),
                ].join(' · '),
            });
        } catch {
            setError(
                p('Could not verify this deadline. Refresh and try again.')
            );
            await refresh();
        } finally {
            pending.current = false;
            setBusy(false);
        }
    }
    async function apply() {
        if (
            !current ||
            pending.current ||
            disabled ||
            current.owner !== getCurrentUser()?.uid
        )
            return;
        pending.current = true;
        setBusy(true);
        try {
            await applyPreparedPlannerAttempt(current.prepared, choices, {
                apply: (input) => applyPlannerChanges(input, current.owner),
            });
            setAttempt(undefined);
            await refresh();
        } catch (caught) {
            if (!isPlannerConflict(caught)) throw caught;
            setAttempt(undefined);
            setError(p('Deadlines changed. Review the current list.'));
            await refresh();
        } finally {
            pending.current = false;
            setBusy(false);
        }
    }
    return (
        <section className="lp-deadlines" aria-label={p('Deadlines')}>
            {!taskUid && <h2>{p('Deadlines')}</h2>}
            {error && <p role="alert">{error}</p>}
            {rows.map((row) => {
                const overdue = row.local_date < context.from;
                const when =
                    row.local_date === context.from
                        ? p('Today')
                        : (overdue ? p('Overdue') + ' · ' : '') +
                          dateLabel(row.local_date);
                const name = tasks.get(row.task_uid)!.name;
                return (
                    <div
                        key={row.task_uid + ':' + row.local_date}
                        className="lp-deadline"
                    >
                        <button
                            type="button"
                            className="lp-task-tick"
                            disabled={disabled || busy || !!current}
                            aria-label={[
                                p('Complete task'),
                                name,
                                row.local_date,
                            ].join(' · ')}
                            title={p('Complete task')}
                            onClick={() => void preview(row)}
                        />
                        <Link to={'/task/' + encodeURIComponent(row.task_uid)}>
                            <ParentPath context={context} uid={row.task_uid} />
                            <b>{name}</b>
                            <small className={overdue ? 'late' : ''}>
                                {row.recurring && p('Repeating') + ' · '}
                                {when}
                            </small>
                        </Link>
                    </div>
                );
            })}
            {current && (
                <PlannerPreviewDialog
                    open
                    title={current.title}
                    preview={current.prepared.preview}
                    labels={plannerImpactLabels(context)}
                    choices={choices}
                    busy={busy}
                    onChoice={(uid, value) =>
                        setChoices((before) => ({ ...before, [uid]: value }))
                    }
                    onApply={apply}
                    onClose={() => setAttempt(undefined)}
                />
            )}
        </section>
    );
}
