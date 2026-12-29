import { plannerText } from '../utils/plannerTranslation';
import React, { useEffect, useState, useRef } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
    EllipsisVerticalIcon,
    PlusIcon,
    Squares2X2Icon,
    FolderIcon,
    FlagIcon,
    CheckCircleIcon,
} from '@heroicons/react/24/outline';
import AreaModal from './Area/AreaModal';
import { plannerTone } from '../utils/plannerVisuals';
import { useStore } from '../store/useStore';
import {
    createArea,
    updateArea,
    upsertAreasByUid,
    type AreaSaveDraft,
} from '../utils/areasService';
import { Area } from '../entities/Area';
import type { Goal } from '../entities/Goal';
import { usePlannerMutationContext } from '../hooks/usePlannerMutationContext';
import {
    ScopePreviewCancelled,
    withMountedScopeOwner,
} from '../utils/scopePlannerAdapter';
import { getCurrentUser } from '../utils/userUtils';

const Areas: React.FC = () => {
    const { t } = useTranslation();

    // Use global store for consistency
    const { areas, loadAreas, hasLoaded } = useStore(
        (state: any) => state.areasStore
    );

    const [isAreaModalOpen, setIsAreaModalOpen] = useState<boolean>(false);
    const [selectedArea, setSelectedArea] = useState<Area | null>(null);
    const { context: plannerContext, reload: reloadPlannerContext } =
        usePlannerMutationContext();
    const [mutationSnapshot, setMutationSnapshot] = useState<{
        area: Area | null;
        goals: Goal[];
    } | null>(null);
    const areaModalWasOpen = useRef(false),
        mutationCasRef = useRef<{ area: Area | null; goals: Goal[] } | null>(
            null
        ),
        areaRouteMounted = useRef(true);
    useEffect(() => {
        areaRouteMounted.current = true;
        return () => {
            areaRouteMounted.current = false;
        };
    }, []);
    useEffect(() => {
        if (!isAreaModalOpen) {
            areaModalWasOpen.current = false;
            mutationCasRef.current = null;
            setMutationSnapshot(null);
            return;
        }
        if (areaModalWasOpen.current || !plannerContext) return;
        const canonical = selectedArea?.uid
            ? (plannerContext.areas.find(
                  (row) => row.uid === selectedArea.uid
              ) as Area | undefined)
            : null;
        if (selectedArea && !canonical) {
            useStore.getState().areasStore.setError(true);
            return;
        }
        const snapshot = {
            area: canonical ? structuredClone(canonical) : null,
            goals: structuredClone(plannerContext.goals as Goal[]),
        };
        mutationCasRef.current = snapshot;
        setMutationSnapshot(snapshot);
        areaModalWasOpen.current = true;
    }, [isAreaModalOpen, selectedArea?.uid, plannerContext]);
    const reconcileAreaMutation = async () => {
        const ownerUid = getCurrentUser()?.uid;
        if (!ownerUid) throw new Error('SCOPE_OWNER_REQUIRED');
        await withMountedScopeOwner(ownerUid, areaRouteMounted, async () => {
            const next = await reloadPlannerContext(),
                previous = mutationCasRef.current;
            if (!previous) throw new Error('DISPLAYED_AREA_SNAPSHOT_REQUIRED');
            const canonical = previous.area?.uid
                ? (next.areas.find((row) => row.uid === previous.area!.uid) as
                      | Area
                      | undefined)
                : null;
            if (previous.area && !canonical)
                throw new Error('AREA_REFETCH_MISSING');
            mutationCasRef.current = {
                area: canonical ? structuredClone(canonical) : null,
                goals: structuredClone(next.goals as Goal[]),
            };
        });
    };
    const [dropdownOpen, setDropdownOpen] = useState<string | null>(null);
    const justOpenedRef = useRef<boolean>(false);

    const dropdownRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        // Layout already owns the initial Area load. Avoid force-reloading from a
        // child that Layout temporarily unmounts while the shared store is busy.
        if (!hasLoaded) loadAreas(true);
    }, [hasLoaded, loadAreas]);

    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            // Skip if dropdown was just opened
            if (justOpenedRef.current) {
                justOpenedRef.current = false;
                return;
            }

            const clickedElement = event.target as Node;
            if (
                dropdownRef.current &&
                !dropdownRef.current.contains(clickedElement)
            ) {
                setDropdownOpen(null);
            }
        };

        if (dropdownOpen !== null) {
            // Add a small delay to prevent immediate closing
            const timeoutId = setTimeout(() => {
                document.addEventListener('mousedown', handleClickOutside);
            }, 100);

            return () => {
                clearTimeout(timeoutId);
                document.removeEventListener('mousedown', handleClickOutside);
            };
        }

        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
        };
    }, [dropdownOpen]);

    const handleSaveArea = async (data: AreaSaveDraft) => {
        try {
            const attempt = mutationCasRef.current;
            if (!attempt) throw new Error('DISPLAYED_AREA_SNAPSHOT_REQUIRED');
            const current = attempt.area,
                goals = attempt.goals;
            if (selectedArea && !current) throw new Error('AREA_CONTEXT_STALE');
            const publishArea = async (saved: Area) => {
                const store = useStore.getState();
                store.areasStore.setAreas(
                    upsertAreasByUid(store.areasStore.areas, saved)
                );
                store.areasStore.setError(false);
                await reloadPlannerContext();
            };
            if (current)
                await updateArea(
                    current,
                    data,
                    goals,
                    areaRouteMounted,
                    reconcileAreaMutation,
                    publishArea
                );
            else
                await createArea(
                    data,
                    goals,
                    areaRouteMounted,
                    reconcileAreaMutation,
                    publishArea
                );
        } catch (error) {
            if (error instanceof ScopePreviewCancelled) throw error;
            console.error('Error saving area:', error);
            useStore.getState().areasStore.setError(true);
            throw new Error('AREA_SAVE_FAILED');
        }
    };

    const handleEditArea = (area: Area) => {
        setSelectedArea(area);
        setIsAreaModalOpen(true);
    };

    return (
        <div className="lp-collection lp-areas">
            <div className="lp-collection-inner">
                <header className="lp-collection-title">
                    <h1>
                        {t('areas.title')} <small>{areas.length}</small>
                    </h1>
                    <button
                        className="lp-new-collection"
                        type="button"
                        disabled={!plannerContext}
                        aria-label={t(
                            'areas.addArea',
                            plannerText('Create area')
                        )}
                        onClick={() => {
                            setSelectedArea(null);
                            setIsAreaModalOpen(true);
                        }}
                    >
                        <PlusIcon aria-hidden="true" />
                        <span>
                            {t('areas.addArea', plannerText('Create area'))}
                        </span>
                    </button>
                </header>
                {areas.length === 0 ? (
                    <p className="lp-collection-blank">
                        {t('areas.noAreasFound')}
                    </p>
                ) : (
                    <div className="lp-area-list">
                        {areas.map((area: any) => (
                            <article
                                key={area.uid}
                                className={
                                    'lp-area-row ' + plannerTone(area.name)
                                }
                                data-open={dropdownOpen === area.uid}
                            >
                                <Link
                                    className="lp-area-main"
                                    to={
                                        area.uid
                                            ? `/area/${area.uid}-${area.name
                                                  .toLowerCase()
                                                  .replace(/[^a-z0-9]+/g, '-')
                                                  .replace(/^-|-$/g, '')}`
                                            : '/areas'
                                    }
                                >
                                    <span className="lp-area-symbol">
                                        <Squares2X2Icon />
                                    </span>
                                    <div className="lp-area-copy">
                                        <h2>{area.name}</h2>
                                        {area.description && (
                                            <p>{area.description}</p>
                                        )}
                                    </div>
                                    <div className="lp-area-stats">
                                        {[
                                            {
                                                Icon: FolderIcon,
                                                count: area.projects_count ?? 0,
                                                label: t(
                                                    'areas.stats.projects',
                                                    plannerText('projects')
                                                ),
                                            },
                                            {
                                                Icon: FlagIcon,
                                                count: area.goals_count ?? 0,
                                                label: t(
                                                    'areas.stats.goals',
                                                    plannerText('goals')
                                                ),
                                            },
                                            {
                                                Icon: CheckCircleIcon,
                                                count: area.tasks_count ?? 0,
                                                label: t(
                                                    'areas.stats.tasks',
                                                    plannerText('tasks')
                                                ),
                                            },
                                        ].map(({ Icon, count, label }) => (
                                            <span key={label} title={label}>
                                                <Icon />
                                                <b>{count}</b>
                                                <small>{label}</small>
                                            </span>
                                        ))}
                                    </div>
                                </Link>
                                <div
                                    className="lp-area-tools"
                                    ref={
                                        dropdownOpen === area.uid
                                            ? dropdownRef
                                            : null
                                    }
                                >
                                    <button
                                        type="button"
                                        className="lp-area-options"
                                        aria-expanded={
                                            dropdownOpen === area.uid
                                        }
                                        aria-label={t(
                                            'areas.toggleDropdownMenu',
                                            plannerText('Area actions')
                                        )}
                                        data-testid={`area-dropdown-${area.uid}`}
                                        onClick={(event) => {
                                            event.preventDefault();
                                            event.stopPropagation();
                                            const next =
                                                dropdownOpen === area.uid
                                                    ? null
                                                    : area.uid!;
                                            if (next !== null)
                                                justOpenedRef.current = true;
                                            setDropdownOpen(next);
                                        }}
                                    >
                                        <EllipsisVerticalIcon />
                                    </button>
                                    {dropdownOpen === area.uid && (
                                        <div className="lp-collection-menu">
                                            <button
                                                type="button"
                                                onClick={(event) => {
                                                    event.preventDefault();
                                                    event.stopPropagation();
                                                    handleEditArea(area);
                                                    setDropdownOpen(null);
                                                }}
                                                data-testid={`area-edit-${area.uid}`}
                                            >
                                                {t('areas.edit', 'Edit')}
                                            </button>
                                        </div>
                                    )}
                                </div>
                            </article>
                        ))}
                    </div>
                )}
                {/* AreaModal */}
                {isAreaModalOpen && mutationSnapshot && (
                    <AreaModal
                        isOpen={isAreaModalOpen}
                        onClose={() => setIsAreaModalOpen(false)}
                        onSave={handleSaveArea}
                        area={mutationSnapshot.area}
                        goals={mutationSnapshot.goals}
                    />
                )}
            </div>
        </div>
    );
};

export default Areas;
