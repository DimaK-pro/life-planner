import { usePlannerLanguage } from '../../utils/plannerTranslation';
import React from 'react';
import type {
    PlannerContextEnvelope,
    PlannerGoalScope,
} from '../../entities/PlannerContext';
import GoalTrace from './GoalTrace';
const GoalHorizonGroup: React.FC<{
    heading: string;
    goals: PlannerGoalScope[];
    context: PlannerContextEnvelope;
    now: Date;
}> = ({ heading, goals, context, now }) => {
    usePlannerLanguage();
    if (!goals.length) return null;
    return (
        <section className="lp-goal-group">
            <h2>{heading}</h2>
            <ul>
                {goals.map((goal) => (
                    <li key={goal.uid}>
                        <GoalTrace
                            goal={goal}
                            context={context}
                            now={now}
                            heading={heading}
                        />
                    </li>
                ))}
            </ul>
        </section>
    );
};
export default GoalHorizonGroup;
