import React, { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
    plannerText,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import type { RecurrenceDraft } from '../../utils/taskPlannerAdapter';
import { TaskCreatePreviewCancelled } from '../../utils/tasksService';
import { useToast } from '../Shared/ToastContext';
import { useTaskCreateAttemptSnapshot } from '../Planner/TaskCreateAttemptHost';
import ReminderFields from './ReminderFields';
import { reminderNames } from '../../utils/dueReminders';
import { recurrenceIntervalField } from './TaskForm/TaskRecurrenceSection';
import type { PlannerContextEnvelope } from '../../entities/PlannerContext';
import './newTask.css';

export interface NewTaskScheduleDraft {
    due_date?: string;
    parent_task_uid?: string;
    project_uid?: string;
    area_uid?: string;
    recurrence_type?: RecurrenceDraft['recurrence_type'];
    recurrence_interval?: number;
    tags?: { name: string }[];
}
interface NewTaskProps {
    onTaskCreate: (
        taskName: string,
        schedule?: NewTaskScheduleDraft
    ) => Promise<void>;
    allowRecurrence?: boolean;
    fixedProjectUid?: string;
    context?: PlannerContextEnvelope | null;
    focusTitle?: boolean;
    disabled?: boolean;
}

const NewTask: React.FC<NewTaskProps> = ({
    onTaskCreate,
    disabled = false,
    allowRecurrence = false,
    fixedProjectUid,
    context,
    focusTitle = false,
}) => {
    usePlannerLanguage();
    const { t } = useTranslation();
    const { showErrorToast } = useToast();
    const [submitting, setSubmitting] = useState(false),
        [taskName, setTaskName] = useState(''),
        [dueDate, setDueDate] = useState(''),
        [recurrenceType, setRecurrenceType] = useState<
            '' | RecurrenceDraft['recurrence_type']
        >(''),
        [repeatEvery, setRepeatEvery] = useState('1'),
        [parent, setParent] = useState(''),
        [project, setProject] = useState(''),
        [area, setArea] = useState(''),
        [filter, setFilter] = useState(''),
        [problem, setProblem] = useState(''),
        [names, setNames] = useState<string[]>([]);
    const parents = (context?.tasks ?? []).filter(
        (row) =>
            !row.archived_at &&
            (!fixedProjectUid || row.project_uid === fixedProjectUid) &&
            (row.state === 'open' || row.state === 'waiting')
    );
    const projects = (context?.projects ?? []).filter(
        (row) => !row.archived_at
    );
    const areas = (context?.areas ?? []).filter((row) => !row.archived_at);
    const showProblem = (text: string) => {
        setProblem(text);
        if (!focusTitle) showErrorToast(text);
    };
    const retainedCreate = useTaskCreateAttemptSnapshot(),
        submitActivation = useRef(false),
        createLocked = disabled || retainedCreate.locked || submitting,
        interval = recurrenceType
            ? recurrenceIntervalField(recurrenceType)
            : null;

    // Completing a dated repeat should close its occurrence, never the series.
    const reminders =
        recurrenceType && !names.length ? reminderNames([], 0) : names;
    const create = async () => {
        const taskText = taskName.trim();
        if (createLocked || submitActivation.current || !taskText) return;
        setProblem('');
        let schedule: NewTaskScheduleDraft | undefined;
        if (allowRecurrence) {
            if (!dueDate && (recurrenceType || names.length)) {
                showProblem(
                    recurrenceType
                        ? plannerText(
                              'Set a due date before adding calendar recurrence.'
                          )
                        : plannerText('Set a due date for a reminder.')
                );
                return;
            }
            if (dueDate) {
                schedule = { due_date: dueDate };
                if (recurrenceType && interval) {
                    const count = Number(repeatEvery);
                    if (
                        !Number.isInteger(count) ||
                        count < 1 ||
                        count > interval.max
                    ) {
                        showProblem(
                            plannerText('Enter a whole number from 1 to') +
                                ' ' +
                                interval.max +
                                '.'
                        );
                        return;
                    }
                    schedule.recurrence_type = recurrenceType;
                    if (count !== 1) schedule.recurrence_interval = count;
                }
                if (reminders.length)
                    schedule.tags = reminders.map((name) => ({ name }));
            }
            if (
                (parent && !parents.some((t) => t.uid === parent)) ||
                (!parent &&
                    project &&
                    !projects.some((p) => p.uid === project)) ||
                (!parent &&
                    !project &&
                    area &&
                    !areas.some((a) => a.uid === area))
            ) {
                showProblem(plannerText('Check the task links before saving.'));
                return;
            }
            if (parent) schedule = { ...schedule, parent_task_uid: parent };
            else if (project) schedule = { ...schedule, project_uid: project };
            else if (area) schedule = { ...schedule, area_uid: area };
        }
        submitActivation.current = true;
        setSubmitting(true);
        try {
            if (schedule) await onTaskCreate(taskText, schedule);
            else await onTaskCreate(taskText);
            setTaskName('');
            setDueDate('');
            setRecurrenceType('');
            setRepeatEvery('1');
            setNames([]);
            setParent('');
            setProject('');
            setArea('');
            setFilter('');
        } catch (error) {
            if (error instanceof TaskCreatePreviewCancelled) {
                setProblem(plannerText('Draft kept. Nothing saved yet.'));
                return;
            }
            showProblem(
                error instanceof Error
                    ? error.message
                    : t('errors.taskCreate', 'Failed to create task.')
            );
        } finally {
            submitActivation.current = false;
            setSubmitting(false);
        }
    };

    const addButton = (
        <button
            type="button"
            className="lp-primary"
            disabled={createLocked || !taskName.trim()}
            onClick={() => void create()}
        >
            {plannerText(
                allowRecurrence && context ? 'Review before saving' : 'Add'
            )}
        </button>
    );
    return (
        <div className="lp-create-draft">
            <div className="lp-create-title">
                <input
                    type="text"
                    maxLength={255}
                    autoFocus={focusTitle}
                    enterKeyHint="done"
                    disabled={createLocked}
                    value={taskName}
                    onChange={(event) => {
                        if (!createLocked && !submitActivation.current)
                            setTaskName(event.target.value);
                    }}
                    onKeyDown={(event) => {
                        if (
                            event.key !== 'Enter' ||
                            event.nativeEvent.isComposing
                        )
                            return;
                        event.preventDefault();
                        if (!event.repeat) void create();
                    }}
                    aria-label={plannerText('Task name')}
                    placeholder={t('tasks.addNewTask', 'Add a new task')}
                    data-testid="new-task-input"
                />
                {!allowRecurrence && addButton}
            </div>
            {allowRecurrence && (
                <>
                    <fieldset
                        disabled={createLocked}
                        className="lp-create-dates"
                        aria-label={plannerText('Due date')}
                    >
                        <label>
                            {plannerText('Due date')}
                            <input
                                aria-label={plannerText('Create due date')}
                                type="date"
                                value={dueDate}
                                onChange={(event) =>
                                    setDueDate(event.target.value)
                                }
                            />
                        </label>
                        <label>
                            {plannerText('Recurrence')}
                            <select
                                aria-label={plannerText('Create recurrence')}
                                value={recurrenceType}
                                onChange={(event) => {
                                    const type = event.target
                                        .value as typeof recurrenceType;
                                    setRecurrenceType(type);
                                    if (!type) setRepeatEvery('1');
                                }}
                            >
                                <option value="">
                                    {plannerText('Does not repeat')}
                                </option>
                                <option value="daily">
                                    {plannerText('Daily')}
                                </option>
                                <option value="weekly">
                                    {plannerText('Weekly')}
                                </option>
                                <option value="monthly">
                                    {plannerText('Monthly')}
                                </option>
                                <option value="monthly_weekday">
                                    {plannerText('Monthly on weekday')}
                                </option>
                                <option value="monthly_last_day">
                                    {plannerText('Monthly on last day')}
                                </option>
                            </select>
                        </label>
                        {interval && (
                            <label>
                                {interval.title}
                                <input
                                    type="number"
                                    inputMode="numeric"
                                    min={1}
                                    max={interval.max}
                                    step={1}
                                    aria-label={plannerText(
                                        'Recurrence interval'
                                    )}
                                    value={repeatEvery}
                                    onChange={(event) =>
                                        setRepeatEvery(event.target.value)
                                    }
                                />
                            </label>
                        )}
                    </fieldset>
                    {context && (
                        <fieldset
                            className="lp-create-links"
                            disabled={createLocked}
                        >
                            <label>
                                {plannerText('Parent task')}
                                {parents.length > 10 && (
                                    <input
                                        type="search"
                                        aria-label={plannerText(
                                            'Find parent task'
                                        )}
                                        placeholder={plannerText(
                                            'Find parent task'
                                        )}
                                        value={filter}
                                        onChange={(event) =>
                                            setFilter(event.target.value)
                                        }
                                    />
                                )}
                                <select
                                    aria-label={plannerText('Parent task')}
                                    value={parent}
                                    onChange={(event) =>
                                        setParent(event.target.value)
                                    }
                                >
                                    <option value="">
                                        {plannerText('Standalone task')}
                                    </option>
                                    {parents
                                        .filter(
                                            (t) =>
                                                t.uid === parent ||
                                                t.name
                                                    .toLocaleLowerCase()
                                                    .includes(
                                                        filter
                                                            .trim()
                                                            .toLocaleLowerCase()
                                                    )
                                        )
                                        .map((t) => (
                                            <option key={t.uid} value={t.uid}>
                                                {t.name}
                                                {t.project_uid &&
                                                projects.find(
                                                    (p) =>
                                                        p.uid === t.project_uid
                                                )
                                                    ? ' · ' +
                                                      projects.find(
                                                          (p) =>
                                                              p.uid ===
                                                              t.project_uid
                                                      )?.name
                                                    : ''}
                                            </option>
                                        ))}
                                </select>
                            </label>
                            {parent ? (
                                <small>
                                    {plannerText(
                                        'This will be a subtask of the selected task.'
                                    )}
                                </small>
                            ) : fixedProjectUid ? null : (
                                <>
                                    {projects.length > 0 && (
                                        <label>
                                            {plannerText('Project')}
                                            <select
                                                value={project}
                                                onChange={(event) =>
                                                    setProject(
                                                        event.target.value
                                                    )
                                                }
                                            >
                                                <option value="">
                                                    {plannerText('No project')}
                                                </option>
                                                {projects.map((p) => (
                                                    <option
                                                        key={p.uid}
                                                        value={p.uid}
                                                    >
                                                        {p.name}
                                                    </option>
                                                ))}
                                            </select>
                                        </label>
                                    )}
                                    {!project && areas.length > 0 && (
                                        <label>
                                            {plannerText('Area')}
                                            <select
                                                value={area}
                                                onChange={(event) =>
                                                    setArea(event.target.value)
                                                }
                                            >
                                                <option value="">
                                                    {plannerText('No area')}
                                                </option>
                                                {areas.map((a) => (
                                                    <option
                                                        key={a.uid}
                                                        value={a.uid}
                                                    >
                                                        {a.name}
                                                    </option>
                                                ))}
                                            </select>
                                        </label>
                                    )}
                                </>
                            )}
                        </fieldset>
                    )}
                    <div className="lp-create-options">
                        <ReminderFields
                            value={reminders}
                            recurring={!!recurrenceType}
                            onChange={setNames}
                            disabled={createLocked}
                        />
                        {addButton}
                    </div>
                </>
            )}
            {problem && (
                <p role="status" className="lp-create-feedback">
                    {problem}
                </p>
            )}
            {createLocked && (
                <p role="status" className="mt-2 text-sm text-gray-500">
                    {retainedCreate.locked
                        ? plannerText(
                              'Resolve the retained Task create before starting another.'
                          )
                        : submitting
                          ? plannerText('Preparing Task create…')
                          : plannerText('Planner context is still loading')}
                </p>
            )}
        </div>
    );
};

export default NewTask;
