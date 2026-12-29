import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import TaskSubtasksCard from '../TaskSubtasksCard';

jest.mock('react-i18next', () => ({
    ...jest.requireActual('react-i18next'),
    useTranslation: () => ({ t: (_key: string, fallback: string) => fallback }),
}));

it('names the quick-add input and preserves one trimmed Enter submission', async () => {
    const onQuickAdd = jest.fn();
    render(
        <TaskSubtasksCard
            subtasks={[]}
            projects={[]}
            onSubtaskUpdate={jest.fn()}
            onSubtaskCommitted={jest.fn()}
            onQuickAdd={onQuickAdd}
        />
    );
    const input = screen.getByRole('textbox', { name: 'Add a subtask' });
    await userEvent.type(input, '  First step  {Enter}');
    expect(onQuickAdd).toHaveBeenCalledTimes(1);
    expect(onQuickAdd).toHaveBeenCalledWith('First step');
    expect(input).toHaveValue('');
});
