import React from 'react';
import { serialize, deserialize } from 'node:v8';
import { MemoryRouter } from 'react-router-dom';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import TodaySchedule, {
    todayBlocks,
    useOwnerDayRollover,
} from '../TodaySchedule';
import ProductionCalendar from '../../Calendar';
import PreparedScopeRequestHost, {
    __resetPreparedScopeRequestsForTests,
} from '../../Planner/PreparedScopeRequestHost';
import {
    applyPlannerChanges,
    getPlannerContext,
    previewPlannerChanges,
    PlannerHttpError,
} from '../../../utils/plannerService';
import { getCurrentUser } from '../../../utils/userUtils';
import { ownerNextDateBoundaryDelay } from '../../../utils/ownerTime';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { inventorySource } from '../../../utils/__tests__/inventorySource';

jest.mock('../../../utils/plannerService', () => ({
    ...jest.requireActual('../../../utils/plannerService'),
    previewPlannerChanges: jest.fn(),
    applyPlannerChanges: jest.fn(),
    getPlannerContext: jest.fn(),
}));
jest.mock('../../../utils/userUtils', () => ({ getCurrentUser: jest.fn() }));
jest.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string) => key,
        i18n: { language: 'en' },
    }),
}));
const previewMock = previewPlannerChanges as jest.MockedFunction<
        typeof previewPlannerChanges
    >,
    applyMock = applyPlannerChanges as jest.MockedFunction<
        typeof applyPlannerChanges
    >,
    contextMock = getPlannerContext as jest.MockedFunction<
        typeof getPlannerContext
    >,
    ownerMock = getCurrentUser as jest.MockedFunction<typeof getCurrentUser>;
const TASK_UID = '00000000-0000-4000-8000-000000001901',
    BLOCK_UID = '00000000-0000-4000-8000-000000001902';
const context = () =>
    ({
        contract_version: 1,
        from: '2026-09-01',
        to: '2026-09-01',
        context_etag: 'a'.repeat(64),
        etag: '"context:' + 'a'.repeat(64) + '"',
        tasks: [],
        projects: [],
        areas: [],
        goals: [],
        blocks: [
            {
                uid: BLOCK_UID,
                task_uid: TASK_UID,
                task: {
                    uid: TASK_UID,
                    name: 'Family dinner',
                    state: 'open',
                    archived_at: null,
                    project_uid: null,
                    area_uid: null,
                    goal_uid: null,
                },
                kind: 'task',
                start_at: '2026-09-01T15:00:00.000Z',
                end_at: '2026-09-01T16:00:00.000Z',
                state: 'scheduled',
                lock_policy: 'locked',
                notification_mode: 'default',
                outcome: null,
                version: 5,
            },
        ],
        virtual_containers: [],
        settings: {
            timezone: 'Europe/Moscow',
            etag: 'b'.repeat(64),
            life_planner: {},
        },
        agreement: null,
        balance: { weeks: [] },
        warnings: [],
    }) as any;
const Hosted: React.FC<any> = (props) => (
    <>
        <PreparedScopeRequestHost reload={props.onReload} />
        <TodaySchedule {...props} />
    </>
);
beforeEach(() => {
    __resetPreparedScopeRequestsForTests();
    jest.clearAllMocks();
    ownerMock.mockReturnValue({
        uid: 'owner-1',
        timezone: 'Europe/Moscow',
    } as any);
    applyMock.mockResolvedValue({
        contract_version: 1,
        request_id: '00000000-0000-4000-8000-000000001906',
        context_etag: null,
        effects: [],
    });
});
beforeAll(() => {
    globalThis.structuredClone = (value) => deserialize(serialize(value));
});
afterEach(() => {
    cleanup();
    __resetPreparedScopeRequestsForTests();
});

it('renders a compact schedule entry for a block in the owner day', () => {
    render(
        <MemoryRouter>
            <TodaySchedule
                context={
                    {
                        settings: { timezone: 'UTC' },
                        blocks: [
                            {
                                uid: 'block-1',
                                kind: 'rest',
                                start_at: '2026-09-01T12:00:00.000Z',
                                end_at: '2026-09-01T13:00:00.000Z',
                                state: 'scheduled',
                                lock_policy: 'locked',
                                notification_mode: 'default',
                                outcome: null,
                                version: 1,
                            },
                        ],
                        projects: [],
                        areas: [],
                        goals: [],
                    } as any
                }
                localDate="2026-09-01"
                now={new Date('2026-09-01T12:01:00.000Z')}
                onReload={async () => undefined}
            />
        </MemoryRouter>
    );
    expect(
        screen.getByRole('heading', { name: 'Today schedule' })
    ).toBeVisible();
    expect(screen.getByText('Rest')).toBeVisible();
});

it('uses a block outcome correction, never a legacy task lifecycle action', async () => {
    const user = userEvent.setup();
    previewMock.mockResolvedValue({
        summary: { operation_count: 1, effect_count: 1 },
        preview_hash: 'f'.repeat(64),
        impact_hash: null,
        protected_options: {},
        normalized_effects: [],
    });
    render(
        <MemoryRouter>
            <Hosted
                context={context()}
                localDate="2026-09-01"
                now={new Date('2026-09-01T16:01:00.000Z')}
                onReload={jest.fn()}
            />
        </MemoryRouter>
    );
    await act(async () => {
        await user.click(
            screen.getByRole('button', { name: 'Not done: Family dinner' })
        );
    });
    await screen.findByRole('button', { name: 'Apply changes' });
    expect(previewMock).toHaveBeenCalledWith(
        expect.objectContaining({
            changes: [
                {
                    type: 'block_outcome',
                    uid: BLOCK_UID,
                    expected_version: 5,
                    outcome: 'not_done',
                },
            ],
        }),
        'owner-1'
    );
    expect(previewMock.mock.calls[0][0].changes).not.toEqual(
        expect.arrayContaining([
            expect.objectContaining({ type: 'task_lifecycle' }),
        ])
    );
    expect(
        screen.queryByRole('button', { name: /start|stop/i })
    ).not.toBeInTheDocument();
    expect(
        screen.queryByRole('button', { name: /cancel|restore/i })
    ).not.toBeInTheDocument();
});

it('renders exact owner-local range, kind, lock badge, and provenance', () => {
    const value = context();
    value.projects = [{ uid: 'project', name: 'Home' }];
    value.areas = [{ uid: 'area', name: 'Family' }];
    value.goals = [{ uid: 'goal', title: 'Be present' }];
    value.blocks[0] = {
        ...value.blocks[0],
        task: {
            ...value.blocks[0].task,
            project_uid: 'project',
            area_uid: 'area',
            goal_uid: 'goal',
            project_inherited_from_task_uid: 'source-project',
            area_inherited_from_task_uid: 'source-area',
            goal_inherited_from_task_uid: 'source-goal',
        },
    };
    render(
        <MemoryRouter>
            <TodaySchedule
                context={value}
                localDate="2026-09-01"
                now={new Date('2026-09-01T16:01:00.000Z')}
                onReload={async () => undefined}
            />
        </MemoryRouter>
    );
    expect(screen.getByText('18:00–19:00')).toBeVisible();
    expect(screen.getByText('Unconfirmed')).toBeVisible();
    expect(screen.getByText('Locked')).toBeVisible();
    expect(
        screen.getByText(
            'Project: Inherited from Task · Area: Inherited from Task · Goal: Inherited from Task'
        )
    ).toBeVisible();
});

it('shows the scope trace and Calendar link, while a future flexible cancellation offers only restore', () => {
    const value = context();
    value.projects = [{ uid: 'project', name: 'Home' }];
    value.areas = [{ uid: 'area', name: 'Family' }];
    value.goals = [{ uid: 'goal', title: 'Be present' }];
    value.blocks[0] = {
        ...value.blocks[0],
        state: 'cancelled',
        lock_policy: 'flexible',
        start_at: '2026-09-01T18:00:00.000Z',
        end_at: '2026-09-01T19:00:00.000Z',
        task: {
            ...value.blocks[0].task,
            project_uid: 'project',
            area_uid: 'area',
            goal_uid: 'goal',
        },
    };
    render(
        <MemoryRouter>
            <TodaySchedule
                context={value}
                localDate="2026-09-01"
                now={new Date('2026-09-01T17:00:00.000Z')}
                onReload={async () => undefined}
            />
        </MemoryRouter>
    );
    expect(screen.getByText('Home · Family · Be present')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Restore' })).toBeVisible();
    expect(
        screen.queryByRole('button', { name: /Done:/ })
    ).not.toBeInTheDocument();
    expect(
        screen.queryByRole('button', { name: 'Cancel' })
    ).not.toBeInTheDocument();
    expect(
        screen.getByRole('link', { name: 'Open in Calendar' })
    ).toHaveAttribute(
        'href',
        '/calendar?view=day&date=2026-09-01&block=' + BLOCK_UID
    );
});

it('mounts exactly once inside the stable Today action boundary', () => {
    const source = inventorySource(
        fs.readFileSync(path.resolve(__dirname, '../TasksToday.tsx'), 'utf8')
    );
    expect(source.match(/<TodaySchedule/g)).toHaveLength(1);
    expect(source).toMatch(
        /<fieldset\b[^>]*\bdisabled=\{needsReload\|\|plannerContextNeedsReload\|\|mutationActive\}[^>]*>\s*<legend className=['"]sr-only['"]>\s*\{plannerText\(['"]Today task actions['"]\)\}\s*<\/legend>\s*\{visiblePlannerContext&&!plannerContextNeedsReload&&<TodaySchedule/
    );
});

it('wires the Calendar BlockEditor to the schedule boundary clock', () => {
    const source = fs.readFileSync(
        path.resolve(__dirname, '../../Calendar.tsx'),
        'utf8'
    );
    expect(source).toContain('useScheduleBoundaryClock');
    expect(source).toContain('context?.blocks ?? []');
    expect(source).toContain('now={boundaryNow}');
});

it('reveals the selected Calendar outcome control at the live block boundary', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-09-01T14:59:59.000Z'));
    const value = context();
    contextMock.mockResolvedValue(value);
    try {
        render(
            <MemoryRouter
                initialEntries={[
                    `/calendar?view=day&date=2026-09-01&block=${BLOCK_UID}`,
                ]}
            >
                <PreparedScopeRequestHost reload={async () => undefined} />
                <ProductionCalendar />
            </MemoryRouter>
        );
        expect(
            await screen.findByRole('dialog', {
                name: 'Edit schedule block',
            })
        ).toBeVisible();
        expect(
            screen.queryByRole('button', { name: 'Not done' })
        ).not.toBeInTheDocument();
        await act(async () => {
            jest.advanceTimersByTime(1025);
        });
        expect(screen.getByRole('button', { name: 'Not done' })).toBeVisible();
    } finally {
        jest.useRealTimers();
    }
});

it('previews exact mute and flexible cancel payloads', async () => {
    const user = userEvent.setup(),
        value = context();
    value.blocks[0] = { ...value.blocks[0], lock_policy: 'flexible' };
    previewMock.mockResolvedValue({
        summary: { operation_count: 1, effect_count: 1 },
        preview_hash: 'f'.repeat(64),
        impact_hash: null,
        protected_options: {},
        normalized_effects: [],
    });
    const first = render(
        <MemoryRouter>
            <Hosted
                context={value}
                localDate="2026-09-01"
                now={new Date('2026-09-01T16:01:00.000Z')}
                onReload={jest.fn()}
            />
        </MemoryRouter>
    );
    await act(async () => {
        await user.click(screen.getByRole('button', { name: 'Mute' }));
    });
    await screen.findByRole('button', { name: 'Apply changes' });
    expect(previewMock).toHaveBeenLastCalledWith(
        expect.objectContaining({
            changes: [
                {
                    type: 'block_notification',
                    uid: BLOCK_UID,
                    expected_version: 5,
                    notification_mode: 'muted',
                },
            ],
        }),
        'owner-1'
    );
    first.unmount();
    __resetPreparedScopeRequestsForTests();
    render(
        <MemoryRouter>
            <Hosted
                context={value}
                localDate="2026-09-01"
                now={new Date('2026-09-01T16:01:00.000Z')}
                onReload={jest.fn()}
            />
        </MemoryRouter>
    );
    await act(async () => {
        await user.click(screen.getByRole('button', { name: 'Cancel' }));
    });
    await screen.findByRole('button', { name: 'Apply changes' });
    expect(previewMock).toHaveBeenLastCalledWith(
        expect.objectContaining({
            changes: [
                {
                    type: 'block_cancel',
                    uid: BLOCK_UID,
                    expected_version: 5,
                },
            ],
        }),
        'owner-1'
    );
});

it('authoritatively reloads and latches controls when stale recovery fails', async () => {
    const user = userEvent.setup(),
        reload = jest.fn().mockRejectedValue(new Error('offline'));
    previewMock.mockRejectedValueOnce(
        new PlannerHttpError(412, 'STALE_VERSION', 'stale')
    );
    render(
        <MemoryRouter>
            <Hosted
                context={context()}
                localDate="2026-09-01"
                now={new Date('2026-09-01T16:01:00.000Z')}
                onReload={reload}
            />
        </MemoryRouter>
    );
    await act(async () => {
        await user.click(
            screen.getByRole('button', { name: 'Not done: Family dinner' })
        );
    });
    expect(
        await screen.findByText(/authoritative reload failed: offline/)
    ).toBeVisible();
    expect(
        screen.getByRole('button', { name: 'Not done: Family dinner' })
    ).toBeDisabled();
    expect(
        screen.getByRole('button', { name: 'Reload planner data' })
    ).toBeVisible();
});

it('destroys a conflicting preview, reloads once, and does not offer Apply', async () => {
    const user = userEvent.setup(),
        reload = jest.fn().mockResolvedValue(undefined);
    previewMock.mockRejectedValueOnce(
        new PlannerHttpError(409, 'CONTEXT_CHANGED', 'changed')
    );
    render(
        <MemoryRouter>
            <Hosted
                context={context()}
                localDate="2026-09-01"
                now={new Date('2026-09-01T16:01:00.000Z')}
                onReload={reload}
            />
        </MemoryRouter>
    );
    await act(async () => {
        await user.click(
            screen.getByRole('button', { name: 'Not done: Family dinner' })
        );
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(
        'Schedule changed. Fresh values loaded; preview again.'
    );
    expect(reload).toHaveBeenCalledTimes(1);
    expect(applyMock).not.toHaveBeenCalled();
    expect(
        screen.queryByRole('button', { name: 'Apply changes' })
    ).not.toBeInTheDocument();
});

it('coalesces same-turn preview and apply activations', async () => {
    let releasePreview!: (value: any) => void,
        releaseApply!: (value: any) => void;
    previewMock.mockImplementationOnce(
        () =>
            new Promise((resolve) => {
                releasePreview = resolve;
            })
    );
    applyMock.mockImplementationOnce(
        () =>
            new Promise((resolve) => {
                releaseApply = resolve;
            })
    );
    const reload = jest.fn().mockResolvedValue(undefined);
    render(
        <MemoryRouter>
            <Hosted
                context={context()}
                localDate="2026-09-01"
                now={new Date('2026-09-01T16:01:00.000Z')}
                onReload={reload}
            />
        </MemoryRouter>
    );
    const preview = screen.getByRole('button', {
        name: 'Not done: Family dinner',
    });
    act(() => {
        preview.click();
        preview.click();
    });
    expect(previewMock).toHaveBeenCalledTimes(1);
    await act(async () =>
        releasePreview({
            summary: { operation_count: 1, effect_count: 1 },
            preview_hash: 'f'.repeat(64),
            impact_hash: null,
            protected_options: {},
            normalized_effects: [],
        })
    );
    const apply = await screen.findByRole('button', { name: 'Apply changes' });
    act(() => {
        apply.click();
        apply.click();
    });
    expect(applyMock).toHaveBeenCalledTimes(1);
    await act(async () =>
        releaseApply({
            contract_version: 1,
            request_id: '00000000-0000-4000-8000-000000001907',
            context_etag: null,
            effects: [],
        })
    );
    expect(reload).toHaveBeenCalledTimes(1);
});

it('keeps a late committed correction through host remount and reloads without reapplying', async () => {
    let releaseApply!: (value: any) => void;
    previewMock.mockResolvedValue({
        summary: { operation_count: 1, effect_count: 1 },
        preview_hash: 'f'.repeat(64),
        impact_hash: null,
        protected_options: {},
        normalized_effects: [],
    });
    applyMock.mockImplementationOnce(
        () =>
            new Promise((resolve) => {
                releaseApply = resolve;
            })
    );
    const firstReload = jest.fn(),
        first = render(
            <MemoryRouter>
                <Hosted
                    context={context()}
                    localDate="2026-09-01"
                    now={new Date('2026-09-01T16:01:00.000Z')}
                    onReload={firstReload}
                />
            </MemoryRouter>
        );
    await act(async () => {
        await userEvent.click(
            screen.getByRole('button', { name: 'Not done: Family dinner' })
        );
    });
    await act(async () => {
        await userEvent.click(
            await screen.findByRole('button', { name: 'Apply changes' })
        );
    });
    first.unmount();
    await act(async () =>
        releaseApply({
            contract_version: 1,
            request_id: '00000000-0000-4000-8000-000000001908',
            context_etag: null,
            effects: [],
        })
    );
    const freshReload = jest.fn().mockResolvedValue(undefined);
    render(
        <MemoryRouter>
            <Hosted
                context={context()}
                localDate="2026-09-01"
                now={new Date('2026-09-01T16:01:00.000Z')}
                onReload={freshReload}
            />
        </MemoryRouter>
    );
    await act(async () => {
        await userEvent.click(
            await screen.findByRole('button', { name: 'Reload planner data' })
        );
    });
    expect(applyMock).toHaveBeenCalledTimes(1);
    expect(firstReload).not.toHaveBeenCalled();
    expect(freshReload).toHaveBeenCalledTimes(1);
});

it('withholds stale UI after an authenticated owner swap during reload', async () => {
    let release!: (value: void) => void;
    previewMock.mockResolvedValue({
        summary: { operation_count: 1, effect_count: 1 },
        preview_hash: 'f'.repeat(64),
        impact_hash: null,
        protected_options: {},
        normalized_effects: [],
    });
    applyMock.mockRejectedValueOnce(
        new PlannerHttpError(412, 'STALE_VERSION', 'stale')
    );
    const reload = jest.fn(
        () =>
            new Promise<void>((resolve) => {
                release = resolve;
            })
    );
    render(
        <MemoryRouter>
            <Hosted
                context={context()}
                localDate="2026-09-01"
                now={new Date('2026-09-01T16:01:00.000Z')}
                onReload={reload}
            />
        </MemoryRouter>
    );
    await act(async () => {
        await userEvent.click(
            screen.getByRole('button', { name: 'Not done: Family dinner' })
        );
    });
    await act(async () => {
        await userEvent.click(
            await screen.findByRole('button', { name: 'Apply changes' })
        );
    });
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    ownerMock.mockReturnValue({
        uid: 'owner-2',
        timezone: 'Europe/Moscow',
    } as any);
    await act(async () => {
        release();
    });
    expect(
        screen.queryByText('Schedule changed. Fresh values loaded.')
    ).not.toBeInTheDocument();
});

it('does not offer exact retry after a definitive apply-time 422', async () => {
    const user = userEvent.setup();
    previewMock.mockResolvedValue({
        summary: { operation_count: 1, effect_count: 1 },
        preview_hash: 'f'.repeat(64),
        impact_hash: null,
        protected_options: {},
        normalized_effects: [],
    });
    applyMock.mockRejectedValueOnce(
        new PlannerHttpError(422, 'VALIDATION_FAILED', 'invalid correction')
    );
    render(
        <MemoryRouter>
            <Hosted
                context={context()}
                localDate="2026-09-01"
                now={new Date('2026-09-01T16:01:00.000Z')}
                onReload={jest.fn()}
            />
        </MemoryRouter>
    );
    await act(async () => {
        await user.click(
            screen.getByRole('button', { name: 'Not done: Family dinner' })
        );
    });
    await act(async () => {
        await user.click(
            await screen.findByRole('button', { name: 'Apply changes' })
        );
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(
        'invalid correction'
    );
    expect(
        screen.queryByRole('button', { name: /Retry exact/i })
    ).not.toBeInTheDocument();
});

it('retains blocks that overlap the owner day and observes the next owner-day rollover', async () => {
    const overlapping = context();
    overlapping.blocks[0] = {
        ...overlapping.blocks[0],
        start_at: '2026-08-31T20:30:00.000Z',
        end_at: '2026-08-31T21:30:00.000Z',
    };
    expect(
        todayBlocks(overlapping, '2026-09-01').map((row: any) => row.uid)
    ).toEqual([BLOCK_UID]);
    jest.useFakeTimers();
    const initial = new Date('2026-11-01T04:59:59.000Z'),
        delay = ownerNextDateBoundaryDelay(initial, 'America/New_York');
    let now = initial;
    const reload = jest.fn().mockResolvedValue(undefined),
        Harness = () => {
            useOwnerDayRollover('America/New_York', reload, () => now);
            return null;
        };
    const view = render(<Harness />);
    try {
        now = new Date(initial.getTime() + delay + 50);
        await act(async () => {
            jest.advanceTimersByTime(delay + 50);
            await Promise.resolve();
        });
        expect(reload).toHaveBeenCalledTimes(1);
    } finally {
        view.unmount();
        jest.useRealTimers();
    }
});

it('reports a rollover error, rearms, and suppresses a late rejection after unmount', async () => {
    jest.useFakeTimers();
    const initial = new Date('2026-09-01T03:59:59.000Z');
    let now = initial;
    const firstDelay = ownerNextDateBoundaryDelay(now, 'America/New_York'),
        reload = jest
            .fn()
            .mockRejectedValueOnce(new Error('offline'))
            .mockResolvedValueOnce(undefined),
        report = jest.fn(),
        Harness = () => {
            useOwnerDayRollover('America/New_York', reload, () => now, report);
            return null;
        },
        view = render(<Harness />);
    try {
        now = new Date(now.getTime() + firstDelay + 50);
        await act(async () => {
            jest.advanceTimersByTime(firstDelay + 50);
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(report).toHaveBeenCalledWith(
            expect.objectContaining({ message: 'offline' })
        );
        const secondDelay = ownerNextDateBoundaryDelay(now, 'America/New_York');
        now = new Date(now.getTime() + secondDelay + 50);
        await act(async () => {
            jest.advanceTimersByTime(secondDelay + 50);
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(reload).toHaveBeenCalledTimes(2);
    } finally {
        view.unmount();
        jest.useRealTimers();
    }
});

it('does not report an owner-day rejection that settles after unmount', async () => {
    jest.useFakeTimers();
    const initial = new Date('2026-09-01T03:59:59.000Z'),
        delay = ownerNextDateBoundaryDelay(initial, 'America/New_York');
    let now = initial,
        rejectReload!: (reason?: unknown) => void;
    const reload = jest.fn(
            () =>
                new Promise<void>((_resolve, reject) => {
                    rejectReload = reject;
                })
        ),
        report = jest.fn(),
        Harness = () => {
            useOwnerDayRollover('America/New_York', reload, () => now, report);
            return null;
        },
        view = render(<Harness />);
    try {
        now = new Date(initial.getTime() + delay + 50);
        await act(async () => {
            jest.advanceTimersByTime(delay + 50);
            await Promise.resolve();
        });
        view.unmount();
        await act(async () => {
            rejectReload(new Error('late'));
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(report).not.toHaveBeenCalled();
    } finally {
        view.unmount();
        jest.useRealTimers();
    }
});

it('uses the first valid owner instant when Santiago skips midnight', () => {
    expect(
        ownerNextDateBoundaryDelay(
            new Date('2026-09-06T03:59:59.000Z'),
            'America/Santiago'
        )
    ).toBe(1000);
});

it('reveals outcomes at block start and rearms at the schedule boundary', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-09-01T14:59:59.000Z'));
    const value = context();
    try {
        render(
            <MemoryRouter>
                <TodaySchedule
                    context={value}
                    localDate="2026-09-01"
                    onReload={async () => undefined}
                />
            </MemoryRouter>
        );
        expect(
            screen.queryByRole('button', { name: 'Not done: Family dinner' })
        ).not.toBeInTheDocument();
        await act(async () => {
            jest.advanceTimersByTime(1025);
        });
        expect(
            screen.getByRole('button', { name: 'Not done: Family dinner' })
        ).toBeVisible();
        expect(screen.getByTestId('today-schedule-clock')).toHaveAttribute(
            'data-now',
            '2026-09-01T15:00:00.025Z'
        );
        await act(async () => {
            jest.advanceTimersByTime(3600000);
        });
        expect(screen.getByTestId('today-schedule-clock')).toHaveAttribute(
            'data-now',
            '2026-09-01T16:00:00.025Z'
        );
    } finally {
        jest.useRealTimers();
    }
});

it('keeps the Task-10 and Task-19 codemods mutually idempotent', () => {
    const repo = path.resolve(__dirname, '../../../..');
    for (const script of [
        'strengthen-today-optimistic-boundary.js',
        'mount-today-schedule.js',
    ])
        expect(() =>
            execFileSync(
                process.execPath,
                [path.join(repo, 'scripts/life-planner', script), '--check'],
                { stdio: 'pipe' }
            )
        ).not.toThrow();
});
