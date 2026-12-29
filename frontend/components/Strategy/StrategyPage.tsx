import {
    plannerText,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import React, { useEffect, useRef, useState } from 'react';
import type { PlannerContextEnvelope } from '../../entities/PlannerContext';
import { getPlannerContext } from '../../utils/plannerService';
import { getCurrentUser } from '../../utils/userUtils';
import { addOwnerLocalDays, ownerLocalDate } from '../../utils/ownerTime';
import { useScheduleBoundaryClock } from '../Task/TodaySchedule';
import { Link } from 'react-router-dom';
import './goals.css';
import GoalHorizonGroup from './GoalHorizonGroup';
const StrategyPage: React.FC<{
    initialContext?: PlannerContextEnvelope;
    now?: Date;
}> = ({ initialContext, now }) => {
    usePlannerLanguage();

    const cachedOwner = getCurrentUser(),
        routeOwnerUid = useRef(cachedOwner?.uid ?? null),
        cachedTimezone = cachedOwner?.timezone ?? null,
        [context, setContext] = useState(initialContext ?? null),
        [loading, setLoading] = useState(false),
        [error, setError] = useState<string | null>(null),
        mounted = useRef(true),
        generation = useRef(0),
        sameOwner = () =>
            routeOwnerUid.current !== null &&
            getCurrentUser()?.uid === routeOwnerUid.current,
        boundaryNow = useScheduleBoundaryClock(
            context?.settings.timezone ?? cachedTimezone ?? 'UTC',
            context?.blocks ?? [],
            now
        );
    const load = async () => {
        const timezone = cachedTimezone,
            ownerUid = routeOwnerUid.current;
        if (!ownerUid || !timezone || !sameOwner()) {
            if (mounted.current && sameOwner())
                setError('OWNER_TIMEZONE_MISSING');
            return;
        }
        const token = ++generation.current,
            from = ownerLocalDate(new Date(), timezone);
        setLoading(true);
        setError(null);
        try {
            const fresh = await getPlannerContext(
                { from, to: addOwnerLocalDays(from, 365), withBacklog: true },
                ownerUid
            );
            if (!sameOwner()) throw new Error('STRATEGY_OWNER_CHANGED');
            if (mounted.current && generation.current === token)
                setContext(fresh);
        } catch (caught) {
            if (mounted.current && generation.current === token && sameOwner())
                setError(
                    caught instanceof Error
                        ? caught.message
                        : plannerText('Unable to load strategy')
                );
        } finally {
            if (mounted.current && generation.current === token && sameOwner())
                setLoading(false);
        }
    };
    useEffect(() => {
        mounted.current = true;
        if (initialContext && sameOwner()) {
            generation.current++;
            setContext(initialContext);
            setError(null);
        } else if (!initialContext) void load();
        return () => {
            mounted.current = false;
            generation.current++;
        };
    }, [initialContext]);
    if (!sameOwner())
        return <p role="status">{plannerText('Loading strategy…')}</p>;
    if (error)
        return (
            <div>
                <p role="alert">{error}</p>
                <button
                    type="button"
                    disabled={loading}
                    onClick={() => void load()}
                >
                    {plannerText('Reload strategy')}
                </button>
            </div>
        );
    if (!context)
        return <p role="status">{plannerText('Loading strategy…')}</p>;
    const goals = context.goals.filter(
        (goal) =>
            goal.archived_at === null &&
            !['paused', 'dropped'].includes(goal.status)
    );
    const groups = [
        [plannerText('1 year'), 1],
        [plannerText('3 years'), 3],
        [plannerText('5 years'), 5],
        ['Свой срок', 0],
        [plannerText('Horizon not confirmed'), null],
    ] as const;
    return (
        <section className="lp-goals" aria-labelledby="lp-goals-heading">
            <div className="lp-goals-head">
                <h1 id="lp-goals-heading">{plannerText('Goals')}</h1>
                <Link to="/goals">{plannerText('All goals')}</Link>
                <p>{plannerText('Goals, projects and next actions')}</p>
            </div>
            {goals.length === 0 && (
                <p role="status">{plannerText('No goals')}</p>
            )}
            {groups.map(([heading, horizon]) => (
                <GoalHorizonGroup
                    key={heading}
                    heading={heading}
                    goals={goals.filter(
                        (goal) =>
                            (goal.strategy_horizon_years ??
                                (goal.target_date ? 0 : null)) === horizon
                    )}
                    context={context}
                    now={boundaryNow}
                />
            ))}
        </section>
    );
};
export default StrategyPage;
