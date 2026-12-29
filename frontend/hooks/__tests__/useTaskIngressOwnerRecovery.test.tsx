import { fetchTaskByUid } from '../../utils/tasksService';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { getCurrentUser } from '../../utils/userUtils';
import { act, renderHook } from '@testing-library/react';
import { useTaskIngressOwnerRecovery } from '../useTaskIngressOwnerRecovery';
import { plannerText } from '../../utils/plannerTranslation';
import { PlannerHttpError } from '../../utils/plannerService';
import {
    TaskStatePostCommitError,
    TaskUpdatePostCommitError,
} from '../../utils/taskPlannerAdapter';
import type { Task } from '../../entities/Task';
const UID = '00000000-0000-4000-8000-000000001016',
    fresh = {
        uid: UID,
        name: 'Canonical',
        status: 'open',
        completed_at: null,
        planner_revision: 8,
    } as Task;
const owners = [
    'Tasks',
    'ProjectDetails',
    'TagDetails',
    'EisenhowerMatrix',
    'ViewDetail',
] as const;
const failures = () =>
    [
        [
            '409',
            new PlannerHttpError(409, 'CONTEXT_CHANGED', 'changed'),
            'conflict',
        ],
        [
            '412',
            new PlannerHttpError(412, 'STALE_VERSION', 'stale'),
            'conflict',
        ],
        [
            'state postcommit',
            new TaskStatePostCommitError(new Error('state effect missing')),
            'committed',
        ],
        [
            'field postcommit',
            new TaskUpdatePostCommitError(new Error('field effect missing')),
            'committed',
        ],
    ] as const;
it.each(
    owners.flatMap((owner) =>
        failures().map((entry) => [owner, ...entry] as const)
    )
)(
    '%s settles %s only after fetch context list publish',
    async (_owner, _label, failure, expected) => {
        const order: string[] = [],
            deps = {
                fetchTask: jest.fn(async () => {
                    order.push('fetch');
                    return fresh;
                }),
                reloadPlannerContext: jest.fn(async () => {
                    order.push('context');
                }),
                reloadList: jest.fn(async () => {
                    order.push('list');
                }),
                publish: jest.fn(() => order.push('publish')),
            },
            { result } = renderHook(() => useTaskIngressOwnerRecovery(deps));
        let outcome: unknown;
        await act(async () => {
            outcome = await result.current.recover(failure, UID);
        });
        expect(outcome).toBe(expected);
        expect(order).toEqual(['fetch', 'context', 'list', 'publish']);
        expect(result.current.disabled).toBe(false);
        expect(result.current.reloadUid).toBeNull();
    }
);
it.each(owners)(
    '%s latches after failed recovery and clears only after one explicit authoritative reload',
    async (owner) => {
        expect(owners).toContain(owner);
        const order: string[] = [],
            reloadList = jest.fn(async () => {
                order.push('list');
                if (reloadList.mock.calls.length === 1)
                    throw new Error('offline');
            }),
            deps = {
                fetchTask: jest.fn(async () => {
                    order.push('fetch');
                    return fresh;
                }),
                reloadPlannerContext: jest.fn(async () => {
                    order.push('context');
                }),
                reloadList,
                publish: jest.fn(() => order.push('publish')),
            },
            { result } = renderHook(() => useTaskIngressOwnerRecovery(deps));
        await act(async () => {
            await expect(
                result.current.recover(
                    new PlannerHttpError(412, 'STALE_VERSION', 'stale'),
                    UID
                )
            ).rejects.toThrow('authoritative reload failed');
        });
        expect(result.current.disabled).toBe(true);
        expect(result.current.reloadUid).toBe(UID);
        expect(deps.publish).not.toHaveBeenCalled();
        await act(async () => {
            await result.current.reload();
        });
        expect(result.current.disabled).toBe(false);
        expect(result.current.reloadUid).toBeNull();
        expect(order).toEqual([
            'fetch',
            'context',
            'list',
            'fetch',
            'context',
            'list',
            'publish',
        ]);
    }
);
it('deduplicates desktop and mobile reload clicks into one owner reload', async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
            release = resolve;
        }),
        reloadList = jest
            .fn()
            .mockRejectedValueOnce(new Error('offline'))
            .mockImplementation(() => pending),
        deps = {
            fetchTask: jest.fn(async () => fresh),
            reloadPlannerContext: jest.fn(async () => undefined),
            reloadList,
            publish: jest.fn(),
        },
        { result } = renderHook(() => useTaskIngressOwnerRecovery(deps));
    await act(async () => {
        await expect(
            result.current.recover(
                new PlannerHttpError(409, 'CONTEXT_CHANGED', 'changed'),
                UID
            )
        ).rejects.toThrow();
    });
    let first!: Promise<void>, second!: Promise<void>;
    act(() => {
        first = result.current.reload();
        second = result.current.reload();
    });
    expect(first).toBe(second);
    expect(deps.fetchTask).toHaveBeenCalledTimes(2);
    release();
    await act(async () => {
        await first;
    });
    expect(deps.publish).toHaveBeenCalledTimes(1);
});

it('never continues owner A recovery through owner B callbacks after a pending canonical read', async () => {
    localStorage.setItem('currentUser', JSON.stringify({ uid: 'owner-a' }));
    let release!: (value: any) => void;
    const old = {
            fetchTask: jest.fn(
                () =>
                    new Promise<any>((resolve) => {
                        release = resolve;
                    })
            ),
            reloadPlannerContext: jest.fn(),
            reloadList: jest.fn(),
            publish: jest.fn(),
        },
        next = {
            fetchTask: jest.fn(),
            reloadPlannerContext: jest.fn(),
            reloadList: jest.fn(),
            publish: jest.fn(),
        };
    let current: any = old;
    const view = renderHook(() => useTaskIngressOwnerRecovery(current));
    let pending!: Promise<any>;
    act(() => {
        pending = view.result.current.recover(
            new PlannerHttpError(409, 'CONTEXT_CHANGED', 'changed'),
            UID
        );
    });
    const rejection = expect(pending).rejects.toThrow(
        'TASK_INGRESS_OWNER_CHANGED'
    );
    localStorage.setItem('currentUser', JSON.stringify({ uid: 'owner-b' }));
    current = next;
    view.rerender();
    await act(async () => {
        release(fresh);
        await rejection;
    });
    expect(next.reloadPlannerContext).not.toHaveBeenCalled();
    expect(next.reloadList).not.toHaveBeenCalled();
    expect(next.publish).not.toHaveBeenCalled();
    expect(old.publish).not.toHaveBeenCalled();
    expect(view.result.current.disabled).toBe(false);
    localStorage.removeItem('currentUser');
});

it('passes captured owner identity into the native recovery read and list callback', async () => {
    localStorage.setItem('currentUser', JSON.stringify({ uid: 'owner-a' }));
    const deps = {
        fetchTask: jest.fn(async () => fresh),
        reloadPlannerContext: jest.fn(async () => undefined),
        reloadList: jest.fn(async () => undefined),
        publish: jest.fn(),
    };
    const view = renderHook(() => useTaskIngressOwnerRecovery(deps));
    try {
        await act(async () => {
            await view.result.current.recover(
                new PlannerHttpError(409, 'CONTEXT_CHANGED', 'changed'),
                UID
            );
        });
        expect(deps.fetchTask).toHaveBeenCalledWith(UID, 'owner-a');
        expect(deps.reloadList).toHaveBeenCalledWith('owner-a');
    } finally {
        localStorage.removeItem('currentUser');
    }
});

// Execute the actual page callback bodies with native read boundaries controlled.
// This preserves their internal publication, which mocking reloadList would hide.
const pageCallback = (
    file: string,
    name: string,
    bindings: Record<string, unknown>
) => {
    const source = ts.createSourceFile(
        file,
        readFileSync(
            resolve(process.cwd(), 'frontend/components', file),
            'utf8'
        ),
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TSX
    );
    let initializer: ts.Expression | undefined;
    const visit = (node: ts.Node) => {
        if (
            ts.isVariableDeclaration(node) &&
            ts.isIdentifier(node.name) &&
            node.name.text === name
        )
            initializer = node.initializer;
        ts.forEachChild(node, visit);
    };
    visit(source);
    if (!initializer) throw new Error(`Missing callback ${name}`);
    const js = ts.transpileModule(
        `const callback=${initializer.getText(source)};`,
        {
            compilerOptions: {
                target: ts.ScriptTarget.ES2022,
                module: ts.ModuleKind.CommonJS,
            },
        }
    ).outputText;
    return new Function(...Object.keys(bindings), `${js};return callback;`)(
        ...Object.values(bindings)
    ) as (...args: any[]) => Promise<void>;
};
const pages = [
    ['Tasks.tsx', 'fetchData'],
    ['Project/ProjectDetails.tsx', 'reloadProjectTaskList'],
    ['Tag/TagDetails.tsx', 'reloadTagTaskList'],
    ['Eisenhower/EisenhowerMatrix.tsx', 'reloadEisenhowerTaskList'],
    ['ViewDetail.tsx', 'fetchViewAndResults'],
] as const;
it.each(pages)(
    '%s blocks internal late list publication after owner changes',
    async (file, name) => {
        localStorage.setItem('currentUser', JSON.stringify({ uid: 'owner-a' }));
        let release!: (value: unknown) => void;
        const body = new Promise<unknown>((r) => {
            release = r;
        });
        const setterNames = [
            'setTasks',
            'setProject',
            'setView',
            'setNotes',
            'setProjects',
            'setGroupedTasks',
            'setUpcomingProjects',
            'setOffset',
            'setHasMore',
            'setTotalCount',
            'setError',
            'setLoading',
            'setIsLoading',
            'setIsLoadingMore',
        ];
        const setters = Object.fromEntries(
            setterNames.map((key) => [key, jest.fn()])
        );
        const fetch = jest.fn(async () => ({
            ok: true,
            status: 200,
            json: async () =>
                file === 'ViewDetail.tsx'
                    ? { uid: 'view-a', search_query: 'Owner A' }
                    : body,
        }));
        const env = {
            ...setters,
            getCurrentUser,
            getApiPath: (path: string) => path,
            getDefaultHeaders: () => ({}),
            PlannerHttpError,
            fetch,
            fetchProjectBySlug: jest.fn(() => body),
            uid: 'view-a',
            uidSlug: 'project-a',
            tag: { name: 'Owner A' },
            library: file === 'Tasks.tsx',
            query: new URLSearchParams('status=all'),
            isMobile: false,
            offset: 0,
            limit: 20,
            navigate: jest.fn(),
            searchUniversal: jest.fn(() => body),
        };
        const bindings = {
            ...env,
            readScopeDetailJson:
                file === 'Project/ProjectDetails.tsx'
                    ? pageCallback(file, 'readScopeDetailJson', env)
                    : undefined,
        };
        const callback = pageCallback(file, name, bindings);
        const pending =
            name === 'fetchData' || name === 'fetchViewAndResults'
                ? callback(true, {
                      throwOnFailure: true,
                      expectedOwnerUid: 'owner-a',
                  })
                : callback('owner-a');
        const rejection = expect(pending).rejects.toThrow(
            'TASK_INGRESS_OWNER_CHANGED'
        );
        for (let i = 0; i < 5; i++) await Promise.resolve();
        Object.values(setters).forEach((setter) => setter.mockClear());
        localStorage.setItem('currentUser', JSON.stringify({ uid: 'owner-b' }));
        release({
            uid: 'project-a',
            tasks: [fresh],
            results: [{ ...fresh, type: 'Task' }],
        });
        try {
            await rejection;
            for (const setter of Object.values(setters))
                expect(setter).not.toHaveBeenCalled();
            expect(env.navigate).not.toHaveBeenCalled();
        } finally {
            localStorage.removeItem('currentUser');
        }
    }
);

it('keeps native Task recovery 401 local without scheduling a hard redirect', async () => {
    const originalFetch = global.fetch;
    localStorage.setItem('currentUser', JSON.stringify({ uid: 'owner-a' }));
    jest.useFakeTimers();
    global.fetch = jest.fn(
        async () =>
            ({
                ok: false,
                status: 401,
                json: async () => ({ error: 'Authentication required' }),
            }) as Response
    );
    const deps = {
            fetchTask: fetchTaskByUid,
            reloadPlannerContext: jest.fn(),
            reloadList: jest.fn(),
            publish: jest.fn(),
        },
        view = renderHook(() => useTaskIngressOwnerRecovery(deps));
    try {
        await act(async () => {
            await expect(
                view.result.current.recover(
                    new PlannerHttpError(409, 'CONTEXT_CHANGED', 'changed'),
                    UID
                )
            ).rejects.toMatchObject({
                cause: { status: 401, code: 'AUTHENTICATION_REQUIRED' },
            });
        });
        expect(deps.reloadPlannerContext).not.toHaveBeenCalled();
        expect(deps.publish).not.toHaveBeenCalled();
        expect(jest.getTimerCount()).toBe(0);
        expect(view.result.current.reloadUid).toBe(UID);
    } finally {
        view.unmount();
        global.fetch = originalFetch;
        localStorage.removeItem('currentUser');
        jest.useRealTimers();
    }
});
it('keeps Project recovery 401 local and never calls the redirecting legacy reader', async () => {
    localStorage.setItem('currentUser', JSON.stringify({ uid: 'owner-a' }));
    jest.useFakeTimers();
    const env = {
        getCurrentUser,
        getApiPath: (path: string) => path,
        getDefaultHeaders: () => ({}),
        PlannerHttpError,
        fetch: jest.fn(async () => ({ ok: false, status: 401 })),
        uidSlug: 'project-a',
        plannerText,
        fetchProjectBySlug: jest.fn(),
        setProject: jest.fn(),
        setTasks: jest.fn(),
    };
    const readScopeDetailJson = pageCallback(
            'Project/ProjectDetails.tsx',
            'readScopeDetailJson',
            env
        ),
        reload = pageCallback(
            'Project/ProjectDetails.tsx',
            'reloadProjectTaskList',
            { ...env, readScopeDetailJson }
        );
    try {
        await expect(reload('owner-a')).rejects.toMatchObject({
            status: 401,
            code: 'SCOPE_REFETCH_FAILED',
        });
        expect(env.fetchProjectBySlug).not.toHaveBeenCalled();
        expect(env.setTasks).not.toHaveBeenCalled();
        expect(env.setProject).not.toHaveBeenCalled();
        expect(jest.getTimerCount()).toBe(0);
    } finally {
        localStorage.removeItem('currentUser');
        jest.useRealTimers();
    }
});
