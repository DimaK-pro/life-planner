import { plannerText } from '../../../utils/plannerTranslation';
import React, { useRef, useState, useEffect, useLayoutEffect } from 'react';
import { useTranslation } from 'react-i18next';
import {
    CheckIcon,
    XMarkIcon,
    FolderIcon,
    TagIcon,
    ChevronDownIcon,
    ExclamationTriangleIcon,
    FireIcon,
    ArrowUpIcon,
    ArrowDownIcon,
    SparklesIcon,
} from '@heroicons/react/24/outline';
import { Link, useNavigate } from 'react-router-dom';
import Tooltip from '../../Shared/Tooltip';
import { Task, PriorityType } from '../../../entities/Task';
import BackButton from '../../Shared/BackButton';
import { formatDateTime } from '../../../utils/dateUtils';
import TaskStatusControl from '../TaskStatusControl';
import TaskLifecycleActions from '../TaskLifecycleActions';
import type { LifePlannerTaskState } from '../../../constants/taskStatus';

interface TaskDetailsHeaderProps {
    task: Task;
    onTitleUpdate: (newTitle: string) => Promise<void>;
    onStateUpdate: (state: LifePlannerTaskState) => Promise<void>;
    stateDisabled: boolean;
    onStateReload?: () => Promise<void>;
    onPriorityUpdate: (newPriority: PriorityType) => Promise<void>;
    onTaskCommitted: (
        task: Task,
        expectedRevision: number
    ) => void | Promise<void>;
    onTaskSettled?: (task: Task) => void | Promise<void>;
    getProjectLink?: (project: any) => string;
    getTagLink?: (tag: any) => string;
    activePill: string;
    onPillChange: (pill: string) => void;
    showOverdueIcon?: boolean;
    showPastDueBadge?: boolean;
    onOverdueIconClick?: () => void;
    isOverdueAlertVisible?: boolean;
    onDismissOverdueAlert?: () => void;
    occurrenceOnly?: boolean;
    onQuickStatusToggle?: () => void;
    onAiInsightsClick?: () => void;
    aiInsightsActive?: boolean;
    attachmentCount?: number;
    autoEditTitle?: boolean;
    ancestorChain?: Array<{ uid: string; name: string }>;
}

const TaskDetailsHeader: React.FC<TaskDetailsHeaderProps> = ({
    task,
    onTitleUpdate,
    onStateUpdate,
    stateDisabled,
    onStateReload,
    onPriorityUpdate,
    onTaskCommitted,
    onTaskSettled,
    getProjectLink,
    getTagLink,
    activePill,
    onPillChange,
    showOverdueIcon = false,
    showPastDueBadge = false,
    onOverdueIconClick,
    isOverdueAlertVisible = false,
    onDismissOverdueAlert,
    occurrenceOnly,
    onQuickStatusToggle,
    onAiInsightsClick,
    aiInsightsActive = false,
    attachmentCount = 0,
    autoEditTitle = false,
    ancestorChain = [],
}) => {
    const navigate = useNavigate();
    const { t } = useTranslation();
    const [isEditingTitle, setIsEditingTitle] = useState(autoEditTitle);
    const [editedTitle, setEditedTitle] = useState(task.name);
    const [actionsMenuOpen, setActionsMenuOpen] = useState(false);
    const [actionsMenuStyle, setActionsMenuStyle] =
        useState<React.CSSProperties>({});
    const [actionsMenuReady, setActionsMenuReady] = useState(false);
    const [priorityDropdownOpen, setPriorityDropdownOpen] = useState(false);
    const titleInputRef = useRef<HTMLInputElement>(null);
    const actionsMenuRef = useRef<HTMLDivElement>(null);
    const actionsMenuDropdownRef = useRef<HTMLDivElement>(null);
    const priorityDropdownRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        setEditedTitle(task.name);
    }, [task.name]);

    useEffect(() => {
        if (isEditingTitle && titleInputRef.current) {
            titleInputRef.current.focus();
            titleInputRef.current.select();
        }
    }, [isEditingTitle]);

    useLayoutEffect(() => {
        if (!actionsMenuOpen) {
            setActionsMenuStyle({});
            setActionsMenuReady(false);
            return;
        }

        const updateMenuPosition = () => {
            const triggerRect = actionsMenuRef.current?.getBoundingClientRect();
            const menuRect =
                actionsMenuDropdownRef.current?.getBoundingClientRect();

            if (!triggerRect || !menuRect) {
                return;
            }

            const padding = 8;
            const gap = 8;
            let top = triggerRect.bottom + gap;
            if (top + menuRect.height + padding > window.innerHeight) {
                top = triggerRect.top - menuRect.height - gap;
            }
            top = Math.min(
                Math.max(top, padding),
                window.innerHeight - menuRect.height - padding
            );

            let left = triggerRect.right - menuRect.width;
            left = Math.min(
                Math.max(left, padding),
                window.innerWidth - menuRect.width - padding
            );

            setActionsMenuStyle({
                position: 'fixed',
                top,
                left,
            });
            setActionsMenuReady(true);
        };

        updateMenuPosition();
        window.addEventListener('resize', updateMenuPosition);
        return () => {
            window.removeEventListener('resize', updateMenuPosition);
        };
    }, [actionsMenuOpen]);

    useEffect(() => {
        const handleClickOutside = (e: MouseEvent) => {
            if (
                actionsMenuOpen &&
                actionsMenuRef.current &&
                !actionsMenuRef.current.contains(e.target as Node)
            ) {
                setActionsMenuOpen(false);
            }
            if (
                priorityDropdownOpen &&
                priorityDropdownRef.current &&
                !priorityDropdownRef.current.contains(e.target as Node)
            ) {
                setPriorityDropdownOpen(false);
            }
        };

        if (actionsMenuOpen || priorityDropdownOpen) {
            document.addEventListener('mousedown', handleClickOutside);
            return () =>
                document.removeEventListener('mousedown', handleClickOutside);
        }
    }, [actionsMenuOpen, priorityDropdownOpen]);

    const handleStartTitleEdit = () => {
        setIsEditingTitle(true);
    };

    const handleSaveTitle = async () => {
        if (editedTitle.trim() && editedTitle !== task.name) {
            await onTitleUpdate(editedTitle.trim());
        }
        setIsEditingTitle(false);
    };

    const handleCancelTitleEdit = () => {
        setEditedTitle(task.name);
        setIsEditingTitle(false);
    };

    const handleTitleKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === 'Enter') {
            handleSaveTitle();
        } else if (e.key === 'Escape') {
            handleCancelTitleEdit();
        }
    };

    const getPriorityLabel = (priorityOverride?: PriorityType) => {
        const priority =
            typeof priorityOverride !== 'undefined'
                ? priorityOverride
                : task.priority;

        if (priority === 'low' || priority === 0) {
            return t('priority.low', 'Low');
        } else if (priority === 'medium' || priority === 1) {
            return t('priority.medium', 'Medium');
        } else if (priority === 'high' || priority === 2) {
            return t('priority.high', 'High');
        }
        return t('priority.none', 'None');
    };

    const getPriorityButtonClass = () => {
        const priority = task.priority;

        if (priority === null || priority === undefined) {
            return 'px-2 sm:px-2.5 py-1 rounded-md text-xs font-medium transition-colors flex items-center gap-1 sm:gap-2 sm:ml-1 border border-gray-300 text-gray-600 dark:border-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800/60';
        }

        const baseClass =
            'px-2 sm:px-2.5 py-1 rounded-md text-xs font-medium transition-colors flex items-center gap-1 sm:gap-2 sm:ml-1 border';

        if (priority === 'low' || priority === 0) {
            return `${baseClass} border-blue-500 text-blue-600 dark:border-blue-400 dark:text-blue-300 hover:bg-blue-50 dark:hover:bg-blue-900/30`;
        } else if (priority === 'medium' || priority === 1) {
            return `${baseClass} border-yellow-500 text-yellow-600 dark:border-yellow-400 dark:text-yellow-300 hover:bg-yellow-50 dark:hover:bg-yellow-900/30`;
        } else if (priority === 'high' || priority === 2) {
            return `${baseClass} border-[var(--peach)] text-[var(--apricotText)] hover:bg-[var(--blush)]`;
        }
        return `${baseClass} border-gray-300 text-gray-700 dark:border-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800/60`;
    };

    const handlePriorityChange = async (newPriority: PriorityType) => {
        setPriorityDropdownOpen(false);
        await onPriorityUpdate(newPriority);
    };

    const getPriorityIcon = (
        priorityOverride?: PriorityType
    ): React.ElementType => {
        const priority =
            typeof priorityOverride !== 'undefined'
                ? priorityOverride
                : task.priority;

        if (priority === 'low' || priority === 0) {
            return ArrowDownIcon;
        } else if (priority === 'medium' || priority === 1) {
            return ArrowUpIcon;
        } else if (priority === 'high' || priority === 2) {
            return FireIcon;
        }
        return XMarkIcon;
    };

    const getPriorityIconClass = (priorityOverride?: PriorityType) => {
        const priority =
            typeof priorityOverride !== 'undefined'
                ? priorityOverride
                : task.priority;

        if (priority === 'low' || priority === 0) {
            return 'text-blue-500 dark:text-blue-400';
        } else if (priority === 'medium' || priority === 1) {
            return 'text-yellow-500 dark:text-yellow-400';
        } else if (priority === 'high' || priority === 2) {
            return 'text-[var(--apricotText)]';
        }
        return 'text-gray-500 dark:text-gray-400';
    };

    const formattedUpdatedAt = task.updated_at
        ? formatDateTime(new Date(task.updated_at))
        : null;

    return (
        <div className="lp-task-header">
            <div>
                <div className="flex items-center justify-between gap-4">
                    <div className="flex-1 min-w-0">
                        {isEditingTitle ? (
                            <input
                                ref={titleInputRef}
                                type="text"
                                value={editedTitle}
                                onChange={(e) => setEditedTitle(e.target.value)}
                                onKeyDown={handleTitleKeyDown}
                                onBlur={handleSaveTitle}
                                className="text-2xl font-normal text-gray-900 dark:text-gray-100 bg-white dark:bg-gray-800 border-2 border-blue-500 dark:border-blue-400 rounded px-2 py-1 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:focus:ring-blue-400 w-full"
                                placeholder={t(
                                    'task.titlePlaceholder',
                                    plannerText('Enter task title')
                                )}
                            />
                        ) : (
                            <>
                                <div className="lp-task-heading">
                                    <h1
                                        onClick={handleStartTitleEdit}
                                        className="text-2xl font-normal text-gray-900 dark:text-gray-100 cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800 rounded px-2 py-1 -mx-2 transition-colors truncate min-w-0"
                                        title={t(
                                            'task.clickToEditTitle',
                                            'Click to edit title'
                                        )}
                                    >
                                        {task.name}
                                    </h1>

                                    <div className="flex items-center gap-2 flex-wrap min-w-0">
                                        {occurrenceOnly ? (
                                            <span className="text-sm text-gray-500">
                                                {plannerText('Repeating')}
                                            </span>
                                        ) : (
                                            <TaskStatusControl
                                                task={task}
                                                onToggleCompletion={
                                                    onQuickStatusToggle
                                                }
                                                onStateChange={onStateUpdate}
                                                disabled={stateDisabled}
                                                onReload={onStateReload}
                                                hoverRevealQuickActions={false}
                                                showMobileVariant={false}
                                                variant="square"
                                                className="flex-shrink-0"
                                            />
                                        )}

                                        {/* Priority Dropdown Button - Next to status */}
                                        <div
                                            className="relative flex-shrink-0"
                                            ref={priorityDropdownRef}
                                        >
                                            <button
                                                className={getPriorityButtonClass()}
                                                onClick={(e) => {
                                                    e.preventDefault();
                                                    e.stopPropagation();
                                                    setPriorityDropdownOpen(
                                                        !priorityDropdownOpen
                                                    );
                                                }}
                                                aria-haspopup="true"
                                                aria-expanded={
                                                    priorityDropdownOpen
                                                }
                                            >
                                                {React.createElement(
                                                    getPriorityIcon(),
                                                    {
                                                        className: `h-4 w-4 ${getPriorityIconClass()}`,
                                                    }
                                                )}
                                                <span className="capitalize hidden sm:inline">
                                                    {getPriorityLabel()}
                                                </span>
                                                <ChevronDownIcon className="h-4 w-4" />
                                            </button>
                                            {priorityDropdownOpen && (
                                                <div className="absolute left-0 sm:right-0 sm:left-auto mt-2 w-48 rounded-lg shadow-lg bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 z-20">
                                                    <button
                                                        className={`w-full text-left px-3 py-2 text-sm rounded-t-lg flex items-center gap-2 ${
                                                            task.priority ===
                                                                null ||
                                                            task.priority ===
                                                                undefined
                                                                ? 'bg-gray-100 dark:bg-gray-800 text-gray-900 dark:text-gray-100 font-medium'
                                                                : 'text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800'
                                                        }`}
                                                        onClick={(e) => {
                                                            e.preventDefault();
                                                            e.stopPropagation();
                                                            handlePriorityChange(
                                                                null
                                                            );
                                                        }}
                                                    >
                                                        <XMarkIcon
                                                            className={`h-4 w-4 ${getPriorityIconClass(null)}`}
                                                        />
                                                        <span className="capitalize flex-1">
                                                            {t(
                                                                'priority.none',
                                                                'None'
                                                            )}
                                                        </span>
                                                        {(task.priority ===
                                                            null ||
                                                            task.priority ===
                                                                undefined) && (
                                                            <CheckIcon className="h-4 w-4" />
                                                        )}
                                                    </button>
                                                    <button
                                                        className={`w-full text-left px-3 py-2 text-sm flex items-center gap-2 ${
                                                            task.priority ===
                                                                'low' ||
                                                            task.priority === 0
                                                                ? 'bg-gray-100 dark:bg-gray-800 text-gray-900 dark:text-gray-100 font-medium'
                                                                : 'text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800'
                                                        }`}
                                                        onClick={(e) => {
                                                            e.preventDefault();
                                                            e.stopPropagation();
                                                            handlePriorityChange(
                                                                'low'
                                                            );
                                                        }}
                                                    >
                                                        <ArrowDownIcon
                                                            className={`h-4 w-4 ${getPriorityIconClass('low')}`}
                                                        />
                                                        <span className="capitalize flex-1">
                                                            {t(
                                                                'priority.low',
                                                                'Low'
                                                            )}
                                                        </span>
                                                        {(task.priority ===
                                                            'low' ||
                                                            task.priority ===
                                                                0) && (
                                                            <CheckIcon className="h-4 w-4" />
                                                        )}
                                                    </button>
                                                    <button
                                                        className={`w-full text-left px-3 py-2 text-sm flex items-center gap-2 ${
                                                            task.priority ===
                                                                'medium' ||
                                                            task.priority === 1
                                                                ? 'bg-gray-100 dark:bg-gray-800 text-gray-900 dark:text-gray-100 font-medium'
                                                                : 'text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800'
                                                        }`}
                                                        onClick={(e) => {
                                                            e.preventDefault();
                                                            e.stopPropagation();
                                                            handlePriorityChange(
                                                                'medium'
                                                            );
                                                        }}
                                                    >
                                                        <ArrowUpIcon
                                                            className={`h-4 w-4 ${getPriorityIconClass('medium')}`}
                                                        />
                                                        <span className="capitalize flex-1">
                                                            {t(
                                                                'priority.medium',
                                                                'Medium'
                                                            )}
                                                        </span>
                                                        {(task.priority ===
                                                            'medium' ||
                                                            task.priority ===
                                                                1) && (
                                                            <CheckIcon className="h-4 w-4" />
                                                        )}
                                                    </button>
                                                    <button
                                                        className={`w-full text-left px-3 py-2 text-sm rounded-b-lg flex items-center gap-2 ${
                                                            task.priority ===
                                                                'high' ||
                                                            task.priority === 2
                                                                ? 'bg-gray-100 dark:bg-gray-800 text-gray-900 dark:text-gray-100 font-medium'
                                                                : 'text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800'
                                                        }`}
                                                        onClick={(e) => {
                                                            e.preventDefault();
                                                            e.stopPropagation();
                                                            handlePriorityChange(
                                                                'high'
                                                            );
                                                        }}
                                                    >
                                                        <FireIcon
                                                            className={`h-4 w-4 ${getPriorityIconClass('high')}`}
                                                        />
                                                        <span className="capitalize flex-1">
                                                            {t(
                                                                'priority.high',
                                                                'High'
                                                            )}
                                                        </span>
                                                        {(task.priority ===
                                                            'high' ||
                                                            task.priority ===
                                                                2) && (
                                                            <CheckIcon className="h-4 w-4" />
                                                        )}
                                                    </button>
                                                </div>
                                            )}
                                        </div>

                                        {/* Past Due Badge - Right of priority button */}
                                        {showPastDueBadge && (
                                            <div className="flex items-center gap-1 px-2 py-1 rounded-full bg-[var(--blush)] border border-[var(--peach)] flex-shrink-0">
                                                <ExclamationTriangleIcon className="h-3 w-3 text-[var(--apricotText)]" />
                                                <span className="text-xs font-medium text-[var(--apricotText)] hidden sm:inline">
                                                    {t(
                                                        'task.pastDue',
                                                        plannerText('Past Due')
                                                    )}
                                                </span>
                                            </div>
                                        )}

                                        {formattedUpdatedAt && (
                                            <span className="text-xs text-gray-400 dark:text-gray-600 sm:pl-1 mt-1 sm:mt-0 break-words">
                                                {t(
                                                    'task.updatedAt',
                                                    'Updated at'
                                                )}
                                                :{' '}
                                                <span className="text-gray-400 dark:text-gray-600">
                                                    {formattedUpdatedAt}
                                                </span>
                                            </span>
                                        )}
                                    </div>
                                </div>
                                {/* Project and tags display below title */}
                                {(task.Project ||
                                    (task.tags && task.tags.length > 0)) && (
                                    <div className="flex items-center text-xs text-gray-500 dark:text-gray-400 mt-2 px-2 -mx-2 gap-2 flex-wrap">
                                        {task.Project && (
                                            <Link
                                                to={
                                                    getProjectLink
                                                        ? getProjectLink(
                                                              task.Project
                                                          )
                                                        : '#'
                                                }
                                                className="flex items-center gap-1 hover:text-gray-900 dark:hover:text-gray-200 hover:underline transition-colors"
                                                onClick={(e) =>
                                                    e.stopPropagation()
                                                }
                                            >
                                                <FolderIcon className="h-4 w-4" />
                                                <span>{task.Project.name}</span>
                                            </Link>
                                        )}
                                        {task.tags && task.tags.length > 0 && (
                                            <div className="flex items-center">
                                                <TagIcon className="h-4 w-4 mr-1" />
                                                <span>
                                                    {task.tags.map(
                                                        (
                                                            tag: any,
                                                            index: number
                                                        ) => (
                                                            <React.Fragment
                                                                key={
                                                                    tag.uid ||
                                                                    tag.id ||
                                                                    tag.name
                                                                }
                                                            >
                                                                <Link
                                                                    to={
                                                                        getTagLink
                                                                            ? getTagLink(
                                                                                  tag
                                                                              )
                                                                            : '#'
                                                                    }
                                                                    className="hover:text-gray-900 dark:hover:text-gray-200 hover:underline transition-colors"
                                                                    onClick={(
                                                                        e
                                                                    ) =>
                                                                        e.stopPropagation()
                                                                    }
                                                                >
                                                                    {tag.name}
                                                                </Link>
                                                                {index <
                                                                    task.tags!
                                                                        .length -
                                                                        1 &&
                                                                    ', '}
                                                            </React.Fragment>
                                                        )
                                                    )}
                                                </span>
                                            </div>
                                        )}
                                    </div>
                                )}
                            </>
                        )}
                    </div>
                    <BackButton className="flex-shrink-0 self-center" />
                </div>

                {/* Divider - Edge to edge */}
                <div className="lp-detail-rule"></div>

                {/* Pills Navigation */}
                <div className="lp-detail-tools">
                    <div className="lp-switch lp-detail-tabs">
                        <button
                            aria-pressed={activePill === 'overview'}
                            onClick={() => onPillChange('overview')}
                            className={`h-7 px-3 flex items-center rounded-lg text-xs font-medium transition-colors ${
                                activePill === 'overview'
                                    ? ''
                                    : 'bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700'
                            }`}
                        >
                            {t('task.overview', 'Overview')}
                        </button>
                        <button
                            aria-pressed={activePill === 'attachments'}
                            onClick={() => onPillChange('attachments')}
                            className={`h-7 px-3 flex items-center rounded-lg text-xs font-medium transition-colors relative ${
                                activePill === 'attachments'
                                    ? ''
                                    : 'bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700'
                            }`}
                        >
                            {t('task.attachments', 'Attachments')}
                            {attachmentCount > 0 && (
                                <span className="absolute -top-0.5 -right-0.5 w-2 h-2 bg-blue-500 dark:bg-blue-400 rounded-full border border-white dark:border-gray-900"></span>
                            )}
                        </button>
                        <button
                            aria-pressed={activePill === 'activity'}
                            onClick={() => onPillChange('activity')}
                            className={`h-7 px-3 flex items-center rounded-lg text-xs font-medium transition-colors ${
                                activePill === 'activity'
                                    ? ''
                                    : 'bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700'
                            }`}
                        >
                            {t('task.activity', 'Activity')}
                        </button>
                    </div>
                    <div className="flex items-center gap-2 min-w-0">
                        {task.parent_task &&
                            (() => {
                                const chain =
                                    ancestorChain.length > 0
                                        ? ancestorChain
                                        : [
                                              {
                                                  uid: task.parent_task.uid,
                                                  name: task.parent_task.name,
                                              },
                                          ];
                                const tooltipText = chain
                                    .map((a) => a.name)
                                    .join(' < ');
                                return (
                                    <Tooltip
                                        content={tooltipText}
                                        position="bottom"
                                    >
                                        <span className="inline-flex items-stretch h-7 rounded-lg overflow-hidden border border-blue-200 dark:border-blue-700/70 transition-opacity hover:opacity-80 min-w-0 shrink">
                                            <span className="flex sm:hidden items-center px-1.5 text-blue-800 dark:text-blue-200 bg-blue-200/70 dark:bg-blue-700/60 select-none flex-shrink-0">
                                                <ArrowUpIcon className="h-3 w-3" />
                                            </span>
                                            <span className="hidden sm:flex items-center px-1.5 text-[0.72em] font-bold uppercase tracking-wide text-blue-800 dark:text-blue-200 bg-blue-200/70 dark:bg-blue-700/60 select-none whitespace-nowrap flex-shrink-0">
                                                {plannerText('Parent task')}
                                            </span>
                                            <span className="flex items-center gap-1 px-1.5 bg-blue-50/80 dark:bg-blue-900/30 overflow-hidden min-w-0">
                                                {chain.map((ancestor, i) => (
                                                    <React.Fragment
                                                        key={ancestor.uid}
                                                    >
                                                        {i > 0 && (
                                                            <span className="text-blue-300 dark:text-blue-600 text-[0.8em] select-none flex-shrink-0">
                                                                &lt;
                                                            </span>
                                                        )}
                                                        <button
                                                            onClick={() =>
                                                                navigate(
                                                                    `/task/${ancestor.uid}`
                                                                )
                                                            }
                                                            className="text-[0.9em] text-blue-700 dark:text-blue-300 hover:text-blue-900 dark:hover:text-blue-100 transition-colors truncate min-w-0"
                                                        >
                                                            {ancestor.name}
                                                        </button>
                                                    </React.Fragment>
                                                ))}
                                            </span>
                                        </span>
                                    </Tooltip>
                                );
                            })()}
                        {onAiInsightsClick && (
                            <button
                                onClick={onAiInsightsClick}
                                className={`flex items-center h-7 flex-shrink-0 transition-all duration-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 rounded-lg px-1.5 ${
                                    aiInsightsActive
                                        ? 'bg-blue-100 dark:bg-blue-900/40'
                                        : 'bg-gray-100 dark:bg-gray-800 hover:bg-blue-50 dark:hover:bg-blue-900/30'
                                }`}
                                aria-pressed={aiInsightsActive}
                                aria-label={t(
                                    'aiAssistant.taskInsightsTitle',
                                    'AI Insights'
                                )}
                                title={t(
                                    'aiAssistant.taskInsightsTitle',
                                    'AI Insights'
                                )}
                            >
                                <SparklesIcon
                                    className={`h-4 w-4 ${
                                        aiInsightsActive
                                            ? 'text-blue-600 dark:text-blue-300'
                                            : 'text-gray-600 dark:text-gray-200'
                                    }`}
                                />
                            </button>
                        )}
                        {(showOverdueIcon || onQuickStatusToggle) && (
                            <div className="flex items-center gap-2 flex-shrink-0">
                                {showOverdueIcon && (
                                    <div
                                        className="relative flex items-center z-20"
                                        data-overdue-toggle
                                    >
                                        <button
                                            data-overdue-toggle
                                            onClick={(e) => {
                                                e.preventDefault();
                                                e.stopPropagation();
                                                onOverdueIconClick?.();
                                            }}
                                            className={`flex items-center justify-center w-8 h-8 rounded-full border text-xs transition-colors ${
                                                isOverdueAlertVisible
                                                    ? 'border-[var(--peach)] bg-[var(--blush)] text-[var(--apricotText)]'
                                                    : 'border-[var(--peach)] text-[var(--apricotText)] hover:bg-[var(--blush)]'
                                            }`}
                                            title={t(
                                                'task.showOverdueWarning',
                                                'Show overdue warning'
                                            )}
                                            aria-label={t(
                                                'task.showOverdueWarning',
                                                'Show overdue warning'
                                            )}
                                        >
                                            <ExclamationTriangleIcon className="h-4 w-4" />
                                        </button>
                                        {isOverdueAlertVisible && (
                                            <div
                                                data-overdue-toggle
                                                className="absolute right-0 top-full translate-y-2 w-[30rem] max-w-lg z-30"
                                            >
                                                <div className="relative rounded-lg shadow-2xl bg-[var(--bg)] border border-[var(--peach)] px-4 py-3 text-xs text-[var(--apricotText)]">
                                                    <button
                                                        onClick={(e) => {
                                                            e.preventDefault();
                                                            e.stopPropagation();
                                                            onDismissOverdueAlert?.();
                                                        }}
                                                        className="absolute top-2 right-2 text-[var(--apricotText)] hover:text-[var(--text)] transition-colors"
                                                        aria-label={t(
                                                            'common.close',
                                                            'Close'
                                                        )}
                                                    >
                                                        <XMarkIcon className="h-3.5 w-3.5" />
                                                    </button>
                                                    <div className="flex items-start space-x-2 pr-4">
                                                        <ExclamationTriangleIcon className="h-4 w-4 text-[var(--apricotText)] mt-0.5 flex-shrink-0" />
                                                        <div>
                                                            <p className="font-medium">
                                                                {t(
                                                                    'task.overdueAlert',
                                                                    "This task was in your plan yesterday and wasn't completed."
                                                                )}
                                                            </p>
                                                            <p className="mt-1 text-[11px] text-[var(--apricotText)]">
                                                                {t(
                                                                    'task.overdueYesterday',
                                                                    'Consider prioritizing this task or breaking it into smaller steps.'
                                                                )}
                                                            </p>
                                                        </div>
                                                    </div>
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                )}
                                <div
                                    className="relative flex items-center"
                                    ref={actionsMenuRef}
                                >
                                    <button
                                        className="h-7 w-7 flex-shrink-0 rounded-lg bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors flex items-center justify-center"
                                        onClick={(e) => {
                                            e.preventDefault();
                                            e.stopPropagation();
                                            setActionsMenuOpen(
                                                !actionsMenuOpen
                                            );
                                        }}
                                        aria-haspopup="true"
                                        aria-expanded={actionsMenuOpen}
                                        aria-label={t(
                                            'common.moreActions',
                                            plannerText('More actions')
                                        )}
                                    >
                                        <span className="text-lg leading-none">
                                            ...
                                        </span>
                                    </button>
                                    {actionsMenuOpen && (
                                        <div
                                            ref={actionsMenuDropdownRef}
                                            style={{
                                                ...actionsMenuStyle,
                                                visibility: actionsMenuReady
                                                    ? 'visible'
                                                    : 'hidden',
                                            }}
                                            className="z-30 w-40 rounded-lg shadow-lg bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700"
                                        >
                                            <TaskLifecycleActions
                                                task={task}
                                                onCommitted={onTaskCommitted}
                                                onSettled={onTaskSettled}
                                            />
                                        </div>
                                    )}
                                </div>
                            </div>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
};

export default TaskDetailsHeader;
