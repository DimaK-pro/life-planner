import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Goals from '../../Goals';
import { useStore } from '../../../store/useStore';

jest.mock('../../../store/useStore', () => ({ useStore: jest.fn() }));

it('filters by area ID or UID and keeps links to goals and horizons', async () => {
    const loadGoals = jest.fn();
    const loadAreas = jest.fn();
    const user = userEvent.setup();
    const state = {
        goalsStore: {
            hasLoaded: true,
            isError: false,
            isLoading: false,
            loadGoals,
            goals: [
                {
                    uid: 'one',
                    title: 'Release',
                    area_id: 1,
                    status: 'active',
                    horizon: 'year',
                },
                {
                    uid: 'two',
                    title: 'Book',
                    area_uid: 'books',
                    status: 'paused',
                    horizon: 'season',
                },
                {
                    uid: 'three',
                    title: 'Workshop',
                    Area: { uid: 'books', name: 'Books' },
                    status: 'active',
                    horizon: 'season',
                },
            ],
        },
        areasStore: {
            hasLoaded: true,
            loadAreas,
            areas: [
                { id: 1, uid: 'work', name: 'Work' },
                { id: 2, uid: 'books', name: 'Books' },
            ],
        },
    };
    (useStore as unknown as jest.Mock).mockImplementation((selector) =>
        selector(state)
    );
    render(
        <MemoryRouter>
            <Goals />
        </MemoryRouter>
    );
    expect(screen.getByRole('link', { name: 'By horizon' })).toHaveAttribute(
        'href',
        '/strategy'
    );
    await user.click(screen.getByRole('button', { name: 'Work' }));
    expect(screen.getByRole('link', { name: /Release/ })).toHaveAttribute(
        'href',
        '/goal/one-release'
    );
    expect(screen.queryByText('Book')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Books' }));
    expect(screen.queryByText('Release')).not.toBeInTheDocument();
    expect(screen.getByText('Book')).toBeVisible();
    expect(screen.getByText('Workshop')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'All' }));
    expect(screen.getByText('Release')).toBeVisible();
    expect(loadGoals).not.toHaveBeenCalled();
    expect(loadAreas).not.toHaveBeenCalled();
});
