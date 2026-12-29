import { plannerText } from '../../../utils/plannerTranslation';
import React, { useState } from 'react';
import { PlusCircleIcon } from '@heroicons/react/24/outline';
import { useTranslation } from 'react-i18next';
import { Project } from '../../../entities/Project';
import { Task } from '../../../entities/Task';
import TaskItem from '../TaskItem';

interface TaskSubtasksCardProps {
    subtasks: Task[];
    projects: Project[];
    onSubtaskUpdate: (updatedSubtask: Task) => Promise<void>;
    onSubtaskCommitted: (
        task: Task,
        expectedRevision: number
    ) => void | Promise<void>;
    onQuickAdd: (name: string) => void;
    disabled?: boolean;
}

const TaskSubtasksCard: React.FC<TaskSubtasksCardProps> = ({
    subtasks: sourceSubtasks,
    projects,
    onSubtaskUpdate,
    onSubtaskCommitted,
    onQuickAdd,
    disabled = false,
}) => {
    const subtasks = sourceSubtasks.filter((task) => !task.archived_at);
    const [newSubtaskName, setNewSubtaskName] = useState('');
    const { t } = useTranslation();

    const add = () => {
        if (disabled || !newSubtaskName.trim()) return;
        onQuickAdd(newSubtaskName.trim());
        setNewSubtaskName('');
    };

    return (
        <div>
            <h3 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-4">
                {t('subtasks.title', plannerText('Subtasks'))}
                {subtasks.length > 0 && (
                    <span className="ml-2 text-xs text-gray-400 dark:text-gray-500">
                        ({subtasks.length})
                    </span>
                )}
            </h3>

            {subtasks.length > 0 && (
                <div className="space-y-1 mb-1">
                    {subtasks.map((subtask) => (
                        <TaskItem
                            key={subtask.id ?? subtask.uid}
                            task={subtask}
                            onTaskUpdate={onSubtaskUpdate}
                            onTaskCommitted={onSubtaskCommitted}
                            projects={projects}
                            hideProjectName
                        />
                    ))}
                </div>
            )}

            <div className="group flex items-center py-3 px-4 rounded-lg shadow-sm bg-white dark:bg-gray-900 transition-all duration-200 ease-in-out hover:ring-1 hover:ring-gray-200 dark:hover:ring-gray-700 focus-within:ring-1 focus-within:ring-blue-300 dark:focus-within:ring-blue-500 cursor-text">
                <PlusCircleIcon className="h-5 w-5 mr-3 flex-shrink-0 text-gray-400 dark:text-gray-500 transition-colors duration-200 group-hover:text-gray-500 dark:group-hover:text-gray-400 group-focus-within:text-blue-400 dark:group-focus-within:text-blue-400" />
                <input
                    type="text"
                    aria-label={t('subtasks.add', plannerText('Add a subtask'))}
                    value={newSubtaskName}
                    onChange={(e) => setNewSubtaskName(e.target.value)}
                    maxLength={255}
                    disabled={disabled}
                    onKeyDown={(event) => {
                        if (
                            event.key === 'Enter' &&
                            !event.nativeEvent.isComposing
                        ) {
                            event.preventDefault();
                            if (!event.repeat) add();
                        }
                    }}
                    placeholder={t('subtasks.placeholder', 'Add a subtask...')}
                    className="min-w-0 text-sm text-gray-900 dark:text-gray-100 placeholder-gray-400 dark:placeholder-gray-600 bg-transparent focus:outline-none focus:ring-0 w-full cursor-text"
                />
                <button
                    type="button"
                    className="ml-2 rounded-lg bg-blue-600 px-3 py-2 text-sm text-white disabled:opacity-50"
                    disabled={disabled || !newSubtaskName.trim()}
                    onClick={add}
                >
                    {plannerText('Add')}
                </button>
            </div>
            <p className="mt-2 text-xs text-gray-500">
                {plannerText(
                    'Add one or more subtasks, then review and save below.'
                )}
            </p>
        </div>
    );
};

export default TaskSubtasksCard;
