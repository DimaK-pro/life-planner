import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import GoalModal from '../GoalModal';
import type { Goal } from '../../../entities/Goal';
import { ScopePreviewCancelled } from '../../../utils/scopePlannerAdapter';

jest.mock('../../Shared/ToastContext', () => ({
    useToast: () => ({
        showSuccessToast: jest.fn(),
        showErrorToast: jest.fn(),
    }),
}));

const GOAL_UID = '00000000-0000-4000-8000-000000001301';
const ETAG = 'd'.repeat(64);
const goal = (patch: Partial<Goal>): Goal => ({
    uid: GOAL_UID,
    title: 'Durable studio',
    horizon: 'season',
    status: 'active',
    scope_etag: ETAG,
    archived_at: null,
    ...patch,
});

it('exposes the Area selector by accessible name and saves its exact UID', async () => {
    const user = userEvent.setup();
    const save = jest.fn().mockResolvedValue(undefined);
    const areaUid = '00000000-0000-4000-8000-000000001302';
    render(
        <GoalModal
            isOpen
            goal={null}
            areas={[{ uid: areaUid, name: 'Health' }]}
            onSave={save}
            onClose={jest.fn()}
        />
    );
    await user.type(screen.getByLabelText('Goal title'), 'Strong year');
    await user.selectOptions(
        screen.getByRole('combobox', { name: 'Area' }),
        areaUid
    );
    await user.click(screen.getByRole('button', { name: 'Create Goal' }));
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(
        expect.objectContaining({ area_uid: areaUid })
    );
});

it('locks native horizon to Year and restores Season on clear for create and edit', async () => {
    const user = userEvent.setup();
    const save = jest.fn().mockResolvedValue(undefined);
    const view = render(
        <GoalModal
            isOpen
            goal={null}
            areas={[]}
            onSave={save}
            onClose={jest.fn()}
        />
    );
    await user.type(screen.getByLabelText('Goal title'), 'Durable studio');
    expect(
        screen.queryByRole('option', { name: 'Paused' })
    ).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Strategy horizon'), '3');
    expect(screen.getByLabelText('Native horizon')).toHaveValue('year');
    expect(screen.getByLabelText('Native horizon')).toBeDisabled();
    await user.selectOptions(screen.getByLabelText('Strategy horizon'), '');
    expect(screen.getByLabelText('Native horizon')).toHaveValue('season');
    await user.click(screen.getByRole('button', { name: 'Create Goal' }));
    expect(save).toHaveBeenLastCalledWith(
        expect.objectContaining({
            horizon: 'season',
            strategy_horizon_years: null,
        })
    );
    view.rerender(
        <GoalModal
            isOpen
            goal={goal({ horizon: 'season' })}
            areas={[]}
            onSave={save}
            onClose={jest.fn()}
        />
    );
    expect(screen.getByRole('option', { name: 'Paused' })).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Strategy horizon'), '5');
    await user.selectOptions(screen.getByLabelText('Strategy horizon'), '');
    await user.click(screen.getByRole('button', { name: 'Update Goal' }));
    expect(save).toHaveBeenLastCalledWith(
        expect.objectContaining({
            horizon: 'season',
            strategy_horizon_years: null,
        })
    );
});

it('blocks a blank required title before invoking the save boundary', async () => {
    const user = userEvent.setup();
    const save = jest.fn().mockResolvedValue(undefined);
    render(
        <GoalModal
            isOpen
            goal={null}
            areas={[]}
            onSave={save}
            onClose={jest.fn()}
        />
    );

    await user.click(screen.getByRole('button', { name: 'Create Goal' }));

    expect(save).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(
        'Goal title is required'
    );
});

it('keeps the Goal draft open when the prepared host returns Back', async () => {
    const user = userEvent.setup();
    const close = jest.fn();
    const save = jest.fn().mockRejectedValue(new ScopePreviewCancelled());
    render(
        <GoalModal
            isOpen
            goal={null}
            areas={[]}
            onSave={save}
            onClose={close}
        />
    );
    await user.type(
        screen.getByLabelText('Goal title'),
        'Keep strategic draft'
    );
    await user.click(screen.getByRole('button', { name: 'Create Goal' }));
    expect(save).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Goal title')).toHaveValue(
        'Keep strategic draft'
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});
