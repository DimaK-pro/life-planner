import React from 'react';
import { Link } from 'react-router-dom';
import type { PaymentDeadline } from '../../entities/PlannerContext';
import { plannerText } from '../../utils/plannerTranslation';

export default function PaymentDeadlines({
    date,
    deadlines = [],
}: {
    date: string;
    deadlines?: readonly PaymentDeadline[];
}) {
    const due = deadlines.filter((deadline) => deadline.local_date === date);
    if (!due.length) return null;
    return (
        <ul
            aria-label={plannerText('Deadlines')}
            className="space-y-1 px-1 pb-1"
        >
            {due.map((deadline) => (
                <li key={deadline.task_uid}>
                    <Link
                        to={`/task/${encodeURIComponent(deadline.task_uid)}`}
                        title={deadline.title}
                        className="block truncate rounded bg-gray-100 px-2 py-1 text-xs text-gray-800 dark:bg-gray-800 dark:text-gray-100"
                    >
                        {plannerText(deadline.paid ? 'Completed' : 'Due date')}{' '}
                        · {deadline.title}
                    </Link>
                </li>
            ))}
        </ul>
    );
}
