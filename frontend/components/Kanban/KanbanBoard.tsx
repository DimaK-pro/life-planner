import { plannerText } from '../../utils/plannerTranslation';
import React, {
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Cog6ToothIcon } from '@heroicons/react/24/outline';
import { useStore, useTaskProjection } from '../../store/useStore';
import { publishTaskEstimateRows } from '../Task/TaskEstimateCard';
import { getApiPath } from '../../config/paths';
import type { Task } from '../../entities/Task';
import type { Project } from '../../entities/Project';
import type { Tag } from '../../entities/Tag';
import TaskItem from '../Task/TaskItem';
import { updateTask } from '../../utils/tasksService';
import { visibleLifePlannerState } from '../../constants/taskStatus';
import { runOptimisticTaskMutation } from '../../utils/optimisticTaskMutation';
const ALL_COLS = ['open', 'waiting', 'done', 'cancelled'] as const;
type ColKey = (typeof ALL_COLS)[number];
const NATIVE_STATUS: Record<ColKey, Task['status']> = {
    open: 'not_started',
    waiting: 'waiting',
    done: 'done',
    cancelled: 'cancelled',
};
const DEFAULT_VISIBLE: ColKey[] = ['open', 'waiting', 'done'];
const STORAGE_KEY = 'kanban_visible_columns';
const persistedAlias = (value: string): ColKey | null =>
    value === 'not_started' ||
    value === 'planned' ||
    value === 'in_progress' ||
    value === 'open'
        ? 'open'
        : value === 'waiting' || value === 'done' || value === 'cancelled'
          ? value
          : null;
export const sanitizeVisibleColumns = (input: unknown): ColKey[] => {
    const values = Array.isArray(input)
        ? input
              .map((value) => persistedAlias(String(value)))
              .filter((value): value is ColKey => value !== null)
        : DEFAULT_VISIBLE;
    const set = new Set(values);
    const canonical = ALL_COLS.filter((value) => set.has(value));
    return canonical.length ? canonical : [...DEFAULT_VISIBLE];
};
const loadVisibleCols = (): ColKey[] => {
    let parsed: unknown;
    try {
        parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    } catch {
        parsed = null;
    }
    const clean = sanitizeVisibleColumns(parsed);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(clean));
    return clean;
};
const META = {
    open: 'Open',
    waiting: 'Waiting',
    done: 'Done',
    cancelled: 'Cancelled',
} as const;
const KanbanBoard: React.FC = () => {
    const { t } = useTranslation(),
        projects: Project[] = useStore(
            (state: any) => state.projectsStore.projects
        );
    const [tasks, setTasks, publishTasks] = useTaskProjection<Task[]>([]),
        [loading, setLoading] = useState(true),
        [error, setError] = useState<string | null>(null),
        [visible, setVisible] = useState<ColKey[]>(loadVisibleCols),
        [settingsOpen, setSettingsOpen] = useState(false),
        [dragUid, setDragUid] = useState<string | null>(null);
    const mounted = useRef(true),
        generation = useRef(0);
    const load = useCallback(async () => {
        const token = ++generation.current;
        if (mounted.current) setLoading(true);
        try {
            const response = await fetch(
                getApiPath(
                    'tasks?client_side_filtering=true&limit=10000&offset=0'
                )
            );
            if (!response.ok) throw new Error('TASK_LIST_FAILED');
            const body = await response.json();
            if (mounted.current && generation.current === token) {
                setTasks((body.tasks ?? []) as Task[]);
                setError(null);
            }
        } catch (caught) {
            if (mounted.current && generation.current === token)
                setError(
                    caught instanceof Error
                        ? caught.message
                        : 'TASK_LIST_FAILED'
                );
            throw caught;
        } finally {
            if (mounted.current && generation.current === token)
                setLoading(false);
        }
    }, []);
    useEffect(() => {
        mounted.current = true;
        void load().catch(() => undefined);
        return () => {
            mounted.current = false;
            generation.current++;
        };
    }, [load]);
    const publishCommitted = (value: Task, expectedRevision: number) =>
        publishTasks((current) =>
            publishTaskEstimateRows(
                current,
                value.uid!,
                expectedRevision,
                value
            )
        );
    const publish = (value: Task) => {
        if (mounted.current)
            setTasks((current) =>
                current.map((task) => (task.uid === value.uid ? value : task))
            );
    };
    const update = async (optimistic: Task) => {
        const displayed = tasks.find((task) => task.uid === optimistic.uid);
        if (!displayed?.uid) throw new Error('DISPLAYED_TASK_REQUIRED');
        await runOptimisticTaskMutation({
            displayed,
            optimistic,
            publish,
            commit: () => updateTask(displayed.uid!, optimistic, displayed),
            rehydrate: load,
        });
    };
    const columns = useMemo(() => {
        const result = {
            open: [],
            waiting: [],
            done: [],
            cancelled: [],
        } as Record<ColKey, Task[]>;
        for (const task of tasks) {
            if (
                task.tags?.some(
                    (tag: Tag) => tag.name.toLowerCase() === 'someday'
                ) ||
                task.Project?.tags?.some(
                    (tag: Tag) => tag.name.toLowerCase() === 'someday'
                )
            )
                continue;
            const state = visibleLifePlannerState(task);
            if (state) result[state].push(task);
        }
        return result;
    }, [tasks]);
    const toggle = (column: ColKey) =>
        setVisible((current) => {
            const set = new Set(current);
            if (set.has(column)) set.delete(column);
            else set.add(column);
            const next = ALL_COLS.filter((value) => set.has(value));
            const safe = next.length ? next : [...DEFAULT_VISIBLE];
            localStorage.setItem(STORAGE_KEY, JSON.stringify(safe));
            return safe;
        });
    return (
        <div className="lp-section lp-board">
            <header className="lp-board-head">
                <h2 className="text-2xl font-light">
                    {t('sidebar.kanban', 'Kanban Board')}
                </h2>
                <div>
                    <button
                        type="button"
                        className="lp-tool"
                        aria-expanded={settingsOpen}
                        aria-label={plannerText('Customize Kanban columns')}
                        onClick={() => setSettingsOpen((value) => !value)}
                    >
                        <Cog6ToothIcon className="h-5 w-5" />
                    </button>
                    {settingsOpen && (
                        <fieldset>
                            <legend className="sr-only">
                                {plannerText('Visible states')}
                            </legend>
                            {ALL_COLS.map((column) => (
                                <label key={column}>
                                    <input
                                        type="checkbox"
                                        checked={visible.includes(column)}
                                        onChange={() => toggle(column)}
                                    />
                                    {plannerText(META[column])}
                                </label>
                            ))}
                        </fieldset>
                    )}
                </div>
            </header>
            {loading && <p role="status">{t('common.loading', 'Loading…')}</p>}
            {error && <p role="alert">{error}</p>}
            <div className="lp-lanes">
                {ALL_COLS.filter((column) => visible.includes(column)).map(
                    (column) => (
                        <section
                            key={column}
                            aria-label={plannerText(META[column])}
                            className="lp-lane"
                            data-state={column}
                            onDragOver={(event) => event.preventDefault()}
                            onDrop={(event) => {
                                event.preventDefault();
                                const task = tasks.find(
                                    (row) => row.uid === dragUid
                                );
                                setDragUid(null);
                                if (
                                    task &&
                                    visibleLifePlannerState(task) !== column
                                )
                                    void update({
                                        ...task,
                                        status: NATIVE_STATUS[column],
                                    }).catch((caught) => {
                                        if (mounted.current)
                                            setError(
                                                caught instanceof Error
                                                    ? caught.message
                                                    : 'Unable to change task state'
                                            );
                                    });
                            }}
                        >
                            <h3>
                                {plannerText(META[column])}{' '}
                                <span>({columns[column].length})</span>
                            </h3>
                            {!columns[column].length && (
                                <p className="lp-lane-empty">
                                    {plannerText('No tasks')}
                                </p>
                            )}
                            {columns[column].map((task) => (
                                <div
                                    key={task.uid}
                                    draggable
                                    onDragStart={() =>
                                        setDragUid(task.uid ?? null)
                                    }
                                    onDragEnd={() => setDragUid(null)}
                                >
                                    <TaskItem
                                        task={task}
                                        projects={projects}
                                        hideStatusControl
                                        isKanbanView
                                        onTaskUpdate={update}
                                        onTaskCommitted={publishCommitted}
                                        onTaskCompletionToggle={publish}
                                    />
                                </div>
                            ))}
                        </section>
                    )
                )}
            </div>
        </div>
    );
};
export default KanbanBoard;
