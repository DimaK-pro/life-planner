import React from 'react';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import TaskStatusControl from '../TaskStatusControl';
import type { Task } from '../../../entities/Task';

const task = (value: Partial<Task> = {}): Task => ({
    uid: 'stateTaskOne',
    name: 'State task',
    status: 'not_started',
    completed_at: null,
    archived_at: null,
    ...value,
});

it('offers exactly four states on desktop and mobile without Start', async () => {
    const user = userEvent.setup();
    render(
        <TaskStatusControl
            task={task({ status: 'in_progress' })}
            onTaskUpdate={jest.fn().mockResolvedValue(undefined)}
            showMobileVariant
        />
    );
    const triggers = screen.getAllByRole('button', {
        name: 'Change task state',
    });
    expect(triggers).toHaveLength(2);
    await act(async () => {
        await user.click(triggers[0]);
    });
    const desktop = within(screen.getByTestId('task-state-menu-desktop'));
    expect(
        desktop.getAllByRole('menuitem').map((item) => item.textContent)
    ).toEqual(['Open', 'Waiting', 'Done', 'Cancelled']);
    await act(async () => {
        await user.click(triggers[1]);
    });
    const mobile = within(screen.getByTestId('task-state-menu-mobile'));
    expect(
        mobile.getAllByRole('menuitem').map((item) => item.textContent)
    ).toEqual(['Open', 'Waiting', 'Done', 'Cancelled']);
    expect(screen.queryByText('In progress')).not.toBeInTheDocument();
    expect(screen.queryByText('Planned')).not.toBeInTheDocument();
    expect(screen.queryByTitle('Set in progress')).not.toBeInTheDocument();
});

it.each(['open', 'waiting', 'done', 'cancelled'] as const)(
    'emits only public state %s',
    async (state) => {
        const user = userEvent.setup(),
            onStateChange = jest.fn();
        render(
            <TaskStatusControl
                task={task({ status: 'planned' })}
                onStateChange={onStateChange}
                showMobileVariant={false}
            />
        );
        await act(async () => {
            await user.click(
                screen.getByRole('button', { name: 'Change task state' })
            );
        });
        await act(async () => {
            await user.click(
                screen.getByRole('menuitem', {
                    name: state[0].toUpperCase() + state.slice(1),
                })
            );
        });
        expect(onStateChange).toHaveBeenCalledWith(state);
        expect(onStateChange).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    }
);

it.each(['resolve', 'reject'] as const)(
    'owns one async state callback until it %ss',
    async (outcome) => {
        let finish!: () => void, fail!: (error: Error) => void;
        const pending = new Promise<void>((resolve, reject) => {
            finish = resolve;
            fail = reject;
        });
        const onStateChange = jest.fn(() => pending),
            user = userEvent.setup();
        render(
            <TaskStatusControl
                task={task()}
                onStateChange={onStateChange}
                showMobileVariant
            />
        );
        const triggers = screen.getAllByRole('button', {
            name: 'Change task state',
        });
        await act(async () => {
            await user.click(triggers[0]);
        });
        const option = screen.getByRole('menuitem', { name: 'Waiting' });
        act(() => {
            option.click();
            option.click();
        });
        expect(onStateChange).toHaveBeenCalledTimes(1);
        for (const trigger of triggers) expect(trigger).toBeDisabled();
        await act(async () => {
            if (outcome === 'resolve') finish();
            else fail(new Error('Reload required'));
            await pending.catch(() => undefined);
        });
        for (const trigger of triggers) expect(trigger).toBeEnabled();
        if (outcome === 'reject')
            expect(screen.getByRole('alert')).toHaveTextContent(
                'Reload required'
            );
        else expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    }
);

it('keeps an explicit owner reload lock until both reload and the owner refresh settle', async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
        finish = resolve;
    });
    const onReload = jest.fn(() => pending);
    const { rerender } = render(
        <TaskStatusControl
            task={task()}
            onStateChange={jest.fn()}
            disabled
            onReload={onReload}
            showMobileVariant={false}
        />
    );
    const trigger = screen.getByRole('button', { name: 'Change task state' });
    expect(trigger).toBeDisabled();
    const reload = screen.getByRole('button', { name: 'Reload task state' });
    act(() => {
        reload.click();
        reload.click();
    });
    expect(onReload).toHaveBeenCalledTimes(1);
    expect(reload).toBeDisabled();
    await act(async () => {
        finish();
        await pending;
    });
    expect(trigger).toBeDisabled();
    expect(reload).toBeEnabled();
    rerender(
        <TaskStatusControl
            task={task({ planner_revision: 2 })}
            onStateChange={jest.fn()}
            onReload={onReload}
            showMobileVariant={false}
        />
    );
    expect(trigger).toBeEnabled();
    expect(
        screen.queryByRole('button', { name: 'Reload task state' })
    ).not.toBeInTheDocument();
});

it.each(['state', 'reload'] as const)(
    'keeps a late %s rejection out of a replacement Task UID',
    async (action) => {
        let rejectOld!: (error: Error) => void, finishNew!: () => void;
        const oldPending = new Promise<void>((_resolve, reject) => {
            rejectOld = reject;
        });
        const newPending = new Promise<void>((resolve) => {
            finishNew = resolve;
        });
        const oldSave = jest.fn(() => oldPending),
            newSave = jest.fn(() => newPending),
            user = userEvent.setup();
        const { rerender } = render(
            <TaskStatusControl
                task={task()}
                onStateChange={oldSave}
                onReload={oldSave}
                disabled={action === 'reload'}
                showMobileVariant={false}
            />
        );
        if (action === 'reload') {
            await act(async () => {
                await user.click(
                    screen.getByRole('button', { name: 'Reload task state' })
                );
            });
        } else {
            await act(async () => {
                await user.click(
                    screen.getByRole('button', { name: 'Change task state' })
                );
            });
            await act(async () => {
                await user.click(
                    screen.getByRole('menuitem', { name: 'Done' })
                );
            });
        }
        rerender(
            <TaskStatusControl
                task={task({ planner_revision: 2 })}
                onStateChange={oldSave}
                onReload={oldSave}
                disabled={action === 'reload'}
                showMobileVariant={false}
            />
        );
        expect(
            screen.getByRole('button', { name: 'Change task state' })
        ).toBeDisabled();
        rerender(
            <TaskStatusControl
                task={task({ uid: 'stateTaskTwo' })}
                onStateChange={newSave}
                showMobileVariant={false}
            />
        );
        expect(
            screen.getByRole('button', { name: 'Change task state' })
        ).toBeEnabled();
        await act(async () => {
            await user.click(
                screen.getByRole('button', { name: 'Change task state' })
            );
        });
        await act(async () => {
            await user.click(screen.getByRole('menuitem', { name: 'Waiting' }));
        });
        await act(async () => {
            rejectOld(new Error('Previous task failed'));
            await oldPending.catch(() => undefined);
        });
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        expect(
            screen.getByRole('button', { name: 'Change task state' })
        ).toBeDisabled();
        await act(async () => {
            finishNew();
            await newPending;
        });
        expect(newSave).toHaveBeenCalledWith('waiting');
        expect(
            screen.getByRole('button', { name: 'Change task state' })
        ).toBeEnabled();
    }
);

it('preserves the safe native callback without sending subtasks or navigating the parent', async () => {
    const input = task({
        name: 'Daily',
        original_name: 'Original task name',
        subtasks: [],
    });
    const onTaskUpdate = jest.fn().mockResolvedValue(undefined),
        navigateParent = jest.fn(),
        user = userEvent.setup();
    render(
        <div onClick={navigateParent}>
            <TaskStatusControl
                task={input}
                onTaskUpdate={onTaskUpdate}
                showMobileVariant={false}
            />
        </div>
    );
    await act(async () => {
        await user.click(
            screen.getByRole('button', { name: 'Change task state' })
        );
    });
    await act(async () => {
        await user.click(screen.getByRole('menuitem', { name: 'Waiting' }));
    });
    expect(onTaskUpdate).toHaveBeenCalledTimes(1);
    expect(onTaskUpdate.mock.calls[0][0]).toMatchObject({
        uid: input.uid,
        name: 'Original task name',
        status: 'waiting',
    });
    expect(onTaskUpdate.mock.calls[0][0]).not.toHaveProperty('subtasks');
    expect(input).toHaveProperty('subtasks', []);
    expect(input.status).toBe('not_started');
    expect(navigateParent).not.toHaveBeenCalled();
});

it('keeps one responsive control visible at a time and a standalone control visible at every size', () => {
    const { rerender } = render(
        <TaskStatusControl task={task()} showMobileVariant />
    );
    const triggers = screen.getAllByRole('button', {
        name: 'Change task state',
    });
    expect(triggers[0].parentElement).toHaveClass('hidden', 'md:block');
    expect(triggers[1].parentElement).toHaveClass('block', 'md:hidden');
    rerender(<TaskStatusControl task={task()} showMobileVariant={false} />);
    const standalone = screen.getByRole('button', {
        name: 'Change task state',
    });
    expect(standalone.parentElement).not.toHaveClass('hidden');
    expect(standalone.parentElement).not.toHaveClass('md:hidden');
});

it('notifies its owner when the menu opens and an outside click closes it', async () => {
    const onMenuOpenChange = jest.fn(),
        user = userEvent.setup();
    render(
        <>
            <TaskStatusControl
                task={task()}
                showMobileVariant={false}
                onMenuOpenChange={onMenuOpenChange}
            />
            <button>Outside</button>
        </>
    );
    expect(onMenuOpenChange).toHaveBeenLastCalledWith(false);
    await act(async () => {
        await user.click(
            screen.getByRole('button', { name: 'Change task state' })
        );
    });
    expect(onMenuOpenChange).toHaveBeenLastCalledWith(true);
    expect(screen.getByRole('menu')).toBeInTheDocument();
    await act(async () => {
        await user.click(screen.getByRole('button', { name: 'Outside' }));
    });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(onMenuOpenChange).toHaveBeenLastCalledWith(false);
});
