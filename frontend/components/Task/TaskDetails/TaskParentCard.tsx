import { plannerText } from '../../../utils/plannerTranslation';
import React from 'react';
import { Link } from 'react-router-dom';
export interface TaskParentCandidate {
    uid: string;
    name: string;
}
export function plannerTaskParentCandidates(
    canonical: readonly { uid?: string; name: string }[],
    displayed: readonly { uid?: string; name: string }[]
): TaskParentCandidate[] {
    return [
        ...new Map(
            [...displayed, ...canonical].flatMap((row) =>
                row.uid
                    ? [[row.uid, { uid: row.uid, name: row.name }] as const]
                    : []
            )
        ).values(),
    ];
}
const TaskParentCard: React.FC<{
    taskUid: string;
    parentTaskUid: string | null;
    candidates: TaskParentCandidate[];
    onChange(uid: string | null): void;
}> = ({ taskUid, parentTaskUid, candidates, onChange }) => (
    <section className="border-b border-gray-200 py-4 dark:border-gray-700">
        <label htmlFor="parent-task" className="text-sm font-medium">
            {plannerText('Parent task')}
        </label>
        <select
            id="parent-task"
            value={parentTaskUid ?? ''}
            onChange={(event) => onChange(event.target.value || null)}
            className="mt-2 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 dark:border-gray-600 dark:bg-gray-800"
        >
            <option value="">{plannerText('No parent')}</option>
            {candidates
                .filter((row) => row.uid !== taskUid)
                .map((row) => (
                    <option key={row.uid} value={row.uid}>
                        {row.name}
                    </option>
                ))}
        </select>
        {parentTaskUid && (
            <Link
                className="mt-2 block text-sm text-blue-600 underline"
                to={'/task/' + encodeURIComponent(parentTaskUid)}
            >
                {plannerText('Open parent task')}
            </Link>
        )}
    </section>
);
export default TaskParentCard;
