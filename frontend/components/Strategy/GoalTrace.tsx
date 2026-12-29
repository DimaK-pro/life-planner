import { serves } from '../../utils/plannerFocus';
import React, { useId, useState } from 'react';
import { ChevronRightIcon } from '@heroicons/react/24/outline';
import i18n from 'i18next';
import {
    plannerText,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import type {
    PlannerContextEnvelope,
    PlannerGoalScope,
} from '../../entities/PlannerContext';
import type { ScheduleBlock } from '../../entities/ScheduleBlock';
import GoalMark from './GoalMark';
import GoalDialog from './GoalDialog';

export function nearestActionBlock(
    context: PlannerContextEnvelope,
    goal: PlannerGoalScope,
    now: Date
): ScheduleBlock | undefined {
    // The projected task already has its effective goal. A project may
    // belong to another goal when a task has an explicit assignment.
    const taskIds = new Set(
        context.tasks
            .filter(
                (task) =>
                    serves(context, task, goal.uid) &&
                    !task.archived_at &&
                    task.state !== 'done' &&
                    task.state !== 'cancelled'
            )
            .map((task) => task.uid)
    );
    return context.blocks
        .filter(
            (block) =>
                block.state === 'scheduled' &&
                !block.outcome &&
                block.task &&
                taskIds.has(block.task.uid) &&
                Date.parse(block.end_at) > now.getTime()
        )
        .sort(
            (a, b) =>
                Date.parse(a.start_at) - Date.parse(b.start_at) ||
                a.uid.localeCompare(b.uid)
        )[0];
}

const GoalTrace: React.FC<{
    goal: PlannerGoalScope;
    context: PlannerContextEnvelope;
    now: Date;
    heading: string;
}> = ({ goal, context, now, heading }) => {
    usePlannerLanguage();
    const [opened, setOpened] = useState(false);
    const descriptionId = useId();
    const nearest = nearestActionBlock(context, goal, now);
    const current = Boolean(
        nearest && Date.parse(nearest.start_at) <= now.getTime()
    );
    const project = nearest?.task.project_uid
        ? context.projects.find((row) => row.uid === nearest.task.project_uid)
        : null;
    const when =
        nearest &&
        new Intl.DateTimeFormat(i18n.language, {
            weekday: 'short',
            hour: '2-digit',
            minute: '2-digit',
            hourCycle: 'h23',
            timeZone: context.settings.timezone,
        }).formatToParts(new Date(nearest.start_at));
    const get = (type: string) =>
        when?.find((part) => part.type === type)?.value;
    const nextAction = nearest
        ? [
              project?.name,
              nearest.task.name,
              `${get('weekday')} ${get('hour')}:${get('minute')}`,
          ]
              .filter(Boolean)
              .join(' → ')
        : plannerText('No scheduled next action');
    const trace = `${goal.title} → ${nextAction}`;

    return (
        <>
            <button
                type="button"
                className="lp-goal-row"
                aria-haspopup="dialog"
                aria-describedby={descriptionId}
                title={trace}
                onClick={() => setOpened(true)}
            >
                <GoalMark
                    years={goal.strategy_horizon_years}
                    current={current}
                />
                <b>{goal.title}</b>
                {current && (
                    <span className="lp-goal-now">{plannerText('Now')}</span>
                )}
                <ChevronRightIcon aria-hidden="true" />
            </button>
            <span id={descriptionId} className="sr-only">
                {trace}
            </span>
            {opened && (
                <GoalDialog
                    goal={goal}
                    context={context}
                    now={now}
                    heading={heading}
                    current={current}
                    nextAction={nextAction}
                    onDismiss={() => setOpened(false)}
                />
            )}
        </>
    );
};
export default GoalTrace;
