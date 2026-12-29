import {
    plannerText,
    usePlannerLanguage,
} from '../../../utils/plannerTranslation';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { PlannerContextEnvelope } from '../../../entities/PlannerContext';
import {
    getPlannerContext,
    plannerImpactLabels,
} from '../../../utils/plannerService';
import { getCurrentUser } from '../../../utils/userUtils';
import { ownerLocalDate } from '../../../utils/ownerTime';
import { useOwnerDayRollover } from '../../Task/TodaySchedule';
import AgreementsEditor from '../../PlannerSettings/AgreementsEditor';
import RhythmEditor from '../../PlannerSettings/RhythmEditor';
const LifePlannerPlanningTab: React.FC<{ isActive: boolean }> = ({
    isActive,
}) => {
    usePlannerLanguage();
    const cachedOwner = getCurrentUser(),
        ownerUid = useRef(cachedOwner?.uid ?? null).current,
        timezone = cachedOwner?.timezone ?? null,
        [context, setContext] = useState<PlannerContextEnvelope | null>(null),
        [loading, setLoading] = useState(false),
        [error, setError] = useState<string | null>(null),
        mounted = useRef(true),
        generation = useRef(0),
        sameOwner = useCallback(
            () => ownerUid !== null && getCurrentUser()?.uid === ownerUid,
            [ownerUid]
        );
    const read = useCallback(async () => {
            if (!ownerUid || !timezone || !sameOwner())
                throw new Error(
                    ownerUid
                        ? 'PLANNING_TAB_OWNER_CHANGED'
                        : 'OWNER_TIMEZONE_MISSING'
                );
            const today = ownerLocalDate(new Date(), timezone),
                fresh = await getPlannerContext(
                    { from: today, to: today },
                    ownerUid
                );
            if (!sameOwner()) throw new Error('PLANNING_TAB_OWNER_CHANGED');
            return fresh;
        }, [ownerUid, sameOwner, timezone]),
        reload = useCallback(async () => {
            const token = ++generation.current;
            if (!sameOwner()) throw new Error('PLANNING_TAB_OWNER_CHANGED');
            if (mounted.current) {
                setLoading(true);
                setError(null);
            }
            try {
                const fresh = await read();
                if (!sameOwner()) throw new Error('PLANNING_TAB_OWNER_CHANGED');
                if (!mounted.current || generation.current !== token)
                    throw new Error('PLANNER_CONTEXT_LOAD_SUPERSEDED');
                setContext(fresh);
                return fresh;
            } catch (caught) {
                if (
                    mounted.current &&
                    generation.current === token &&
                    sameOwner()
                )
                    setError(
                        caught instanceof Error
                            ? caught.message
                            : 'Unable to load planner'
                    );
                throw caught;
            } finally {
                if (
                    mounted.current &&
                    generation.current === token &&
                    sameOwner()
                )
                    setLoading(false);
            }
        }, [read, sameOwner]);
    useOwnerDayRollover(
        isActive ? timezone : null,
        async () => {
            await reload();
        },
        undefined,
        (caught) => {
            if (mounted.current && sameOwner())
                setError(
                    caught instanceof Error
                        ? caught.message
                        : 'Unable to reload owner day'
                );
        }
    );
    useEffect(() => {
        mounted.current = true;
        if (isActive && sameOwner()) void reload().catch(() => undefined);
        else {
            generation.current++;
            setContext(null);
            if (sameOwner()) setError(null);
        }
        return () => {
            mounted.current = false;
            generation.current++;
        };
    }, [isActive, reload, sameOwner]);
    if (!isActive) return null;
    if (!sameOwner())
        return <p role="status">{plannerText('Loading Life Planner…')}</p>;
    if (error)
        return (
            <div>
                <p role="alert">{plannerText(error)}</p>
                <button
                    type="button"
                    disabled={loading}
                    onClick={() => void reload().catch(() => undefined)}
                >
                    {plannerText('Reload Life Planner')}
                </button>
            </div>
        );
    if (!context)
        return <p role="status">{plannerText('Loading Life Planner…')}</p>;
    const reloadAgreement = async () => {
        const fresh = await read();
        if (!sameOwner()) throw new Error('PLANNING_TAB_OWNER_CHANGED');
        if (!fresh.agreement) throw new Error('AGREEMENT_REFETCH_MISSING');
        return fresh.agreement;
    };
    return (
        <>
            <RhythmEditor
                key={context.settings.etag}
                settings={context.settings}
                areas={context.areas}
                impactLabels={plannerImpactLabels(context)}
                onCommitted={async () => {
                    await reload();
                    if (!sameOwner())
                        throw new Error('PLANNING_TAB_OWNER_CHANGED');
                }}
            />
            {context.agreement ? (
                <AgreementsEditor
                    agreement={context.agreement}
                    reload={reloadAgreement}
                />
            ) : (
                <p role="alert">
                    {plannerText(
                        'Agreement unavailable; complete first-day setup.'
                    )}
                </p>
            )}
        </>
    );
};
export default LifePlannerPlanningTab;
