import { completeDeadline } from '../../utils/dueReminders';
import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type {
    PaymentDeadline,
    PlannerContextEnvelope,
} from '../../entities/PlannerContext';
import { addOwnerLocalDays, ownerLocalDate } from '../../utils/ownerTime';
import {
    applyPlannerChanges,
    applyPreparedPlannerAttempt,
    getPlannerContext,
    isPlannerConflict,
    plannerImpactLabels,
    preparePlannerAttempt,
    previewPlannerChanges,
    type PreparedPlannerAttempt,
} from '../../utils/plannerService';
import { plannerText } from '../../utils/plannerTranslation';
import PlannerPreviewDialog from '../Planner/PlannerPreviewDialog';

export default function AreaPayments({
    areaUid,
    ownerUid,
    timezone,
    refreshKey,
}: {
    areaUid: string;
    ownerUid: string;
    timezone: string;
    refreshKey: string;
}) {
    const [context, setContext] = useState<PlannerContextEnvelope>();
    const [error, setError] = useState<string>();
    const [attempt, setAttempt] = useState<{
        row: PaymentDeadline;
        prepared: PreparedPlannerAttempt;
    }>();
    const [busy, setBusy] = useState(false);
    const [choices, setChoices] = useState<Record<string, 'keep' | 'cancel'>>(
        {}
    );
    const [reload, setReload] = useState(0);
    const today = ownerLocalDate(new Date(), timezone);
    useEffect(() => {
        let current = true;
        getPlannerContext(
            {
                from: addOwnerLocalDays(today, -305),
                to: addOwnerLocalDays(today, 60),
                scope: { type: 'area', uid: areaUid, archived: false },
            },
            ownerUid
        ).then(
            (result) => {
                if (current) setContext(result);
            },
            () => {
                if (current) setError(plannerText('Unable to load payments'));
            }
        );
        return () => {
            current = false;
        };
    }, [areaUid, ownerUid, refreshKey, reload, today]);

    const payments = (context?.payment_deadlines ?? []).filter(
        (payment) => payment.area_uid === areaUid
    );
    if (!payments.length && !error) return null;
    const groups = [
        {
            label: 'Overdue payments',
            rows: payments.filter((row) => !row.paid && row.local_date < today),
        },
        {
            label: 'Upcoming payments',
            rows: payments.filter(
                (row) => !row.paid && row.local_date >= today
            ),
        },
        {
            label: 'Paid payments',
            rows: payments.filter((row) => row.paid).reverse(),
        },
    ];
    const previewPayment = async (row: PaymentDeadline) => {
        const task = context?.tasks.find((item) => item.uid === row.task_uid);
        if (!task || busy || attempt) return;
        setBusy(true);
        setError(undefined);
        const change = completeDeadline(task, row);
        try {
            const prepared = await preparePlannerAttempt(
                { changes: [change] },
                {
                    preview: (input) => previewPlannerChanges(input, ownerUid),
                    newRequestId: () => crypto.randomUUID(),
                }
            );
            setChoices({});
            setAttempt({ row, prepared });
        } catch {
            setError(plannerText('Unable to preview payment'));
            setReload((value) => value + 1);
        } finally {
            setBusy(false);
        }
    };
    const applyPayment = async () => {
        if (!attempt) return;
        setBusy(true);
        try {
            await applyPreparedPlannerAttempt(attempt.prepared, choices, {
                apply: (input) => applyPlannerChanges(input, ownerUid),
            });
            setAttempt(undefined);
            setReload((value) => value + 1);
        } catch (caught) {
            if (isPlannerConflict(caught)) {
                setAttempt(undefined);
                setReload((value) => value + 1);
                setError(
                    plannerText('Payments changed. Review the current list.')
                );
            } else {
                throw caught;
            }
        } finally {
            setBusy(false);
        }
    };
    return (
        <section className="mb-8 rounded-xl border border-gray-200 p-4 dark:border-gray-700">
            <h2 className="mb-3 text-lg font-semibold">
                {plannerText('Payments')}
            </h2>
            {error && <p role="alert">{error}</p>}
            {groups
                .filter(({ rows }) => rows.length)
                .map(({ label, rows }) => (
                    <div key={label} className="mb-3">
                        <h3 className="text-sm font-semibold">
                            {plannerText(label)}
                        </h3>
                        <ul className="space-y-1">
                            {rows.map((row) => (
                                <li
                                    key={`${row.task_uid}:${row.local_date}`}
                                    className="flex flex-wrap items-center justify-between gap-2"
                                >
                                    <Link
                                        className="underline"
                                        to={`/task/${encodeURIComponent(row.task_uid)}`}
                                    >
                                        {row.local_date} · {row.title}
                                    </Link>
                                    {!row.paid && (
                                        <button
                                            className="rounded border px-2 py-1 text-xs"
                                            type="button"
                                            disabled={busy || Boolean(attempt)}
                                            onClick={() =>
                                                void previewPayment(row)
                                            }
                                        >
                                            {plannerText('Mark paid')}
                                        </button>
                                    )}
                                </li>
                            ))}
                        </ul>
                    </div>
                ))}
            {attempt && (
                <PlannerPreviewDialog
                    open
                    title={`${plannerText('Mark paid')} · ${attempt.row.title} · ${attempt.row.local_date}`}
                    preview={attempt.prepared.preview}
                    labels={context ? plannerImpactLabels(context) : undefined}
                    choices={choices}
                    busy={busy}
                    onChoice={(uid, value) =>
                        setChoices((previous) => ({
                            ...previous,
                            [uid]: value,
                        }))
                    }
                    onApply={applyPayment}
                    onClose={() => setAttempt(undefined)}
                />
            )}
        </section>
    );
}
