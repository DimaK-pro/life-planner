import { ParentPath } from '../Task/ParentPath';
import { serves, contributes, member } from '../../utils/plannerFocus';
import React, { useEffect, useRef, useId } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRightIcon, XMarkIcon } from '@heroicons/react/24/outline';
import i18n from 'i18next';
import { plannerText } from '../../utils/plannerTranslation';
import { createGoalUrl, createProjectUrl } from '../../utils/slugUtils';
import type {
    PlannerContextEnvelope,
    PlannerContextTask,
    PlannerGoalScope,
} from '../../entities/PlannerContext';
import type { ScheduleBlock } from '../../entities/ScheduleBlock';
import GoalMark from './GoalMark';

const GoalDialog: React.FC<{
    goal: PlannerGoalScope;
    context: PlannerContextEnvelope;
    now: Date;
    heading: string;
    current: boolean;
    nextAction: string;
    onDismiss: () => void;
}> = ({ goal, context, now, heading, current, nextAction, onDismiss }) => {
    const ref = useRef<HTMLDialogElement>(null);
    const titleId = useId();
    useEffect(() => {
        if (ref.current && !ref.current.open) ref.current.showModal();
    }, []);

    const tasks = context.tasks.filter(
        (task) => serves(context, task, goal.uid) && !task.archived_at
    );
    // Keep direct overrides and assign secondary contributions once, under
    // the corresponding project, even when the primary project is unrelated.
    const shownIn = (task: PlannerContextTask) =>
        task.goal_uid === goal.uid ||
        (task.project_uid && contributes(context, task.project_uid, goal.uid))
            ? task.project_uid
            : context.projects.find(
                  (p) =>
                      member(context, task, p.uid) &&
                      contributes(context, p.uid, goal.uid)
              )?.uid;
    const projectIds = new Set(tasks.map(shownIn));
    const projects = context.projects.filter(
        (project) =>
            !project.archived_at &&
            (contributes(context, project.uid, goal.uid) ||
                projectIds.has(project.uid))
    );
    const listedProjects = new Set(projects.map((project) => project.uid));
    const direct = tasks.filter(
        (task) => !listedProjects.has(shownIn(task) ?? '')
    );
    const next = new Map<string, ScheduleBlock>();
    for (const block of context.blocks) {
        if (
            block.state !== 'scheduled' ||
            block.outcome ||
            Date.parse(block.end_at) <= now.getTime()
        )
            continue;
        const previous = next.get(block.task_uid);
        if (
            !previous ||
            Date.parse(previous.start_at) > Date.parse(block.start_at)
        ) {
            next.set(block.task_uid, block);
        }
    }
    const format = new Intl.DateTimeFormat(i18n.language, {
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
        timeZone: context.settings.timezone,
    });
    function taskLink(task: PlannerContextTask) {
        const state = task.state;
        const block =
            state !== 'done' && state !== 'cancelled' && next.get(task.uid);
        const live = block && Date.parse(block.start_at) <= now.getTime();
        const timing = block
            ? [
                  live ? plannerText('Now') : null,
                  format.format(new Date(block.start_at)),
              ]
                  .filter(Boolean)
                  .join(' · ')
            : plannerText(
                  state === 'done'
                      ? 'Done'
                      : state === 'cancelled'
                        ? 'Cancelled'
                        : state === 'waiting'
                          ? 'Waiting'
                          : 'No time set'
              );
        return (
            <Link
                key={task.uid}
                to={`/task/${task.uid}`}
                state={{ from: '/strategy' }}
                className="lp-goal-row"
                aria-current={live ? 'time' : undefined}
            >
                <span>
                    <ParentPath context={context} uid={task.uid} />
                    <b>{task.name}</b>
                    <small>{timing}</small>
                </span>
                <ChevronRightIcon aria-hidden="true" />
            </Link>
        );
    }

    return (
        <dialog
            ref={ref}
            aria-labelledby={titleId}
            className="lp-goal-dialog"
            onClose={onDismiss}
            onClick={(event) => {
                if (event.target === event.currentTarget) ref.current?.close();
            }}
        >
            <div className="lp-goal-top">
                <strong>{plannerText('Goal')}</strong>
                <button
                    type="button"
                    aria-label={plannerText('Close')}
                    onClick={() => ref.current?.close()}
                >
                    <XMarkIcon aria-hidden="true" />
                </button>
            </div>
            <div className="lp-goal-content">
                <div className="lp-goal-horizon">
                    <GoalMark
                        years={goal.strategy_horizon_years}
                        current={current}
                    />
                    {heading}
                    {current && (
                        <span className="lp-goal-now">
                            {plannerText('Now')}
                        </span>
                    )}
                </div>
                <h2 id={titleId}>{goal.title}</h2>
                {goal.target_date && (
                    <p>
                        {new Date(
                            goal.target_date + 'T12:00Z'
                        ).toLocaleDateString('ru-RU', {
                            timeZone: 'UTC',
                            dateStyle: 'long',
                        })}
                    </p>
                )}
                {goal.why && <p>{goal.why}</p>}
                <p>
                    {tasks.length ? nextAction : plannerText('No linked tasks')}
                </p>
                {projects.map((project) => (
                    <section key={project.uid}>
                        <h3>
                            <Link to={createProjectUrl(project)}>
                                {project.name}
                                <ChevronRightIcon aria-hidden="true" />
                            </Link>
                        </h3>
                        {tasks
                            .filter((task) => shownIn(task) === project.uid)
                            .map(taskLink)}
                    </section>
                ))}
                {direct.length > 0 && (
                    <section>
                        <h3>{plannerText('Tasks')}</h3>
                        {direct.map(taskLink)}
                    </section>
                )}
                <Link className="lp-goal-open" to={createGoalUrl(goal)}>
                    {plannerText('Open goal')}
                    <ChevronRightIcon aria-hidden="true" />
                </Link>
            </div>
        </dialog>
    );
};

export default GoalDialog;
