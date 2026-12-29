import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import NewTask from '../NewTask';
import {
    completeDeadline,
    readReminder,
    reminderNames,
} from '../../../utils/dueReminders';
import { TaskCreatePreviewCancelled } from '../../../utils/tasksService';
import {
    recurrenceDraftFromTask,
    toPlannerTaskCreateDraft,
} from '../../../utils/taskPlannerAdapter';

const mockToast = jest.fn();
jest.mock('../../Shared/ToastContext', () => ({
    useToast: () => ({ showErrorToast: mockToast }),
}));
jest.mock('../../Planner/TaskCreateAttemptHost', () => ({
    useTaskCreateAttemptSnapshot: () => ({ locked: false }),
}));
jest.mock('../../../utils/plannerTranslation', () => ({
    plannerText: (key: string) => key,
    usePlannerLanguage: jest.fn(),
}));
jest.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (_key: string, fallback: string) => fallback }),
}));

const type = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
const visibility = () =>
    screen.getByRole('combobox', { name: /Show in Today/ });
const payment = () => screen.queryByRole('checkbox', { name: 'Payment' });
const add = () =>
    act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    });
const setup = () => {
    const save = jest.fn().mockResolvedValue(undefined);
    render(<NewTask allowRecurrence onTaskCreate={save} />);
    type('Task name', '  Renewal  ');
    return save;
};

beforeEach(() => jest.clearAllMocks());

it('defaults new repeats to their due day without a special category', async () => {
    const save = setup();
    type('Create due date', '2027-01-28');
    type('Create recurrence', 'monthly');
    expect(visibility()).toHaveValue('0');
    type('Create recurrence', '');
    expect(visibility()).toHaveValue('off');
    type('Create recurrence', 'monthly');
    await add();
    expect(save).toHaveBeenCalledWith('Renewal', {
        due_date: '2027-01-28',
        recurrence_type: 'monthly',
        tags: [{ name: 'lp-show-0d' }],
    });
});

it('keeps older reminders readable and closes one date without a special action', () => {
    const old = ['custom', 'payment'];
    expect(readReminder(old).days).toBe(14);
    expect(reminderNames(old, 7)).toEqual([...old, 'lp-show-7d']);
    expect(reminderNames(['custom'], 14)).toEqual(['custom', 'lp-show-14d']);
    expect(
        completeDeadline(
            { uid: 'bill', planner_revision: 3 },
            { local_date: '2027-01-28', recurring: true }
        )
    ).toEqual({
        type: 'occurrence_complete',
        task_uid: 'bill',
        expected_revision: 3,
        occurrence_local_date: '2027-01-28',
    });
});

it('keeps a single due date and allows the next task without a date', async () => {
    const save = setup();
    type('Create due date', '2027-01-28');
    await add();
    expect(save).toHaveBeenNthCalledWith(1, 'Renewal', {
        due_date: '2027-01-28',
    });
    type('Task name', 'Someday');
    await act(async () => {
        fireEvent.keyDown(screen.getByLabelText('Task name'), { key: 'Enter' });
    });
    expect(save).toHaveBeenNthCalledWith(2, 'Someday');
});

it.each([3, 6])(
    'keeps a recurring task every %i months on cancel and resets only on success',
    async (interval) => {
        const save = setup().mockRejectedValueOnce(
            new TaskCreatePreviewCancelled()
        );
        type('Create due date', '2027-01-28');
        type('Create recurrence', 'monthly');
        type('Recurrence interval', String(interval));
        expect(payment()).not.toBeInTheDocument();
        expect(visibility()).toHaveValue('0');
        fireEvent.change(visibility(), { target: { value: '7' } });
        await add();
        expect(mockToast).not.toHaveBeenCalled();
        expect(screen.getByLabelText('Task name')).toHaveValue('  Renewal  ');
        expect(screen.getByLabelText('Recurrence interval')).toHaveValue(
            interval
        );
        expect(visibility()).toHaveValue('7');
        await add();
        expect(save.mock.calls[1]).toEqual(save.mock.calls[0]);
        const [name, schedule] = save.mock.calls[1];
        const task = { name, uid: 'test', ...schedule };
        expect(toPlannerTaskCreateDraft(task, 'Europe/Moscow')).toMatchObject({
            due_date: '2027-01-28',
            tag_names: ['lp-show-7d'],
        });
        expect(recurrenceDraftFromTask(task, 'Europe/Moscow')).toMatchObject({
            recurrence_type: 'monthly',
            recurrence_interval: interval,
            recurrence_month_day: 28,
        });
        expect(screen.getByLabelText('Task name')).toHaveValue('');
        expect(screen.getByLabelText('Create due date')).toHaveValue('');
        expect(screen.getByLabelText('Create recurrence')).toHaveValue('');
        expect(payment()).not.toBeInTheDocument();
        expect(visibility()).toHaveValue('off');
    }
);

it.each([0, 21, 365])(
    'requires a date even for a single reminder with %i days of notice',
    async (days) => {
        const save = setup();
        fireEvent.change(visibility(), {
            target: { value: days ? 'custom' : '0' },
        });
        if (days)
            fireEvent.change(screen.getByRole('spinbutton'), {
                target: { value: String(days) },
            });
        await add();
        expect(save).not.toHaveBeenCalled();
        expect(mockToast).toHaveBeenCalledWith(
            'Set a due date for a reminder.'
        );
        type('Create due date', '2027-01-28');
        await add();
        expect(save).toHaveBeenCalledWith('Renewal', {
            due_date: '2027-01-28',
            tags: [{ name: 'lp-show-' + days + 'd' }],
        });
    }
);

it.each([
    ['daily', 30],
    ['weekly', 52],
    ['monthly', 24],
    ['monthly_weekday', 24],
    ['monthly_last_day', 24],
] as const)('checks interval limits for %s', async (rule, max) => {
    const save = setup();
    type('Create due date', '2027-01-28');
    type('Create recurrence', rule);
    for (const invalid of ['', '0', '1.5', String(max + 1)]) {
        type('Recurrence interval', invalid);
        await add();
    }
    expect(save).not.toHaveBeenCalled();
    type('Recurrence interval', String(max));
    await add();
    expect(save).toHaveBeenCalledWith('Renewal', {
        due_date: '2027-01-28',
        recurrence_type: rule,
        recurrence_interval: max,
        tags: [{ name: 'lp-show-0d' }],
    });
});
