import {
    plannerText,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import {
    ScopePreviewCancelled,
    ScopeRouteOwnerUnavailable,
    assertScopeOwner,
} from '../../utils/scopePlannerAdapter';
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Area } from '../../entities/Area';
import { Project } from '../../entities/Project';
import DiscardChangesDialog from '../Shared/DiscardChangesDialog';
import { useToast } from '../Shared/ToastContext';
import PriorityDropdown from '../Shared/PriorityDropdown';
import ProjectStateDropdown from '../Shared/ProjectStateDropdown';
import { PriorityType } from '../../entities/Task';
import { useTranslation } from 'react-i18next';
import {
    Squares2X2Icon,
    CalendarIcon,
    ExclamationTriangleIcon,
    PlayIcon,
    SwatchIcon,
    FlagIcon,
} from '@heroicons/react/24/outline';
import ColorPicker from '../Shared/ColorPicker';
import { usePlannerMutationContext } from '../../hooks/usePlannerMutationContext';
import { getCurrentUser } from '../../utils/userUtils';
import { ownerLocalDate } from '../../utils/ownerTime';
import { usePreparedScopeRequestLocked } from '../Planner/PreparedScopeRequestHost';

interface ProjectModalProps {
    isOpen: boolean;
    onClose: () => void;
    onSave: (
        current: Project | null,
        project: Project,
        onStale: (caught: unknown) => Promise<void>
    ) => Promise<Project | null>;
    project?: Project;
    areas: Area[];
}

const ProjectModal: React.FC<ProjectModalProps> = ({
    isOpen,
    onClose,
    onSave,
    project,
    areas,
}) => {
    usePlannerLanguage();

    const [modalJustOpened, setModalJustOpened] = useState(false);
    const [formData, setFormData] = useState<Project>(
        project || {
            name: '',
            description: '',
            status: 'not_started',
            area_uid: null,
            goal_uid: null,
            priority: null,
            due_date_at: null,
        }
    );

    const [isSaving, setIsSaving] = useState(false);

    const modalRef = useRef<HTMLDivElement>(null);
    const nameInputRef = useRef<HTMLInputElement>(null);
    const [isClosing, setIsClosing] = useState(false);
    const [showDiscardDialog, setShowDiscardDialog] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const { context: plannerContext, reload: reloadPlannerContext } =
        usePlannerMutationContext();
    const scopeRequestLocked = usePreparedScopeRequestLocked();
    const availableGoals = plannerContext?.goals ?? [];
    const ownerUid = getCurrentUser()?.uid ?? null,
        modalIdentity = JSON.stringify([
            ownerUid,
            project?.uid ?? null,
            isOpen,
        ]);
    const mounted = useRef(true),
        activation = useRef<object | null>(null),
        latestIdentity = useRef(modalIdentity),
        previousIdentity = useRef(''),
        dirtyDraft = useRef(false),
        lockedRef = useRef(false);
    latestIdentity.current = modalIdentity;
    lockedRef.current = scopeRequestLocked || isSaving;
    const [displayedProjectAtOpen, setDisplayedProjectAtOpen] =
            useState<Project | null>(null),
        capturedProjectAtOpen = useRef(false);
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);
    const assertModalOwner = () => {
        if (!mounted.current || latestIdentity.current !== modalIdentity)
            throw new ScopeRouteOwnerUnavailable();
        if (!ownerUid) throw new Error('SCOPE_OWNER_REQUIRED');
        assertScopeOwner(ownerUid);
    };
    const formFrom = (source: Project | undefined): Project => {
        const timezone =
                plannerContext?.settings.timezone ??
                getCurrentUser()?.timezone ??
                'UTC',
            due = source?.due_date_at;
        return {
            ...source,
            name: source?.name ?? '',
            description: source?.description ?? '',
            status: source?.status ?? 'not_started',
            priority: source?.priority ?? null,
            area_uid: source?.area_uid ?? source?.area?.uid ?? null,
            goal_uid:
                source?.goal_uid ??
                source?.goal?.uid ??
                source?.Goal?.uid ??
                null,
            due_date_at: due
                ? due.includes('T')
                    ? ownerLocalDate(new Date(due), timezone)
                    : due
                : null,
        };
    };
    useEffect(() => {
        if (previousIdentity.current !== modalIdentity) {
            previousIdentity.current = modalIdentity;
            capturedProjectAtOpen.current = false;
            dirtyDraft.current = false;
            activation.current = null;
            setIsSaving(false);
            setIsClosing(false);
            setShowDiscardDialog(false);
            setError(null);
            setDisplayedProjectAtOpen(null);
            setFormData(formFrom(project));
        }
        if (!isOpen || capturedProjectAtOpen.current) return;
        if (!project?.uid) {
            capturedProjectAtOpen.current = true;
            return;
        }
        const exact = plannerContext?.projects.find(
            (row) => row.uid === project.uid
        );
        if (!exact?.scope_etag) return;
        setDisplayedProjectAtOpen(structuredClone(exact) as Project);
        capturedProjectAtOpen.current = true;
        if (!dirtyDraft.current)
            setFormData(formFrom({ ...project, ...exact } as Project));
    }, [modalIdentity, plannerContext]);
    const reconcileDisplayedProject = async () => {
        assertModalOwner();
        const next = await reloadPlannerContext();
        assertModalOwner();
        if (!project?.uid) return;
        const fresh = next.projects.find((row) => row.uid === project.uid);
        if (!fresh?.scope_etag) throw new Error('PROJECT_REFETCH_MISSING');
        setDisplayedProjectAtOpen(structuredClone(fresh) as Project);
    };

    // Collapsible sections state
    const [expandedSections, setExpandedSections] = useState({
        status: false,

        area: false,
        goal: false,
        priority: false,
        dueDate: false,
        color: false,
    });

    const { showSuccessToast } = useToast();
    const { t } = useTranslation();

    // Auto-focus on the name input when modal opens
    useEffect(() => {
        if (isOpen) {
            setTimeout(() => {
                nameInputRef.current?.focus();
            }, 200);
        }
    }, [isOpen]);

    // Manage body scroll when modal is open
    useEffect(() => {
        if (isOpen) {
            document.body.style.overflow = 'hidden';
        } else {
            document.body.style.overflow = 'unset';
        }
        return () => {
            document.body.style.overflow = 'unset';
        };
    }, [isOpen]);

    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (showDiscardDialog || lockedRef.current || activation.current)
                return;

            const target = event.target as Node;

            // Check if click is inside modal
            if (modalRef.current && modalRef.current.contains(target)) {
                return;
            }

            // Check if click is on priority dropdown (which is portaled to document.body)
            const clickedElement = target as Element;
            if (
                clickedElement &&
                clickedElement.closest &&
                clickedElement.closest(
                    '.fixed.z-50.bg-white, .fixed.z-50.bg-gray-700'
                )
            ) {
                return;
            }

            handleClose();
        };

        if (isOpen && !modalJustOpened) {
            document.addEventListener('mousedown', handleClickOutside);
        }
        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
        };
    }, [isOpen, modalJustOpened, showDiscardDialog]);

    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                if (lockedRef.current || activation.current) return;
                // Don't show discard dialog if already showing a dialog
                if (showDiscardDialog) {
                    // Let the dialog handle its own Escape
                    return;
                }

                event.preventDefault();
                event.stopPropagation();

                // Check for unsaved changes using ref to get current value
                if (hasUnsavedChangesRef.current()) {
                    setShowDiscardDialog(true);
                } else {
                    handleClose();
                }
            }
        };
        if (isOpen) {
            document.addEventListener('keydown', handleKeyDown);
        }
        return () => {
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, [isOpen, showDiscardDialog]);

    const handleChange = (
        e: React.ChangeEvent<
            HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
        >
    ) => {
        if (lockedRef.current || activation.current) return;
        dirtyDraft.current = true;
        const target = e.target;
        const { name, type, value } = target;

        // Clear error when user starts typing in the name field
        if (name === 'name' && error) {
            setError(null);
        }

        if (type === 'checkbox') {
            if (target instanceof HTMLInputElement) {
                const checked = target.checked;
                setFormData((prev) => ({
                    ...prev,
                    [name]: checked,
                }));
            }
        } else {
            // Handle empty date values by converting to null
            let processedValue: any = value;
            if (name === 'due_date_at' && value === '') {
                processedValue = null;
            }

            setFormData((prev) => ({
                ...prev,
                [name]: processedValue,
            }));
        }
    };

    // Track when modal opens to prevent immediate backdrop clicks
    useEffect(() => {
        if (isOpen) {
            setModalJustOpened(true);
            const timer = setTimeout(() => {
                setModalJustOpened(false);
            }, 200); // Prevent backdrop clicks for 200ms after opening
            return () => clearTimeout(timer);
        }
    }, [isOpen]);

    const handleDueDateChange = (value: string) => {
        if (lockedRef.current || activation.current) return;
        dirtyDraft.current = true;
        setFormData((prev) => ({
            ...prev,
            due_date_at: value || null,
        }));
    };
    const handleSubmit = async () => {
        if (scopeRequestLocked || activation.current || !plannerContext) return;
        const name = formData.name.trim();
        if (!name) {
            setError(
                t('errors.projectNameRequired', 'Project name is required')
            );
            return;
        }
        if (name.length > 150) {
            setError(
                t(
                    'errors.projectNameTooLong',
                    'Project name must be 150 characters or less'
                )
            );
            return;
        }
        if (
            project?.uid &&
            (!displayedProjectAtOpen ||
                displayedProjectAtOpen.uid !== project.uid)
        ) {
            setError(
                plannerText(
                    'Canonical Project is unavailable. Close and reopen this editor.'
                )
            );
            return;
        }
        const claim = {};
        activation.current = claim;
        setIsSaving(true);
        setError(null);
        try {
            assertModalOwner();
            const saved = await onSave(
                displayedProjectAtOpen,
                { ...formData, name },
                reconcileDisplayedProject
            );
            assertModalOwner();
            if (!saved) return;
            dirtyDraft.current = false;
            showSuccessToast(
                project
                    ? plannerText('Project updated successfully!')
                    : plannerText('Project created successfully!')
            );
            handleClose(true);
        } catch (error) {
            if (
                mounted.current &&
                latestIdentity.current === modalIdentity &&
                getCurrentUser()?.uid === ownerUid &&
                !(error instanceof ScopePreviewCancelled)
            )
                setError(
                    t('errors.projectSaveFailed', 'Failed to save project')
                );
        } finally {
            if (activation.current === claim) {
                activation.current = null;
                if (mounted.current && latestIdentity.current === modalIdentity)
                    setIsSaving(false);
            }
        }
    };

    const hasUnsavedChanges = () => {
        const areaUid = formData.area_uid ?? formData.area?.uid ?? null,
            goalUid =
                formData.goal_uid ??
                formData.goal?.uid ??
                formData.Goal?.uid ??
                null;
        if (!project)
            return (
                formData.name.trim() !== '' ||
                formData.description?.trim() !== '' ||
                areaUid !== null ||
                formData.status !== 'not_started' ||
                formData.priority !== null ||
                formData.due_date_at !== null ||
                Boolean(formData.color)
            );
        const originalAreaUid = project.area_uid ?? project.area?.uid ?? null,
            originalGoalUid =
                project.goal_uid ??
                project.goal?.uid ??
                project.Goal?.uid ??
                null;
        return (
            formData.name !== project.name ||
            formData.description !== project.description ||
            areaUid !== originalAreaUid ||
            goalUid !== originalGoalUid ||
            formData.status !== project.status ||
            formData.priority !== project.priority ||
            formData.due_date_at !== project.due_date_at ||
            formData.color !== project.color
        );
    };

    // Use ref to store hasUnsavedChanges so it's always current in the event handler
    const hasUnsavedChangesRef = useRef(hasUnsavedChanges);
    useEffect(() => {
        hasUnsavedChangesRef.current = hasUnsavedChanges;
    });

    const handleClose = (committed = false) => {
        if (!committed && (lockedRef.current || activation.current)) return;
        const closingIdentity = modalIdentity;
        setIsClosing(true);
        setTimeout(() => {
            if (
                !mounted.current ||
                latestIdentity.current !== closingIdentity ||
                getCurrentUser()?.uid !== ownerUid
            )
                return;
            onClose();
            setIsClosing(false);
            setShowDiscardDialog(false);
        }, 200);
    };

    const handleDiscardChanges = () => {
        setShowDiscardDialog(false);
        handleClose();
    };

    const handleCancelDiscard = () => {
        setShowDiscardDialog(false);
    };

    const toggleSection = useCallback(
        (section: keyof typeof expandedSections) => {
            if (lockedRef.current || activation.current) return;
            setExpandedSections((prev) => {
                const newExpanded = {
                    ...prev,
                    [section]: !prev[section],
                };

                // Auto-scroll to show the expanded section
                if (newExpanded[section]) {
                    setTimeout(() => {
                        // Try multiple selectors to find the scroll container
                        const scrollContainer =
                            modalRef.current?.querySelector(
                                '.absolute.inset-0.overflow-y-auto'
                            ) ||
                            modalRef.current?.querySelector(
                                '[style*="overflow-y"]'
                            ) ||
                            modalRef.current?.querySelector(
                                '.overflow-y-auto'
                            ) ||
                            document.querySelector(
                                '.absolute.inset-0.overflow-y-auto'
                            );

                        if (scrollContainer) {
                            scrollContainer.scrollTo?.({
                                top: scrollContainer.scrollHeight,
                                behavior: 'smooth',
                            });
                        }
                    }, 250); // Increased delay to ensure DOM is updated
                }

                return newExpanded;
            });
        },
        []
    );

    if (!isOpen) return null;

    // Don't render if areas aren't loaded yet (prevents race condition)
    if (!areas || !Array.isArray(areas)) return null;

    return createPortal(
        <>
            <div
                className={`lp-form-shade fixed top-16 left-0 right-0 bottom-0 flex items-start sm:items-center justify-center bg-gray-900 bg-opacity-80 z-40 transition-opacity duration-200 ${
                    isClosing ? 'opacity-0' : 'opacity-100'
                }`}
                onMouseDown={(e) => {
                    // Close modal when clicking on backdrop, but not on the modal content
                    // Use mousedown instead of onClick to prevent issues with text selection dragging
                    // Also prevent immediate closes after modal opens
                    if (e.target === e.currentTarget && !modalJustOpened) {
                        handleClose();
                    }
                }}
            >
                <div
                    ref={modalRef}
                    role="dialog"
                    aria-modal="true"
                    aria-label={
                        project
                            ? plannerText('Edit project')
                            : t(
                                  'projects.addProject',
                                  plannerText('New project')
                              )
                    }
                    data-testid="project-modal"
                    onClickCapture={(event) => {
                        if (lockedRef.current || activation.current) {
                            event.preventDefault();
                            event.stopPropagation();
                        }
                    }}
                    onChangeCapture={(event) => {
                        if (lockedRef.current || activation.current) {
                            event.preventDefault();
                            event.stopPropagation();
                        } else dirtyDraft.current = true;
                    }}
                    data-state={isSaving ? 'saving' : 'idle'}
                    className={`lp-scope-form lp-form-project bg-white dark:bg-gray-800 border-0 sm:border sm:border-gray-200 sm:dark:border-gray-800 sm:rounded-lg sm:shadow-2xl w-full sm:max-w-2xl transform transition-transform duration-200 ${
                        isClosing ? 'scale-95' : 'scale-100'
                    } h-full sm:h-auto sm:my-4`}
                >
                    <div className="lp-scope-sheet flex flex-col h-full sm:min-h-[500px] sm:max-h-[80vh]">
                        {/* Main Form Section */}
                        <div className="flex-1 flex flex-col transition-colors duration-200 bg-white dark:bg-gray-800 sm:rounded-lg">
                            <header className="lp-form-title">
                                <h2>
                                    {project
                                        ? plannerText('Edit project')
                                        : t(
                                              'projects.addProject',
                                              plannerText('New project')
                                          )}
                                </h2>
                            </header>
                            <div className="flex-1 relative">
                                <div
                                    className="lp-form-scroll absolute inset-0 overflow-y-auto overflow-x-hidden"
                                    style={{ WebkitOverflowScrolling: 'touch' }}
                                >
                                    <form
                                        className="h-full"
                                        onSubmit={(e) => {
                                            e.preventDefault();
                                            handleSubmit();
                                        }}
                                    >
                                        <fieldset
                                            disabled={
                                                scopeRequestLocked || isSaving
                                            }
                                            className="lp-form-fields h-full flex flex-col"
                                        >
                                            {/* Project Title Section - Always Visible */}
                                            <div className="pb-4 mb-4 px-4 pt-4">
                                                <input
                                                    ref={nameInputRef}
                                                    type="text"
                                                    id="projectName"
                                                    aria-label={plannerText(
                                                        'Project name'
                                                    )}
                                                    name="name"
                                                    value={formData.name}
                                                    onChange={handleChange}
                                                    onKeyDown={(e) => {
                                                        if (e.key === 'Enter') {
                                                            e.preventDefault();
                                                            handleSubmit();
                                                        }
                                                    }}
                                                    required
                                                    className={`block w-full text-xl font-semibold bg-transparent text-black dark:text-white border-none focus:outline-none py-2`}
                                                    placeholder={t(
                                                        'project.name',
                                                        'Enter project name'
                                                    )}
                                                    data-testid="project-name-input"
                                                />
                                                {error && (
                                                    <div
                                                        role="alert"
                                                        className="mt-2 text-red-500 text-sm font-medium"
                                                    >
                                                        {error}
                                                    </div>
                                                )}
                                            </div>

                                            {/* Description Section - Always Visible */}
                                            <div className="flex-1 border-b border-gray-200 dark:border-gray-700 pb-4 sm:px-4 flex flex-col mb-2">
                                                <textarea
                                                    id="projectDescription"
                                                    aria-label={plannerText(
                                                        'Project description'
                                                    )}
                                                    name="description"
                                                    value={
                                                        formData.description ||
                                                        ''
                                                    }
                                                    onChange={handleChange}
                                                    className="block w-full h-full min-h-0 sm:border sm:border-gray-300 sm:dark:border-gray-600 sm:rounded-md shadow-sm py-2 px-3 sm:py-3 sm:px-3 text-sm bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 sm:focus:ring-2 sm:focus:ring-blue-500 transition duration-150 ease-in-out resize-none"
                                                    placeholder={t(
                                                        'forms.projectDescriptionPlaceholder',
                                                        'Enter project description (optional)'
                                                    )}
                                                />
                                            </div>

                                            {/* Expandable Sections - Only show when expanded */}
                                            {/* Status Section - First */}
                                            {expandedSections.status && (
                                                <div className="border-b border-gray-200 dark:border-gray-700 pb-4 mb-4 px-4">
                                                    <h3 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-3">
                                                        {t(
                                                            'projects.status',
                                                            'Project Status'
                                                        )}
                                                    </h3>
                                                    <ProjectStateDropdown
                                                        value={
                                                            formData.status ||
                                                            'not_started'
                                                        }
                                                        onChange={(status) =>
                                                            setFormData(
                                                                (prev) => ({
                                                                    ...prev,
                                                                    status,
                                                                })
                                                            )
                                                        }
                                                    />
                                                </div>
                                            )}

                                            {expandedSections.area && (
                                                <div className="border-b border-gray-200 dark:border-gray-700 pb-4 mb-4 px-4">
                                                    <h3 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-3">
                                                        {t(
                                                            'common.area',
                                                            'Area'
                                                        )}
                                                    </h3>
                                                    <div className="overflow-visible">
                                                        <select
                                                            className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm dark:border-gray-700 dark:bg-gray-900"
                                                            aria-label={plannerText(
                                                                'Area'
                                                            )}
                                                            value={
                                                                formData.area_uid ??
                                                                ''
                                                            }
                                                            onChange={(event) =>
                                                                setFormData(
                                                                    (
                                                                        value
                                                                    ) => ({
                                                                        ...value,
                                                                        area_uid:
                                                                            event
                                                                                .target
                                                                                .value ||
                                                                            null,
                                                                    })
                                                                )
                                                            }
                                                        >
                                                            <option value="">
                                                                {plannerText(
                                                                    'No area'
                                                                )}
                                                            </option>
                                                            {(
                                                                plannerContext?.areas ??
                                                                []
                                                            ).map((area) => (
                                                                <option
                                                                    key={
                                                                        area.uid
                                                                    }
                                                                    value={
                                                                        area.uid
                                                                    }
                                                                >
                                                                    {area.name}
                                                                </option>
                                                            ))}
                                                        </select>
                                                    </div>
                                                </div>
                                            )}

                                            {expandedSections.goal && (
                                                <div className="border-b border-gray-200 dark:border-gray-700 pb-4 mb-4 px-4">
                                                    <h3 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-3">
                                                        {plannerText('Goal')}
                                                    </h3>
                                                    <select
                                                        className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm dark:border-gray-700 dark:bg-gray-900"
                                                        aria-label={plannerText(
                                                            'Goal'
                                                        )}
                                                        value={
                                                            formData.goal_uid ??
                                                            ''
                                                        }
                                                        onChange={(event) =>
                                                            setFormData(
                                                                (value) => ({
                                                                    ...value,
                                                                    goal_uid:
                                                                        event
                                                                            .target
                                                                            .value ||
                                                                        null,
                                                                })
                                                            )
                                                        }
                                                    >
                                                        <option value="">
                                                            {plannerText(
                                                                'No goal'
                                                            )}
                                                        </option>
                                                        {availableGoals.map(
                                                            (goal) => (
                                                                <option
                                                                    key={
                                                                        goal.uid
                                                                    }
                                                                    value={
                                                                        goal.uid
                                                                    }
                                                                >
                                                                    {goal.title}
                                                                </option>
                                                            )
                                                        )}
                                                    </select>
                                                </div>
                                            )}

                                            {expandedSections.priority && (
                                                <div className="border-b border-gray-200 dark:border-gray-700 pb-4 mb-4 px-4">
                                                    <h3 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-3">
                                                        {t(
                                                            'forms.priority',
                                                            'Priority'
                                                        )}
                                                    </h3>
                                                    <PriorityDropdown
                                                        value={
                                                            formData.priority ??
                                                            null
                                                        }
                                                        onChange={(
                                                            value: PriorityType
                                                        ) =>
                                                            setFormData({
                                                                ...formData,
                                                                priority: value,
                                                            })
                                                        }
                                                    />
                                                </div>
                                            )}

                                            {expandedSections.dueDate && (
                                                <div className="border-b border-gray-200 dark:border-gray-700 pb-4 mb-4 px-4 overflow-visible">
                                                    <h3 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-3">
                                                        {t(
                                                            'forms.dueDate',
                                                            'Due Date'
                                                        )}
                                                    </h3>
                                                    <div className="overflow-visible">
                                                        <input
                                                            aria-label={plannerText(
                                                                'Target date'
                                                            )}
                                                            type="date"
                                                            value={
                                                                formData.due_date_at ||
                                                                ''
                                                            }
                                                            onChange={(event) =>
                                                                handleDueDateChange(
                                                                    event.target
                                                                        .value
                                                                )
                                                            }
                                                            className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
                                                        />
                                                    </div>
                                                </div>
                                            )}

                                            {expandedSections.color && (
                                                <div className="border-b border-gray-200 dark:border-gray-700 pb-4 mb-4 px-4">
                                                    <h3 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-3">
                                                        {t(
                                                            'forms.color',
                                                            'Color'
                                                        )}
                                                    </h3>
                                                    <ColorPicker
                                                        value={
                                                            formData.color || ''
                                                        }
                                                        onChange={(color) =>
                                                            setFormData(
                                                                (prev) => ({
                                                                    ...prev,
                                                                    color,
                                                                })
                                                            )
                                                        }
                                                    />
                                                </div>
                                            )}
                                        </fieldset>
                                    </form>
                                </div>
                            </div>

                            {/* Section Icons - Above border, split layout */}
                            <div className="lp-project-pickers flex-shrink-0 bg-white dark:bg-gray-800 px-3 py-2">
                                <div className="flex items-center justify-between">
                                    {/* Left side: Section icons */}
                                    <div className="lp-switch lp-pickers">
                                        {/* Status Toggle - First */}
                                        <button
                                            aria-pressed={
                                                expandedSections.status
                                            }
                                            disabled={
                                                scopeRequestLocked || isSaving
                                            }
                                            type="button"
                                            onClick={() =>
                                                toggleSection('status')
                                            }
                                            className={`relative p-2 rounded-full transition-colors ${
                                                expandedSections.status
                                                    ? 'bg-blue-100 dark:bg-blue-900 text-blue-600 dark:text-blue-400'
                                                    : 'text-gray-600 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700'
                                            }`}
                                            title={t(
                                                'projects.status',
                                                'Project Status'
                                            )}
                                        >
                                            <PlayIcon className="h-5 w-5" />
                                            <span>{plannerText('Status')}</span>
                                            {formData.status &&
                                                formData.status !==
                                                    'not_started' && (
                                                    <span className="absolute -top-1 -right-1 w-3 h-3 bg-green-500 rounded-full"></span>
                                                )}
                                        </button>

                                        {/* Tags Toggle */}

                                        {/* Area Toggle */}
                                        <button
                                            aria-pressed={expandedSections.area}
                                            disabled={
                                                scopeRequestLocked || isSaving
                                            }
                                            type="button"
                                            onClick={() =>
                                                toggleSection('area')
                                            }
                                            className={`relative p-2 rounded-full transition-colors ${
                                                expandedSections.area
                                                    ? 'bg-blue-100 dark:bg-blue-900 text-blue-600 dark:text-blue-400'
                                                    : 'text-gray-600 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700'
                                            }`}
                                            title={t('common.area', 'Area')}
                                        >
                                            <Squares2X2Icon className="h-5 w-5" />
                                            <span>
                                                {t('common.area', 'Area')}
                                            </span>
                                            {formData.area_uid && (
                                                <span className="absolute -top-1 -right-1 w-3 h-3 bg-green-500 rounded-full"></span>
                                            )}
                                        </button>

                                        {/* Goal Toggle */}
                                        <button
                                            aria-pressed={expandedSections.goal}
                                            disabled={
                                                scopeRequestLocked || isSaving
                                            }
                                            type="button"
                                            onClick={() =>
                                                toggleSection('goal')
                                            }
                                            className={`relative p-2 rounded-full transition-colors ${
                                                expandedSections.goal
                                                    ? 'bg-blue-100 dark:bg-blue-900 text-blue-600 dark:text-blue-400'
                                                    : 'text-gray-600 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700'
                                            }`}
                                            title={t(
                                                'projects.goalTitle',
                                                'Goal'
                                            )}
                                        >
                                            <FlagIcon className="h-5 w-5" />
                                            <span>
                                                {t(
                                                    'projects.goalTitle',
                                                    'Goal'
                                                )}
                                            </span>
                                            {formData.goal_uid != null && (
                                                <span className="absolute -top-1 -right-1 w-3 h-3 bg-green-500 rounded-full"></span>
                                            )}
                                        </button>

                                        {/* Priority Toggle */}
                                        <button
                                            aria-pressed={
                                                expandedSections.priority
                                            }
                                            disabled={
                                                scopeRequestLocked || isSaving
                                            }
                                            type="button"
                                            onClick={() =>
                                                toggleSection('priority')
                                            }
                                            className={`relative p-2 rounded-full transition-colors ${
                                                expandedSections.priority
                                                    ? 'bg-blue-100 dark:bg-blue-900 text-blue-600 dark:text-blue-400'
                                                    : 'text-gray-600 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700'
                                            }`}
                                            title={t(
                                                'forms.priority',
                                                'Priority'
                                            )}
                                        >
                                            <ExclamationTriangleIcon className="h-5 w-5" />
                                            <span>
                                                {t(
                                                    'forms.priority',
                                                    'Priority'
                                                )}
                                            </span>
                                            {formData.priority != null && (
                                                <span className="absolute -top-1 -right-1 w-3 h-3 bg-green-500 rounded-full"></span>
                                            )}
                                        </button>

                                        {/* Due Date Toggle */}
                                        <button
                                            aria-pressed={
                                                expandedSections.dueDate
                                            }
                                            disabled={
                                                scopeRequestLocked || isSaving
                                            }
                                            type="button"
                                            onClick={() =>
                                                toggleSection('dueDate')
                                            }
                                            className={`relative p-2 rounded-full transition-colors ${
                                                expandedSections.dueDate
                                                    ? 'bg-blue-100 dark:bg-blue-900 text-blue-600 dark:text-blue-400'
                                                    : 'text-gray-600 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700'
                                            }`}
                                            title={t(
                                                'forms.dueDate',
                                                'Due Date'
                                            )}
                                        >
                                            <CalendarIcon className="h-5 w-5" />
                                            <span>
                                                {plannerText('Due date')}
                                            </span>
                                            {formData.due_date_at && (
                                                <span className="absolute -top-1 -right-1 w-3 h-3 bg-green-500 rounded-full"></span>
                                            )}
                                        </button>

                                        {/* Color Toggle */}
                                        <button
                                            aria-pressed={
                                                expandedSections.color
                                            }
                                            disabled={
                                                scopeRequestLocked || isSaving
                                            }
                                            type="button"
                                            onClick={() =>
                                                toggleSection('color')
                                            }
                                            className={`relative p-2 rounded-full transition-colors ${
                                                expandedSections.color
                                                    ? 'bg-blue-100 dark:bg-blue-900 text-blue-600 dark:text-blue-400'
                                                    : 'text-gray-600 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700'
                                            }`}
                                            title={t('forms.color', 'Color')}
                                        >
                                            <SwatchIcon className="h-5 w-5" />
                                            <span>
                                                {t('forms.color', 'Color')}
                                            </span>
                                            {formData.color && (
                                                <span
                                                    className="absolute -top-1 -right-1 w-3 h-3 rounded-full border border-white dark:border-gray-800"
                                                    style={{
                                                        backgroundColor:
                                                            formData.color,
                                                    }}
                                                />
                                            )}
                                        </button>
                                    </div>
                                </div>
                            </div>

                            {/* Action Buttons - Below border with custom layout */}
                            <div className="lp-form-buttons flex-shrink-0 bg-white dark:bg-gray-800 border-t border-gray-200 dark:border-gray-700 px-3 py-2 flex items-center justify-between sm:rounded-b-lg">
                                {/* Left side: Delete and Cancel */}
                                <div className="flex items-center space-x-3">
                                    <button
                                        disabled={
                                            scopeRequestLocked || isSaving
                                        }
                                        type="button"
                                        onClick={() => handleClose()}
                                        className="text-gray-600 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200 focus:outline-none transition duration-150 ease-in-out text-sm"
                                    >
                                        {t('common.cancel', 'Cancel')}
                                    </button>
                                </div>

                                {/* Right side: Save */}
                                <button
                                    type="button"
                                    onClick={handleSubmit}
                                    disabled={
                                        scopeRequestLocked ||
                                        isSaving ||
                                        !plannerContext ||
                                        Boolean(
                                            project?.uid &&
                                                !displayedProjectAtOpen
                                        )
                                    }
                                    className="px-4 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700 dark:bg-blue-500 dark:hover:bg-blue-600 focus:outline-none transition duration-150 ease-in-out text-sm"
                                    data-testid="project-save-button"
                                >
                                    {plannerText('Preview project changes')}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
            {showDiscardDialog && (
                <DiscardChangesDialog
                    onDiscard={handleDiscardChanges}
                    onCancel={handleCancelDiscard}
                />
            )}
        </>,
        document.body
    );
};

export default ProjectModal;
