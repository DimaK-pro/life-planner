import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ChevronRightIcon } from '@heroicons/react/24/outline';
import { useStore } from '../store/useStore';
import type { Goal } from '../entities/Goal';
import type { Area } from '../entities/Area';
import { createGoalUrl } from '../utils/slugUtils';
import { plannerText, usePlannerLanguage } from '../utils/plannerTranslation';
import GoalMark from './Strategy/GoalMark';
import './Strategy/goals.css';

type ListedGoal = Goal & { projects_count?: number; tasks_count?: number };

function belongsTo(goal: Goal, area: Area) {
    const uid = goal.area_uid ?? goal.Area?.uid;
    return uid
        ? uid === area.uid
        : goal.area_id != null && goal.area_id === area.id;
}

const Goals: React.FC = () => {
    const { t } = useTranslation();
    usePlannerLanguage();
    const { goals, isLoading, isError, hasLoaded, loadGoals } = useStore(
        (state) => state.goalsStore
    );
    const {
        areas,
        hasLoaded: areasLoaded,
        loadAreas,
    } = useStore((state) => state.areasStore);
    const [selectedAreaUid, setSelectedAreaUid] = useState<string | null>(null);
    useEffect(() => {
        if (!hasLoaded && !isLoading) void loadGoals();
    }, [hasLoaded, isLoading, loadGoals]);
    useEffect(() => {
        if (!areasLoaded) void loadAreas();
    }, [areasLoaded, loadAreas]);

    const options = areas.filter(
        (area) => area.uid && goals.some((goal) => belongsTo(goal, area))
    );
    const selected = options.find((area) => area.uid === selectedAreaUid);
    const filtered = selected
        ? goals.filter((goal) => belongsTo(goal, selected))
        : goals;

    return (
        <section className="lp-goals" aria-labelledby="lp-all-goals-heading">
            <div className="lp-goals-head">
                <h1 id="lp-all-goals-heading">{plannerText('All goals')}</h1>
                <Link to="/strategy">{plannerText('By horizon')}</Link>
            </div>
            {options.length > 0 && (
                <div
                    className="lp-goal-filters lp-switch"
                    role="group"
                    aria-label={plannerText('Areas')}
                >
                    <button
                        type="button"
                        aria-pressed={!selected}
                        onClick={() => setSelectedAreaUid(null)}
                    >
                        {t('common.all', 'All')}
                    </button>
                    {options.map((area) => (
                        <button
                            key={area.uid}
                            type="button"
                            onClick={() =>
                                setSelectedAreaUid(
                                    area === selected ? null : area.uid!
                                )
                            }
                            aria-pressed={area === selected}
                        >
                            {area.name}
                        </button>
                    ))}
                </div>
            )}
            {isError ? (
                <div role="alert">
                    {plannerText('Error')}
                    <button
                        type="button"
                        className="lp-goal-open"
                        onClick={() => void loadGoals(true)}
                    >
                        {plannerText('Retry')}
                    </button>
                </div>
            ) : !hasLoaded ? (
                <p role="status">{plannerText('Loading...')}</p>
            ) : !filtered.length ? (
                <p role="status">{plannerText('No goals')}</p>
            ) : (
                <ul>
                    {filtered.map((goal: ListedGoal) => {
                        const area =
                            goal.Area ??
                            options.find((candidate) =>
                                belongsTo(goal, candidate)
                            );
                        const projects =
                            goal.projects_count ?? goal.Projects?.length ?? 0;
                        const tasks =
                            goal.tasks_count ?? goal.Tasks?.length ?? 0;
                        return (
                            <li key={goal.uid}>
                                <Link
                                    className="lp-goal-row"
                                    to={
                                        goal.uid
                                            ? createGoalUrl(goal)
                                            : '/goals'
                                    }
                                    title={t('goals.editGoal', 'Edit goal')}
                                >
                                    <GoalMark
                                        years={goal.strategy_horizon_years}
                                    />
                                    <span>
                                        <b>{goal.title}</b>
                                        {goal.why && <small>{goal.why}</small>}
                                        <small>
                                            {(goal.color || area?.color) && (
                                                <i
                                                    aria-hidden="true"
                                                    style={{
                                                        backgroundColor:
                                                            goal.color ||
                                                            area?.color,
                                                    }}
                                                />
                                            )}
                                            {[
                                                area?.name,
                                                t(
                                                    `goals.status.${goal.status}`,
                                                    goal.status
                                                ),
                                                t(
                                                    `goals.horizon.${goal.horizon}`,
                                                    goal.horizon
                                                ),
                                                `${plannerText('Projects')} ${projects}`,
                                                `${plannerText('Tasks')} ${tasks}`,
                                            ]
                                                .filter(Boolean)
                                                .join(' · ')}
                                        </small>
                                    </span>
                                    <ChevronRightIcon aria-hidden="true" />
                                </Link>
                            </li>
                        );
                    })}
                </ul>
            )}
        </section>
    );
};

export default Goals;
