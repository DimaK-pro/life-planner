import React from 'react';
import fs from 'node:fs';
import path from 'node:path';

it('binds recurrence to the shared owner registry and checked receipt materialization', () => {
    const source = fs.readFileSync(
        path.resolve(__dirname, '../../TaskDetails.tsx'),
        'utf8'
    );
    const body = source.slice(
        source.indexOf('const beginRecurrencePreview'),
        source.indexOf('const [loading,')
    );
    expect(body).toContain('requestRouteOwnedPreparedScope');
    expect(body).toContain('prepareTaskRecurrence');
    expect(body).toContain("'recurrence_change'");
    expect(body).toContain('TASK_RECURRENCE_ROUTE_CHANGED');
    expect(source).toMatch(/afterScopeCommit\(\s*\[uid\]/);
    expect(source).toContain('materializeTaskEffect');
    expect(source).toContain('TASK_RECEIPT_REVISION_MISMATCH');
    expect(body).not.toContain('requestPreparedTaskState');
    expect(source).not.toMatch(
        /recurrenceAttempt|recurrenceChoices|reloadRecurrence/
    );
});
import {
    act,
    fireEvent,
    render,
    screen,
    waitFor,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import TaskRecurrenceCard from '../TaskRecurrenceCard';
import NewTask from '../../NewTask';
import type { PlannerOperation } from '../../../../utils/plannerService';
import type { Task } from '../../../../entities/Task';
import { TaskPreviewCancelled } from '../../../../utils/taskMutationErrors';
import { TaskCreatePreviewCancelled } from '../../../../utils/tasksService';
const mockToast = jest.fn();
jest.mock('../../../Shared/ToastContext', () => ({
    useToast: () => ({ showErrorToast: mockToast }),
}));
jest.mock('../../../Planner/TaskCreateAttemptHost', () => ({
    useTaskCreateAttemptSnapshot: () => ({ locked: false }),
}));
const TASK_UID = '00000000-0000-4000-8000-000000001101';
const plannerTask = (value: Partial<Task> = {}): Task => ({
    uid: TASK_UID,
    name: 'Recurring task',
    status: 'open',
    completed_at: null,
    planner_revision: 4,
    due_date: '2026-09-06T21:00:00.000Z',
    ...value,
});
beforeEach(() => {
    jest.clearAllMocks();
    localStorage.setItem('currentUser', JSON.stringify({ uid: 'owner-a' }));
    localStorage.setItem('taskIntelligenceEnabled', 'false');
});
it('requires explicit conversion of completion-based recurrence', async () => {
    const onPreview = jest.fn();
    render(
        <TaskRecurrenceCard
            task={plannerTask({
                completion_based: true,
                recurrence_type: 'weekly',
            })}
            ownerTimezone="Europe/Moscow"
            onPreview={onPreview}
        />
    );
    await act(async () => {
        await userEvent.selectOptions(
            screen.getByLabelText('Recurrence'),
            'weekly'
        );
    });
    await act(async () => {
        await userEvent.click(
            screen.getByRole('button', { name: 'Preview recurrence' })
        );
    });
    expect(onPreview).not.toHaveBeenCalled();
    expect(
        screen.getByRole('dialog', {
            name: 'Convert completion-based recurrence?',
        })
    ).toBeVisible();
    await act(async () => {
        await userEvent.click(
            screen.getByRole('button', {
                name: 'Convert to calendar recurrence',
            })
        );
    });
    expect(onPreview).toHaveBeenCalledWith(
        expect.objectContaining({
            type: 'recurrence_change',
            action: 'set',
            task_uid: TASK_UID,
            expected_revision: 4,
            recurrence_type: 'weekly',
        })
    );
    expect(JSON.stringify(onPreview.mock.calls)).not.toContain(
        'completion_based'
    );
});
it('offers exactly five calendar types and derives selectors from the owner-local due date', async () => {
    render(
        <TaskRecurrenceCard
            task={plannerTask()}
            ownerTimezone="Europe/Moscow"
            onPreview={jest.fn()}
        />
    );
    const select = screen.getByLabelText('Recurrence');
    expect(
        Array.from((select as HTMLSelectElement).options).map(
            (option) => option.value
        )
    ).toEqual([
        'daily',
        'weekly',
        'monthly',
        'monthly_weekday',
        'monthly_last_day',
    ]);
    expect(screen.getByLabelText('Mon')).toBeChecked();
    await act(async () => {
        await userEvent.click(screen.getByLabelText('Mon'));
    });
    expect(screen.getByLabelText('Mon')).toBeChecked();
    await act(async () => {
        await userEvent.selectOptions(select, 'monthly');
    });
    expect(screen.getByLabelText('Day of month')).toHaveValue(7);
    expect(screen.getByLabelText('Recurrence interval')).toHaveAttribute(
        'max',
        '24'
    );
    await act(async () => {
        await userEvent.selectOptions(select, 'monthly_weekday');
    });
    expect(screen.getByLabelText('Monthly weekday')).toHaveValue('1');
    expect(screen.getByLabelText('Week of month')).toHaveValue('1');
    await act(async () => {
        await userEvent.selectOptions(
            screen.getByLabelText('Week of month'),
            '-1'
        );
    });
    await act(async () => {
        await userEvent.selectOptions(select, 'daily');
    });
    expect(screen.queryByLabelText('Monthly weekday')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Recurrence interval')).toHaveAttribute(
        'max',
        '30'
    );
});
it('requires a due anchor and never offers a mutation without one', () => {
    const onPreview = jest.fn();
    render(
        <TaskRecurrenceCard
            task={plannerTask({ due_date: null })}
            ownerTimezone="Europe/Moscow"
            onPreview={onPreview}
        />
    );
    expect(
        screen.getByText('Set a due date before adding calendar recurrence.')
    ).toBeVisible();
    expect(
        screen.queryByRole('button', { name: 'Preview recurrence' })
    ).not.toBeInTheDocument();
    expect(onPreview).not.toHaveBeenCalled();
});
it('keeps a dirty draft after a same-task conflict refresh and shows local failures', async () => {
    const onPreview = jest
        .fn()
        .mockRejectedValueOnce(new Error('Task changed. Preview again.'))
        .mockResolvedValueOnce(undefined);
    const task = plannerTask(),
        view = render(
            <TaskRecurrenceCard
                task={task}
                ownerTimezone="Europe/Moscow"
                onPreview={onPreview}
            />
        );
    await act(async () => {
        await userEvent.selectOptions(
            screen.getByLabelText('Recurrence'),
            'monthly'
        );
    });
    fireEvent.change(screen.getByLabelText('Day of month'), {
        target: { value: '19' },
    });
    await act(async () => {
        await userEvent.click(
            screen.getByRole('button', { name: 'Preview recurrence' })
        );
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(
        'Task changed. Preview again.'
    );
    view.rerender(
        <TaskRecurrenceCard
            task={{
                ...task,
                planner_revision: 5,
                recurrence_type: 'daily',
                recurrence_interval: 2,
            }}
            ownerTimezone="Europe/Moscow"
            onPreview={onPreview}
        />
    );
    expect(screen.getByLabelText('Recurrence')).toHaveValue('monthly');
    expect(screen.getByLabelText('Day of month')).toHaveValue(19);
    await act(async () => {
        await userEvent.click(
            screen.getByRole('button', { name: 'Preview recurrence' })
        );
    });
    expect(onPreview).toHaveBeenLastCalledWith(
        expect.objectContaining({
            expected_revision: 5,
            recurrence_type: 'monthly',
            recurrence_month_day: 19,
        })
    );
});
it('holds a frozen draft through pending recovery and treats typed Back quietly', async () => {
    let reject!: (error: Error) => void;
    const onPreview = jest.fn<Promise<void>, [PlannerOperation]>(
        () =>
            new Promise<void>((_, fail) => {
                reject = fail;
            })
    );
    render(
        <TaskRecurrenceCard
            task={plannerTask()}
            ownerTimezone="Europe/Moscow"
            onPreview={onPreview}
        />
    );
    const button = screen.getByRole('button', { name: 'Preview recurrence' });
    act(() => {
        fireEvent.click(button);
        fireEvent.click(button);
    });
    expect(onPreview).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('Recurrence')).toBeDisabled();
    expect(Object.isFrozen(onPreview.mock.calls[0][0])).toBe(true);
    await act(async () => {
        reject(new TaskPreviewCancelled());
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Recurrence')).toHaveValue('weekly');
    expect(button).toBeEnabled();
});
it('invalidates legacy consent after revision changes and cannot confirm while disabled', async () => {
    const onPreview = jest.fn(),
        task = plannerTask({ completion_based: true }),
        props = { task, ownerTimezone: 'Europe/Moscow', onPreview },
        view = render(<TaskRecurrenceCard {...props} />);
    await act(async () => {
        await userEvent.click(
            screen.getByRole('button', { name: 'Preview recurrence' })
        );
    });
    expect(screen.getByLabelText('Recurrence')).toBeDisabled();
    view.rerender(<TaskRecurrenceCard {...props} disabled />);
    fireEvent.click(
        screen.getByRole('button', { name: 'Convert to calendar recurrence' })
    );
    expect(onPreview).not.toHaveBeenCalled();
    view.rerender(
        <TaskRecurrenceCard
            {...props}
            task={{ ...task, planner_revision: 5 }}
        />
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await act(async () => {
        await userEvent.click(
            screen.getByRole('button', { name: 'Preview recurrence' })
        );
    });
    await act(async () => {
        await userEvent.click(
            screen.getByRole('button', {
                name: 'Convert to calendar recurrence',
            })
        );
    });
    expect(onPreview).toHaveBeenCalledWith(
        expect.objectContaining({ expected_revision: 5 })
    );
});
it('does not confirm owner A conversion or display its late failure for owner B', async () => {
    let reject!: (error: Error) => void;
    const onPreview = jest.fn<Promise<void>, [PlannerOperation]>(
        () =>
            new Promise<void>((_, fail) => {
                reject = fail;
            })
    );
    const task = plannerTask({ completion_based: true }),
        props = { task, ownerTimezone: 'Europe/Moscow', onPreview },
        view = render(<TaskRecurrenceCard {...props} />);
    await act(async () => {
        await userEvent.click(
            screen.getByRole('button', { name: 'Preview recurrence' })
        );
    });
    localStorage.setItem('currentUser', JSON.stringify({ uid: 'owner-b' }));
    fireEvent.click(
        screen.getByRole('button', { name: 'Convert to calendar recurrence' })
    );
    expect(onPreview).not.toHaveBeenCalled();
    localStorage.setItem('currentUser', JSON.stringify({ uid: 'owner-a' }));
    view.rerender(
        <TaskRecurrenceCard
            {...props}
            task={{ ...task, completion_based: false }}
        />
    );
    await act(async () => {
        await userEvent.click(
            screen.getByRole('button', { name: 'Preview recurrence' })
        );
    });
    expect(onPreview).toHaveBeenCalledTimes(1);
    localStorage.setItem('currentUser', JSON.stringify({ uid: 'owner-b' }));
    view.rerender(<TaskRecurrenceCard {...props} />);
    await act(async () => {
        reject(new Error('Owner A private failure'));
    });
    expect(
        screen.queryByText('Owner A private failure')
    ).not.toBeInTheDocument();
});
it('validates create recurrence before Enter clears the draft, and retains it after Back', async () => {
    const onTaskCreate = jest
        .fn()
        .mockRejectedValueOnce(new TaskCreatePreviewCancelled());
    render(<NewTask allowRecurrence onTaskCreate={onTaskCreate} />);
    const name = screen.getByTestId('new-task-input');
    await act(async () => {
        await userEvent.type(name, 'Series');
    });
    await act(async () => {
        await userEvent.selectOptions(
            screen.getByLabelText('Create recurrence'),
            'weekly'
        );
    });
    fireEvent.keyDown(name, { key: 'Enter' });
    expect(onTaskCreate).not.toHaveBeenCalled();
    expect(name).toHaveValue('Series');
    expect(mockToast).toHaveBeenCalledWith(
        'Set a due date before adding calendar recurrence.'
    );
    fireEvent.change(screen.getByLabelText('Create due date'), {
        target: { value: '2026-09-07' },
    });
    fireEvent.keyDown(name, { key: 'Enter' });
    await waitFor(() =>
        expect(onTaskCreate).toHaveBeenCalledWith('Series', {
            due_date: '2026-09-07',
            recurrence_type: 'weekly',
            tags: [{ name: 'lp-show-0d' }],
        })
    );
    await waitFor(() => expect(name).toHaveValue('Series'));
    expect(screen.getByLabelText('Create due date')).toHaveValue('2026-09-07');
    expect(screen.getByLabelText('Create recurrence')).toHaveValue('weekly');
});
it('keeps other create callers name-only and synchronously disables new recurrence edits until success', async () => {
    const simple = jest.fn().mockResolvedValue(undefined),
        view = render(<NewTask onTaskCreate={simple} />);
    expect(
        screen.queryByLabelText('Create recurrence')
    ).not.toBeInTheDocument();
    await act(async () => {
        await userEvent.type(
            screen.getByTestId('new-task-input'),
            'Simple{enter}'
        );
    });
    expect(simple).toHaveBeenCalledWith('Simple');
    view.unmount();
    let resolve!: () => void;
    const create = jest.fn(
        () =>
            new Promise<void>((done) => {
                resolve = done;
            })
    );
    render(<NewTask allowRecurrence onTaskCreate={create} />);
    await act(async () => {
        await userEvent.type(screen.getByTestId('new-task-input'), 'Series');
    });
    fireEvent.change(screen.getByLabelText('Create due date'), {
        target: { value: '2026-09-07' },
    });
    await act(async () => {
        await userEvent.selectOptions(
            screen.getByLabelText('Create recurrence'),
            'daily'
        );
    });
    const input = screen.getByTestId('new-task-input');
    act(() => {
        fireEvent.keyDown(input, { key: 'Enter' });
        fireEvent.keyDown(input, { key: 'Enter' });
    });
    expect(create).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('Create recurrence')).toBeDisabled();
    expect(screen.getByLabelText('Create due date')).toBeDisabled();
    await act(async () => {
        resolve();
    });
    expect(screen.getByLabelText('Create recurrence')).toHaveValue('');
    expect(screen.getByLabelText('Create due date')).toHaveValue('');
});
