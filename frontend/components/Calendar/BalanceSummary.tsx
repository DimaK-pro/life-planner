import {
    plannerText,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import React from 'react';
import type {
    PlannerAreaScope,
    PlannerBalanceCredit,
    PlannerBalanceWeek,
    PlannerGoalScope,
} from '../../entities/PlannerContext';
export interface BalanceRow {
    uid: string;
    label: string;
    kind: 'area' | 'goal';
    plannedMinutes: number;
    minMinutes: number | null;
    targetMinutes: number | null;
    plannedSessions?: number;
    minSessions?: number;
}
const raw = (
    value: unknown,
    key:
        | 'min_minutes_per_week'
        | 'target_min_minutes_per_week'
        | 'min_sessions_per_week'
) => {
    if (!value || typeof value !== 'object') return null;
    const number = (value as Record<string, unknown>)[key];
    return typeof number === 'number' && Number.isInteger(number) && number >= 0
        ? number
        : null;
};
const credit = (
    value: PlannerBalanceCredit | undefined,
    week: PlannerBalanceWeek
) => {
    if (!value) return { minutes: 0, sessions: 0 };
    if (!Number.isInteger(value.planned_minutes) || value.planned_minutes < 0)
        throw new Error('INVALID_SEALED_BALANCE_MINUTES');
    const dates = new Set(value.session_local_dates);
    for (const date of dates)
        if (
            !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
            date < week.week_start_local_date ||
            date > week.week_end_local_date
        )
            throw new Error('BALANCE_SESSION_OUTSIDE_WEEK');
    return { minutes: value.planned_minutes, sessions: dates.size };
};
const cadenceMinutes = (value: unknown) =>
    typeof value === 'number' && Number.isInteger(value) && value >= 0
        ? value
        : null;
export function balanceRows(
    week: PlannerBalanceWeek,
    areas: PlannerAreaScope[],
    goals: PlannerGoalScope[],
    targets: Record<string, unknown>,
    cadences: Record<
        string,
        { min_sessions_per_week?: number; target_minutes_per_week?: number }
    >
): BalanceRow[] {
    if (week.week_start_local_date > week.week_end_local_date)
        throw new Error('INVALID_BALANCE_WEEK');
    const areaRows = areas
        .filter(
            (area) =>
                week.areas[area.uid] !== undefined ||
                raw(targets[area.uid], 'min_minutes_per_week') !== null ||
                raw(targets[area.uid], 'target_min_minutes_per_week') !==
                    null ||
                raw(targets[area.uid], 'min_sessions_per_week') !== null
        )
        .map((area) => {
            const sealed = credit(week.areas[area.uid], week),
                minSessions = raw(targets[area.uid], 'min_sessions_per_week');
            return {
                uid: area.uid,
                label: area.name,
                kind: 'area' as const,
                plannedMinutes: sealed.minutes,
                minMinutes: raw(targets[area.uid], 'min_minutes_per_week'),
                targetMinutes: raw(
                    targets[area.uid],
                    'target_min_minutes_per_week'
                ),
                ...(minSessions === null
                    ? {}
                    : { minSessions, plannedSessions: sealed.sessions }),
            };
        });
    const goalRows = goals
        .filter(
            (goal) =>
                week.goals[goal.uid] !== undefined ||
                cadences[goal.uid] !== undefined
        )
        .map((goal) => {
            const cadence = cadences[goal.uid],
                sealed = credit(week.goals[goal.uid], week),
                minSessions = raw(cadence, 'min_sessions_per_week');
            return {
                uid: goal.uid,
                label: goal.title,
                kind: 'goal' as const,
                plannedMinutes: sealed.minutes,
                minMinutes: null,
                targetMinutes: cadenceMinutes(cadence?.target_minutes_per_week),
                ...(minSessions === null
                    ? {}
                    : { minSessions, plannedSessions: sealed.sessions }),
            };
        });
    return [...areaRows, ...goalRows].sort((a, b) =>
        a.kind < b.kind
            ? -1
            : a.kind > b.kind
              ? 1
              : a.label < b.label
                ? -1
                : a.label > b.label
                  ? 1
                  : 0
    );
}
const BalanceSummary: React.FC<{ rows: BalanceRow[] }> = ({ rows }) => {
    usePlannerLanguage();
    return (
        <section
            aria-label={plannerText('Planning balance')}
            className="border-b border-gray-200 py-3 dark:border-gray-700"
        >
            <h2 className="text-sm font-semibold">
                {plannerText('Planning balance')}
            </h2>
            <ul>
                {rows.map((row) => {
                    const deficit =
                            row.targetMinutes === null
                                ? null
                                : Math.max(
                                      0,
                                      row.targetMinutes - row.plannedMinutes
                                  ),
                        sessionDeficit =
                            row.minSessions === undefined
                                ? null
                                : Math.max(
                                      0,
                                      row.minSessions -
                                          (row.plannedSessions ?? 0)
                                  );
                    return (
                        <li
                            key={`${row.kind}:${row.uid}`}
                            className="flex justify-between py-1 text-sm"
                        >
                            <span>{row.label}</span>
                            <span>
                                {row.plannedMinutes}{' '}
                                {plannerText('min planned')}
                                {row.minMinutes === null
                                    ? ''
                                    : ` · ${row.minMinutes} ${plannerText('min minimum')}`}
                                {row.targetMinutes === null
                                    ? ''
                                    : ` · ${row.targetMinutes} ${plannerText('min target')} · ${deficit} ${plannerText('min below target')}`}
                                {row.minSessions === undefined
                                    ? ''
                                    : ` · ${row.plannedSessions ?? 0} ${plannerText('sessions planned')} · ${row.minSessions} ${plannerText('sessions minimum')} · ${sessionDeficit} ${plannerText('sessions below minimum')}`}
                            </span>
                        </li>
                    );
                })}
            </ul>
        </section>
    );
};
export default BalanceSummary;
