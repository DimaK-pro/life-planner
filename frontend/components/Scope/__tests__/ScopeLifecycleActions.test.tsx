import PreparedScopeRequestHost, {
    __resetPreparedScopeRequestsForTests,
} from '../../Planner/PreparedScopeRequestHost';
import React from 'react';
import PriorityDropdown from '../../Shared/PriorityDropdown';
import type { Project } from '../../../entities/Project';
import { waitFor } from '@testing-library/react';
import ProjectDetails from '../../Project/ProjectDetails';
import GoalDetails from '../../Goal/GoalDetails';
import AreaDetails from '../../Area/AreaDetails';
import { useStore } from '../../../store/useStore';
import { addOwnerLocalDays, ownerLocalDate } from '../../../utils/ownerTime';

jest.mock('../../Shared/MarkdownRenderer', () => ({
    __esModule: true,
    default: () => null,
}));
jest.mock('../../../i18n', () => ({
    __esModule: true,
    default: { language: 'en', t: (key: string) => key },
}));
jest.mock('react-i18next', () => {
    const t = (key: string, fallback: unknown) =>
        typeof fallback === 'string' ? fallback : key;
    return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
jest.mock('../../Shared/ToastContext', () => ({
    useToast: () => ({
        showSuccessToast: jest.fn(),
        showErrorToast: jest.fn(),
    }),
}));
jest.mock('../../AI/ProjectAIInsights', () => ({
    __esModule: true,
    default: jest.requireActual('react').forwardRef(() => null),
}));
jest.mock('../../Project/ProjectInsightsPanel', () => ({
    __esModule: true,
    default: () => null,
}));
jest.mock('../../Project/ProjectModal', () => ({
    __esModule: true,
    default: () => null,
}));
jest.mock('../../Project/BannerEditModal', () => ({
    __esModule: true,
    default: () => null,
}));
jest.mock('../../Project/ProjectShareModal', () => ({
    __esModule: true,
    default: () => null,
}));
jest.mock('../../Note/NoteModal', () => ({
    __esModule: true,
    default: () => null,
}));
jest.mock('../../Area/AreaModal', () => ({
    __esModule: true,
    default: () => null,
}));
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
    MemoryRouter,
    UNSAFE_NavigationContext,
    Route,
    Routes,
    useLocation,
    useNavigate,
} from 'react-router-dom';
import { deserialize, serialize } from 'v8';
import ScopeLifecycleActions from '../ScopeLifecycleActions';
import ScopeBlockerList from '../ScopeBlockerList';
import type {
    PlannerContextEnvelope,
    PlannerProjectScope,
} from '../../../entities/PlannerContext';
import * as planner from '../../../utils/plannerService';

jest.mock('../../../utils/plannerService', () => ({
    ...jest.requireActual('../../../utils/plannerService'),
    previewPlannerChanges: jest.fn(),
    applyPlannerChanges: jest.fn(),
    getPlannerContext: jest.fn(),
}));
const preview = planner.previewPlannerChanges as jest.MockedFunction<
    typeof planner.previewPlannerChanges
>;
const apply = planner.applyPlannerChanges as jest.MockedFunction<
    typeof planner.applyPlannerChanges
>;
const read = planner.getPlannerContext as jest.MockedFunction<
    typeof planner.getPlannerContext
>;
const requestId = '00000000-0000-4000-8000-00000000050a';
const uid = 'opaqueNativeProject01',
    etag = 'b'.repeat(64),
    terminalEtag = 'c'.repeat(64);
const previewValue: planner.PlannerPreview = {
    summary: { operation_count: 1, effect_count: 1 },
    preview_hash: '1'.repeat(64),
    impact_hash: null,
    normalized_effects: [],
    protected_options: {},
};
const row = (
    fields: Partial<PlannerProjectScope> = {}
): PlannerProjectScope => ({
    uid,
    name: 'Project',
    description: null,
    priority: null,
    due_date_at: null,
    area_uid: null,
    goal_uid: null,
    color: null,
    status: 'not_started',
    archived_at: '2026-09-08T12:00:00.000Z',
    scope_etag: terminalEtag,
    ...fields,
});
const context = (scope = row(), timezone = 'UTC'): PlannerContextEnvelope => {
    const today = ownerLocalDate(new Date(), timezone);
    return {
        contract_version: 1,
        from: today,
        to: today,
        context_etag: 'd'.repeat(64),
        etag: `"context:${'d'.repeat(64)}"`,
        projects: [scope],
        areas: [],
        goals: [],
        tasks: [],
        blocks: [],
        virtual_containers: [],
        settings: {
            timezone,
            life_planner: { area_balance_targets: {}, goal_cadences: {} },
        },
        warnings: [],
    } as unknown as PlannerContextEnvelope;
};
const receipt = (): planner.PlannerApplyResult => ({
    contract_version: 1,
    request_id: requestId,
    context_etag: null,
    effects: [
        {
            type: 'scope_lifecycle',
            target_type: 'project',
            uid,
            expected_etag: etag,
            before: { uid, archived_at: null },
            after: { ...row(), etag: terminalEtag },
        },
    ],
});
let ownerSequence = 0;
beforeAll(() => {
    globalThis.structuredClone = (value) => deserialize(serialize(value));
});
beforeEach(() => {
    __resetPreparedScopeRequestsForTests();
    jest.restoreAllMocks();
    jest.clearAllMocks();
    preview.mockReset();
    apply.mockReset();
    read.mockReset().mockResolvedValue(context());
    preview.mockResolvedValue(previewValue);
    localStorage.setItem(
        'currentUser',
        JSON.stringify({
            uid: `scope-owner-${++ownerSequence}`,
            timezone: 'UTC',
        })
    );
    jest.spyOn(crypto, 'randomUUID').mockReturnValue(requestId);
});

const LifecycleTestBoundary = ({ children }: { children: React.ReactNode }) => {
    const labels: Record<string, string> = {};
    const collect = (nodes: React.ReactNode) =>
        React.Children.forEach(nodes, (node) => {
            if (React.isValidElement<any>(node)) {
                Object.assign(
                    labels,
                    node.props.labels ?? node.props.impactLabels ?? {}
                );
                collect(node.props.children);
            }
        });
    collect(children);
    return (
        <>
            <PreparedScopeRequestHost labels={labels} />
            {children}
        </>
    );
};

const mount = (
    props: Partial<React.ComponentProps<typeof ScopeLifecycleActions>> = {}
) =>
    render(
        <MemoryRouter>
            <LifecycleTestBoundary>
                <ScopeLifecycleActions
                    scopeType="project"
                    uid={uid}
                    scopeEtag={etag}
                    archivedAt={null}
                    labels={{}}
                    onCommitted={jest.fn()}
                    onStale={jest.fn()}
                    {...props}
                />
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
const click = async (name: string) => {
    await act(async () => {
        await userEvent.click(screen.getByRole('button', { name }));
    });
};

it('explains a non-empty Area without a cascade button', async () => {
    preview.mockRejectedValue(
        new planner.PlannerHttpError(422, 'SCOPE_NOT_EMPTY', 'not empty', {
            child_scope_uids: ['00000000-0000-4000-8000-000000000501'],
            task_uids: ['00000000-0000-4000-8000-000000000502'],
            block_uids: ['00000000-0000-4000-8000-000000000503'],
            settings_paths: ['$.weekly_rhythm[0]'],
        })
    );
    render(
        <MemoryRouter>
            <LifecycleTestBoundary>
                <ScopeLifecycleActions
                    scopeType="area"
                    uid="00000000-0000-4000-8000-000000000504"
                    scopeEtag={'a'.repeat(64)}
                    archivedAt={null}
                    labels={{
                        '00000000-0000-4000-8000-000000000501': 'Dance project',
                        '00000000-0000-4000-8000-000000000502': 'Book studio',
                        '00000000-0000-4000-8000-000000000503':
                            'Practice · locked',
                        '$.weekly_rhythm[0]': 'Tuesday rhythm',
                    }}
                    onCommitted={jest.fn()}
                    onStale={jest.fn()}
                />
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    await click('Archive area');
    for (const label of [
        'Dance project',
        'Book studio',
        'Practice · locked',
        'Tuesday rhythm',
    ])
        expect(screen.getByText(label)).toBeVisible();
    expect(
        screen.queryByRole('button', { name: /archive everything/i })
    ).not.toBeInTheDocument();
    expect(apply).not.toHaveBeenCalled();
});

it('reloads the canonical scope on a stale preview and never applies the old ETag', async () => {
    const onStale = jest.fn().mockResolvedValue(undefined);
    preview.mockRejectedValueOnce(
        new planner.PlannerHttpError(412, 'STALE_VERSION', 'stale')
    );
    mount({ onStale });
    await click('Archive project');
    expect(onStale).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alert')).toHaveTextContent(
        'Planner data changed; review the reloaded scope.'
    );
    expect(apply).not.toHaveBeenCalled();
});
it('renders UID-only query-context block blockers as safe Calendar guidance', () => {
    const hidden = '00000000-0000-4000-8000-000000000506';
    render(
        <ScopeBlockerList
            blockers={{
                child_scope_uids: [],
                task_uids: [],
                block_uids: [hidden],
                settings_paths: [],
            }}
            labels={{}}
        />
    );
    expect(
        screen.getByText('Scheduled block 1 of 1 · review Calendar')
    ).toBeVisible();
    expect(screen.queryByText(hidden)).not.toBeInTheDocument();
});
it('treats Apply SCOPE_NOT_EMPTY as definitive without stale reload and requires a new preview', async () => {
    const onStale = jest.fn().mockResolvedValue(undefined),
        blockers = {
            child_scope_uids: [],
            task_uids: ['freshTask'],
            block_uids: [],
            settings_paths: [],
        };
    apply.mockRejectedValueOnce(
        new planner.PlannerHttpError(
            422,
            'SCOPE_NOT_EMPTY',
            'now blocked',
            blockers
        )
    );
    mount({ onStale, labels: { freshTask: 'Fresh open task' } });
    await click('Archive project');
    await click('Apply changes');
    expect(screen.getByText('Fresh open task')).toBeVisible();
    expect(onStale).not.toHaveBeenCalled();
    expect(apply).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(
        screen.queryByRole('button', { name: 'Apply changes' })
    ).not.toBeInTheDocument();
    await click('Archive project');
    expect(screen.getByRole('dialog')).toBeVisible();
    expect(apply).toHaveBeenCalledTimes(1);
});
it('coalesces same-turn scope preview and Apply and publishes a canonical exact archived lookup', async () => {
    let finishPreview!: (value: planner.PlannerPreview) => void,
        finishApply!: (value: planner.PlannerApplyResult) => void;
    preview.mockReturnValueOnce(
        new Promise((resolve) => {
            finishPreview = resolve;
        })
    );
    apply.mockReturnValueOnce(
        new Promise((resolve) => {
            finishApply = resolve;
        })
    );
    const committed = jest.fn().mockResolvedValue(undefined);
    mount({ onCommitted: committed });
    const trigger = screen.getByRole('button', { name: 'Archive project' });
    act(() => {
        trigger.click();
        trigger.click();
    });
    expect(preview).toHaveBeenCalledTimes(1);
    await act(async () => {
        finishPreview(previewValue);
    });
    const confirm = screen.getByRole('button', { name: 'Apply changes' });
    act(() => {
        confirm.click();
        confirm.click();
    });
    expect(apply).toHaveBeenCalledTimes(1);
    await act(async () => {
        finishApply(receipt());
    });
    expect(read).toHaveBeenCalledWith(
        expect.objectContaining({
            scope: { type: 'project', uid, archived: true },
        })
    );
    expect(committed).toHaveBeenCalledWith(row(), etag, context());
});

it('retains the frozen target, ETag, protected choices and key across refresh and recovery-host transfer', async () => {
    const protectedUid = '00000000-0000-4000-8000-00000000050b';
    preview.mockResolvedValue({
        ...previewValue,
        impact_hash: 'e'.repeat(64),
        protected_options: {
            [protectedUid]: {
                expected_version: 2,
                choices: ['keep', 'cancel'],
            },
        },
    });
    apply
        .mockRejectedValueOnce(new Error('response lost'))
        .mockResolvedValueOnce(receipt());
    const sourceCommitted = jest.fn(),
        recoveryCommitted = jest.fn();
    const Host = ({
        source,
        changed = false,
    }: {
        source: boolean;
        changed?: boolean;
    }) => (
        <MemoryRouter>
            <LifecycleTestBoundary>
                {source && (
                    <ScopeLifecycleActions
                        scopeType="project"
                        uid={uid}
                        scopeEtag={changed ? 'f'.repeat(64) : etag}
                        archivedAt={changed ? '2026-09-08T13:00:00.000Z' : null}
                        labels={{ [protectedUid]: 'Practice · protected' }}
                        onCommitted={sourceCommitted}
                        onStale={jest.fn()}
                    />
                )}
                <ScopeLifecycleActions
                    recoveryOnly
                    scopeType="project"
                    uid={uid}
                    scopeEtag=""
                    archivedAt={null}
                    labels={{}}
                    onCommitted={recoveryCommitted}
                    onStale={jest.fn()}
                />
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    const view = render(<Host source />);
    await click('Archive project');
    expect(
        screen.getByRole('button', { name: 'Apply changes' })
    ).toBeDisabled();
    await act(async () => {
        await userEvent.click(
            screen.getByLabelText('Cancel Practice · protected')
        );
    });
    await click('Apply changes');
    const dispatched = apply.mock.calls[0][0];
    view.rerender(<Host source changed />);
    expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled();
    view.rerender(<Host source={false} />);
    expect(screen.getByRole('dialog')).toBeVisible();
    expect(
        screen.queryByRole('button', { name: 'Archive project' })
    ).not.toBeInTheDocument();
    await click('Apply changes');
    expect(apply.mock.calls[1][0]).toEqual(dispatched);
    expect(apply.mock.calls[1][0].changes).toBe(dispatched.changes);
    expect(apply.mock.calls[1][0].protectedChoices).toEqual({
        [protectedUid]: 'cancel',
    });
    expect(preview).toHaveBeenCalledTimes(1);
    expect(sourceCommitted).not.toHaveBeenCalled();
    await click('Reload planner data');
    expect(recoveryCommitted).toHaveBeenCalledWith(row(), etag, context());
});

it('keeps the portalled exact retry reachable while blocking fresh scopes, create and navigation until settlement', async () => {
    apply
        .mockRejectedValueOnce(new Error('response lost'))
        .mockResolvedValueOnce(receipt());
    const create = jest.fn(),
        committed = jest.fn();
    const Host = () => {
        const navigate = useNavigate(),
            location = useLocation();
        return (
            <>
                <output>{location.pathname}</output>
                <button
                    type="button"
                    onClick={() => {
                        create();
                        navigate('/today');
                    }}
                >
                    Create project
                </button>
                <div
                    data-testid="clipped"
                    style={{
                        transform: 'translateY(10px)',
                        overflow: 'hidden',
                    }}
                >
                    <ScopeLifecycleActions
                        scopeType="project"
                        uid={uid}
                        scopeEtag={etag}
                        archivedAt={null}
                        labels={{}}
                        onStale={jest.fn()}
                        onCommitted={committed}
                        onSettled={() => navigate('/today')}
                    />
                </div>
                <ScopeLifecycleActions
                    scopeType="area"
                    uid={uid}
                    scopeEtag={etag}
                    archivedAt={null}
                    labels={{}}
                    onStale={jest.fn()}
                    onCommitted={jest.fn()}
                />
            </>
        );
    };
    const { container } = render(
        <MemoryRouter initialEntries={['/project/' + uid]}>
            <LifecycleTestBoundary>
                <Host />
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    await click('Archive project');
    expect(container).not.toContainElement(screen.getByRole('dialog'));
    await click('Apply changes');
    screen.getByTestId('clipped').style.display = 'none';
    expect(screen.getByRole('dialog')).toBeVisible();
    await click('Create project');
    await click('Archive area');
    expect(create).not.toHaveBeenCalled();
    expect(preview).toHaveBeenCalledTimes(1);
    expect(screen.getByText('/project/' + uid)).toBeVisible();
    let allowed = true;
    act(() => {
        allowed = window.dispatchEvent(
            new Event('beforeunload', { cancelable: true })
        );
    });
    expect(allowed).toBe(false);
    await click('Apply changes');
    expect(committed).toHaveBeenCalledTimes(1);
    expect(screen.getByText('/today')).toBeVisible();
    expect(
        window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
    ).toBe(true);
});

it('memoizes a committed receipt and reconciles a changed canonical scope with reads only without ordering hashes', async () => {
    const changed = row({
            scope_etag: 'f'.repeat(64),
            name: 'Changed after commit',
            archived_at: null,
        }),
        snapshot = context(changed),
        committed = jest.fn();
    apply.mockResolvedValue(receipt());
    read.mockRejectedValueOnce(new Error('read unavailable'))
        .mockRejectedValueOnce(new Error('still unavailable'))
        .mockResolvedValueOnce(snapshot);
    const Host = ({ currentEtag }: { currentEtag: string }) => (
        <MemoryRouter>
            <LifecycleTestBoundary>
                <ScopeLifecycleActions
                    scopeType="project"
                    uid={uid}
                    scopeEtag={currentEtag}
                    archivedAt={null}
                    labels={{}}
                    onCommitted={committed}
                    onStale={jest.fn()}
                />
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    const view = render(<Host currentEtag={etag} />);
    await click('Archive project');
    await click('Apply changes');
    expect(screen.getByRole('alert')).toHaveTextContent('committed');
    expect(
        screen.queryByRole('button', { name: 'Apply changes' })
    ).not.toBeInTheDocument();
    view.rerender(<Host currentEtag={'e'.repeat(64)} />);
    await click('Reload planner data');
    expect(committed).toHaveBeenCalledWith(changed, 'e'.repeat(64), snapshot);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(3);
    expect(preview).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
});

it('restores the activating scope control after native disabled-button focus loss during preview', async () => {
    let finish!: (value: planner.PlannerPreview) => void;
    preview.mockReturnValueOnce(
        new Promise((resolve) => {
            finish = resolve;
        })
    );
    mount();
    const trigger = screen.getByRole('button', { name: 'Archive project' });
    await click('Archive project');
    expect(trigger).toBeDisabled();
    document.body.tabIndex = -1;
    document.body.focus();
    document.body.removeAttribute('tabindex');
    await act(async () => {
        finish(previewValue);
    });
    await click('Back');
    expect(trigger).toBeEnabled();
    expect(trigger).toHaveFocus();
});

it.each(['preview', 'apply', 'read'] as const)(
    'does not publish or start a later stage after owner loss during %s',
    async (stage) => {
        let finish!: (value: any) => void;
        const pending = new Promise<any>((resolve) => {
            finish = resolve;
        });
        if (stage === 'preview') preview.mockReturnValueOnce(pending);
        else if (String(stage) === 'apply') apply.mockReturnValueOnce(pending);
        else {
            apply.mockResolvedValue(receipt());
            read.mockReturnValueOnce(pending);
        }
        const committed = jest.fn(),
            stale = jest.fn();
        mount({ onCommitted: committed, onStale: stale });
        await click('Archive project');
        if (stage !== 'preview') await click('Apply changes');
        localStorage.setItem(
            'currentUser',
            JSON.stringify({
                uid: 'replacement-' + ownerSequence,
                timezone: 'UTC',
            })
        );
        await act(async () => {
            finish(
                stage === 'preview'
                    ? previewValue
                    : String(stage) === 'apply'
                      ? receipt()
                      : context()
            );
        });
        expect(committed).not.toHaveBeenCalled();
        expect(stale).not.toHaveBeenCalled();
        expect(apply).toHaveBeenCalledTimes(stage === 'preview' ? 0 : 1);
        expect(read).toHaveBeenCalledTimes(stage === 'read' ? 1 : 0);
    }
);

it.each(['read'] as const)(
    'retains a %s 401 through same-owner sign in before Login navigation',
    async (stage) => {
        const original = JSON.parse(localStorage.getItem('currentUser')!),
            committed = jest.fn();
        if (String(stage) === 'apply')
            apply
                .mockRejectedValueOnce(
                    new planner.PlannerHttpError(
                        401,
                        'AUTH_REQUIRED',
                        'Sign in required'
                    )
                )
                .mockResolvedValueOnce(receipt());
        else {
            apply.mockResolvedValue(receipt());
            read.mockRejectedValueOnce(
                new planner.PlannerHttpError(
                    401,
                    'AUTH_REQUIRED',
                    'Sign in required'
                )
            ).mockRejectedValueOnce(
                new planner.PlannerHttpError(
                    401,
                    'AUTH_REQUIRED',
                    'Sign in required'
                )
            );
        }
        const Login = () => {
            const navigate = useNavigate();
            return (
                <button
                    type="button"
                    onClick={() => {
                        localStorage.setItem(
                            'currentUser',
                            JSON.stringify(original)
                        );
                        window.dispatchEvent(
                            new CustomEvent('userLoggedIn', {
                                detail: original,
                            })
                        );
                        navigate('/today');
                    }}
                >
                    Complete sign in
                </button>
            );
        };
        render(
            <MemoryRouter initialEntries={['/project/' + uid]}>
                <LifecycleTestBoundary>
                    <Routes>
                        <Route
                            path="/project/:uid"
                            element={
                                <ScopeLifecycleActions
                                    scopeType="project"
                                    uid={uid}
                                    scopeEtag={etag}
                                    archivedAt={null}
                                    labels={{}}
                                    onCommitted={committed}
                                    onStale={jest.fn()}
                                />
                            }
                        />
                        <Route path="/login" element={<Login />} />
                        <Route
                            path="/today"
                            element={<p>Unexpected Today departure</p>}
                        />
                    </Routes>
                </LifecycleTestBoundary>
            </MemoryRouter>
        );
        await click('Archive project');
        await click('Apply changes');
        await click('Sign in to retry');
        await click('Complete sign in');
        expect(
            screen.queryByText('Unexpected Today departure')
        ).not.toBeInTheDocument();
        await click(
            String(stage) === 'apply' ? 'Apply changes' : 'Reload planner data'
        );
        expect(committed).toHaveBeenCalledTimes(1);
        expect(preview).toHaveBeenCalledTimes(1);
        expect(apply).toHaveBeenCalledTimes(String(stage) === 'apply' ? 2 : 1);
    }
);

it('does not classify a malformed successful receipt as a known commit and permits only its exact retry', async () => {
    apply
        .mockResolvedValueOnce({
            ...receipt(),
            request_id: '00000000-0000-4000-8000-00000000050c',
        })
        .mockResolvedValueOnce(receipt());
    const committed = jest.fn();
    mount({ onCommitted: committed });
    await click('Archive project');
    await click('Apply changes');
    expect(read).not.toHaveBeenCalled();
    expect(committed).not.toHaveBeenCalled();
    const dispatched = apply.mock.calls[0][0];
    await click('Apply changes');
    expect(apply.mock.calls[1][0]).toEqual(dispatched);
    expect(committed).toHaveBeenCalledTimes(1);
});

it('treats a definitive 422 refusal as unapplied even when blocker details are malformed', async () => {
    const stale = jest.fn().mockResolvedValue(undefined);
    apply.mockRejectedValueOnce(
        new planner.PlannerHttpError(422, 'SCOPE_NOT_EMPTY', 'blocked', {
            task_uids: 'invalid',
        })
    );
    mount({ onStale: stale });
    await click('Archive project');
    await click('Apply changes');
    expect(stale).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(
        screen.getByRole('button', { name: 'Archive project' })
    ).toBeEnabled();
    expect(
        window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
    ).toBe(true);
    expect(apply).toHaveBeenCalledTimes(1);
});

it.each(['conflict'] as const)(
    'keeps a definitive %s refusal locked until an explicit failed reload succeeds',
    async (kind) => {
        const stale = jest
            .fn()
            .mockRejectedValueOnce(new Error('reload unavailable'))
            .mockResolvedValueOnce(undefined);
        const error =
            String(kind) === 'scope'
                ? new planner.PlannerHttpError(
                      422,
                      'SCOPE_NOT_EMPTY',
                      'blocked',
                      {
                          child_scope_uids: [],
                          task_uids: ['blockingTask'],
                          block_uids: [],
                          settings_paths: [],
                      }
                  )
                : new planner.PlannerHttpError(412, 'STALE_VERSION', 'changed');
        apply.mockRejectedValueOnce(error);
        mount({ onStale: stale });
        await click('Archive project');
        await click('Apply changes');
        expect(
            screen.queryByRole('button', { name: 'Apply changes' })
        ).not.toBeInTheDocument();
        expect(
            screen.getByRole('button', { name: 'Archive project' })
        ).toBeDisabled();
        const reload = screen.getByRole('button', {
            name: 'Reload planner data',
        });
        await act(async () => {
            reload.click();
            reload.click();
        });
        expect(stale).toHaveBeenCalledTimes(2);
        expect(apply).toHaveBeenCalledTimes(1);
        expect(
            screen.getByRole('button', { name: 'Archive project' })
        ).toBeEnabled();
        expect(
            screen.queryByText(/reload unavailable/)
        ).not.toBeInTheDocument();
    }
);

describe('scope lifecycle on the real detail pages', () => {
    const unrelated = {
        id: 98,
        uid: 'unrelatedScope98',
        name: 'Unrelated scope',
        title: 'Unrelated scope',
        status: 'active',
        horizon: 'season',
        scope_etag: '9'.repeat(64),
    };
    const response = (value: unknown, status = 200): Response =>
        ({
            ok: status >= 200 && status < 300,
            status,
            json: async () => value,
            text: async () => JSON.stringify(value),
            headers: { get: () => null },
        }) as unknown as Response;
    beforeEach(() => {
        const state = useStore.getState();
        useStore.setState({
            projectsStore: {
                ...state.projectsStore,
                projects: [unrelated] as any,
                hasLoaded: true,
                isLoading: false,
                currentProject: null,
            },
            goalsStore: {
                ...state.goalsStore,
                goals: [unrelated] as any,
                hasLoaded: true,
                isLoading: false,
            },
            areasStore: {
                ...state.areasStore,
                areas: [unrelated] as any,
                hasLoaded: true,
                isLoading: false,
            },
            tasksStore: { ...state.tasksStore, tasks: [] },
            userSettingsStore: {
                ...state.userSettingsStore,
                aiAssistantEnabled: false,
                templatesEnabled: false,
            },
        });
    });
    it.each([
        ['project', 'unknown', 'error', 'archive'],
        ['project', 'committed', 'loading', 'reactivate'],
        ['goal', 'unknown', 'loading', 'archive'],
        ['goal', 'committed', 'error', 'reactivate'],
        ['area', 'unknown', 'error', 'archive'],
        ['area', 'committed', 'loading', 'reactivate'],
    ] as const)(
        'recovers %s %s from its %s page for %s without another write',
        async (type, outcome, initialPage, intent) => {
            const targetUid = `native${type}12345`,
                bucket =
                    type === 'project'
                        ? 'projects'
                        : type === 'goal'
                          ? 'goals'
                          : 'areas';
            const archived = '2026-09-08T12:00:00.000Z';
            const before = {
                uid: targetUid,
                archived_at: intent === 'reactivate' ? archived : null,
                scope_etag: etag,
            };
            const canonical: any = {
                ...before,
                archived_at: intent === 'archive' ? archived : null,
                scope_etag: terminalEtag,
                ...(type === 'goal'
                    ? {
                          title: 'Recovered canonical goal',
                          why: null,
                          horizon: 'season',
                          strategy_horizon_years: null,
                          target_date: null,
                          area_uid: null,
                          color: null,
                          status: 'active',
                      }
                    : type === 'project'
                      ? {
                            name: 'Recovered canonical project',
                            description: null,
                            priority: null,
                            due_date_at: null,
                            area_uid: null,
                            goal_uid: null,
                            color: null,
                            status: 'not_started',
                        }
                      : {
                            name: 'Recovered canonical area',
                            description: null,
                            color: null,
                        }),
            };
            const canonicalContext = {
                ...context(),
                projects: [],
                goals: [],
                areas: [],
                [bucket]: [canonical],
            } as PlannerContextEnvelope;
            const result: planner.PlannerApplyResult = {
                contract_version: 1,
                request_id: requestId,
                context_etag: null,
                effects: [
                    {
                        type: 'scope_lifecycle',
                        target_type: type,
                        uid: targetUid,
                        expected_etag: etag,
                        before,
                        after: { ...canonical, etag: terminalEtag },
                    },
                ],
            };
            read.mockReset();
            if (outcome === 'committed')
                read.mockRejectedValueOnce(
                    new Error('committed context unavailable')
                ).mockRejectedValueOnce(
                    new Error('committed context still unavailable')
                );
            read.mockResolvedValue(canonicalContext);
            if (outcome === 'unknown')
                apply.mockRejectedValueOnce(new Error('response lost'));
            apply.mockResolvedValue(result);
            let releaseInitial!: (value: Response) => void,
                removeSource!: () => void,
                refresh: jest.SpyInstance | undefined;
            const initialRead = new Promise<Response>((resolve) => {
                releaseInitial = resolve;
            });
            const nativePath = `/api/${type === 'project' ? 'project' : bucket}/${targetUid}`;
            const wire = jest.fn(async (url: string, init?: RequestInit) => {
                if (init?.method && init.method !== 'GET')
                    throw new Error(`Unexpected detail mutation: ${url}`);
                if (url === nativePath)
                    return initialPage === 'error'
                        ? response({}, 401)
                        : initialRead;
                if (url === '/api/profile')
                    return response({ auto_suggest_next_actions: false });
                if (url === '/api/projects') return response([]);
                if (url.startsWith('/api/tasks'))
                    return response({ tasks: [] });
                if (url === '/api/areas') return response([unrelated]);
                if (url === '/api/goals') return response({ goals: [] });
                throw new Error(`Unexpected detail read: ${url}`);
            });
            globalThis.fetch = wire;
            const errors = jest
                .spyOn(console, 'error')
                .mockImplementation(() => undefined);
            const sourceCommitted = jest.fn();
            const Source = () => {
                const [visible, setVisible] = React.useState(true);
                removeSource = () => setVisible(false);
                return visible ? (
                    <ScopeLifecycleActions
                        scopeType={type}
                        uid={targetUid}
                        scopeEtag={etag}
                        archivedAt={before.archived_at}
                        labels={{}}
                        onCommitted={sourceCommitted}
                        onStale={jest.fn()}
                    />
                ) : (
                    <Detail />
                );
            };
            const Detail =
                type === 'project'
                    ? ProjectDetails
                    : type === 'goal'
                      ? GoalDetails
                      : AreaDetails;
            const Harness = () => {
                const location = useLocation();
                const { navigator } = React.useContext(
                    UNSAFE_NavigationContext
                );
                if (!refresh) refresh = jest.spyOn(navigator, 'go');
                return (
                    <>
                        <output data-testid="scope-detail-location">
                            {location.pathname}
                        </output>
                        <Routes>
                            <Route path="/source" element={<Source />} />
                            <Route
                                path={`/${type}/:uidSlug`}
                                element={<Source />}
                            />
                            <Route
                                path={`/${bucket}`}
                                element={<p>Active scopes after archive</p>}
                            />
                        </Routes>
                    </>
                );
            };
            render(
                <MemoryRouter initialEntries={[`/${type}/${targetUid}`]}>
                    <LifecycleTestBoundary>
                        <Harness />
                    </LifecycleTestBoundary>
                </MemoryRouter>
            );
            await click(
                `${intent === 'archive' ? 'Archive' : 'Reactivate'} ${type}`
            );
            await click('Apply changes');
            const dispatched = apply.mock.calls[0][0];
            await act(async () => {
                removeSource();
            });
            await waitFor(() =>
                expect(
                    screen.getByTestId('scope-detail-location')
                ).toHaveTextContent(`/${type}/${targetUid}`)
            );
            await waitFor(() =>
                expect(wire).toHaveBeenCalledWith(nativePath, expect.anything())
            );
            expect(apply).toHaveBeenCalledTimes(1);
            expect(refresh).not.toHaveBeenCalledWith(0);
            await click(
                outcome === 'unknown' ? 'Apply changes' : 'Reload planner data'
            );
            if (outcome === 'unknown') await click('Reload planner data');
            await waitFor(() => {
                if (intent === 'archive')
                    expect(
                        screen.getByText('Active scopes after archive')
                    ).toBeVisible();
                else
                    expect(
                        screen.getByRole('button', { name: `Archive ${type}` })
                    ).toBeVisible();
            });
            expect(sourceCommitted).not.toHaveBeenCalled();
            if (intent === 'reactivate')
                expect(refresh).toHaveBeenCalledWith(0);
            else expect(refresh).not.toHaveBeenCalledWith(0);
            expect(apply).toHaveBeenCalledTimes(outcome === 'unknown' ? 2 : 1);
            if (outcome === 'unknown')
                expect(apply.mock.calls[1][0]).toEqual(dispatched);
            expect(preview).toHaveBeenCalledTimes(1);
            expect(
                read.mock.calls.every(
                    ([query]) =>
                        query.scope?.type === type &&
                        query.scope.uid === targetUid &&
                        !('query' in query) &&
                        !('limit' in query)
                )
            ).toBe(true);
            const list = useStore.getState()[`${bucket}Store`][bucket] as any[];
            expect(list.find((item) => item.uid === unrelated.uid)).toEqual(
                unrelated
            );
            if (intent === 'archive')
                expect(list.some((item) => item.uid === targetUid)).toBe(false);
            else
                expect(
                    list.find((item) => item.uid === targetUid)
                ).toMatchObject({
                    ...canonical,
                    color: undefined,
                    ...(type === 'goal' ? {} : { description: undefined }),
                });
            if (initialPage === 'loading') {
                await act(async () => {
                    releaseInitial(
                        response(
                            type === 'goal'
                                ? {
                                      goal: {
                                          ...before,
                                          title: 'Stale initial goal',
                                          status: 'active',
                                          horizon: 'season',
                                      },
                                  }
                                : { ...before, name: 'Stale initial scope' }
                        )
                    );
                });
                expect(
                    screen.queryByText(/Stale initial/)
                ).not.toBeInTheDocument();
                if (intent === 'reactivate')
                    expect(
                        screen.getByRole('button', { name: `Archive ${type}` })
                    ).toBeVisible();
            }
            expect(errors.mock.calls.flat().join(' ')).not.toContain(
                'Not implemented: navigation'
            );
        }
    );
    it.each([
        ['project', false],
        ['goal', false],
        ['area', false],
        ['project', true],
    ] as const)(
        'preserves a newer %s cache after exact retry with fresh route %s and reconciles it with reads only',
        async (type, freshRoute) => {
            const targetUid = `cas${type}12345`,
                bucket =
                    type === 'project'
                        ? 'projects'
                        : type === 'goal'
                          ? 'goals'
                          : 'areas';
            const laterEtag = 'e'.repeat(64),
                archived = '2026-09-08T12:00:00.000Z';
            const fields =
                type === 'goal'
                    ? {
                          title: 'Loaded canonical goal',
                          why: null,
                          horizon: 'season',
                          strategy_horizon_years: null,
                          target_date: null,
                          area_uid: null,
                          color: null,
                          status: 'active',
                      }
                    : type === 'project'
                      ? {
                            name: 'Loaded canonical project',
                            description: null,
                            priority: null,
                            due_date_at: null,
                            area_uid: null,
                            goal_uid: null,
                            color: null,
                            status: 'not_started',
                        }
                      : {
                            name: 'Loaded canonical area',
                            description: null,
                            color: null,
                        };
            const active = {
                ...fields,
                uid: targetUid,
                archived_at: null,
                scope_etag: etag,
            };
            const terminal = {
                ...active,
                archived_at: archived,
                scope_etag: terminalEtag,
            };
            // Opaque hashes have no ordering: this later validated read independently proves the current active scope.
            const currentCanonical = { ...active, scope_etag: laterEtag };
            const envelope = (
                scope: Omit<typeof active, 'archived_at'> & {
                    archived_at: string | null;
                }
            ) =>
                ({
                    ...context(),
                    projects: [],
                    goals: [],
                    areas: [],
                    [bucket]: [scope],
                }) as PlannerContextEnvelope;
            const native = {
                ...active,
                id: 55,
                color: undefined,
                ...(type === 'goal' ? {} : { description: undefined }),
                metadata: { source: 'initial native' },
                Tasks: [],
                Notes: [],
            };
            const newer = {
                ...native,
                ...currentCanonical,
                color: undefined,
                ...(type === 'goal' ? {} : { description: undefined }),
                metadata: { source: 'newer cache', preserved: true },
                Tasks: [
                    {
                        id: 76,
                        uid: 'preservedChild76',
                        name: 'Preserved child',
                        status: 'done',
                        planner_revision: 8,
                        completed_at: '2026-09-08T10:00:00Z',
                    },
                ],
                Notes: [{ uid: 'preservedNote77', title: 'Preserved note' }],
            };
            const other = { ...unrelated, metadata: { untouched: true } };
            useStore.setState((state) => ({
                [`${bucket}Store`]: {
                    ...state[`${bucket}Store`],
                    [bucket]: [native, other],
                    ...(type === 'project' ? { currentProject: native } : {}),
                },
            }));
            let authoritative = envelope(terminal),
                refresh: jest.SpyInstance | undefined;
            read.mockReset().mockImplementation(async (query) =>
                query.scope?.archived ? authoritative : envelope(active)
            );
            const result: planner.PlannerApplyResult = {
                contract_version: 1,
                request_id: requestId,
                context_etag: null,
                effects: [
                    {
                        type: 'scope_lifecycle',
                        target_type: type,
                        uid: targetUid,
                        expected_etag: etag,
                        before: active,
                        after: { ...terminal, etag: terminalEtag },
                    },
                ],
            };
            apply
                .mockRejectedValueOnce(new Error('response lost'))
                .mockResolvedValue(result);
            const nativePath = `/api/${type === 'project' ? 'project' : bucket}/${targetUid}`;
            const wire = jest.fn(async (url: string, init?: RequestInit) => {
                if (init?.method && init.method !== 'GET')
                    throw new Error(`Unexpected detail mutation: ${url}`);
                if (url === nativePath)
                    return response(
                        type === 'goal' ? { goal: native } : native
                    );
                if (url === '/api/profile')
                    return response({
                        features: { auto_suggest_next_actions_enabled: false },
                    });
                if (url === '/api/projects')
                    return response(
                        type === 'project' ? [native, other] : [other]
                    );
                if (url.startsWith('/api/tasks'))
                    return response({ tasks: [] });
                if (url === '/api/areas')
                    return response(
                        type === 'area' ? [native, other] : [other]
                    );
                if (url === '/api/goals')
                    return response({
                        goals: type === 'goal' ? [native, other] : [other],
                    });
                throw new Error(`Unexpected detail read: ${url}`);
            });
            globalThis.fetch = wire;
            const Detail =
                type === 'project'
                    ? ProjectDetails
                    : type === 'goal'
                      ? GoalDetails
                      : AreaDetails;
            let remountDetail!: () => void;
            const Harness = () => {
                const [detailEpoch, setDetailEpoch] = React.useState(0);
                remountDetail = () => setDetailEpoch((value) => value + 1);
                const location = useLocation();
                const { navigator } = React.useContext(
                    UNSAFE_NavigationContext
                );
                if (!refresh) refresh = jest.spyOn(navigator, 'go');
                return (
                    <>
                        <output data-testid="loaded-scope-location">
                            {location.pathname}
                        </output>
                        <Routes>
                            <Route
                                path={`/${type}/:uidSlug`}
                                element={<Detail key={detailEpoch} />}
                            />
                            <Route
                                path={`/${bucket}`}
                                element={<p>Unexpected scope list departure</p>}
                            />
                        </Routes>
                    </>
                );
            };
            render(
                <MemoryRouter initialEntries={[`/${type}/${targetUid}`]}>
                    <LifecycleTestBoundary>
                        <Harness />
                    </LifecycleTestBoundary>
                </MemoryRouter>
            );
            await screen.findByRole('button', { name: `Archive ${type}` });
            await click(`Archive ${type}`);
            expect(preview.mock.calls[0][0].changes[0]).toMatchObject({
                expected_etag: etag,
                uid: targetUid,
            });
            await click('Apply changes');
            expect(apply).toHaveBeenCalledTimes(1);
            const dispatched = apply.mock.calls[0][0];
            if (freshRoute) {
                await act(async () => {
                    remountDetail();
                });
                await screen.findByRole('button', { name: `Archive ${type}` });
            }
            await act(async () => {
                useStore.setState((state) => ({
                    [`${bucket}Store`]: {
                        ...state[`${bucket}Store`],
                        [bucket]: [newer, other],
                        ...(type === 'project'
                            ? { currentProject: newer }
                            : {}),
                    },
                }));
            });
            await click('Apply changes');
            expect(apply).toHaveBeenCalledTimes(2);
            expect(apply.mock.calls[1][0]).toEqual(dispatched);
            expect(preview).toHaveBeenCalledTimes(1);
            if (freshRoute) await click('Reload planner data');
            expect(
                await screen.findByRole('button', {
                    name: 'Reload planner data',
                })
            ).toBeVisible();
            expect(screen.getByRole('alertdialog')).toHaveTextContent(
                'SCOPE_CLIENT_CAS_FAILED'
            );
            expect(useStore.getState()[`${bucket}Store`][bucket]).toEqual([
                newer,
                other,
            ]);
            if (type === 'project')
                expect(
                    useStore.getState().projectsStore.currentProject
                ).toEqual(newer);
            expect(
                screen.getByTestId('loaded-scope-location')
            ).toHaveTextContent(`/${type}/${targetUid}`);
            expect(
                screen.queryByText('Unexpected scope list departure')
            ).not.toBeInTheDocument();
            expect(refresh).not.toHaveBeenCalled();
            const readsBeforeReload = read.mock.calls.length;
            authoritative = envelope(currentCanonical);
            await click('Reload planner data');
            await waitFor(() =>
                expect(
                    screen.queryByRole('alertdialog')
                ).not.toBeInTheDocument()
            );
            expect(apply).toHaveBeenCalledTimes(2);
            expect(preview).toHaveBeenCalledTimes(1);
            expect(read).toHaveBeenCalledTimes(readsBeforeReload + 1);
            expect(
                read.mock.calls[read.mock.calls.length - 1][0].scope
            ).toEqual({ type, uid: targetUid, archived: true });
            expect(useStore.getState()[`${bucket}Store`][bucket]).toEqual([
                newer,
                other,
            ]);
            if (type === 'project')
                expect(
                    useStore.getState().projectsStore.currentProject
                ).toEqual(newer);
            expect(refresh).toHaveBeenCalledWith(0);
            expect(
                screen.getByRole('button', { name: `Archive ${type}` })
            ).toBeVisible();
            expect(
                window.dispatchEvent(
                    new Event('beforeunload', { cancelable: true })
                )
            ).toBe(true);
        }
    );
    it.each([
        ['project', 'preview412'],
        ['goal', 'preview412'],
        ['area', 'preview412'],
        ['project', 'apply422'],
        ['goal', 'apply422'],
        ['area', 'apply422'],
    ] as const)(
        'handles real %s detail %s without replaying stale operations',
        async (type, failure) => {
            const targetUid = `stale${type}12345`,
                bucket =
                    type === 'project'
                        ? 'projects'
                        : type === 'goal'
                          ? 'goals'
                          : 'areas',
                freshEtag = 'e'.repeat(64);
            const fields =
                type === 'goal'
                    ? {
                          title: 'Stale scope goal',
                          why: null,
                          horizon: 'season',
                          strategy_horizon_years: null,
                          target_date: null,
                          area_uid: null,
                          color: null,
                          status: 'active',
                      }
                    : type === 'project'
                      ? {
                            name: 'Stale scope project',
                            description: null,
                            priority: null,
                            due_date_at: null,
                            area_uid: null,
                            goal_uid: null,
                            color: null,
                            status: 'not_started',
                        }
                      : {
                            name: 'Stale scope area',
                            description: null,
                            color: null,
                        };
            const initial = {
                ...fields,
                uid: targetUid,
                archived_at: null,
                scope_etag: etag,
            };
            const fresh = { ...initial, scope_etag: freshEtag };
            const native = {
                ...initial,
                id: 61,
                color: undefined,
                ...(type === 'goal' ? {} : { description: undefined }),
                Tasks: [],
                Notes: [],
            };
            const envelope = (scope: typeof initial) =>
                ({
                    ...context(),
                    projects: [],
                    goals: [],
                    areas: [],
                    tasks: [
                        {
                            uid: 'freshBlockingTask',
                            name: 'Fresh blocking task',
                        },
                    ],
                    [bucket]: [scope],
                }) as unknown as PlannerContextEnvelope;
            useStore.setState((state) => ({
                [`${bucket}Store`]: {
                    ...state[`${bucket}Store`],
                    [bucket]: [native, unrelated],
                    ...(type === 'project' ? { currentProject: native } : {}),
                },
            }));
            let finishReload!: (value: PlannerContextEnvelope) => void;
            const reloading = new Promise<PlannerContextEnvelope>((resolve) => {
                finishReload = resolve;
            });
            read.mockReset();
            // The Goal service validates its own owner context before the
            // detail hook loads the context that enables lifecycle actions.
            if (type === 'goal') read.mockResolvedValueOnce(envelope(initial));
            read.mockResolvedValueOnce(envelope(initial))
                .mockReturnValueOnce(reloading)
                .mockResolvedValue(envelope(fresh));
            const blockers = {
                child_scope_uids: [],
                task_uids: ['freshBlockingTask'],
                block_uids: [],
                settings_paths: [],
            };
            if (failure === 'preview412')
                preview
                    .mockRejectedValueOnce(
                        new planner.PlannerHttpError(
                            412,
                            'STALE_VERSION',
                            'Scope changed'
                        )
                    )
                    .mockResolvedValue(previewValue);
            else
                apply.mockRejectedValueOnce(
                    new planner.PlannerHttpError(
                        422,
                        'SCOPE_NOT_EMPTY',
                        'Scope is not empty',
                        blockers
                    )
                );
            const nativePath = `/api/${type === 'project' ? 'project' : bucket}/${targetUid}`;
            const wire = jest.fn(async (url: string, init?: RequestInit) => {
                if (init?.method && init.method !== 'GET')
                    throw new Error(`Unexpected detail mutation: ${url}`);
                if (url === nativePath)
                    return response(
                        type === 'goal' ? { goal: native } : native
                    );
                if (url === '/api/profile')
                    return response({
                        features: { auto_suggest_next_actions_enabled: false },
                    });
                if (url === '/api/projects')
                    return response(
                        type === 'project' ? [native, unrelated] : [unrelated]
                    );
                if (url.startsWith('/api/tasks'))
                    return response({ tasks: [] });
                if (url === '/api/areas')
                    return response(
                        type === 'area' ? [native, unrelated] : [unrelated]
                    );
                if (url === '/api/goals')
                    return response({
                        goals:
                            type === 'goal' ? [native, unrelated] : [unrelated],
                    });
                throw new Error(`Unexpected detail read: ${url}`);
            });
            globalThis.fetch = wire;
            const Detail =
                type === 'project'
                    ? ProjectDetails
                    : type === 'goal'
                      ? GoalDetails
                      : AreaDetails;
            render(
                <MemoryRouter initialEntries={[`/${type}/${targetUid}`]}>
                    <LifecycleTestBoundary>
                        <Routes>
                            <Route
                                path={`/${type}/:uidSlug`}
                                element={<Detail />}
                            />
                        </Routes>
                    </LifecycleTestBoundary>
                </MemoryRouter>
            );
            await screen.findByRole('button', { name: `Archive ${type}` });
            const initialContextReads = type === 'goal' ? 2 : 1;
            expect(read).toHaveBeenCalledTimes(initialContextReads);
            await click(`Archive ${type}`);
            if (failure === 'apply422') {
                await click('Apply changes');
                expect(read).toHaveBeenCalledTimes(initialContextReads);
                expect(apply).toHaveBeenCalledTimes(1);
                expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
                expect(screen.getByText('Fresh blocking task')).toBeVisible();
                expect(
                    screen.getByRole('button', { name: `Archive ${type}` })
                ).toBeEnabled();
                expect(
                    (
                        useStore.getState()[`${bucket}Store`][bucket] as any[]
                    ).find((item) => item.uid === targetUid)?.scope_etag
                ).toBe(etag);
                await click(`Archive ${type}`);
                expect(preview.mock.calls[1][0].changes).toEqual([
                    expect.objectContaining({ expected_etag: etag }),
                ]);
                expect(apply).toHaveBeenCalledTimes(1);
                await click('Back');
                return;
            }
            await waitFor(() =>
                expect(read).toHaveBeenCalledTimes(initialContextReads + 1)
            );
            // The exact-context hook intentionally hides ordinary mutation controls while reloading.
            expect(
                screen.queryByRole('button', { name: `Archive ${type}` })
            ).not.toBeInTheDocument();
            expect(
                screen.queryByRole('button', { name: 'Apply changes' })
            ).not.toBeInTheDocument();
            await act(async () => {
                finishReload(envelope(fresh));
            });
            await waitFor(() =>
                expect(
                    screen.getByRole('button', { name: `Archive ${type}` })
                ).toBeEnabled()
            );
            expect(
                screen.queryByText(/SCOPE_SESSION_CHANGED/)
            ).not.toBeInTheDocument();
            expect(
                screen.queryByRole('button', { name: 'Reload planner data' })
            ).not.toBeInTheDocument();
            expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
            expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

            expect(apply).toHaveBeenCalledTimes(0);
            const cached = useStore.getState()[`${bucket}Store`][
                bucket
            ] as any[];
            expect(
                cached.find((item) => item.uid === targetUid)?.scope_etag
            ).toBe(freshEtag);
            expect(cached.find((item) => item.uid === unrelated.uid)).toEqual(
                unrelated
            );
            await click(`Archive ${type}`);
            expect(preview).toHaveBeenCalledTimes(2);
            expect(preview.mock.calls[1][0].changes[0]).toMatchObject({
                uid: targetUid,
                expected_etag: freshEtag,
            });
            expect(screen.getByRole('dialog')).toBeVisible();
            expect(apply).toHaveBeenCalledTimes(0);
        }
    );
    it.each([
        ['project', 'malformed bucket'],
        ['goal', 'malformed bucket'],
        ['area', 'malformed bucket'],
        ['goal', 'wrong owner timezone'],
        ['goal', 'wrong from date'],
        ['goal', 'wrong to date'],
    ] as const)(
        'recovers a real %s detail from %s canonical context and adopts an explicit fresh reload',
        async (type, invalidContext) => {
            const targetUid = `malformed${type}12345`,
                bucket =
                    type === 'project'
                        ? 'projects'
                        : type === 'goal'
                          ? 'goals'
                          : 'areas',
                freshEtag = 'e'.repeat(64);
            const nativeLabel = `Legacy native ${type}`,
                freshLabel = `Recovered context ${type}`;
            const fields =
                type === 'goal'
                    ? {
                          title: nativeLabel,
                          why: null,
                          horizon: 'season',
                          strategy_horizon_years: null,
                          target_date: null,
                          area_uid: null,
                          color: null,
                          status: 'active',
                      }
                    : type === 'project'
                      ? {
                            name: nativeLabel,
                            description: null,
                            priority: null,
                            due_date_at: null,
                            area_uid: null,
                            goal_uid: null,
                            color: null,
                            status: 'not_started',
                        }
                      : { name: nativeLabel, description: null, color: null };
            // Native detail rows do not supply mutation CAS. The Goal service
            // independently obtains a validated scope before the detail hook.
            const native = {
                ...fields,
                uid: targetUid,
                id: 71,
                archived_at: null,
                color: undefined,
                ...(type === 'goal' ? {} : { description: undefined }),
                Tasks: [],
                Notes: [],
            };
            const fresh = {
                ...fields,
                uid: targetUid,
                archived_at: null,
                scope_etag: freshEtag,
                ...(type === 'goal'
                    ? { title: freshLabel }
                    : { name: freshLabel }),
            };
            const base = { ...context(), projects: [], goals: [], areas: [] };
            const initialContext = {
                ...base,
                [bucket]: [
                    {
                        ...fields,
                        uid: targetUid,
                        archived_at: null,
                        scope_etag: etag,
                    },
                ],
            } as PlannerContextEnvelope;
            const malformed = (invalidContext === 'wrong owner timezone'
                ? {
                      ...initialContext,
                      settings: {
                          ...initialContext.settings,
                          timezone: 'Asia/Kolkata',
                      },
                  }
                : invalidContext === 'wrong from date'
                  ? {
                        ...initialContext,
                        from: addOwnerLocalDays(base.from, -1),
                    }
                  : invalidContext === 'wrong to date'
                    ? {
                          ...initialContext,
                          to: addOwnerLocalDays(base.to, 1),
                      }
                    : {
                          ...base,
                          [bucket]: null,
                      }) as unknown as PlannerContextEnvelope;
            const freshContext = {
                ...base,
                [bucket]: [fresh],
            } as PlannerContextEnvelope;
            useStore.setState((state) => ({
                [`${bucket}Store`]: {
                    ...state[`${bucket}Store`],
                    [bucket]: [native, unrelated],
                    ...(type === 'project' ? { currentProject: native } : {}),
                },
            }));
            read.mockReset();
            if (type === 'goal') read.mockResolvedValueOnce(initialContext);
            read.mockResolvedValueOnce(malformed).mockResolvedValue(
                freshContext
            );
            const nativePath = `/api/${type === 'project' ? 'project' : bucket}/${targetUid}`;
            globalThis.fetch = jest.fn(
                async (url: string, init?: RequestInit) => {
                    if (init?.method && init.method !== 'GET')
                        throw new Error(`Unexpected detail mutation: ${url}`);
                    if (url === nativePath)
                        return response(
                            type === 'goal' ? { goal: native } : native
                        );
                    if (url === '/api/profile')
                        return response({
                            features: {
                                auto_suggest_next_actions_enabled: false,
                            },
                        });
                    if (url === '/api/projects')
                        return response(
                            type === 'project'
                                ? [native, unrelated]
                                : [unrelated]
                        );
                    if (url.startsWith('/api/tasks'))
                        return response({ tasks: [] });
                    if (url === '/api/areas')
                        return response(
                            type === 'area' ? [native, unrelated] : [unrelated]
                        );
                    if (url === '/api/goals')
                        return response({
                            goals:
                                type === 'goal'
                                    ? [native, unrelated]
                                    : [unrelated],
                        });
                    throw new Error(`Unexpected detail read: ${url}`);
                }
            );
            class CrashBoundary extends React.Component<
                { children: React.ReactNode },
                { failed: boolean }
            > {
                state = { failed: false };
                static getDerivedStateFromError() {
                    return { failed: true };
                }
                render() {
                    return this.state.failed ? (
                        <p>Unexpected detail render crash</p>
                    ) : (
                        this.props.children
                    );
                }
            }
            const errors = jest
                .spyOn(console, 'error')
                .mockImplementation(() => undefined);
            const Detail =
                type === 'project'
                    ? ProjectDetails
                    : type === 'goal'
                      ? GoalDetails
                      : AreaDetails;
            render(
                <MemoryRouter initialEntries={[`/${type}/${targetUid}`]}>
                    <LifecycleTestBoundary>
                        <CrashBoundary>
                            <Routes>
                                <Route
                                    path={`/${type}/:uidSlug`}
                                    element={<Detail />}
                                />
                            </Routes>
                        </CrashBoundary>
                    </LifecycleTestBoundary>
                </MemoryRouter>
            );
            const reload = await screen.findByRole('button', {
                name: 'Reload planner context',
            });
            const initialContextReads = type === 'goal' ? 2 : 1;
            expect(read).toHaveBeenCalledTimes(initialContextReads);
            expect(screen.getByRole('alert')).toHaveTextContent(
                invalidContext === 'wrong owner timezone'
                    ? 'OWNER_TIMEZONE_CONTEXT_MISMATCH'
                    : 'PLANNER_CONTEXT_INVALID'
            );
            expect(
                screen.queryByText('Unexpected detail render crash')
            ).not.toBeInTheDocument();
            expect(
                screen.getByRole('heading', { name: nativeLabel })
            ).toBeVisible();
            expect(
                screen.queryByRole('button', { name: `Archive ${type}` })
            ).not.toBeInTheDocument();
            expect(preview).not.toHaveBeenCalled();
            expect(apply).not.toHaveBeenCalled();
            await act(async () => {
                await userEvent.click(reload);
            });
            await screen.findByRole('heading', { name: freshLabel });
            expect(
                screen.queryByRole('heading', { name: nativeLabel })
            ).not.toBeInTheDocument();
            expect(
                screen.queryByRole('button', { name: 'Reload planner context' })
            ).not.toBeInTheDocument();
            expect(
                screen.queryByText('Unexpected detail render crash')
            ).not.toBeInTheDocument();
            expect(
                screen.getByRole('button', { name: `Archive ${type}` })
            ).toBeEnabled();
            expect(preview).not.toHaveBeenCalled();
            expect(apply).not.toHaveBeenCalled();
            expect(read).toHaveBeenCalledTimes(initialContextReads + 1);
            expect(
                read.mock.calls.every(
                    ([query]) =>
                        query.scope?.type === type &&
                        query.scope.uid === targetUid &&
                        query.scope.archived === false &&
                        query.from === base.from &&
                        query.to === base.to
                )
            ).toBe(true);
            const cached = useStore.getState()[`${bucket}Store`][
                bucket
            ] as any[];
            expect(cached.find((item) => item.uid === targetUid)).toMatchObject(
                {
                    scope_etag: freshEtag,
                    ...(type === 'goal'
                        ? { title: freshLabel }
                        : { name: freshLabel }),
                }
            );
            expect(cached.find((item) => item.uid === unrelated.uid)).toEqual(
                unrelated
            );
            await click(`Archive ${type}`);
            expect(preview).toHaveBeenCalledTimes(1);
            expect(preview.mock.calls[0][0].changes[0]).toMatchObject({
                uid: targetUid,
                expected_etag: freshEtag,
            });
            expect(apply).not.toHaveBeenCalled();
            expect(errors.mock.calls.flat().join(' ')).not.toContain(
                'Not implemented: navigation'
            );
        }
    );
});

it.each([
    [0, 'Low'],
    [1, 'Medium'],
    [2, 'High'],
    [null, 'None'],
] as const)(
    'renders native project numeric priority %s as %s and keeps named edits',
    async (value, label) => {
        const nativeProject: Project = {
            name: 'Native project',
            priority: value,
        };
        const changed = jest.fn();
        render(
            <PriorityDropdown
                value={nativeProject.priority}
                onChange={changed}
            />
        );
        await click(label);
        const next = label === 'High' ? 'Low' : 'High';
        await click(next);
        expect(changed).toHaveBeenCalledWith(next.toLowerCase());
    }
);

afterEach(__resetPreparedScopeRequestsForTests);

it('closes a definitive scope Apply 401 without canonical reads or exact replay', async () => {
    const committed = jest.fn(),
        stale = jest.fn();
    apply.mockRejectedValueOnce(
        new planner.PlannerHttpError(401, 'AUTH', 'Authentication required')
    );
    mount({ onCommitted: committed, onStale: stale });
    await click('Archive project');
    await click('Apply changes');
    expect(apply).toHaveBeenCalledTimes(1);
    expect(read).not.toHaveBeenCalled();
    expect(committed).not.toHaveBeenCalled();
    expect(stale).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(
        screen.getByRole('button', { name: 'Archive project' })
    ).toBeEnabled();
    expect(
        window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
    ).toBe(true);
});
