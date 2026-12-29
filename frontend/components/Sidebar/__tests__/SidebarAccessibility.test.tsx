import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import { Location } from 'react-router-dom';
import SidebarProjects from '../SidebarProjects';
import SidebarAreas from '../SidebarAreas';
import SidebarGoals from '../SidebarGoals';
import SidebarNotes from '../SidebarNotes';
import SidebarPeople from '../SidebarPeople';
import SidebarInsights from '../SidebarInsights';

const loadProjects = jest.fn(),
    loadGoals = jest.fn();
let projects: any[] = [],
    goals: any[] = [],
    notes: any[] = [],
    people: any[] = [];

jest.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, fallback?: string) =>
            fallback ??
            {
                'sidebar.projects': 'Projects',
                'sidebar.areas': 'Areas',
                'sidebar.goals': 'Goals',
                'sidebar.notes': 'Notes',
                'sidebar.people': 'People',
                'sidebar.insights': 'Insights',
            }[key] ??
            key,
    }),
}));

jest.mock('../../../store/useStore', () => ({
    useStore: (selector: any) =>
        selector({
            projectsStore: { projects, hasLoaded: true, loadProjects },
            goalsStore: { goals, hasLoaded: true, loadGoals },
            notesStore: { notes, hasLoaded: true, loadNotes: jest.fn() },
            peopleStore: { people, hasLoaded: true, loadPeople: jest.fn() },
        }),
}));

jest.mock('../SidebarNotesTree', () => () => null);

const location = { pathname: '/today' } as Location;
const project = { uid: 'project-1', name: 'Project one', status: 'active' };
const area = { uid: 'area-1', name: 'Area one' };
const goal = { uid: 'goal-1', title: 'Goal one', status: 'active' };
const note = { uid: 'note-1', title: 'Note one' };
const person = { uid: 'person-1', name: 'Person one' };

beforeEach(() => {
    projects = [project];
    goals = [goal];
    notes = [note];
    people = [person];
    localStorage.removeItem('insightsSidebarCollapsed');
    jest.clearAllMocks();
});

it('gives notes, people, and insights scoped disclosure names without opening modals or navigating', async () => {
    const user = userEvent.setup(),
        navigate = jest.fn(),
        openNoteModal = jest.fn(),
        openPersonModal = jest.fn();
    render(
        <>
            <SidebarNotes
                handleNavClick={navigate}
                location={location}
                isDarkMode={false}
                openNoteModal={openNoteModal}
                notes={[]}
            />
            <SidebarPeople
                handleNavClick={navigate}
                location={location}
                openPersonModal={openPersonModal}
            />
            <SidebarInsights handleNavClick={navigate} location={location} />
        </>
    );

    const expanders = [
        screen.getByRole('button', { name: 'Expand Notes' }),
        screen.getByRole('button', { name: 'Expand People' }),
        screen.getByRole('button', { name: 'Expand Insights' }),
    ];
    for (const expander of expanders)
        expect(expander).toHaveAttribute('aria-expanded', 'false');

    for (const expander of expanders) await user.click(expander);

    for (const expander of [
        screen.getByRole('button', { name: 'Collapse Notes' }),
        screen.getByRole('button', { name: 'Collapse People' }),
        screen.getByRole('button', { name: 'Collapse Insights' }),
    ])
        expect(expander).toHaveAttribute('aria-expanded', 'true');
    expect(navigate).not.toHaveBeenCalled();
    expect(openNoteModal).not.toHaveBeenCalled();
    expect(openPersonModal).not.toHaveBeenCalled();
});

it('keeps notes and people disclosures hidden while insights remains collapsible', () => {
    notes = [];
    people = [];
    render(
        <>
            <SidebarNotes
                handleNavClick={jest.fn()}
                location={location}
                isDarkMode={false}
                openNoteModal={jest.fn()}
                notes={[]}
            />
            <SidebarPeople
                handleNavClick={jest.fn()}
                location={location}
                openPersonModal={jest.fn()}
            />
            <SidebarInsights handleNavClick={jest.fn()} location={location} />
        </>
    );

    expect(
        screen.queryByRole('button', { name: 'Expand Notes' })
    ).not.toBeInTheDocument();
    expect(
        screen.queryByRole('button', { name: 'Expand People' })
    ).not.toBeInTheDocument();
    expect(
        screen.getByRole('button', { name: 'Expand Insights' })
    ).toBeVisible();
});

it('gives each populated sidebar disclosure a dynamic name and state without navigating', async () => {
    const user = userEvent.setup(),
        navigate = jest.fn(),
        openProjectModal = jest.fn(),
        openAreaModal = jest.fn();
    render(
        <>
            <SidebarProjects
                handleNavClick={navigate}
                location={location}
                isDarkMode={false}
                openProjectModal={openProjectModal}
            />
            <SidebarAreas
                handleNavClick={navigate}
                location={location}
                isDarkMode={false}
                openAreaModal={openAreaModal}
                areas={[area] as any}
            />
            <SidebarGoals handleNavClick={navigate} location={location} />
        </>
    );

    const expanders = [
        screen.getByRole('button', { name: 'Expand Projects' }),
        screen.getByRole('button', { name: 'Expand Areas' }),
        screen.getByRole('button', { name: 'Expand Goals' }),
    ];
    for (const expander of expanders)
        expect(expander).toHaveAttribute('aria-expanded', 'false');

    for (const expander of expanders) await user.click(expander);

    for (const expander of [
        screen.getByRole('button', { name: 'Collapse Projects' }),
        screen.getByRole('button', { name: 'Collapse Areas' }),
        screen.getByRole('button', { name: 'Collapse Goals' }),
    ])
        expect(expander).toHaveAttribute('aria-expanded', 'true');
    expect(navigate).not.toHaveBeenCalled();
    expect(openProjectModal).not.toHaveBeenCalled();
    expect(openAreaModal).not.toHaveBeenCalled();
});

it('does not render sidebar disclosures for empty sections', () => {
    projects = [];
    goals = [];
    render(
        <>
            <SidebarProjects
                handleNavClick={jest.fn()}
                location={location}
                isDarkMode={false}
                openProjectModal={jest.fn()}
            />
            <SidebarAreas
                handleNavClick={jest.fn()}
                location={location}
                isDarkMode={false}
                openAreaModal={jest.fn()}
                areas={[]}
            />
            <SidebarGoals handleNavClick={jest.fn()} location={location} />
        </>
    );

    expect(
        screen.queryByRole('button', {
            name: /^Expand (Projects|Areas|Goals)$/,
        })
    ).not.toBeInTheDocument();
});
