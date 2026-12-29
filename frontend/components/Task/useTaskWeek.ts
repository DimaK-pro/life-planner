import { useEffect, useState } from 'react';
import { getPlannerContext } from '../../utils/plannerService';
import { getCurrentUser } from '../../utils/userUtils';
import { addOwnerLocalDays, ownerCalendarRange } from '../../utils/ownerTime';
import type { PlannerContextEnvelope } from '../../entities/PlannerContext';

// Keep the mutation hook's single-day seal untouched. This projection is
// used solely for selecting and labelling list rows.
export function useTaskWeek(
    today: PlannerContextEnvelope | null,
    enabled: boolean,
    offset = 0
) {
    const [snapshot, setSnapshot] = useState<{
        offset: number;
        day: PlannerContextEnvelope;
        week: PlannerContextEnvelope | null;
    } | null>(null);
    useEffect(() => {
        if (!enabled || !today) return;
        let obsolete = false;
        const owner = getCurrentUser()?.uid,
            zone = today.settings.timezone;
        if (!owner) return;
        const range = ownerCalendarRange(
            'week',
            addOwnerLocalDays(today.from, offset * 7),
            today.settings.first_day_of_week ?? 1
        );
        const publish = (week: PlannerContextEnvelope | null) => {
            const user = getCurrentUser();
            if (!obsolete && user?.uid === owner && user.timezone === zone)
                setSnapshot({ day: today, week, offset });
        };
        getPlannerContext(
            {
                ...range,
                includeArchived: false,
                ...(today.backlog_paged && !today.availableBacklog
                    ? { withBacklog: true }
                    : {}),
            },
            owner
        )
            .then((week) => {
                // A project already read its inventory for this owner. Only fetch
                // the week blocks, keeping the week versions for existing rows.
                if (
                    today.availableBacklog &&
                    week?.backlog_paged &&
                    week.agreement?.etag === today.agreement?.etag
                ) {
                    const tasks = new Map(week.tasks.map((t) => [t.uid, t]));
                    for (const t of today.tasks)
                        if (!tasks.has(t.uid) && !t.due_date)
                            tasks.set(t.uid, t);
                    week = { ...week, tasks: [...tasks.values()] };
                }
                publish(
                    week?.settings?.timezone === zone &&
                        week.from === range.from &&
                        week.to === range.to &&
                        Array.isArray(week.blocks)
                        ? week
                        : null
                );
            })
            .catch(() => publish(null));
        return () => {
            obsolete = true;
        };
    }, [enabled, today, offset]);
    if (!enabled) return { context: today, loading: false };
    if (snapshot?.day !== today || snapshot.offset !== offset)
        return { context: null, loading: !!today };
    return { context: snapshot?.week ?? null, loading: false };
}
