import {
    plannerText,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import React, { useEffect, useRef, useState } from 'react';
import {
    ChevronDownIcon,
    CheckIcon,
    ClockIcon,
    PauseCircleIcon,
    XCircleIcon,
} from '@heroicons/react/24/outline';
import type { Task } from '../../entities/Task';
import {
    LIFE_PLANNER_TASK_STATES,
    toLifePlannerState,
    type LifePlannerTaskState,
} from '../../constants/taskStatus';

type MenuTarget = 'desktop' | 'mobile';
export interface TaskStatusControlProps {
    task: Task;
    onStateChange?(state: LifePlannerTaskState): void | Promise<void>;
    onTaskUpdate?(task: Task): Promise<void>;
    onToggleCompletion?(): void;
    hoverRevealQuickActions?: boolean;
    showMobileVariant?: boolean;
    className?: string;
    variant?: 'pill' | 'square';
    showQuickActions?: boolean;
    onMenuOpenChange?(open: boolean): void;
    disabled?: boolean;
    onReload?(): Promise<void>;
}
const META: Record<
    LifePlannerTaskState,
    { label: string; Icon: typeof PauseCircleIcon }
> = {
    open: { label: 'Open', Icon: PauseCircleIcon },
    waiting: { label: 'Waiting', Icon: ClockIcon },
    done: { label: 'Done', Icon: CheckIcon },
    cancelled: { label: 'Cancelled', Icon: XCircleIcon },
};
const TaskStatusControl: React.FC<TaskStatusControlProps> = ({
    task,
    onStateChange,
    onTaskUpdate,
    showMobileVariant = true,
    className = '',
    variant = 'square',
    disabled = false,
    onReload,
    onMenuOpenChange,
}) => {
    usePlannerLanguage();

    const [open, setOpen] = useState<MenuTarget | null>(null);
    const [busy, setBusy] = useState(false),
        [error, setError] = useState<string | null>(null);
    const pending = useRef(false);
    const root = useRef<HTMLDivElement>(null);
    const mounted = useRef(true),
        generation = useRef(0);
    const identity = task.uid ?? task.id;
    useEffect(() => {
        mounted.current = true;
        generation.current++;
        pending.current = false;
        setOpen(null);
        setBusy(false);
        setError(null);
        return () => {
            mounted.current = false;
            generation.current++;
        };
    }, [identity]);
    useEffect(() => {
        onMenuOpenChange?.(open !== null);
    }, [open, onMenuOpenChange]);
    useEffect(() => {
        if (!open) return;
        const closeOutside = (event: MouseEvent) => {
            if (!root.current?.contains(event.target as Node)) setOpen(null);
        };
        document.addEventListener('mousedown', closeOutside);
        return () => document.removeEventListener('mousedown', closeOutside);
    }, [open]);
    const state = toLifePlannerState(task.status);
    const select = async (next: LifePlannerTaskState) => {
        if (pending.current || disabled) return;
        const token = ++generation.current;
        pending.current = true;
        setOpen(null);
        setBusy(true);
        setError(null);
        try {
            if (onStateChange) await onStateChange(next);
            else if (onTaskUpdate) {
                const updated: Task = {
                    ...task,
                    name: task.original_name || task.name,
                    status: next,
                };
                // Native list projections do not contain an authoritative subtask list.
                delete updated.subtasks;
                await onTaskUpdate(updated);
            }
        } catch (caught) {
            if (mounted.current && generation.current === token)
                setError(
                    caught instanceof Error
                        ? caught.message
                        : plannerText('Unable to change task state')
                );
        } finally {
            if (mounted.current && generation.current === token) {
                pending.current = false;
                setBusy(false);
            }
        }
    };
    const reload = async () => {
        if (pending.current || !onReload) return;
        const token = ++generation.current;
        pending.current = true;
        setBusy(true);
        setError(null);
        try {
            await onReload();
        } catch (caught) {
            if (mounted.current && generation.current === token)
                setError(
                    caught instanceof Error
                        ? caught.message
                        : 'Unable to reload task state'
                );
        } finally {
            if (mounted.current && generation.current === token) {
                pending.current = false;
                setBusy(false);
            }
        }
    };
    const menu = (target: MenuTarget) => (
        <div
            role="menu"
            data-testid={'task-state-menu-' + target}
            className="absolute right-0 top-full z-30 mt-1 min-w-36 rounded-lg border border-gray-200 bg-white py-1 shadow-lg dark:border-gray-700 dark:bg-gray-900"
        >
            {LIFE_PLANNER_TASK_STATES.map((value) => {
                const { label, Icon } = META[value];
                return (
                    <button
                        key={value}
                        role="menuitem"
                        type="button"
                        aria-current={state === value ? 'true' : undefined}
                        disabled={busy || disabled}
                        onClick={(event) => {
                            event.preventDefault();
                            event.stopPropagation();
                            void select(value);
                        }}
                        className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-800"
                    >
                        <Icon className="h-4 w-4" />
                        {plannerText(label)}
                    </button>
                );
            })}
        </div>
    );
    const trigger = (target: MenuTarget) => (
        <div
            className={
                'relative ' +
                (target === 'mobile'
                    ? 'block md:hidden'
                    : showMobileVariant
                      ? 'hidden md:block'
                      : 'block')
            }
        >
            <button
                type="button"
                aria-label={plannerText('Change task state')}
                aria-haspopup="menu"
                aria-expanded={open === target}
                disabled={busy || disabled}
                aria-busy={busy}
                onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    if (!pending.current && !disabled)
                        setOpen((current) =>
                            current === target ? null : target
                        );
                }}
                className={
                    (variant === 'pill' ? 'rounded-full' : 'rounded-lg') +
                    ' inline-flex items-center gap-1.5 border border-gray-300 px-2.5 py-1 text-xs text-gray-900 dark:border-gray-600 dark:text-gray-100'
                }
            >
                {plannerText(META[state].label)}
                <ChevronDownIcon className="h-3.5 w-3.5" />
            </button>
            {open === target && menu(target)}
        </div>
    );
    return (
        <div
            ref={root}
            className={'relative flex items-center gap-2 ' + className}
        >
            {trigger('desktop')}
            {showMobileVariant && trigger('mobile')}
            {disabled && onReload && (
                <button
                    type="button"
                    disabled={busy}
                    onClick={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        void reload();
                    }}
                    className="rounded-lg border border-gray-300 px-2.5 py-1 text-xs text-gray-700 disabled:opacity-50 dark:border-gray-600 dark:text-gray-200"
                >
                    {plannerText('Reload task state')}
                </button>
            )}
            {error && (
                <p role="alert" className="text-xs text-red-600">
                    {error}
                </p>
            )}
        </div>
    );
};
export default TaskStatusControl;
