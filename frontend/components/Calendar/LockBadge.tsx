import {
    plannerText,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import React from 'react';
import { LockClosedIcon, ShieldCheckIcon } from '@heroicons/react/24/outline';
import type { ScheduleBlockLockPolicy } from '../../entities/ScheduleBlock';

const LockBadge: React.FC<{ policy: ScheduleBlockLockPolicy }> = ({
    policy,
}) => {
    usePlannerLanguage();
    return policy === 'flexible' ? (
        <span>{plannerText('Flexible')}</span>
    ) : (
        <span className="inline-flex items-center gap-1">
            {policy === 'locked' ? (
                <LockClosedIcon className="h-4 w-4" />
            ) : (
                <ShieldCheckIcon className="h-4 w-4" />
            )}
            {policy === 'locked'
                ? plannerText('Locked')
                : plannerText('Protected')}
        </span>
    );
};

export default LockBadge;
