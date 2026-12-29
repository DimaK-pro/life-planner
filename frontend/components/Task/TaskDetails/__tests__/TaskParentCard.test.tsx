import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import TaskParentCard, { plannerTaskParentCandidates } from '../TaskParentCard';
const TASK_UID = '00000000-0000-4000-8000-000000001001',
    PARENT_UID = '00000000-0000-4000-8000-000000001002';
it('selects a parent by UID and never exposes replacement-subtask save', async () => {
    const onChange = jest.fn();
    render(
        <TaskParentCard
            taskUid={TASK_UID}
            parentTaskUid={null}
            candidates={[{ uid: PARENT_UID, name: 'Parent task' }]}
            onChange={onChange}
        />
    );
    await userEvent.selectOptions(
        screen.getByLabelText('Parent task'),
        PARENT_UID
    );
    expect(onChange).toHaveBeenCalledWith(PARENT_UID);
    expect(
        screen.queryByRole('button', { name: /replace subtasks/i })
    ).not.toBeInTheDocument();
});

it('retains complete planner parent choices after a fresh route cache contains only the current Task', () => {
    expect(
        plannerTaskParentCandidates(
            [
                { uid: PARENT_UID, name: 'Parent fixture' },
                { uid: TASK_UID, name: 'Current' },
            ],
            [{ uid: TASK_UID, name: 'Current cached' }]
        )
    ).toEqual([
        { uid: TASK_UID, name: 'Current' },
        { uid: PARENT_UID, name: 'Parent fixture' },
    ]);
});
