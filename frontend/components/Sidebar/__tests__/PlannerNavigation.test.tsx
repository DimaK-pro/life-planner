import React, { useState } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { fireEvent, render, screen, within } from '@testing-library/react';
import Sidebar from '../../Sidebar';
import { PlannerNavigation } from '../../Planner/PlannerNavigation';

jest.mock('../SidebarFooter', () => () => null);
jest.mock('../SidebarNotesTree', () => () => null);
jest.mock('../../../utils/plannerTranslation', () => ({
    plannerText: (key: string) => key,
}));
jest.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, fallback?: string) =>
            fallback ??
            {
                'sidebar.areas': 'Areas',
                'sidebar.projects': 'Projects',
                'sidebar.notes': 'Notes',
            }[key] ??
            key,
        i18n: { language: 'en' },
    }),
}));
jest.mock('../../../utils/inboxService', () => ({
    loadInboxItemsToStore: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../../store/useStore', () => ({
    useStore: (select: (state: unknown) => unknown) =>
        select({
            projectsStore: { hasLoaded: true, projects: [] },
            goalsStore: {
                hasLoaded: true,
                goals: [{ uid: 'one', title: 'Release', status: 'active' }],
            },
            notesStore: { hasLoaded: true, notes: [] },
            inboxStore: { pagination: { total: 3 } },
        }),
}));

const originalWidth = window.innerWidth;
afterEach(() => {
    window.innerWidth = originalWidth;
});

function Shell() {
    const [open, setOpen] = useState(window.innerWidth >= 1024);
    const location = useLocation();
    return (
        <>
            <button onClick={() => setOpen(!open)}>Switch menu</button>
            <Sidebar
                isSidebarOpen={open}
                setIsSidebarOpen={setOpen}
                currentUser={{
                    email: 'owner@example.test',
                    timezone: 'UTC',
                    is_admin: true,
                }}
                isDarkMode={false}
                toggleDarkMode={jest.fn()}
                openTaskModal={jest.fn()}
                openProjectModal={jest.fn()}
                openAreaModal={jest.fn()}
                openNoteModal={jest.fn()}
                openPersonModal={jest.fn()}
                notes={[]}
                areas={[]}
            />
            {window.innerWidth < 1024 && <PlannerNavigation mobile />}
            <output>{location.pathname + location.search}</output>
        </>
    );
}

function mount(width: number) {
    window.innerWidth = width;
    render(
        <MemoryRouter initialEntries={['/calendar?view=week&date=2026-03-16']}>
            <Shell />
        </MemoryRouter>
    );
}

it.each([1280, 390])(
    'shows exactly five main routes at %i px and keeps the selected day',
    (width) => {
        mount(width);
        const nav = within(
            screen.getByRole('navigation', { name: 'Main navigation' })
        );
        expect(
            nav.getAllByRole('button').map((button) => button.textContent)
        ).toEqual(['Today', 'Day', 'Week', 'Tasks', 'Projects']);
        expect(nav.getByRole('button', { name: 'Week' })).toHaveAttribute(
            'aria-current',
            'page'
        );
        fireEvent.click(nav.getByRole('button', { name: 'Day' }));
        expect(screen.getByRole('status')).toHaveTextContent(
            '/calendar?view=day&date=2026-03-16'
        );
    }
);

it('keeps only personal sections in More and opens goals by horizon', () => {
    mount(1280);
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    const more = within(screen.getByRole('navigation', { name: 'More' }));
    for (const name of [
        'Inbox 3',
        'Month',
        'Trash',
        'Areas',
        'Goals',
        'Projects',
        'Notes',
    ]) {
        expect(more.getByRole('button', { name })).toBeVisible();
    }
    expect(
        more.queryByText(
            /People|Admin|Insights|Bookmarks|Views|Boards|Upcoming/
        )
    ).not.toBeInTheDocument();
    fireEvent.click(more.getByRole('button', { name: 'Goals' }));
    expect(screen.getByRole('status')).toHaveTextContent('/strategy');
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    expect(screen.getByRole('button', { name: 'Goals' })).toHaveAttribute(
        'aria-current',
        'page'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Expand Goals' }));
    expect(screen.getByText('Release')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Add Goal' }));
    expect(screen.getByRole('status')).toHaveTextContent('/goal/new');
});

it('opens More on phone, navigates to the selected month and closes the drawer', () => {
    mount(390);
    fireEvent.click(screen.getByRole('button', { name: 'Switch menu' }));
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.click(screen.getByRole('button', { name: 'Month' }));
    expect(screen.getByRole('status')).toHaveTextContent(
        '/calendar?view=month&date=2026-03-16'
    );
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
});
