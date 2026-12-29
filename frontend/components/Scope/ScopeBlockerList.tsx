import {
    plannerText,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import React from 'react';
import type { PlannerContextEnvelope } from '../../entities/PlannerContext';
export interface ScopeBlockers {
    child_scope_uids: string[];
    task_uids: string[];
    block_uids: string[];
    settings_paths: string[];
}
export const blockerHeadings = {
    child_scope_uids: plannerText('Move or archive child scopes first'),
    task_uids: plannerText('Close or relink open and waiting tasks first'),
    block_uids: plannerText('Resolve ongoing and future blocks first'),
    settings_paths: plannerText('Remove or relink planning settings first'),
} as const;
const settingLabel = (value: string) =>
    value.startsWith('$.weekly_rhythm')
        ? plannerText('Baseline weekly rhythm')
        : value.startsWith('$.active_mode')
          ? plannerText('Dated mode')
          : value.startsWith('$.today_override')
            ? plannerText('Today override')
            : value.startsWith('$.area_balance_targets')
              ? plannerText('Area balance target')
              : value.startsWith('$.goal_cadences')
                ? plannerText('Goal cadence')
                : null;
export function scopeLifecycleLabels(
    context: PlannerContextEnvelope
): Record<string, string> {
    const time = new Intl.DateTimeFormat(undefined, {
        timeZone: context.settings.timezone,
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
    });
    return Object.fromEntries([
        ...context.projects.map((row) => [row.uid, row.name] as const),
        ...context.goals.map((row) => [row.uid, row.title] as const),
        ...context.areas.map((row) => [row.uid, row.name] as const),
        ...context.tasks.map((row) => [row.uid, row.name] as const),
        ...context.blocks.map(
            (row) =>
                [
                    row.uid,
                    `${row.task?.name ?? (row.kind === 'rest' ? plannerText('Rest') : plannerText('Fixed event'))} · ${time.format(new Date(row.start_at))} · ${row.lock_policy}`,
                ] as const
        ),
        ...Object.keys(context.settings.life_planner.area_balance_targets).map(
            (uid) =>
                [
                    `$.area_balance_targets.${uid}`,
                    `Area balance target · ${context.areas.find((row) => row.uid === uid)?.name ?? plannerText('unavailable area')}`,
                ] as const
        ),
        ...Object.keys(context.settings.life_planner.goal_cadences).map(
            (uid) =>
                [
                    `$.goal_cadences.${uid}`,
                    `Goal cadence · ${context.goals.find((row) => row.uid === uid)?.title ?? plannerText('unavailable goal')}`,
                ] as const
        ),
    ]);
}
const ScopeBlockerList: React.FC<{
    blockers: ScopeBlockers;
    labels: Record<string, string>;
}> = ({ blockers, labels }) => {
    usePlannerLanguage();
    return (
        <div role="alert">
            {(Object.keys(blockerHeadings) as Array<keyof ScopeBlockers>)
                .filter((key) => blockers[key].length > 0)
                .map((key) => (
                    <section key={key} className="mt-3">
                        <h3 className="text-sm font-medium">
                            {blockerHeadings[key]}
                        </h3>
                        <ul className="list-disc pl-5 text-sm">
                            {blockers[key].map((uid, index) => (
                                <li key={uid}>
                                    {labels[uid] ??
                                        settingLabel(uid) ??
                                        (key === 'block_uids'
                                            ? `Scheduled block ${index + 1} of ${blockers[key].length} · review Calendar`
                                            : key === 'task_uids'
                                              ? `Task ${index + 1} of ${blockers[key].length} · review the scope task list`
                                              : key === 'child_scope_uids'
                                                ? `Child scope ${index + 1} of ${blockers[key].length} · review nested scopes`
                                                : `Planning setting ${index + 1} of ${blockers[key].length} · review Life Planner settings`)}
                                </li>
                            ))}
                        </ul>
                    </section>
                ))}
        </div>
    );
};
export default ScopeBlockerList;
