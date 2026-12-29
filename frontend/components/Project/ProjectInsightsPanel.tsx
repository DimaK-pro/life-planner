import { ScheduleLink } from '../Planner/FocusActions';
import React from 'react';
import { Link } from 'react-router-dom';
import type { PlannerContextEnvelope } from '../../entities/PlannerContext';
import type { useProjectMetrics } from './useProjectMetrics';
import { ParentPath } from '../Task/ParentPath';
import './projectOverview.css';

type Props = ReturnType<typeof useProjectMetrics> & {
    context: PlannerContextEnvelope | null;
};
const ProjectInsightsPanel = ({
    taskStats: stats,
    upcoming,
    nextBestAction: next,
    monthlyCompleted,
    weeklyPace,
    context,
}: Props) => {
    const nextEntry = next && context?.tasks.find((t) => t.uid === next.uid);
    return (
        <aside className="lp-project-summary" aria-label="Обзор проекта">
            <section>
                <h3>
                    Выполнено{' '}
                    <span>
                        {stats.completed} из {stats.total}
                    </span>
                </h3>
                <div
                    role="progressbar"
                    aria-label="Прогресс проекта"
                    aria-valuenow={stats.completionRate}
                    className="lp-project-progress"
                >
                    <div style={{ width: stats.completionRate + '%' }} />
                </div>
                <details>
                    <summary>За неделю · {weeklyPace.lastWeek}</summary>
                    <p>За предыдущую неделю · {weeklyPace.prevWeek}</p>
                    <p>За 30 дней · {monthlyCompleted}</p>
                </details>
            </section>
            <section>
                <h3>
                    Сроки <span>14 дней</span>
                </h3>
                {!upcoming.length && <p>В ближайшие две недели сроков нет</p>}
                {upcoming.map(({ task, due }) => (
                    <Link
                        className="lp-project-deadline"
                        key={task.uid ?? task.id}
                        to={'/task/' + task.uid}
                    >
                        <time
                            dateTime={task.due_date}
                            className={due.today || due.overdue ? 'soon' : ''}
                        >
                            {due.label}
                            {due.clock && <span>{due.clock}</span>}
                        </time>
                        <span>
                            <ParentPath context={context} uid={task.uid} />
                            {due.overdue && <em>Просрочено · </em>}
                            {task.name}
                        </span>
                    </Link>
                ))}
            </section>
            {next && (
                <section>
                    <h3>Следующий шаг</h3>
                    <Link className="lp-next-task" to={'/task/' + next.uid}>
                        <ParentPath context={context} uid={next.uid} />
                        {next.name}
                    </Link>
                    {next.note && <p className="line-clamp-2">{next.note}</p>}
                    {context && nextEntry && (
                        <ScheduleLink context={context} entry={nextEntry} />
                    )}
                </section>
            )}
        </aside>
    );
};
export default ProjectInsightsPanel;
