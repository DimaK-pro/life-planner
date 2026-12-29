import React from 'react';
import { FlagIcon } from '@heroicons/react/24/outline';
import type { PlannerGoalScope } from '../../entities/PlannerContext';

const GoalMark: React.FC<{
    years?: PlannerGoalScope['strategy_horizon_years'];
    current?: boolean;
}> = ({ years, current }) => {
    const tone = years === 1 ? 5 : years === 3 ? 3.5 : years === 5 ? 2.5 : 1;
    return (
        <span
            aria-hidden="true"
            className={`lp-goal-mark tone${current ? ' is-current' : ''}`}
            style={{ '--tone': tone } as React.CSSProperties}
        >
            <FlagIcon />
        </span>
    );
};

export default GoalMark;
