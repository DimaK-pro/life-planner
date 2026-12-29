import React from 'react';
import {
    act,
    render,
    renderHook,
    screen,
    waitFor,
} from '@testing-library/react';
import { usePlannerMutationContext } from '../usePlannerMutationContext';
import {
    getPlannerContext,
    type PlannerContextScopeLookup,
} from '../../utils/plannerService';
import { getCurrentUser } from '../../utils/userUtils';
import type { PlannerContextEnvelope } from '../../entities/PlannerContext';
import {
    __ownerTimeMetricsForTests,
    __resetOwnerTimeMetricsForTests,
    addOwnerLocalDays,
    addOwnerLocalMonths,
    ownerCalendarRange,
    ownerDateRangeInstants,
    ownerDateStartInstant,
    ownerLocalDate,
    ownerLocalWeekday,
    ownerMinuteOfDay,
    ownerWallTimeToInstant,
} from '../../utils/ownerTime';
jest.mock('../../utils/plannerService');
jest.mock('../../utils/userUtils', () => ({ getCurrentUser: jest.fn() }));
const read = getPlannerContext as jest.MockedFunction<typeof getPlannerContext>,
    owner = getCurrentUser as jest.MockedFunction<typeof getCurrentUser>;
const completeContext = (
    scope?: PlannerContextScopeLookup,
    digit = 'a',
    timezone = 'UTC'
): PlannerContextEnvelope => {
    const today = ownerLocalDate(new Date(), timezone);
    const context: PlannerContextEnvelope = {
        contract_version: 1,
        from: today,
        to: today,
        context_etag: digit.repeat(64),
        etag: `"context:${digit.repeat(64)}"`,
        projects: [],
        goals: [],
        areas: [],
        tasks: [],
        blocks: [],
        virtual_containers: [],
        settings: {
            timezone,
            etag: `"settings:${'b'.repeat(64)}"`,
            life_planner: {
                agreements_note_uid: null,
                weekly_availability: {
                    mon: [],
                    tue: [],
                    wed: [],
                    thu: [],
                    fri: [],
                    sat: [],
                    sun: [],
                },
                default_max_load_minutes: 480,
                today_override: null,
                weekly_rhythm: [],
                active_mode: null,
                area_balance_targets: {},
                goal_cadences: {},
            },
        },
        agreement: null,
        balance: { weeks: [] },
        warnings: [],
    };
    if (scope) {
        const base = {
            uid: scope.uid,
            scope_etag: 'c'.repeat(64),
            archived_at: scope.archived ? '2026-09-01T00:00:00.000Z' : null,
            color: null,
        };
        if (scope.type === 'project')
            context.projects.push({
                ...base,
                name: 'Fixture project',
                description: null,
                priority: 1,
                due_date_at: null,
                area_uid: null,
                goal_uid: null,
                status: 'not_started',
            });
        else if (scope.type === 'goal')
            context.goals.push({
                ...base,
                title: 'Fixture goal',
                why: null,
                horizon: 'year',
                strategy_horizon_years: null,
                target_date: null,
                area_uid: null,
                status: 'active',
            });
        else
            context.areas.push({
                ...base,
                name: 'Fixture area',
                description: null,
            });
    }
    return context;
};
const value = completeContext();
const Host = ({
    target,
}: {
    target?: {
        type: 'project' | 'goal' | 'area';
        uid: string;
        archived: boolean;
    } | null;
}) => {
    const state = usePlannerMutationContext(target);
    return (
        <>
            <output>{state.context ? 'ready' : 'loading'}</output>
            <output data-testid="context-etag">
                {state.context?.context_etag}
            </output>
        </>
    );
};
beforeEach(() => {
    jest.clearAllMocks();
    read.mockReset();
    owner.mockReset();
    owner.mockReturnValue({ uid: 'owner-1', timezone: 'UTC' } as any);
    read.mockImplementation(async (input) =>
        completeContext(input.scope, 'a', owner()?.timezone ?? 'UTC')
    );
});

it('never exposes the previous ready context while a different exact route loads', async () => {
    const first = {
        type: 'project' as const,
        uid: 'nativeFirstScope',
        archived: false,
    };
    const second = {
        type: 'project' as const,
        uid: 'nativeSecondScope',
        archived: true,
    };
    let release!: (context: PlannerContextEnvelope) => void;
    read.mockResolvedValueOnce(
        completeContext(first, '1')
    ).mockImplementationOnce(
        () =>
            new Promise((resolve) => {
                release = resolve;
            })
    );
    const seen: Array<{ uid: string; etag?: string }> = [];
    const hook = renderHook(
        ({ target }) => {
            const state = usePlannerMutationContext(target);
            seen.push({ uid: target.uid, etag: state.context?.context_etag });
            return state;
        },
        { initialProps: { target: first } }
    );
    await waitFor(() =>
        expect(hook.result.current.context?.context_etag).toBe('1'.repeat(64))
    );
    hook.rerender({ target: second });
    expect(
        seen
            .filter((row) => row.uid === second.uid)
            .every((row) => row.etag !== '1'.repeat(64))
    ).toBe(true);
    expect(hook.result.current.context).toBeNull();
    await act(async () => {
        release(completeContext(second, '2'));
    });
    expect(hook.result.current.context?.context_etag).toBe('2'.repeat(64));
});

it.each([null, { uid: 'owner-1' }, { uid: '', timezone: 'UTC' }])(
    'settles a missing owner prerequisite without exposing mutation context: %j',
    async (missing) => {
        owner.mockReturnValue(missing as any);
        const hook = renderHook(() => usePlannerMutationContext());
        await waitFor(() => expect(hook.result.current.loading).toBe(false));
        expect(hook.result.current.context).toBeNull();
        expect(hook.result.current.error).toBe('OWNER_TIMEZONE_REQUIRED');
        expect(hook.result.current.needsReload).toBe(true);
        expect(read).not.toHaveBeenCalled();
    }
);

it('revokes a retained reload callback before it can supersede a new route request', async () => {
    const first = { type: 'area' as const, uid: 'first-area', archived: false };
    const second = { ...first, uid: 'second-area' };
    const hook = renderHook(({ target }) => usePlannerMutationContext(target), {
        initialProps: { target: first },
    });
    await waitFor(() => expect(hook.result.current.context).not.toBeNull());
    const staleReload = hook.result.current.reload;
    let release!: (context: PlannerContextEnvelope) => void;
    read.mockImplementationOnce(
        () =>
            new Promise((resolve) => {
                release = resolve;
            })
    );
    hook.rerender({ target: second });
    await act(async () => {
        await expect(staleReload()).rejects.toThrow(
            'PLANNER_CONTEXT_LOAD_SUPERSEDED'
        );
    });
    expect(read).toHaveBeenCalledTimes(2);
    expect(hook.result.current.context).toBeNull();
    await act(async () => {
        release(completeContext(second, '3'));
    });
    expect(hook.result.current.context?.context_etag).toBe('3'.repeat(64));
});

it.each([
    { uid: 'owner-2', timezone: 'UTC' },
    { uid: 'owner-1', timezone: 'Asia/Kolkata' },
])(
    'masks and reloads ready context when owner identity changes to %j',
    async (nextOwner) => {
        read.mockResolvedValueOnce(completeContext(undefined, '4'));
        const hook = renderHook(() => usePlannerMutationContext());
        await waitFor(() =>
            expect(hook.result.current.context?.context_etag).toBe(
                '4'.repeat(64)
            )
        );
        const oldReload = hook.result.current.reload;
        let release!: (context: PlannerContextEnvelope) => void;
        read.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    release = resolve;
                })
        );
        owner.mockReturnValue(nextOwner as any);
        hook.rerender();
        expect(hook.result.current.context).toBeNull();
        expect(hook.result.current.loading).toBe(true);
        await expect(oldReload()).rejects.toThrow(
            'PLANNER_CONTEXT_LOAD_SUPERSEDED'
        );
        expect(read).toHaveBeenCalledTimes(2);
        await act(async () => {
            release(completeContext(undefined, '5', nextOwner.timezone));
        });
        expect(hook.result.current.context?.context_etag).toBe('5'.repeat(64));
    }
);

it('rejects an in-flight context after a same-owner timezone change and starts a fresh read', async () => {
    const hook = renderHook(() => usePlannerMutationContext());
    await waitFor(() => expect(hook.result.current.context).not.toBeNull());
    let releaseOld!: (context: PlannerContextEnvelope) => void;
    let releaseFresh!: (context: PlannerContextEnvelope) => void;
    read.mockImplementationOnce(
        () =>
            new Promise((resolve) => {
                releaseOld = resolve;
            })
    ).mockImplementationOnce(
        () =>
            new Promise((resolve) => {
                releaseFresh = resolve;
            })
    );
    let pending!: Promise<PlannerContextEnvelope>;
    act(() => {
        pending = hook.result.current.reload();
    });
    const rejected = expect(pending).rejects.toThrow(
        'PLANNER_CONTEXT_OWNER_CHANGED'
    );
    owner.mockReturnValue({ uid: 'owner-1', timezone: 'Asia/Kolkata' } as any);
    await act(async () => {
        releaseOld(value);
        await rejected;
    });
    expect(hook.result.current.context).toBeNull();
    expect(read).toHaveBeenCalledTimes(3);
    await act(async () => {
        releaseFresh(completeContext(undefined, 'a', 'Asia/Kolkata'));
    });
    expect(hook.result.current.context?.settings.timezone).toBe('Asia/Kolkata');
});

it.each([null, { type: 'goal' as const, uid: 'next-goal', archived: false }])(
    'does not expose a previous read error on the next route state: %j',
    async (next) => {
        read.mockRejectedValueOnce(
            new Error('OLD_SCOPE_READ_FAILED')
        ).mockImplementationOnce(() => new Promise(() => undefined));
        const first = {
            type: 'goal' as const,
            uid: 'first-goal',
            archived: false,
        };
        const seen: Array<{
            target: typeof next;
            error: string | null;
            needsReload: boolean;
            loading: boolean;
        }> = [];
        const hook = renderHook(
            ({ target }: { target: typeof next }) => {
                const state = usePlannerMutationContext(target);
                seen.push({
                    target,
                    error: state.error,
                    needsReload: state.needsReload,
                    loading: state.loading,
                });
                return state;
            },
            { initialProps: { target: first } }
        );
        await waitFor(() =>
            expect(hook.result.current.error).toBe('OLD_SCOPE_READ_FAILED')
        );
        hook.rerender({ target: next });
        expect(seen.filter((row) => row.target === next)).toEqual(
            expect.arrayContaining([
                {
                    target: next,
                    error: null,
                    needsReload: false,
                    loading: next !== null,
                },
            ])
        );
        expect(
            seen
                .filter((row) => row.target === next)
                .every(
                    (row) =>
                        row.error === null &&
                        !row.needsReload &&
                        row.loading === (next !== null)
                )
        ).toBe(true);
        expect(hook.result.current.context).toBeNull();
        if (next === null) {
            await expect(hook.result.current.reload()).rejects.toThrow(
                'PLANNER_SCOPE_ROUTE_NOT_READY'
            );
            expect(read).toHaveBeenCalledTimes(1);
        }
    }
);

it.each(['userLoggedIn', 'currentUserChanged', 'storage'])(
    'invalidates ready context on the %s owner notification without a parent rerender',
    async (eventType) => {
        const hook = renderHook(() => usePlannerMutationContext());
        await waitFor(() => expect(hook.result.current.context).not.toBeNull());
        let release!: (context: PlannerContextEnvelope) => void;
        read.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    release = resolve;
                })
        );
        owner.mockReturnValue({ uid: 'new-owner', timezone: 'UTC' } as any);
        act(() => {
            window.dispatchEvent(
                eventType === 'storage'
                    ? new StorageEvent('storage', { key: 'currentUser' })
                    : new CustomEvent(eventType)
            );
        });
        expect(hook.result.current.context).toBeNull();
        expect(read).toHaveBeenCalledTimes(2);
        await act(async () => {
            release(completeContext(undefined, '6'));
        });
        expect(hook.result.current.context?.context_etag).toBe('6'.repeat(64));
    }
);
it('uses an active-only default read and never asks for a fuzzy or unbounded archive', async () => {
    const view = render(<Host />);
    await screen.findByText('ready');
    expect(read).toHaveBeenCalledWith(
        expect.objectContaining({ includeArchived: false })
    );
    expect(read.mock.calls[0][0]).not.toHaveProperty('query');
    expect(read.mock.calls[0][0]).not.toHaveProperty('limit');
    view.unmount();
});
it('hydrates an explicitly archived detail by exact type and UID only', async () => {
    const uid = '00000000-0000-4000-8000-000000000509',
        target = { type: 'project' as const, uid, archived: true },
        view = render(<Host target={target} />);
    await screen.findByText('ready');
    expect(read).toHaveBeenCalledWith(
        expect.objectContaining({ scope: target })
    );
    expect(read.mock.calls[0][0]).not.toHaveProperty('query');
    expect(read.mock.calls[0][0]).not.toHaveProperty('limit');
    view.unmount();
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
});
it('ignores an older active UID response after an archived UID route starts', async () => {
    let resolveActive!: (value: PlannerContextEnvelope) => void,
        resolveArchived!: (value: PlannerContextEnvelope) => void;
    read.mockReset()
        .mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    resolveActive = resolve;
                })
        )
        .mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    resolveArchived = resolve;
                })
        );
    const active = {
            type: 'project' as const,
            uid: '00000000-0000-4000-8000-000000000510',
            archived: false,
        },
        archived = {
            ...active,
            uid: '00000000-0000-4000-8000-000000000511',
            archived: true,
        },
        view = render(<Host target={active} />);
    view.rerender(<Host target={archived} />);
    await act(async () => {
        resolveArchived(completeContext(archived, '7'));
    });
    await screen.findByText('ready');
    await act(async () => {
        resolveActive(completeContext(active, '8'));
    });
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(screen.getByText('ready')).toBeVisible();
    expect(screen.getByTestId('context-etag')).toHaveTextContent(
        '7'.repeat(64)
    );
    view.unmount();
});
it('rejects a late same-timezone response after the authenticated owner changes', async () => {
    let release!: (value: PlannerContextEnvelope) => void;
    read.mockImplementationOnce(
        () =>
            new Promise((resolve) => {
                release = resolve;
            })
    ).mockImplementationOnce(() => new Promise(() => undefined));
    const view = render(<Host />);
    owner.mockReturnValue({ uid: 'owner-2', timezone: 'UTC' } as any);
    await act(async () => {
        release(value);
        await Promise.resolve();
    });
    expect(screen.queryByText('ready')).not.toBeInTheDocument();
    expect(read).toHaveBeenCalledTimes(2);
    view.unmount();
});

it('removes ready CAS context throughout a failed reload and restores it only after a successful retry', async () => {
    const hook = renderHook(() => usePlannerMutationContext());
    await waitFor(() => expect(hook.result.current.context).not.toBeNull());
    let fail!: (reason: Error) => void;
    read.mockImplementationOnce(
        () =>
            new Promise((_resolve, reject) => {
                fail = reject;
            })
    );
    let pending!: Promise<PlannerContextEnvelope>;
    act(() => {
        pending = hook.result.current.reload();
    });
    expect(hook.result.current.context).toBeNull();
    expect(hook.result.current.loading).toBe(true);
    const rejected = expect(pending).rejects.toThrow('READ_FAILED');
    await act(async () => {
        fail(new Error('READ_FAILED'));
        await rejected;
    });
    expect(hook.result.current.context).toBeNull();
    expect(hook.result.current).toEqual(
        expect.objectContaining({
            loading: false,
            error: 'READ_FAILED',
            needsReload: true,
        })
    );
    await act(async () => {
        await hook.result.current.reload();
    });
    expect(hook.result.current).toEqual(
        expect.objectContaining({
            context: value,
            loading: false,
            error: null,
            needsReload: false,
        })
    );
});

it('revokes retained reload callbacks after unmount and does not start a new read', async () => {
    const hook = renderHook(() => usePlannerMutationContext());
    await waitFor(() => expect(hook.result.current.context).not.toBeNull());
    const reload = hook.result.current.reload;
    hook.unmount();
    await expect(reload()).rejects.toThrow('PLANNER_CONTEXT_LOAD_SUPERSEDED');
    expect(read).toHaveBeenCalledTimes(1);
});

const validationTarget: PlannerContextScopeLookup = {
    type: 'project',
    uid: 'nativeValidationProject',
    archived: false,
};
const validLabelBlock: PlannerContextEnvelope['blocks'][number] = {
    uid: 'nativeValidationBlock',
    task_uid: 'nativeValidationTask',
    kind: 'task',
    start_at: '2026-09-08T09:00:00.000Z',
    end_at: '2026-09-08T10:00:00.000Z',
    state: 'scheduled',
    lock_policy: 'protected',
    notification_mode: 'default',
    outcome: null,
    version: 1,
    task: {
        uid: 'nativeValidationTask',
        name: 'Readable scheduled task',
        state: 'open',
        archived_at: null,
        project_uid: null,
        project_inherited_from_task_uid: null,
        goal_uid: null,
        goal_inherited_from_task_uid: null,
        area_uid: null,
        area_inherited_from_task_uid: null,
    },
};
const malformedEnvelopes: Array<
    [string, (context: PlannerContextEnvelope) => unknown]
> = [
    ['null projects collection', (context) => ({ ...context, projects: null })],
    ['non-array tasks collection', (context) => ({ ...context, tasks: {} })],
    [
        'null virtual containers collection',
        (context) => ({ ...context, virtual_containers: null }),
    ],
    [
        'non-array warnings collection',
        (context) => ({ ...context, warnings: {} }),
    ],
    [
        'null Area balance references',
        (context) => ({
            ...context,
            settings: {
                ...context.settings,
                life_planner: {
                    ...context.settings.life_planner,
                    area_balance_targets: null,
                },
            },
        }),
    ],
    [
        'array Goal cadence references',
        (context) => ({
            ...context,
            settings: {
                ...context.settings,
                life_planner: {
                    ...context.settings.life_planner,
                    goal_cadences: [],
                },
            },
        }),
    ],
    [
        'invalid scheduled date label',
        (context) => ({
            ...context,
            blocks: [{ ...validLabelBlock, start_at: 'not-an-instant' }],
        }),
    ],
    [
        'non-text scope name',
        (context) => ({
            ...context,
            projects: [
                { ...context.projects[0], name: { private: 'opaque-object' } },
            ],
        }),
    ],
    [
        'duplicate scope identity',
        (context) => ({
            ...context,
            projects: [...context.projects, ...context.projects],
        }),
    ],
];

it.each([
    ['project', 'projects', 'priority'],
    ['goal', 'goals', 'why'],
    ['area', 'areas', 'description'],
] as const)(
    'rejects a nonprimitive canonical %s field before native detail publication',
    async (type, bucket, field) => {
        const target = { type, uid: 'nativeTypedScope', archived: false };
        const context = completeContext(target);
        const malformed = {
            ...context,
            [bucket]: context[bucket].map((row) => ({
                ...row,
                [field]: { private: 'not-editable-data' },
            })),
        };
        read.mockResolvedValueOnce(malformed as PlannerContextEnvelope);
        const hook = renderHook(() => usePlannerMutationContext(target));
        await waitFor(() => expect(hook.result.current.loading).toBe(false));
        expect(hook.result.current).toEqual(
            expect.objectContaining({
                context: null,
                error: 'PLANNER_CONTEXT_INVALID',
                needsReload: true,
            })
        );
    }
);

it.each(malformedEnvelopes)(
    'fails closed before publishing malformed context: %s',
    async (_name, malformed) => {
        read.mockResolvedValueOnce(
            malformed(
                completeContext(validationTarget)
            ) as PlannerContextEnvelope
        );
        const published: Array<PlannerContextEnvelope> = [];
        const hook = renderHook(() => {
            const state = usePlannerMutationContext(validationTarget);
            if (state.context) published.push(state.context);
            return state;
        });
        await waitFor(() => expect(hook.result.current.loading).toBe(false));
        expect(hook.result.current).toEqual(
            expect.objectContaining({
                context: null,
                error: 'PLANNER_CONTEXT_INVALID',
                needsReload: true,
            })
        );
        expect(published).toEqual([]);
        expect(read).toHaveBeenCalledTimes(1);
        expect(read.mock.calls[0][0]).toEqual(
            expect.objectContaining({ scope: validationTarget })
        );
    }
);

it.each([
    [
        'missing exact UID',
        (context: PlannerContextEnvelope) => ({ ...context, projects: [] }),
    ],
    [
        'wrong scope bucket',
        (context: PlannerContextEnvelope) => ({
            ...context,
            projects: [],
            areas: [
                {
                    uid: validationTarget.uid,
                    name: 'Wrong scope kind',
                    description: null,
                    color: null,
                    archived_at: null,
                    scope_etag: 'c'.repeat(64),
                },
            ],
        }),
    ],
    [
        'archived target in active-only lookup',
        (context: PlannerContextEnvelope) => ({
            ...context,
            projects: [
                {
                    ...context.projects[0],
                    archived_at: '2026-09-01T00:00:00.000Z',
                },
            ],
        }),
    ],
] as const)(
    'rejects a context that cannot identify the requested active scope: %s',
    async (_name, malformed) => {
        read.mockResolvedValueOnce(
            malformed(completeContext(validationTarget))
        );
        const hook = renderHook(() =>
            usePlannerMutationContext(validationTarget)
        );
        await waitFor(() => expect(hook.result.current.loading).toBe(false));
        expect(hook.result.current).toEqual(
            expect.objectContaining({
                context: null,
                error: 'PLANNER_CONTEXT_INVALID',
                needsReload: true,
            })
        );
    }
);

it.each([
    [
        'unsupported contract version',
        (context: PlannerContextEnvelope) => ({
            ...context,
            contract_version: 2,
        }),
    ],
    [
        'noncanonical context hash',
        (context: PlannerContextEnvelope) => ({
            ...context,
            context_etag: 'not-a-seal',
            etag: '"context:not-a-seal"',
        }),
    ],
    [
        'different quoted ETag',
        (context: PlannerContextEnvelope) => ({
            ...context,
            etag: `"context:${'f'.repeat(64)}"`,
        }),
    ],
    [
        'different owner-local date range',
        (context: PlannerContextEnvelope) => ({
            ...context,
            from: addOwnerLocalDays(context.from, -1),
            to: addOwnerLocalDays(context.to, -1),
        }),
    ],
] as const)(
    'rejects context whose request seal differs: %s',
    async (_name, malformed) => {
        read.mockResolvedValueOnce(
            malformed(
                completeContext(validationTarget)
            ) as PlannerContextEnvelope
        );
        const hook = renderHook(() =>
            usePlannerMutationContext(validationTarget)
        );
        await waitFor(() => expect(hook.result.current.loading).toBe(false));
        expect(hook.result.current).toEqual(
            expect.objectContaining({
                context: null,
                error: 'PLANNER_CONTEXT_INVALID',
                needsReload: true,
            })
        );
    }
);

it('recovers from malformed initial context only after an explicit valid exact reload', async () => {
    read.mockResolvedValueOnce({
        ...completeContext(validationTarget),
        projects: null,
    } as unknown as PlannerContextEnvelope);
    const hook = renderHook(() => usePlannerMutationContext(validationTarget));
    await waitFor(() => expect(hook.result.current.loading).toBe(false));
    expect(hook.result.current).toEqual(
        expect.objectContaining({
            context: null,
            error: 'PLANNER_CONTEXT_INVALID',
            needsReload: true,
        })
    );
    await act(async () => {
        await expect(hook.result.current.reload()).resolves.toEqual(
            completeContext(validationTarget)
        );
    });
    expect(hook.result.current).toEqual(
        expect.objectContaining({
            context: completeContext(validationTarget),
            loading: false,
            error: null,
            needsReload: false,
        })
    );
    expect(read).toHaveBeenCalledTimes(2);
    expect(read.mock.calls[1][0]).toEqual(read.mock.calls[0][0]);
});

describe('owner-local time boundaries used by mutation context', () => {
    it('uses the owner calendar date and non-hour offsets independently of the host timezone', () => {
        const instant = new Date('2026-01-01T00:30:00.000Z');
        expect(ownerLocalDate(instant, 'America/Los_Angeles')).toBe(
            '2025-12-31'
        );
        expect(ownerMinuteOfDay(instant, 'America/Los_Angeles')).toBe(
            16 * 60 + 30
        );
        expect(ownerWallTimeToInstant('2026-01-01T00:00', 'Asia/Kolkata')).toBe(
            '2025-12-31T18:30:00.000Z'
        );
        expect(ownerLocalWeekday('2026-01-01')).toBe('thu');
    });
    it('requires an explicit fold choice and preserves 23/25-hour owner days', () => {
        const zone = 'America/New_York';
        expect(() => ownerWallTimeToInstant('2026-03-08T02:30', zone)).toThrow(
            'OWNER_TIME_DST_GAP'
        );
        expect(() => ownerWallTimeToInstant('2026-11-01T01:30', zone)).toThrow(
            'OWNER_TIME_DST_AMBIGUOUS'
        );
        expect(
            ownerWallTimeToInstant('2026-11-01T01:30', zone, 'earlier')
        ).toBe('2026-11-01T05:30:00.000Z');
        expect(ownerWallTimeToInstant('2026-11-01T01:30', zone, 'later')).toBe(
            '2026-11-01T06:30:00.000Z'
        );
        expect(
            ownerDateRangeInstants('2026-03-08', '2026-03-08', zone)
        ).toEqual({
            startAt: '2026-03-08T05:00:00.000Z',
            endAt: '2026-03-09T04:00:00.000Z',
        });
        expect(
            ownerDateRangeInstants('2026-11-01', '2026-11-01', zone)
        ).toEqual({
            startAt: '2026-11-01T04:00:00.000Z',
            endAt: '2026-11-02T05:00:00.000Z',
        });
    });
    it('resolves a half-hour fold and rejects its corresponding gap', () => {
        const zone = 'Australia/Lord_Howe';
        expect(
            ownerWallTimeToInstant('2026-04-05T01:45', zone, 'earlier')
        ).toBe('2026-04-04T14:45:00.000Z');
        expect(ownerWallTimeToInstant('2026-04-05T01:45', zone, 'later')).toBe(
            '2026-04-04T15:15:00.000Z'
        );
        expect(() => ownerWallTimeToInstant('2026-10-04T02:15', zone)).toThrow(
            'OWNER_TIME_DST_GAP'
        );
    });
    it('finds a midnight-gap day start and rejects a wholly skipped date with bounded work', () => {
        expect(ownerDateStartInstant('2018-11-04', 'America/Sao_Paulo')).toBe(
            '2018-11-04T03:00:00.000Z'
        );
        __resetOwnerTimeMetricsForTests();
        expect(() =>
            ownerDateStartInstant('2011-12-30', 'Pacific/Apia')
        ).toThrow('OWNER_DATE_HAS_NO_VALID_START');
        expect(__ownerTimeMetricsForTests().formatCalls).toBeLessThanOrEqual(
            3000
        );
        expect(__ownerTimeMetricsForTests().formatterConstructions).toBe(1);
    });
    it('keeps leap-day/month clamping and owner week starts deterministic', () => {
        expect(addOwnerLocalDays('2024-02-28', 1)).toBe('2024-02-29');
        expect(addOwnerLocalMonths('2024-01-31', 1)).toBe('2024-02-29');
        expect(ownerCalendarRange('week', '2026-09-06', 1)).toEqual({
            from: '2026-08-31',
            to: '2026-09-06',
        });
        expect(ownerCalendarRange('week', '2026-09-06', 0)).toEqual({
            from: '2026-09-06',
            to: '2026-09-12',
        });
        expect(ownerCalendarRange('month', '2024-02-20')).toEqual({
            from: '2024-02-01',
            to: '2024-02-29',
        });
        expect(() =>
            ownerDateRangeInstants('2026-09-02', '2026-09-01', 'UTC')
        ).toThrow('INVALID_LOCAL_DATE_RANGE');
        expect(() => ownerLocalWeekday('2026-02-29')).toThrow(
            'INVALID_LOCAL_DATE'
        );
        expect(() => ownerWallTimeToInstant('2026-09-01T24:00', 'UTC')).toThrow(
            'INVALID_LOCAL_DATE_TIME'
        );
    });
    it('reuses the formatter and performs bounded work for ordinary wall-time conversion', () => {
        __resetOwnerTimeMetricsForTests();
        expect(
            ownerWallTimeToInstant('2026-09-01T09:00', 'America/New_York')
        ).toBe('2026-09-01T13:00:00.000Z');
        expect(
            ownerWallTimeToInstant('2026-09-01T17:00', 'America/New_York')
        ).toBe('2026-09-01T21:00:00.000Z');
        expect(__ownerTimeMetricsForTests().formatCalls).toBeLessThanOrEqual(
            32
        );
        expect(__ownerTimeMetricsForTests().formatterConstructions).toBe(1);
    });
});
