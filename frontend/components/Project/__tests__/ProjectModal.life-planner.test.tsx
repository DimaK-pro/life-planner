import { serialize, deserialize } from 'node:v8';
beforeAll(() => {
    globalThis.structuredClone = (value) => deserialize(serialize(value));
});
import React from 'react';
import fs from 'node:fs';
import path from 'node:path';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ProjectModal from '../ProjectModal';
import { usePlannerMutationContext } from '../../../hooks/usePlannerMutationContext';
import { PlannerHttpError } from '../../../utils/plannerService';
jest.mock('../../../hooks/usePlannerMutationContext');
const contextMock = usePlannerMutationContext as jest.MockedFunction<
    typeof usePlannerMutationContext
>;
jest.mock('../../Shared/ToastContext', () => ({
    useToast: () => ({
        showSuccessToast: jest.fn(),
        showErrorToast: jest.fn(),
    }),
}));
const PROJECT_UID = '00000000-0000-4000-8000-000000001201',
    AREA_UID = '00000000-0000-4000-8000-000000001202',
    GOAL_UID = '00000000-0000-4000-8000-000000001203';
let mockScopeLocked = false;
jest.mock('../../Planner/PreparedScopeRequestHost', () => ({
    usePreparedScopeRequestLocked: () => mockScopeLocked,
}));
beforeEach(() => {
    jest.clearAllMocks();
    mockScopeLocked = false;
    localStorage.setItem(
        'currentUser',
        JSON.stringify({ uid: 'owner-a', timezone: 'Europe/Moscow' })
    );
});
it('keeps the draft open until the prepared host resolves and exposes UID links', async () => {
    const user = userEvent.setup(),
        save = jest
            .fn()
            .mockResolvedValue({ uid: PROJECT_UID, name: 'Studio' });
    contextMock.mockReturnValue({
        context: {
            settings: { timezone: 'Europe/Moscow' },
            projects: [],
            areas: [{ uid: AREA_UID, name: 'Work' }],
            goals: [
                {
                    uid: GOAL_UID,
                    title: 'Publish',
                    horizon: 'year',
                    status: 'active',
                },
            ],
        },
        reload: jest.fn(),
    } as any);
    render(
        <ProjectModal
            isOpen
            project={undefined}
            areas={[]}
            onSave={save}
            onClose={jest.fn()}
        />
    );
    await user.click(screen.getByTitle('Area'));
    await user.click(screen.getByTitle('Goal'));
    expect(screen.getByLabelText('Area')).toHaveValue('');
    expect(screen.getByLabelText('Goal')).toHaveValue('');
    await user.click(screen.getByTitle('Due Date'));
    expect(screen.getByLabelText('Target date')).toBeVisible();
    expect(screen.queryByText(/Tags/)).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('Project name'), 'Studio');
    await user.click(
        screen.getByRole('button', { name: 'Preview project changes' })
    );
    expect(save).toHaveBeenCalledWith(
        null,
        expect.objectContaining({
            name: 'Studio',
            area_uid: null,
            goal_uid: null,
        }),
        expect.any(Function)
    );
});
it('waits for the first canonical Project then keeps that displayed ETag while open', async () => {
    const user = userEvent.setup(),
        save = jest
            .fn()
            .mockResolvedValue({ uid: PROJECT_UID, name: 'Studio revised' }),
        native = { uid: PROJECT_UID, name: 'Studio' } as any,
        shown = { ...native, scope_etag: 'a'.repeat(64) },
        later = { ...native, scope_etag: 'b'.repeat(64) };
    let context: any = null;
    contextMock.mockImplementation(
        () => ({ context, reload: jest.fn() }) as any
    );
    const props = {
            isOpen: true,
            project: native,
            areas: [],
            onSave: save,
            onClose: jest.fn(),
        },
        view = render(<ProjectModal {...props} />);
    expect(
        screen.getByRole('button', { name: 'Preview project changes' })
    ).toBeDisabled();
    context = {
        settings: { timezone: 'UTC' },
        projects: [shown],
        areas: [],
        goals: [],
    };
    view.rerender(<ProjectModal {...props} />);
    expect(
        screen.getByRole('button', { name: 'Preview project changes' })
    ).toBeEnabled();
    context = { ...context, projects: [later] };
    view.rerender(<ProjectModal {...props} />);
    await user.clear(screen.getByLabelText('Project name'));
    await user.type(screen.getByLabelText('Project name'), 'Studio revised');
    await user.click(
        screen.getByRole('button', { name: 'Preview project changes' })
    );
    expect(save).toHaveBeenCalledWith(
        expect.objectContaining({
            uid: PROJECT_UID,
            scope_etag: 'a'.repeat(64),
        }),
        expect.objectContaining({ name: 'Studio revised' }),
        expect.any(Function)
    );
    expect(save.mock.calls[0][0]).not.toBe(shown);
});
it('preserves its draft but advances only its mutation snapshot after a 412', async () => {
    const user = userEvent.setup(),
        native = { uid: PROJECT_UID, name: 'Studio' } as any,
        first = { ...native, scope_etag: 'a'.repeat(64) },
        fresh = { ...native, scope_etag: 'b'.repeat(64) },
        next = {
            settings: { timezone: 'UTC' },
            projects: [fresh],
            areas: [],
            goals: [],
        },
        reload = jest.fn().mockResolvedValue(next),
        save = jest
            .fn()
            .mockImplementationOnce(async (_current, _draft, onStale) => {
                await onStale(
                    new PlannerHttpError(412, 'STALE_VERSION', 'stale')
                );
                return null;
            })
            .mockResolvedValue({ uid: PROJECT_UID, name: 'Draft survives' });
    contextMock.mockReturnValue({
        context: { ...next, projects: [first] },
        reload,
    } as any);
    render(
        <ProjectModal
            isOpen
            project={native}
            areas={[]}
            onSave={save}
            onClose={jest.fn()}
        />
    );
    await user.clear(screen.getByLabelText('Project name'));
    await user.type(screen.getByLabelText('Project name'), 'Draft survives');
    await user.click(
        screen.getByRole('button', { name: 'Preview project changes' })
    );
    expect(reload).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('Project name')).toHaveValue('Draft survives');
    await user.click(
        screen.getByRole('button', { name: 'Preview project changes' })
    );
    expect(save.mock.calls[1][0]).toEqual(
        expect.objectContaining({ scope_etag: 'b'.repeat(64) })
    );
    expect(save.mock.calls[1][1]).toEqual(
        expect.objectContaining({ name: 'Draft survives' })
    );
});
it('keeps the Project draft open when the prepared host returns Back', async () => {
    const user = userEvent.setup(),
        save = jest.fn().mockResolvedValue(null),
        close = jest.fn();
    contextMock.mockReturnValue({
        context: {
            settings: { timezone: 'UTC' },
            projects: [],
            areas: [],
            goals: [],
        },
        reload: jest.fn(),
    } as any);
    render(
        <ProjectModal
            isOpen
            project={undefined}
            areas={[]}
            onSave={save}
            onClose={close}
        />
    );
    await user.type(screen.getByLabelText('Project name'), 'Keep this draft');
    await user.click(
        screen.getByRole('button', { name: 'Preview project changes' })
    );
    expect(save).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Project name')).toHaveValue(
        'Keep this draft'
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});
it('keeps the Project draft open and surfaces a real owner failure', async () => {
    const user = userEvent.setup(),
        save = jest.fn().mockRejectedValue(new Error('offline')),
        close = jest.fn();
    contextMock.mockReturnValue({
        context: {
            settings: { timezone: 'UTC' },
            projects: [],
            areas: [],
            goals: [],
        },
        reload: jest.fn(),
    } as any);
    render(
        <ProjectModal
            isOpen
            project={undefined}
            areas={[]}
            onSave={save}
            onClose={close}
        />
    );
    await user.type(screen.getByLabelText('Project name'), 'Keep failed draft');
    await user.click(
        screen.getByRole('button', { name: 'Preview project changes' })
    );
    expect(close).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Project name')).toHaveValue(
        'Keep failed draft'
    );
    expect(await screen.findByText('Failed to save project')).toBeVisible();
});
it('binds Project submit to the owner-wide retained Scope latch', () => {
    const source = fs.readFileSync(
        path.resolve(__dirname, '../ProjectModal.tsx'),
        'utf8'
    );
    expect(source.replace(/\s+/g, '')).toMatch(
        /scopeRequestLocked=usePreparedScopeRequestLocked\(\)/
    );
    expect(source.replace(/\s+/g, '')).toMatch(
        /handleSubmit=async\(\)=>\{if\(scopeRequestLocked\|\|activation\.current\|\|!plannerContext\)return;/
    );
    expect(source.replace(/\s+/g, '')).toMatch(
        /disabled=\{scopeRequestLocked\|\|isSaving\|\|!plannerContext/
    );
});

it('claims submit synchronously and freezes all Project draft and close controls until typed Back', async () => {
    let release!: (value: null) => void;
    const save = jest.fn(
            () =>
                new Promise<null>((done) => {
                    release = done;
                })
        ),
        close = jest.fn();
    contextMock.mockReturnValue({
        context: {
            settings: { timezone: 'Europe/Moscow' },
            projects: [],
            areas: [{ uid: AREA_UID, name: 'Work' }],
            goals: [{ uid: GOAL_UID, title: 'Publish' }],
        },
        reload: jest.fn(),
    } as any);
    render(<ProjectModal isOpen areas={[]} onSave={save} onClose={close} />);
    await act(async () => {
        await userEvent.type(
            screen.getByLabelText('Project name'),
            'Frozen project'
        );
        await userEvent.click(screen.getByTitle('Area'));
        await userEvent.click(screen.getByTitle('Goal'));
        await userEvent.click(screen.getByTitle('Due Date'));
    });
    fireEvent.change(screen.getByLabelText('Area'), {
        target: { value: AREA_UID },
    });
    fireEvent.change(screen.getByLabelText('Goal'), {
        target: { value: GOAL_UID },
    });
    fireEvent.change(screen.getByLabelText('Target date'), {
        target: { value: '2026-12-01' },
    });
    const submit = screen.getByRole('button', {
        name: 'Preview project changes',
    });
    act(() => {
        fireEvent.click(submit);
        fireEvent.click(submit);
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('Project name')).toBeDisabled();
    expect(screen.getByLabelText('Area')).toBeDisabled();
    expect(screen.getByLabelText('Goal')).toBeDisabled();
    expect(screen.getByLabelText('Target date')).toBeDisabled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByText('Discard changes?')).not.toBeInTheDocument();
    expect(close).not.toHaveBeenCalled();
    await act(async () => {
        release(null);
    });
    expect(screen.getByLabelText('Project name')).toHaveValue('Frozen project');
    expect(screen.getByLabelText('Area')).toHaveValue(AREA_UID);
    expect(screen.getByLabelText('Goal')).toHaveValue(GOAL_UID);
    expect(screen.getByLabelText('Target date')).toHaveValue('2026-12-01');
    expect(close).not.toHaveBeenCalled();
});
it('retains a dirty same-UID form across canonical prop refresh while keeping its displayed ETag', async () => {
    const first = {
            uid: PROJECT_UID,
            name: 'Studio',
            due_date_at: '2026-11-30T21:00:00.000Z',
            scope_etag: 'a'.repeat(64),
        } as any,
        save = jest.fn().mockResolvedValue(null),
        props = {
            isOpen: true,
            project: first,
            areas: [],
            onSave: save,
            onClose: jest.fn(),
        };
    let context: any = {
        settings: { timezone: 'Europe/Moscow' },
        projects: [first],
        areas: [],
        goals: [],
    };
    contextMock.mockImplementation(
        () => ({ context, reload: jest.fn() }) as any
    );
    const view = render(<ProjectModal {...props} />);
    await act(async () => {
        await userEvent.clear(screen.getByLabelText('Project name'));
        await userEvent.type(
            screen.getByLabelText('Project name'),
            'Local draft'
        );
        await userEvent.click(screen.getByTitle('Due Date'));
    });
    expect(screen.getByLabelText('Target date')).toHaveValue('2026-12-01');
    const changed = {
        ...first,
        name: 'Other editor',
        scope_etag: 'b'.repeat(64),
    };
    context = { ...context, projects: [changed] };
    view.rerender(<ProjectModal {...props} project={changed} />);
    expect(screen.getByLabelText('Project name')).toHaveValue('Local draft');
    await act(async () => {
        await userEvent.click(
            screen.getByRole('button', { name: 'Preview project changes' })
        );
    });
    expect(save).toHaveBeenCalledWith(
        expect.objectContaining({ scope_etag: 'a'.repeat(64) }),
        expect.objectContaining({
            name: 'Local draft',
            due_date_at: '2026-12-01',
        }),
        expect.any(Function)
    );
});
it('keeps a late owner A failure and stale-refresh callback out of owner B form', async () => {
    let reject!: (error: Error) => void;
    const save = jest.fn<Promise<any>, any[]>(
            () =>
                new Promise((_, fail) => {
                    reject = fail;
                })
        ),
        close = jest.fn(),
        reload = jest.fn();
    const current = {
        uid: PROJECT_UID,
        name: 'A project',
        scope_etag: 'a'.repeat(64),
    } as any;
    contextMock.mockReturnValue({
        context: {
            settings: { timezone: 'Europe/Moscow' },
            projects: [current],
            areas: [],
            goals: [],
        },
        reload,
    } as any);
    const props = {
            isOpen: true,
            project: current,
            areas: [],
            onSave: save,
            onClose: close,
        },
        view = render(<ProjectModal {...props} />);
    await act(async () => {
        await userEvent.click(
            screen.getByRole('button', { name: 'Preview project changes' })
        );
    });
    const stale = save.mock.calls[0][2];
    localStorage.setItem(
        'currentUser',
        JSON.stringify({ uid: 'owner-b', timezone: 'Europe/Moscow' })
    );
    view.rerender(<ProjectModal {...props} />);
    await expect(
        stale(new PlannerHttpError(412, 'STALE_VERSION', 'stale'))
    ).rejects.toThrow();
    expect(reload).not.toHaveBeenCalled();
    await act(async () => {
        reject(new Error('A private failure'));
    });
    expect(
        screen.queryByText('Failed to save project')
    ).not.toBeInTheDocument();
    expect(close).not.toHaveBeenCalled();
});
it('blocks every Project control behind an already retained owner request', async () => {
    mockScopeLocked = true;
    contextMock.mockReturnValue({
        context: {
            settings: { timezone: 'UTC' },
            projects: [],
            areas: [],
            goals: [],
        },
        reload: jest.fn(),
    } as any);
    const save = jest.fn();
    render(
        <ProjectModal isOpen areas={[]} onSave={save} onClose={jest.fn()} />
    );
    expect(screen.getByLabelText('Project name')).toBeDisabled();
    expect(screen.getByTitle('Area')).toBeDisabled();
    fireEvent.click(
        screen.getByRole('button', { name: 'Preview project changes' })
    );
    expect(save).not.toHaveBeenCalled();
});

import { MemoryRouter } from 'react-router-dom';
import NoteDetails from '../../Note/NoteDetails';
import { createProject, fetchProjects } from '../../../utils/projectsService';
import { useStore } from '../../../store/useStore';
jest.mock('../../../utils/projectsService', () => ({
    ...jest.requireActual('../../../utils/projectsService'),
    createProject: jest.fn(),
    createProjects: jest.fn(),
    fetchProjects: jest.fn(),
}));
jest.mock('../../../utils/notesService', () => ({
    ...jest.requireActual('../../../utils/notesService'),
    fetchNoteBySlug: jest.fn(async () => ({
        uid: 'note-a',
        title: 'Note A',
        content: '',
    })),
}));
jest.mock('../../Note/BacklinksPanel', () => () => null);
jest.mock('../../Shared/MarkdownRenderer', () => () => null);
let mockCreateFromNote: ((name: string) => Promise<any>) | undefined;
jest.mock('../../Note/NoteModal', () => ({
    __esModule: true,
    default: (props: any) => {
        mockCreateFromNote = props.onCreateProject;
        return null;
    },
}));
async function openNoteProjectCreator() {
    render(
        <MemoryRouter>
            <NoteDetails />
        </MemoryRouter>
    );
    await act(async () => {});
    const edit = screen.getByTitle('Edit Note A');
    fireEvent.click(edit);
    expect(mockCreateFromNote).toBeDefined();
}
it('does not publish a delayed native Project refresh into another owner', async () => {
    let finish!: (rows: any[]) => void;
    let published!: Promise<void>;
    (fetchProjects as jest.Mock).mockImplementation(
        () =>
            new Promise((done) => {
                finish = done;
            })
    );
    (createProject as jest.Mock).mockImplementation(
        async (_draft, _stale, onCommitted) => {
            published = onCommitted({ uid: PROJECT_UID, name: 'A project' });
            await published;
            return { uid: PROJECT_UID, name: 'A project' };
        }
    );
    useStore.getState().projectsStore.setProjects([]);
    await openNoteProjectCreator();
    let result!: Promise<any>;
    act(() => {
        result = mockCreateFromNote!('A project');
    });
    const observed = result.catch((error) => error);
    localStorage.setItem(
        'currentUser',
        JSON.stringify({ uid: 'owner-b', timezone: 'Europe/Moscow' })
    );
    useStore
        .getState()
        .projectsStore.setProjects([
            { uid: 'owner-b-project', name: 'B project' },
        ]);
    await act(async () => {
        finish([{ uid: PROJECT_UID, name: 'A project' }]);
        await observed;
    });
    expect(useStore.getState().projectsStore.projects).toEqual([
        { uid: 'owner-b-project', name: 'B project' },
    ]);
});
it('keeps a concurrent newer canonical Project and new row during native success publication', async () => {
    let finish!: (rows: any[]) => void;
    const old = { uid: PROJECT_UID, name: 'Old', scope_etag: 'a'.repeat(64) },
        saved = { ...old, name: 'Saved', scope_etag: 'b'.repeat(64) },
        newer = { ...old, name: 'Newer', scope_etag: 'c'.repeat(64) },
        other = { uid: 'another-project', name: 'Concurrent' };
    (fetchProjects as jest.Mock).mockImplementation(
        () =>
            new Promise((done) => {
                finish = done;
            })
    );
    (createProject as jest.Mock).mockImplementation(
        async (_draft, _stale, onCommitted) => {
            await onCommitted(saved);
            return saved;
        }
    );
    useStore.getState().projectsStore.setProjects([old] as any);
    await openNoteProjectCreator();
    let result!: Promise<any>;
    act(() => {
        result = mockCreateFromNote!('Saved');
    });
    useStore.getState().projectsStore.setProjects([newer, other] as any);
    await act(async () => {
        finish([old]);
        await result;
    });
    expect(useStore.getState().projectsStore.projects).toEqual([newer, other]);
});

import QuickCaptureInput, {
    QuickCaptureInputHandle,
} from '../../Inbox/QuickCaptureInput';
import { createProjects } from '../../../utils/projectsService';
it('synchronously admits one Quick Capture batch and keeps its text frozen until Back', async () => {
    let fail!: (reason: Error) => void;
    const batch = createProjects as jest.Mock;
    batch.mockImplementation(
        () =>
            new Promise((_, reject) => {
                fail = reject;
            })
    );
    const ref = React.createRef<QuickCaptureInputHandle>(),
        next = jest.fn();
    useStore.getState().projectsStore.setProjects([]);
    render(
        <QuickCaptureInput
            ref={ref}
            initialValue="Draft +Studio"
            projects={[]}
            mode="edit"
            onSubmitOverride={next}
        />
    );
    const input = screen.getByRole('textbox');
    let first!: Promise<void>, second!: Promise<void>;
    act(() => {
        first = ref.current!.submit();
        second = ref.current!.submit();
    });
    await act(async () => {});
    expect(batch).toHaveBeenCalledTimes(1);
    expect(input).toBeDisabled();
    await act(async () => {
        fail(
            new (jest.requireActual(
                '../../../utils/scopePlannerAdapter'
            ).ScopePreviewCancelled)()
        );
        await Promise.all([first, second]);
    });
    expect(next).not.toHaveBeenCalled();
    expect(input).toHaveValue('Draft +Studio');
    expect(input).toBeEnabled();
});
