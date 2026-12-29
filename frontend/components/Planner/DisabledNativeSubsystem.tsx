import {
    plannerText,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import React from 'react';
import { Link } from 'react-router-dom';
type DisabledKind = 'Habits' | 'Tags' | 'Templates';
const copy: Record<DisabledKind, string> = {
    Habits: plannerText(
        'Habit tracking is outside the Life Planner MVP. Use an ordinary Task and schedule its next action.'
    ),
    Tags: plannerText(
        'Tag management is disabled. Existing tags remain readable; edit Task tag names only through planner Preview and Apply.'
    ),
    Templates: plannerText(
        'Templates and Marketplace installs are outside the Life Planner MVP. Create Projects and Tasks through planner Preview and Apply.'
    ),
};
const DisabledNativeSubsystem: React.FC<{ kind: DisabledKind }> = ({
    kind,
}) => {
    usePlannerLanguage();
    return (
        <main className="lp-section lp-unavailable">
            <h1 className="text-2xl font-light">
                {plannerText(kind)}
                <small>{plannerText('unavailable in Life Planner')}</small>
            </h1>
            <p className="mt-3 text-sm text-gray-600 dark:text-gray-300">
                {copy[kind]}
            </p>
            <Link
                className="mt-5 inline-flex rounded-lg bg-blue-600 px-3 py-2 text-sm text-white"
                to="/today"
            >
                {plannerText('Back to Today')}
            </Link>
        </main>
    );
};
export default DisabledNativeSubsystem;
