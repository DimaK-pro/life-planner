import fs from 'node:fs';
import path from 'node:path';
import * as ts from 'typescript';

const root = path.resolve(__dirname, '../..');
const read = (name: string) => fs.readFileSync(path.join(root, name), 'utf8');
const tree = (name: string) =>
    ts.createSourceFile(
        name,
        read(name),
        ts.ScriptTarget.Latest,
        true,
        name.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    );
const compact = (source: string) =>
    source
        .replace(/\s+/g, '')
        .replace(/,([)\]}])/g, '$1')
        .replace(/\(([A-Za-z_$][\w$]*)\)=>/g, '$1=>');
const walk = (node: ts.Node, check: (node: ts.Node) => void) => {
    check(node);
    ts.forEachChild(node, (child) => walk(child, check));
};
const calls = (source: ts.Node, names: string[]) => {
    const result: ts.CallExpression[] = [];
    walk(source, (node) => {
        if (
            ts.isCallExpression(node) &&
            ts.isIdentifier(node.expression) &&
            names.includes(node.expression.text)
        )
            result.push(node);
    });
    return result;
};
const named = (file: string, name: string): ts.Node => {
    const found: ts.Node[] = [];
    walk(tree(file), (node) => {
        if (
            (ts.isVariableDeclaration(node) ||
                ts.isFunctionDeclaration(node)) &&
            node.name?.getText() === name
        )
            found.push(node);
    });
    expect(found).toHaveLength(1);
    return found[0];
};
const sourceOf = (file: string, name: string) =>
    compact(named(file, name).getText());
const writers = ['createProject', 'updateProject', 'createProjects'];
// Task 10 removed the TaskDetails create handler; Task 12 preserves its existing-project graph selection.
// This is the sole cumulative difference from the approved recipe's 15-call inventory.
const inventory: Record<string, number> = {
    'Layout.tsx': 3,
    'components/Projects.tsx': 3,
    'components/Project/ProjectDetails.tsx': 1,
    'components/Inbox/InboxItems.tsx': 2,
    'components/Inbox/QuickCaptureInput.tsx': 1,
    'components/Note/NoteDetails.tsx': 1,
    'components/Notes.tsx': 1,
    'components/Task/TaskDetails.tsx': 0,
    'components/Tag/TagDetails.tsx': 1,
    'components/ViewDetail.tsx': 1,
    'components/Sidebar/SidebarBookmarks.tsx': 0,
};

it('requires displayed CAS, stale reconciliation and publication callbacks at exactly 14 surviving Project calls', () => {
    let total = 0;
    for (const [file, count] of Object.entries(inventory)) {
        const mutations = calls(tree(file), writers);
        expect(mutations).toHaveLength(count);
        total += mutations.length;
        for (const call of mutations) {
            const update = call.expression.getText() === 'updateProject';
            expect(call.arguments).toHaveLength(update ? 4 : 3);
            const stale = call.arguments[update ? 2 : 1],
                publish = call.arguments[update ? 3 : 2];
            expect(ts.isIdentifier(stale) || ts.isArrowFunction(stale)).toBe(
                true
            );
            expect(
                ts.isIdentifier(publish) || ts.isArrowFunction(publish)
            ).toBe(true);
            let enclosing: ts.Node = call;
            while (enclosing.parent && !ts.isFunctionLike(enclosing))
                enclosing = enclosing.parent;
            expect(enclosing.getText()).not.toMatch(/addNewTags\(/);
            if (update)
                expect(compact(call.arguments[0].getText())).toMatch(
                    /^(?:current|structuredClone\(current\)(?:asProject)?)$/
                );
        }
    }
    expect(total).toBe(14);
    const modal = compact(read('components/Project/ProjectModal.tsx'));
    expect(modal).toContain(
        'onSave(displayedProjectAtOpen,{...formData,name},reconcileDisplayedProject)'
    );
    expect(
        sourceOf(
            'components/Project/ProjectModal.tsx',
            'reconcileDisplayedProject'
        )
    ).toMatch(/awaitreloadPlannerContext\(\).*setDisplayedProjectAtOpen/);
});

it('keeps every native Project service writer behind the module host and transactional materialization', () => {
    const service = tree('utils/projectsService.ts');
    for (const name of writers) {
        const body = named('utils/projectsService.ts', name);
        expect(calls(body, ['requestPreparedScope'])).toHaveLength(1);
        const request = calls(body, ['requestPreparedScope'])[0];
        expect(request.arguments).toHaveLength(4);
        expect(calls(body, ['withScopeOwnerCommit'])).toHaveLength(1);
    }
    walk(service, (node) => {
        if (
            ts.isPropertyAssignment(node) &&
            node.name.getText().replace(/['"]/g, '') === 'method' &&
            ts.isStringLiteral(node.initializer)
        )
            expect(node.initializer.text).not.toMatch(
                /^(POST|PUT|PATCH|DELETE)$/
            );
    });
    const apply = sourceOf('utils/projectsService.ts', 'applyPreparedProjects');
    expect(apply).toContain('afterScopeCommit(targetUids,');
    expect(apply).toContain('materializeScopeEffect(');
    expect(apply).toContain('reconcileExact');
    expect(apply).toContain('committedProjectReceipts');
    for (const file of Object.keys(inventory))
        expect(read(file)).not.toMatch(
            /fetch\s*\([^)]*\/api\/project|updateProjectPresentation|saveProjectAsTemplate/
        );
});

it('makes the rewrite check validate its consumed TaskDetails contract', () => {
    const generator = compact(
        fs.readFileSync(
            path.resolve(
                root,
                '../scripts/life-planner/rewrite-project-native-actions.js'
            ),
            'utf8'
        )
    );
    expect(generator).toContain('constconsumedTargets=[rel[12]]');
    expect(generator).toContain(
        "for(constnameofconsumedTargets)if(!finalChecks.get(name)(files[name]))thrownewError('CONSUMED_PROJECT_REWRITE_CONTRACT_FAILED:'+name)"
    );
});

it('keeps exactly four canonical Project editors and removes denied Project controls', () => {
    let modalCount = 0;
    for (const file of Object.keys(inventory))
        walk(tree(file), (node) => {
            if (
                (ts.isJsxOpeningElement(node) ||
                    ts.isJsxSelfClosingElement(node)) &&
                node.tagName.getText() === 'ProjectModal'
            )
                modalCount++;
        });
    expect(modalCount).toBe(4);
    expect(read('components/Project/ProjectModal.tsx')).not.toMatch(
        /TagInput|GoalDropdown|\barea_id\b|\bgoal_id\b|is_maintenance/
    );
    expect(read('components/Project/ProjectBanner.tsx')).not.toMatch(
        /onEditBannerClick|onTogglePin|CameraIcon/
    );
    expect(read('components/Project/ProjectDetails.tsx')).not.toMatch(
        /BannerEditModal|handleEditBannerClick|handleSaveBanner|handleTogglePin|handleSaveAsTemplate|isTemplateConfirmOpen/
    );
    expect(read('components/Projects.tsx')).not.toMatch(
        /templatesEnabled|handleSaveAsTemplate|isTemplateConfirmOpen|to=["']\/templates/
    );
    expect(read('components/Projects.tsx')).toContain('extractUidFromSlug');
    expect(read('components/Projects.tsx')).not.toContain("split('-')[0]");
    expect(read('components/Sidebar/SidebarBookmarks.tsx')).not.toMatch(
        /unpinProject|updateProject/
    );
    const quick = sourceOf(
        'components/Inbox/QuickCaptureInput.tsx',
        'createMissingProjects'
    );
    expect(quick).toContain('missingProjects.length>0');
    expect(quick).toContain('createProjects(missingProjects.map(');
    expect(quick).toContain('useStore.getState().projectsStore.projects');
});

it.each([
    'components/Projects.tsx',
    'components/Tag/TagDetails.tsx',
    'components/ViewDetail.tsx',
])(
    'binds %s status to the displayed canonical Project before context reload',
    (file) => {
        const name =
            file === 'components/Projects.tsx'
                ? 'handleStatusChange'
                : 'handleProjectStatusChange';
        const body = sourceOf(file, name);
        expect(body).toContain(
            'plannerContext?.projects.find(row=>row.uid===project.uid)'
        );
        expect(body).toContain('current?.scope_etag');
        const update = calls(named(file, name), ['updateProject'])[0];
        const stale = compact(update.arguments[2].getText()),
            publish = compact(update.arguments[3].getText());
        expect(stale).toContain('awaitreloadPlannerContext()');
        expect(stale).toMatch(
            /mutation\.publish\(next\.projects(?:asProject\[\])?\)/
        );
        expect(publish).toContain('mutation.publish(saved)');
    }
);

it('preserves the route-independent per-owner registry and mounts exactly one fresh Layout authority', () => {
    const hostFile = 'components/Planner/PreparedScopeRequestHost.tsx';
    const entries = named(hostFile, 'entries');
    expect(
        ts.isVariableDeclaration(entries) &&
            entries.initializer &&
            ts.isNewExpression(entries.initializer) &&
            entries.initializer.expression.getText() === 'Map'
    ).toBe(true);
    let parent = entries.parent;
    while (parent && !ts.isSourceFile(parent)) {
        expect(ts.isFunctionLike(parent)).toBe(false);
        parent = parent.parent;
    }
    const host = compact(read(hostFile));
    expect(host).toContain('useSyncExternalStore(');
    expect(host).toContain('freshReloaders');
    expect(host).toContain('afterAuthoritativeReload');
    expect(host).not.toMatch(
        /import[^;]*usePreparedScopeRequest[^;]*hooks\/usePreparedScopeRequest/
    );
    expect(host).toContain('awaitattempt.factory()');
    expect(host).toContain('attempt.prepared=prepared');
    const layout = tree('Layout.tsx'),
        mounted: ts.JsxSelfClosingElement[] = [];
    walk(layout, (node) => {
        if (
            ts.isJsxSelfClosingElement(node) &&
            node.tagName.getText() === 'PreparedScopeRequestHost'
        )
            mounted.push(node);
    });
    expect(mounted).toHaveLength(1);
    const reload = mounted[0].attributes.properties.find(
        (node) => ts.isJsxAttribute(node) && node.name.getText() === 'reload'
    ) as ts.JsxAttribute;
    expect(reload).toBeDefined();
    const reloadName = (
        reload.initializer as ts.JsxExpression
    ).expression!.getText();
    expect(sourceOf('Layout.tsx', reloadName)).toContain(
        'awaitreloadPreparedScopeOwners(ownerUid,reloadPlannerContext,saved)'
    );
    expect(sourceOf(hostFile, 'reloadPreparedScopeOwners')).toContain(
        'awaitreloadContext()'
    );
    expect(compact(read('Layout.tsx'))).toContain('plannerImpactLabels');
    expect(
        calls(named('utils/scopePlannerAdapter.ts', 'withScopeOwnerCommit'), [
            'assertScopeOwner',
        ]).length
    ).toBeGreaterThan(0);
});

it('preserves durable Inbox claim memoization and keeps filing outside retryable publication', () => {
    const file = 'components/Inbox/InboxItems.tsx',
        handler = named(file, 'handleSaveProject'),
        body = compact(handler.getText());
    expect(body).toContain('staleAttempted=false');
    expect(body).toContain('reconcileConversionClaim=Object.assign(');
    expect(body).toContain('afterAuthoritativeReload:');
    expect(body).toContain(
        "claimInboxConversion(ownerUid,conversionUid,'project')"
    );
    expect(body).toContain(
        "!staleAttempted)releaseInboxConversionClaim(ownerUid,conversionUid,'project')"
    );
    expect(body).toContain(
        '!(errorinstanceofScopeApplyOutcomeUnknown)&&!(errorinstanceofScopePostCommitError)'
    );
    const create = calls(handler, ['createProject']);
    expect(create).toHaveLength(1);
    const publish = compact(create[0].arguments[2].getText());
    expect(publish).toContain(
        "registerCommittedInboxConversion(ownerUid,conversionUid,'project',row.uid)"
    );
    expect(publish.indexOf('registerCommittedInboxConversion(')).toBeLessThan(
        publish.indexOf('awaitfetchProjects(')
    );
    expect(publish).not.toMatch(
        /handleProcessItem|processInboxItemWithStore|retryCommittedInboxConversionForCurrentOwner|createProject\(/
    );
    expect(body).toContain('hasCommittedInboxConversion(');
    expect(body).toContain('retryCommittedInboxConversionForCurrentOwner(');
    const source = compact(read(file));
    expect(source).toContain('useInboxCommittedConversions()');
    expect(source).toContain('committedProjectInboxUid');
    expect(source).not.toMatch(
        /committedProjectConversion|RetryInboxfilingforcommittedProject/
    );
    const registry = compact(read('utils/inboxCommittedConversion.ts'));
    expect(registry).toContain('entryKey=(inboxUid:string)=>inboxUid');
    expect(registry).toContain('registerCommittedInboxConversion');
    expect(registry).toContain(
        'awaitprocessInboxItem(entry.inboxUid,ownerUid)'
    );
    const task = compact(read('components/Task/TaskDetails.tsx'));
    expect(task).not.toContain('handleProjectCreateInlineWrapper');
    expect(task).toContain('stageTaskPatch({project_uid:project.uid})');
});

it('suppresses only typed Project Back at the four draft-owning save handlers', () => {
    for (const file of [
        'components/Projects.tsx',
        'components/Project/ProjectDetails.tsx',
        'Layout.tsx',
        'components/Inbox/InboxItems.tsx',
    ]) {
        const body = sourceOf(file, 'handleSaveProject');
        expect(body).toContain('errorinstanceofScopePreviewCancelled');
        expect(body).toContain('returnnull');
        expect(body).toContain('throwerror');
    }
    const view = sourceOf(
        'components/ViewDetail.tsx',
        'handleProjectStatusChange'
    );
    expect(view).toContain('if(errorinstanceofScopePreviewCancelled)return;');
    expect(view).toContain('throwerror');
});

it('routes all five early prepared consumers through locked route-owned requests', () => {
    const files = [
        'components/Task/TaskLifecycleActions.tsx',
        'components/Scope/ScopeLifecycleActions.tsx',
        'components/Trash/TrashPage.tsx',
        'components/Onboarding/LifePlannerSetupPanel.tsx',
        'components/Task/TaskDetails.tsx',
    ];
    for (const [index, file] of files.entries()) {
        expect(
            calls(tree(file), ['requestRouteOwnedPreparedScope']).length
        ).toBeGreaterThan(0);
        expect(
            calls(tree(file), ['usePreparedScopeRequestLocked'])
        ).toHaveLength(1);
        if (index < 4) {
            expect(read(file)).not.toMatch(
                /<PlannerPreviewDialog|setAttempt\(|setChoices\(/
            );
            for (const hook of calls(tree(file), ['useState', 'useRef']))
                expect(
                    hook.typeArguments?.map((arg) => arg.getText()).join('') ??
                        ''
                ).not.toMatch(/PreparedPlannerAttempt|PreparedScopeOperations/);
        } else
            expect(read(file)).not.toMatch(
                /estimateAttemptRef|recurrenceAttempt|recurrenceChoices|reloadRecurrence/
            );
    }
    const route = sourceOf(
        'components/Planner/PreparedScopeRequestHost.tsx',
        'requestRouteOwnedPreparedScope'
    );
    expect(route).toContain('withScopeOwnerCommit(');
    expect(route).toContain('withMountedScopeOwner(');
    expect(route).toContain('Object.assign(');
    const mounted = sourceOf(
        'utils/scopePlannerAdapter.ts',
        'withMountedScopeOwner'
    );
    expect(mounted.match(/!mounted.current/g) ?? []).toHaveLength(2);
    expect(mounted.match(/assertScopeOwner\(/g) ?? []).toHaveLength(2);
    expect(mounted).toContain('awaitwork()');
    const host = compact(
        read('components/Planner/PreparedScopeRequestHost.tsx')
    );
    expect(host).toContain('caught.status!==408');
    expect(host).toContain('isPlannerConflict(caught)');
    expect(host).toContain('retainConflict(attempt,caught)');
    const dialog = compact(read('components/Planner/PlannerPreviewDialog.tsx'));
    expect(dialog).toContain('fieldsetdisabled={busy||closeLocked}');
    let lockedStatus = false;
    walk(tree('components/Planner/PlannerPreviewDialog.tsx'), (node) => {
        if (
            ts.isBinaryExpression(node) &&
            node.left.getText() === 'closeLocked' &&
            node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
        )
            walk(node.right, (child) => {
                if (
                    ts.isJsxAttribute(child) &&
                    child.name.getText() === 'role' &&
                    child.initializer &&
                    ts.isStringLiteral(child.initializer) &&
                    child.initializer.text === 'status'
                )
                    lockedStatus = true;
            });
    });
    expect(lockedStatus).toBe(true);
});

// Behavioral proof uses the actual authenticated Layout and actual generic Host.
// Unrelated navigation/editor surfaces and read transports are fixture boundaries.
import React from 'react';
import { serialize, deserialize } from 'node:v8';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Layout from '../../Layout';
import InboxItems from '../../components/Inbox/InboxItems';
import { useStore } from '../../store/useStore';
import { fetchProjects } from '../projectsService';
import { ownerLocalDate } from '../ownerTime';
import {
    deepFreeze,
    withScopeOwnerCommit,
    ScopeRouteOwnerUnavailable,
} from '../scopePlannerAdapter';
import {
    requestPreparedScope,
    __resetPreparedScopeRequestsForTests,
} from '../../components/Planner/PreparedScopeRequestHost';
import type { User } from '../../entities/User';
import type { Project } from '../../entities/Project';
jest.mock('../../components/Navbar', () => ({
    __esModule: true,
    default: () => null,
}));
jest.mock('../../components/Sidebar', () => ({
    __esModule: true,
    default: () => null,
}));
jest.mock('../../components/Project/ProjectModal', () => ({
    __esModule: true,
    default: () => null,
}));
jest.mock('../../components/Note/NoteModal', () => ({
    __esModule: true,
    default: () => null,
}));
jest.mock('../../components/Area/AreaModal', () => ({
    __esModule: true,
    default: () => null,
}));
jest.mock('../../components/Tag/TagModal', () => ({
    __esModule: true,
    default: () => null,
}));
jest.mock('../../components/People/PersonModal', () => ({
    __esModule: true,
    default: () => null,
}));
jest.mock('../../components/Planner/PreparedTaskStateHost', () => ({
    ...jest.requireActual('../../components/Planner/PreparedTaskStateHost'),
    __esModule: true,
    default: () => null,
}));
jest.mock('../../components/Planner/TaskGraphAttemptHost', () => ({
    __esModule: true,
    default: () => null,
}));
jest.mock('../../components/Planner/TaskCreateAttemptHost', () => ({
    __esModule: true,
    default: () => null,
}));
jest.mock('../../components/Planner/InboxCommittedConversionHost', () => ({
    __esModule: true,
    default: () => null,
    useInboxCommittedConversions: () => ({
        ownerUid: null,
        version: 0,
        entries: [],
    }),
}));
jest.mock('../../components/Shared/ToastContext', () => {
    const toast = { showSuccessToast: jest.fn(), showErrorToast: jest.fn() };
    return { useToast: () => toast };
});
jest.mock('react-i18next', () => {
    const t = (key: string, fallback?: unknown) =>
        typeof fallback === 'string' ? fallback : key;
    return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
const mockReloadPlannerContext = jest.fn();
jest.mock('../../hooks/usePlannerMutationContext', () => ({
    ...jest.requireActual('../../hooks/usePlannerMutationContext'),
    usePlannerMutationContext: () => ({
        context: null,
        reload: mockReloadPlannerContext,
    }),
}));
jest.mock('../projectsService', () => ({
    ...jest.requireActual('../projectsService'),
    fetchProjects: jest.fn(),
}));
jest.mock('../areasService', () => ({
    ...jest.requireActual('../areasService'),
    fetchAreas: jest.fn(async () => []),
}));
jest.mock('../inboxService', () => ({
    ...jest.requireActual('../inboxService'),
    loadInboxItemsToStore: jest.fn(async () => {}),
}));
jest.mock('../../components/Inbox/InboxItemDetail', () => ({
    __esModule: true,
    default: () => null,
}));
jest.mock('../../components/Inbox/ClarifyOverlay', () => ({
    __esModule: true,
    default: () => null,
}));
jest.mock('../../components/Inbox/QuickCaptureInput', () => ({
    __esModule: true,
    default: ({ projects }: { projects: Project[] }) =>
        jest
            .requireActual<typeof import('react')>('react')
            .createElement(
                'div',
                { 'data-testid': 'inbox-projects' },
                projects.map((row) => row.name).join(',')
            ),
}));

const layoutOwner = (uid: string): User => ({
    uid,
    email: `${uid}@example.test`,
    language: 'en',
    appearance: 'light',
    timezone: 'Europe/Moscow',
});
const authenticatedLayout = (owner: User) => {
    const props: React.ComponentProps<typeof Layout> = {
        currentUser: owner,
        setCurrentUser: jest.fn(),
        isDarkMode: false,
        toggleDarkMode: jest.fn(),
        children: React.createElement('p', null, 'Authenticated content'),
    };
    return React.createElement(
        MemoryRouter,
        null,
        React.createElement(Layout, props)
    );
};
const deferredRows = () => {
    let resolve!: (rows: Project[]) => void, reject!: (reason: Error) => void;
    const promise = new Promise<Project[]>((done, fail) => {
        resolve = done;
        reject = fail;
    });
    return { promise, resolve, reject };
};

describe('authenticated Layout and initial Project owner boundaries', () => {
    const nativeFetch = globalThis.fetch;
    beforeAll(() => {
        globalThis.structuredClone = (value) => deserialize(serialize(value));
    });
    beforeEach(() => {
        __resetPreparedScopeRequestsForTests();
        jest.clearAllMocks();
        mockReloadPlannerContext.mockReset();
        localStorage.setItem(
            'currentUser',
            JSON.stringify(layoutOwner('owner-a'))
        );
        globalThis.fetch = jest.fn(async () => ({
            ok: true,
            json: async () => ({}),
        })) as any;
        const state = useStore.getState();
        useStore.setState({
            notesStore: {
                ...state.notesStore,
                notes: [],
                isLoading: false,
                isError: false,
                hasLoaded: true,
            },
            areasStore: {
                ...state.areasStore,
                areas: [],
                isLoading: false,
                isError: false,
                hasLoaded: true,
            },
            tasksStore: {
                ...state.tasksStore,
                tasks: [],
                isLoading: false,
                isError: false,
            },
            projectsStore: {
                ...state.projectsStore,
                projects: [],
                isLoading: false,
                isError: false,
                hasLoaded: false,
            },
            tagsStore: {
                ...state.tagsStore,
                tags: [],
                isLoading: false,
                isError: false,
                hasLoaded: true,
            },
            inboxStore: {
                ...state.inboxStore,
                inboxItems: [],
                isLoading: false,
                trashedCount: 0,
            },
        });
        (fetchProjects as jest.Mock)
            .mockReset()
            .mockImplementation(() => new Promise(() => {}));
    });
    afterEach(() => {
        __resetPreparedScopeRequestsForTests();
        globalThis.fetch = nativeFetch;
    });
    it('mounts exactly one real generic Host and one confirmation in authenticated Layout', async () => {
        const owner = layoutOwner('owner-a'),
            view = render(authenticatedLayout(owner));
        expect(screen.getByText('Authenticated content')).toBeVisible();
        expect(
            document.querySelectorAll('[data-planner-scope-owner="owner-a"]')
        ).toHaveLength(1);
        const prepared = {
                changes: [
                    {
                        type: 'scope_update',
                        scope_type: 'project',
                        uid: '00000000-0000-4000-8000-000000001201',
                        expected_etag: 'a'.repeat(64),
                        name: 'Visible project',
                    },
                ],
                preview: {
                    summary: { operation_count: 1, effect_count: 1 },
                    preview_hash: 'b'.repeat(64),
                    impact_hash: null,
                    protected_options: {},
                    normalized_effects: [],
                },
                idempotencyKey: '00000000-0000-4000-8000-000000001204',
            } as any,
            apply = jest.fn();
        let result!: Promise<unknown>;
        await act(async () => {
            result = requestPreparedScope(
                async () => prepared,
                apply,
                async () => {},
                owner.uid
            );
        });
        expect(
            screen.getAllByRole('dialog', { name: 'Confirm planner changes' })
        ).toHaveLength(1);
        expect(
            document.querySelectorAll('[data-planner-scope-owner="owner-a"]')
        ).toHaveLength(1);
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'Back' }));
            await result;
        });
        expect(apply).not.toHaveBeenCalled();
        view.unmount();
    });
    it('does not let owner A initial Layout response replace owner B Projects', async () => {
        const first = deferredRows(),
            second = deferredRows(),
            ownerA = layoutOwner('owner-a'),
            ownerB = layoutOwner('owner-b'),
            rowB = { uid: 'project-b', name: 'B Project' };
        (fetchProjects as jest.Mock)
            .mockReturnValueOnce(first.promise)
            .mockReturnValueOnce(second.promise);
        const view = render(authenticatedLayout(ownerA));
        expect(fetchProjects).toHaveBeenCalledTimes(1);
        localStorage.setItem('currentUser', JSON.stringify(ownerB));
        view.rerender(authenticatedLayout(ownerB));
        expect(fetchProjects).toHaveBeenLastCalledWith(
            'all',
            '',
            'active',
            undefined,
            'owner-b'
        );
        await act(async () => {
            second.resolve([rowB]);
        });
        await act(async () => {
            first.resolve([{ uid: 'project-a', name: 'A private Project' }]);
        });
        expect(useStore.getState().projectsStore.projects).toEqual([rowB]);
        view.unmount();
    });
    it('merges an initial Layout response without dropping a concurrent Project publication', async () => {
        const pending = deferredRows(),
            committed = {
                uid: 'committed-project',
                name: 'Committed elsewhere',
            },
            native = { uid: 'native-project', name: 'Native Project' };
        (fetchProjects as jest.Mock).mockReturnValueOnce(pending.promise);
        const view = render(authenticatedLayout(layoutOwner('owner-a')));
        act(() => useStore.getState().projectsStore.setProjects([committed]));
        await act(async () => {
            pending.resolve([native]);
        });
        expect(useStore.getState().projectsStore.projects).toEqual([
            committed,
            native,
        ]);
        view.unmount();
    });
    it('does not expose a late owner A initial Inbox Project list to owner B', async () => {
        const pending = deferredRows(),
            fresh = deferredRows();
        (fetchProjects as jest.Mock)
            .mockReturnValueOnce(pending.promise)
            .mockReturnValueOnce(fresh.promise);
        const element = React.createElement(
                MemoryRouter,
                null,
                React.createElement(InboxItems)
            ),
            view = render(element);
        expect(screen.getByTestId('inbox-projects')).toBeEmptyDOMElement();
        localStorage.setItem(
            'currentUser',
            JSON.stringify(layoutOwner('owner-b'))
        );
        view.rerender(
            React.createElement(
                MemoryRouter,
                null,
                React.createElement(InboxItems)
            )
        );
        expect(fetchProjects).toHaveBeenLastCalledWith(
            'all',
            '',
            'active',
            undefined,
            'owner-b'
        );
        await act(async () => {
            fresh.resolve([{ uid: 'project-b', name: 'B Project' }]);
        });
        expect(screen.getByTestId('inbox-projects')).toHaveTextContent(
            'B Project'
        );
        await act(async () => {
            pending.resolve([{ uid: 'project-a', name: 'A private Project' }]);
        });
        expect(screen.getByTestId('inbox-projects')).not.toHaveTextContent(
            'A private Project'
        );
        expect(screen.getByTestId('inbox-projects')).toHaveTextContent(
            'B Project'
        );
        view.unmount();
    });
    const canonicalProject = (uid: string, name: string, etag = 'a'): Project =>
        ({
            uid,
            name,
            description: null,
            priority: null,
            due_date_at: null,
            area_uid: null,
            goal_uid: null,
            color: null,
            status: 'not_started',
            archived_at: null,
            scope_etag: etag.repeat(64),
        }) as Project;
    const ownerContext = (projects: Project[]) => {
        const day = ownerLocalDate(new Date(), 'Europe/Moscow');
        return {
            contract_version: 1,
            from: day,
            to: day,
            context_etag: 'c'.repeat(64),
            etag: '"context:' + 'c'.repeat(64) + '"',
            settings: {
                timezone: 'Europe/Moscow',
                life_planner: { area_balance_targets: {}, goal_cadences: {} },
            },
            projects,
            tasks: [],
            goals: [],
            areas: [],
            blocks: [],
            virtual_containers: [],
            warnings: [],
        };
    };
    const beginUnavailableProjectPublication = async (saved: Project) => {
        const frozen = deepFreeze({
                changes: [
                    {
                        type: 'scope_create',
                        scope_type: 'project',
                        uid: saved.uid,
                        expected_absent: true,
                        name: saved.name,
                    },
                ],
                preview: {
                    summary: { operation_count: 1, effect_count: 1 },
                    preview_hash: 'b'.repeat(64),
                    impact_hash: null,
                    protected_options: {},
                    normalized_effects: [],
                },
                idempotencyKey: '00000000-0000-4000-8000-000000001260',
            }),
            rawApply = jest.fn(async () => saved),
            originalPublisher = jest.fn(async () => {
                throw new ScopeRouteOwnerUnavailable();
            }),
            apply = jest.fn(() =>
                withScopeOwnerCommit([saved.uid!], rawApply, originalPublisher)
            );
        let result!: Promise<unknown>;
        await act(async () => {
            result = requestPreparedScope(
                async () => frozen as any,
                apply,
                async () => {},
                'owner-a'
            );
        });
        await act(async () => {
            fireEvent.click(
                screen.getByRole('button', { name: 'Apply changes' })
            );
        });
        expect(
            screen.getByRole('button', { name: 'Reload planner data' })
        ).toBeVisible();
        expect(rawApply).toHaveBeenCalledTimes(1);
        expect(originalPublisher).toHaveBeenCalledTimes(1);
        return { result, rawApply, apply };
    };
    it('recovers a memoized Project through the actual Layout host without replay or overwriting concurrent cache rows', async () => {
        const saved = canonicalProject(
                '00000000-0000-4000-8000-000000001261',
                'Committed Project',
                'b'
            ),
            unchanged = canonicalProject('unchanged', 'Unrelated'),
            old = canonicalProject('edited-elsewhere', 'Before'),
            newer = {
                ...old,
                name: 'Newer editor',
                scope_etag: 'd'.repeat(64),
            },
            added = canonicalProject('new-concurrent', 'Added while reloading');
        useStore.getState().projectsStore.setProjects([unchanged, old]);
        mockReloadPlannerContext.mockImplementation(async () => {
            useStore
                .getState()
                .projectsStore.setProjects([unchanged, newer, added]);
            return ownerContext([unchanged, old, saved]);
        });
        const view = render(authenticatedLayout(layoutOwner('owner-a'))),
            attempt = await beginUnavailableProjectPublication(saved);
        expect(useStore.getState().projectsStore.projects).toEqual([
            unchanged,
            old,
        ]);
        expect(mockReloadPlannerContext).not.toHaveBeenCalled();
        await act(async () => {
            fireEvent.click(
                screen.getByRole('button', { name: 'Reload planner data' })
            );
        });
        await expect(attempt.result).resolves.toEqual(saved);
        expect(useStore.getState().projectsStore.projects).toEqual([
            unchanged,
            newer,
            added,
            saved,
        ]);
        expect(attempt.rawApply).toHaveBeenCalledTimes(1);
        expect(attempt.apply).toHaveBeenCalledTimes(1);
        expect(mockReloadPlannerContext).toHaveBeenCalledTimes(1);
        expect(fetchProjects).not.toHaveBeenCalled();
        expect(
            (globalThis.fetch as jest.Mock).mock.calls
                .map((args) => String(args[0]))
                .filter((url) => /\/api\/project(?:\/|$)/.test(url))
        ).toEqual([]);
        view.unmount();
    });
    it('does not publish owner A memoized Project when owner B takes over during the Layout recovery read', async () => {
        const saved = canonicalProject(
                '00000000-0000-4000-8000-000000001262',
                'A committed Project',
                'b'
            ),
            old = canonicalProject('old-a', 'A existing'),
            ownerB = layoutOwner('owner-b'),
            rowB = canonicalProject('b-project', 'B Project');
        let finish!: (value: ReturnType<typeof ownerContext>) => void;
        useStore.getState().projectsStore.setProjects([old]);
        mockReloadPlannerContext.mockImplementation(
            () =>
                new Promise((resolve) => {
                    finish = resolve;
                })
        );
        const view = render(authenticatedLayout(layoutOwner('owner-a'))),
            attempt = await beginUnavailableProjectPublication(saved);
        await act(async () => {
            fireEvent.click(
                screen.getByRole('button', { name: 'Reload planner data' })
            );
        });
        expect(mockReloadPlannerContext).toHaveBeenCalledTimes(1);
        localStorage.setItem('currentUser', JSON.stringify(ownerB));
        act(() => useStore.getState().projectsStore.setProjects([rowB]));
        view.rerender(authenticatedLayout(ownerB));
        await act(async () => {
            finish(ownerContext([old, saved]));
        });
        expect(useStore.getState().projectsStore.projects).toEqual([rowB]);
        expect(attempt.rawApply).toHaveBeenCalledTimes(1);
        expect(attempt.apply).toHaveBeenCalledTimes(1);
        expect(fetchProjects).not.toHaveBeenCalled();
        view.unmount();
    });
});
