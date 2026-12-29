import {
    plannerText,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import React from 'react';
import type { VirtualContainer } from '../../entities/PlannerContext';
import { ownerMinuteOfDay } from '../../utils/ownerTime';
import { HOUR_HEIGHT_PX } from './types';

const AreaRhythmLayer: React.FC<{
    containers: VirtualContainer[];
    timezone: string;
}> = ({ containers, timezone }) => {
    usePlannerLanguage();
    return (
        <div
            className="pointer-events-none absolute inset-0 z-0"
            aria-label={plannerText('Virtual rhythm')}
        >
            {containers.map((row, index) => (
                <div
                    key={`${row.local_date}:${row.start_at}:${row.end_at}:${row.primary_area_uid}`}
                    data-testid={`virtual-container-${index}`}
                    aria-disabled="true"
                    className="absolute left-0 right-0 border-y border-dashed border-blue-300 bg-blue-100/30 text-[11px] text-blue-700 dark:border-blue-700 dark:bg-blue-900/20 dark:text-blue-300"
                    style={{
                        top: `${(ownerMinuteOfDay(new Date(row.start_at), timezone) / 60) * HOUR_HEIGHT_PX}px`,
                        height: `${Math.max(20, ((new Date(row.end_at).getTime() - new Date(row.start_at).getTime()) / 3600000) * HOUR_HEIGHT_PX)}px`,
                    }}
                >
                    {plannerText('Rhythm · not scheduled')}
                </div>
            ))}
        </div>
    );
};
export default AreaRhythmLayer;
