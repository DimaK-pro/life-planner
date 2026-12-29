import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import * as tasksService from '../tasksService';
import { useStore } from '../../store/useStore';
import { getDefaultShortcuts } from '../keyboardShortcutsService';

const frontendRoot = path.resolve(__dirname, '../..');
const purgeExport = ['delete', 'Task'].join('');
const purgeProp = ['on', 'Task', 'Delete'].join('');
const productionFiles = [
    'utils/tasksService.ts',
    'store/useStore.ts',
    'components/Task',
    'components/Tasks.tsx',
    'components/ViewDetail.tsx',
    'components/Eisenhower',
    'components/Kanban',
    'components/Tag/TagDetails.tsx',
    'components/Project/ProjectDetails.tsx',
    'components/Project/ProjectTasksSection.tsx',
    'components/Goal/GoalDetails.tsx',
    'components/Area/AreaDetails.tsx',
];
// This exact unchanged View request is the only permitted native DELETE here.
const exactViewDeleteRequest =
    "fetch(getApiPath(`views/${view.uid}`), {\n                method: 'DELETE',\n                credentials: 'include',\n                headers: {\n                    'x-csrf-token': await getCsrfToken(),\n                },\n            })";
const stripExactViewDelete = (source: string): string => {
    const tree = ts.createSourceFile(
            'ViewDetail.tsx',
            source,
            ts.ScriptTarget.Latest,
            true,
            ts.ScriptKind.TSX
        ),
        allowed: ts.CallExpression[] = [];
    const visit = (node: ts.Node) => {
        if (
            ts.isCallExpression(node) &&
            node.getText(tree) === exactViewDeleteRequest
        ) {
            for (let parent = node.parent; parent; parent = parent.parent) {
                if (
                    ts.isVariableDeclaration(parent) &&
                    ts.isIdentifier(parent.name) &&
                    parent.name.text === 'handleDeleteView'
                ) {
                    allowed.push(node);
                    break;
                }
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(tree);
    if (allowed.length !== 1)
        throw new Error('EXPECTED_EXACT_VIEW_DELETE_CALL');
    const [call] = allowed;
    return (
        source.slice(0, call.getStart(tree)) +
        '/* allowed unchanged View deletion */' +
        source.slice(call.end)
    );
};
const readTree = (entry: string): string => {
    const absolute = path.join(frontendRoot, entry),
        stat = fs.statSync(absolute);
    if (stat.isFile()) {
        const source = fs.readFileSync(absolute, 'utf8');
        return entry === 'components/ViewDetail.tsx'
            ? stripExactViewDelete(source)
            : source;
    }
    return fs
        .readdirSync(absolute, { withFileTypes: true })
        .filter(
            (child) =>
                child.name !== '__tests__' &&
                (child.isDirectory() || /\.tsx?$/.test(child.name))
        )
        .map((child) => readTree(path.join(entry, child.name)))
        .join('\n');
};

it('has no Task purge export, store action, shortcut, prop chain, or DELETE transport', () => {
    expect(
        Object.prototype.hasOwnProperty.call(tasksService, purgeExport)
    ).toBe(false);
    expect(
        Object.prototype.hasOwnProperty.call(
            useStore.getState().tasksStore,
            purgeExport
        )
    ).toBe(false);
    const shortcuts = getDefaultShortcuts().map((row) => row.action);
    for (const forbidden of ['start', 'delete', 'in_progress', 'planned']) {
        expect(shortcuts).not.toContain(forbidden);
    }
    const source = productionFiles.map(readTree).join('\n');
    expect(source).not.toContain(purgeExport);
    expect(source).not.toContain(purgeProp);
    expect(source).not.toMatch(/method:\s*['"]DELETE['"]/);
});

import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import TaskHeader from '../../components/Task/TaskHeader';
import type { Task } from '../../entities/Task';

const mockLifecyclePublications = jest.fn();
const mockCommittedTask = {
    id: 401,
    uid: 'task-lifecycle-row',
    name: 'Lifecycle row',
    status: 'open',
    planner_revision: 4,
    etag: '4'.repeat(64),
    archived_at: '2026-09-08T00:00:00.000Z',
} as Task;
jest.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, fallback?: string) => fallback ?? key,
    }),
}));
jest.mock('../../i18n', () => ({
    __esModule: true,
    default: { language: 'en', t: (key: string) => key },
}));
jest.mock('../../components/Task/TaskLifecycleActions', () => ({
    __esModule: true,
    default: ({
        onCommitted,
        recoveryOnly,
    }: {
        onCommitted: (row: Task, revision: number) => void;
        recoveryOnly?: boolean;
    }) =>
        recoveryOnly
            ? null
            : React.createElement(
                  'button',
                  {
                      type: 'button',
                      onClick: () => {
                          mockLifecyclePublications(onCommitted);
                          onCommitted(mockCommittedTask, 3);
                      },
                  },
                  'Publish committed archive'
              ),
}));

it.each([0, 1])(
    'publishes the committed lifecycle row without another native mutation through header variant %i',
    (index) => {
        const previous = useStore.getState();
        useStore.setState({
            userSettingsStore: {
                ...previous.userSettingsStore,
                showTaskContextMenu: true,
            },
        });
        const onTaskUpdate = jest.fn().mockResolvedValue(undefined),
            onTaskCommitted = jest.fn();
        const props = {
            task: {
                ...mockCommittedTask,
                planner_revision: 3,
                archived_at: null,
            },
            onTaskClick: jest.fn(),
            onToggleCompletion: jest.fn(),
            onTaskUpdate,
            onTaskCommitted,
        };
        const rendered = render(
            React.createElement(
                MemoryRouter,
                null,
                React.createElement(TaskHeader, props)
            )
        );
        try {
            fireEvent.click(screen.getAllByTitle('More actions')[index]);
            fireEvent.click(
                screen.getAllByRole('button', {
                    name: 'Publish committed archive',
                })[index]
            );
            expect(onTaskUpdate).not.toHaveBeenCalled();
            expect(onTaskCommitted).toHaveBeenCalledWith(mockCommittedTask, 3);
        } finally {
            rendered.unmount();
            useStore.setState(previous, true);
        }
    }
);

import { act } from '@testing-library/react';
import { useTaskProjection } from '../../store/useStore';
import { publishTaskEstimateRows } from '../../components/Task/TaskEstimateCard';

it.each([false, true])(
    'publishes against the latest queued Task rows and reports CAS failure synchronously: newer=%s',
    (newer) => {
        const original = {
            ...mockCommittedTask,
            planner_revision: 3,
            archived_at: null,
        };
        const unrelated = {
            id: 402,
            uid: 'unrelated-task',
            name: 'Unrelated',
            status: 'waiting',
            planner_revision: 7,
        } as Task;
        let setRows!: React.Dispatch<React.SetStateAction<Task[]>>,
            commitRows!: (project: (rows: Task[]) => Task[]) => void;
        const Host = () => {
            const [rows, changeRows, publishRows] = useTaskProjection<Task[]>([
                original,
            ]);
            setRows = changeRows;
            commitRows = publishRows;
            return React.createElement(
                'output',
                { 'data-testid': 'published-rows' },
                JSON.stringify(rows)
            );
        };
        const rendered = render(React.createElement(Host));
        try {
            act(() => {
                setRows((rows) => [
                    ...(newer
                        ? rows.map((row) => ({
                              ...row,
                              planner_revision: 9,
                              etag: '9'.repeat(64),
                          }))
                        : rows),
                    unrelated,
                ]);
                const publish = () =>
                    commitRows((rows) =>
                        publishTaskEstimateRows(
                            rows,
                            original.uid!,
                            3,
                            mockCommittedTask
                        )
                    );
                if (newer) expect(publish).toThrow('TASK_CLIENT_CAS_FAILED');
                else publish();
            });
            const rows = JSON.parse(
                screen.getByTestId('published-rows').textContent!
            );
            expect(rows).toEqual([
                newer
                    ? { ...original, planner_revision: 9, etag: '9'.repeat(64) }
                    : mockCommittedTask,
                unrelated,
            ]);
        } finally {
            rendered.unmount();
        }
    }
);

import TaskList from '../../components/Task/TaskList';
import GroupedTaskList from '../../components/Task/GroupedTaskList';
import TaskSubtasksCard from '../../components/Task/TaskDetails/TaskSubtasksCard';
jest.mock('../../components/Task/TaskItem', () => ({
    __esModule: true,
    default: ({
        task,
        onTaskCommitted,
    }: {
        task: Task;
        onTaskCommitted?: (task: Task, revision: number) => void;
    }) =>
        React.createElement(
            'div',
            null,
            React.createElement('span', null, task.name),
            onTaskCommitted &&
                React.createElement(
                    'button',
                    {
                        type: 'button',
                        onClick: () =>
                            onTaskCommitted(
                                {
                                    ...task,
                                    planner_revision:
                                        task.planner_revision! + 1,
                                    etag: '4'.repeat(64),
                                    archived_at: '2026-09-08T00:00:00.000Z',
                                },
                                task.planner_revision!
                            ),
                    },
                    `Archive ${task.name}`
                )
        ),
}));

it.each([
    ['ordinary', TaskList, false],
    ['completed', TaskList, true],
    ['grouped ordinary', GroupedTaskList, false],
    ['grouped completed', GroupedTaskList, true],
    ['subtasks', TaskSubtasksCard, false],
] as const)(
    'hides orthogonally archived tasks in %s lists',
    (_name, Component, showCompletedTasks) => {
        const active = {
            ...mockCommittedTask,
            uid: 'active-task',
            id: 402,
            name: 'Active task',
            archived_at: null,
        };
        const archived = { ...mockCommittedTask, name: 'Archived task' };
        const rows = [active, archived];
        const props = {
            tasks: rows,
            subtasks: rows,
            projects: [],
            onTaskUpdate: jest.fn(),
            onTaskCommitted: jest.fn(),
            onSubtaskUpdate: jest.fn(),
            onSubtaskCommitted: jest.fn(),
            onQuickAdd: jest.fn(),
            showCompletedTasks,
        };
        const rendered = render(
            React.createElement(Component as React.ComponentType<any>, props)
        );
        try {
            expect(screen.getByText('Active task')).toBeVisible();
            expect(screen.queryByText('Archived task')).not.toBeInTheDocument();
        } finally {
            rendered.unmount();
        }
    }
);

it.each(['Enter', ' '])(
    'does not turn a lifecycle button key %j into row navigation',
    (key) => {
        const previous = useStore.getState();
        useStore.setState({
            userSettingsStore: {
                ...previous.userSettingsStore,
                showTaskContextMenu: true,
            },
        });
        const onTaskClick = jest.fn();
        const props = {
            task: { ...mockCommittedTask, archived_at: null },
            onTaskClick,
            onToggleCompletion: jest.fn(),
            onTaskUpdate: jest.fn(),
            onTaskCommitted: jest.fn(),
        };
        const rendered = render(
            React.createElement(
                MemoryRouter,
                null,
                React.createElement(TaskHeader, props)
            )
        );
        try {
            fireEvent.click(screen.getAllByTitle('More actions')[0]);
            expect(
                fireEvent.keyDown(
                    screen.getAllByRole('button', {
                        name: 'Publish committed archive',
                    })[0],
                    { key }
                )
            ).toBe(true);
            expect(onTaskClick).not.toHaveBeenCalled();
        } finally {
            rendered.unmount();
            useStore.setState(previous, true);
        }
    }
);

import EisenhowerMatrix from '../../components/Eisenhower/EisenhowerMatrix';

it('removes a committed native archive from its real matrix quadrant without another request', async () => {
    const previousFetch = global.fetch;
    const fetchMock = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
            tasks: [
                {
                    ...mockCommittedTask,
                    name: 'Matrix row',
                    planner_revision: 3,
                    archived_at: null,
                    priority: 0,
                    tags: [],
                },
            ],
        }),
    });
    global.fetch = fetchMock;
    const rendered = render(React.createElement(EisenhowerMatrix));
    try {
        expect(await screen.findByText('Matrix row')).toBeVisible();
        expect(
            screen.getByRole('button', { name: /Eliminate/ })
        ).toHaveTextContent('1');
        fireEvent.click(
            screen.getByRole('button', { name: 'Archive Matrix row' })
        );
        expect(screen.queryByText('Matrix row')).not.toBeInTheDocument();
        expect(
            screen.getByRole('button', { name: /Eliminate/ })
        ).toHaveTextContent('0');
        expect(
            rendered.container.querySelector('[draggable="true"]')
        ).not.toBeInTheDocument();
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][1]?.method).not.toBe('PATCH');
    } finally {
        rendered.unmount();
        global.fetch = previousFetch;
    }
});

import { within } from '@testing-library/react';
import { ToastProvider } from '../../components/Shared/ToastContext';
const ActualTaskItem = jest.requireActual(
    '../../components/Task/TaskItem'
).default;

it('removes a committed native archive from real recursive subtasks and recalculates visible progress', () => {
    const previous = useStore.getState(),
        previousFetch = global.fetch;
    useStore.setState({
        userSettingsStore: {
            ...previous.userSettingsStore,
            showTaskContextMenu: true,
        },
    });
    const fetchMock = jest.fn();
    global.fetch = fetchMock;
    const child = {
        ...mockCommittedTask,
        planner_revision: 3,
        archived_at: null,
    };
    const sibling = {
        ...child,
        id: 402,
        uid: 'open-sibling',
        name: 'Open sibling',
    };
    const completed = {
        ...child,
        id: 403,
        uid: 'completed-sibling',
        name: 'Completed sibling',
        status: 'done',
    } as Task;
    const parent = {
        ...child,
        id: 500,
        uid: 'parent-task',
        name: 'Parent task',
        subtasks: [child, sibling, completed],
    };
    const onTaskUpdate = jest.fn().mockResolvedValue(undefined),
        onTaskCommitted = jest.fn();
    const rendered = render(
        React.createElement(
            MemoryRouter,
            null,
            React.createElement(
                ToastProvider,
                null,
                React.createElement(ActualTaskItem, {
                    task: parent,
                    projects: [],
                    onTaskUpdate,
                    onTaskCommitted,
                })
            )
        )
    );
    try {
        fireEvent.click(screen.getAllByTitle('Show subtasks')[0]);
        expect(screen.getAllByText('Lifecycle row').length).toBeGreaterThan(0);
        expect(
            rendered.container.querySelector('[style="width: 33%;"]')
        ).toBeInTheDocument();
        const childHeader = screen
            .getAllByText('Lifecycle row')[0]
            .closest('[role="button"]') as HTMLElement;
        fireEvent.click(within(childHeader).getAllByTitle('More actions')[0]);
        fireEvent.click(
            within(childHeader).getAllByRole('button', {
                name: 'Publish committed archive',
            })[0]
        );
        expect(screen.queryAllByText('Lifecycle row')).toHaveLength(0);
        expect(screen.getAllByText('Parent task').length).toBeGreaterThan(0);
        expect(screen.getAllByText('Open sibling').length).toBeGreaterThan(0);
        expect(screen.getAllByText('Completed sibling').length).toBeGreaterThan(
            0
        );
        expect(
            rendered.container.querySelector('[style="width: 50%;"]')
        ).toBeInTheDocument();
        const replay =
            mockLifecyclePublications.mock.calls[
                mockLifecyclePublications.mock.calls.length - 1
            ][0];
        act(() => expect(() => replay(mockCommittedTask, 3)).not.toThrow());
        expect(screen.queryAllByText('Lifecycle row')).toHaveLength(0);
        expect(onTaskUpdate).not.toHaveBeenCalled();
        expect(onTaskCommitted).not.toHaveBeenCalled();
        expect(fetchMock).not.toHaveBeenCalled();
    } finally {
        rendered.unmount();
        global.fetch = previousFetch;
        useStore.setState(previous, true);
    }
});

it('allows only the exact View fetch and still exposes a neighboring Task DELETE', () => {
    const source = fs.readFileSync(
        path.join(frontendRoot, 'components/ViewDetail.tsx'),
        'utf8'
    );
    const extra = ";fetch('/api/task/native-task', {method: 'DELETE'});";
    expect(stripExactViewDelete(source + extra)).toContain(extra);
    expect(stripExactViewDelete(source + extra)).toMatch(
        /method:\s*['"]DELETE['"]/
    );
    expect(() =>
        stripExactViewDelete(
            source.replace(
                exactViewDeleteRequest,
                exactViewDeleteRequest.replace(
                    'views/${view.uid}',
                    'views/${task.uid}'
                )
            )
        )
    ).toThrow('EXPECTED_EXACT_VIEW_DELETE_CALL');
});
