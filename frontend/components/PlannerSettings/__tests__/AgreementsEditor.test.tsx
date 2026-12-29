import { deserialize, serialize } from 'node:v8';
import React from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ProductionAgreementsEditor, {
    type AgreementsEditorProps,
} from '../AgreementsEditor';
import LifePlannerPlanningTab from '../../Profile/tabs/LifePlannerPlanningTab';
import PreparedScopeRequestHost, {
    __resetPreparedScopeRequestsForTests,
} from '../../Planner/PreparedScopeRequestHost';
import {
    PlannerHttpError,
    applyPlannerChanges,
    getPlannerContext,
    previewPlannerChanges,
} from '../../../utils/plannerService';
import { getCurrentUser } from '../../../utils/userUtils';
import { loadPlannerOwnerContext } from '../../../utils/scopePlannerAdapter';

beforeAll(() => {
    globalThis.structuredClone = (value) => deserialize(serialize(value));
});

jest.mock('../../../utils/plannerService', () => {
    const actual = jest.requireActual('../../../utils/plannerService');
    return {
        ...actual,
        previewPlannerChanges: jest.fn(),
        applyPlannerChanges: jest.fn(),
        getPlannerContext: jest.fn(),
    };
});
jest.mock('../../../utils/userUtils', () => ({ getCurrentUser: jest.fn() }));
jest.mock('../../../utils/scopePlannerAdapter', () => {
    const actual = jest.requireActual('../../../utils/scopePlannerAdapter');
    return { ...actual, loadPlannerOwnerContext: jest.fn() };
});

const previewMock = previewPlannerChanges as jest.MockedFunction<
    typeof previewPlannerChanges
>;
const applyMock = applyPlannerChanges as jest.MockedFunction<
    typeof applyPlannerChanges
>;
const getPlannerContextMock = getPlannerContext as jest.MockedFunction<
    typeof getPlannerContext
>;
const ownerMock = getCurrentUser as jest.MockedFunction<typeof getCurrentUser>;
const contextMock = loadPlannerOwnerContext as jest.MockedFunction<
    typeof loadPlannerOwnerContext
>;
const AgreementsEditor: React.FC<AgreementsEditorProps> = (props) => (
    <>
        <PreparedScopeRequestHost
            reload={async () => {
                await props.reload();
            }}
        />
        <ProductionAgreementsEditor {...props} />
    </>
);
const NOTE_UID = '00000000-0000-4000-8000-000000001501';
const ETAG_1 = '1'.repeat(64),
    ETAG_2 = '2'.repeat(64),
    ETAG_3 = '3'.repeat(64);

beforeEach(() => {
    __resetPreparedScopeRequestsForTests();
    jest.clearAllMocks();
    ownerMock.mockReturnValue({
        uid: 'owner-1',
        timezone: 'Europe/Moscow',
    } as any);
    contextMock.mockResolvedValue({
        agreement: {
            uid: NOTE_UID,
            content: 'Canonical agreement',
            etag: ETAG_3,
        },
    } as any);
});

it('waits for an explicit winner after stale Note ETag', async () => {
    const user = userEvent.setup();
    previewMock
        .mockRejectedValueOnce(
            new PlannerHttpError(412, 'STALE_VERSION', 'stale', {
                current: {
                    uid: NOTE_UID,
                    content: 'Server agreement',
                    etag: ETAG_2,
                },
            })
        )
        .mockResolvedValueOnce({
            summary: { operation_count: 1, effect_count: 1 },
            preview_hash: 'a'.repeat(64),
            impact_hash: null,
            protected_options: {},
            normalized_effects: [],
        });
    applyMock.mockResolvedValue({
        contract_version: 1,
        request_id: '00000000-0000-4000-8000-000000001502',
        context_etag: null,
        effects: [
            {
                type: 'agreement_update',
                target_type: 'agreement',
                uid: NOTE_UID,
                before: null,
                after: { etag: ETAG_3 },
            },
        ],
    });
    render(
        <AgreementsEditor
            agreement={{ uid: NOTE_UID, content: 'Original', etag: ETAG_1 }}
            reload={jest
                .fn()
                .mockResolvedValueOnce({
                    uid: NOTE_UID,
                    content: 'Server agreement',
                    etag: ETAG_2,
                })
                .mockResolvedValueOnce({
                    uid: NOTE_UID,
                    content: 'My draft',
                    etag: ETAG_3,
                })}
        />
    );
    await user.clear(screen.getByLabelText('Life Planner agreements'));
    await user.type(
        screen.getByLabelText('Life Planner agreements'),
        'My draft'
    );
    await user.click(screen.getByRole('button', { name: 'Preview agreement' }));
    expect(await screen.findByText('Server agreement')).toBeVisible();
    expect(applyMock).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Keep my draft' }));
    expect(previewMock).toHaveBeenLastCalledWith({
        changes: [
            {
                type: 'agreement_update',
                note_uid: NOTE_UID,
                expected_note_etag: ETAG_2,
                content: 'My draft',
            },
        ],
    });
});

it('uses the server version without previewing or applying again', async () => {
    const user = userEvent.setup();
    previewMock.mockRejectedValueOnce(
        new PlannerHttpError(412, 'STALE_VERSION', 'stale', {
            current: {
                uid: NOTE_UID,
                content: 'Server agreement',
                etag: ETAG_2,
            },
        })
    );
    render(
        <AgreementsEditor
            agreement={{ uid: NOTE_UID, content: 'Original', etag: ETAG_1 }}
            reload={jest.fn().mockResolvedValue({
                uid: NOTE_UID,
                content: 'Server agreement',
                etag: ETAG_2,
            })}
        />
    );
    await user.clear(screen.getByLabelText('Life Planner agreements'));
    await user.type(screen.getByLabelText('Life Planner agreements'), 'Draft');
    await user.click(screen.getByRole('button', { name: 'Preview agreement' }));
    await user.click(
        await screen.findByRole('button', { name: 'Use server version' })
    );
    expect(screen.getByLabelText('Life Planner agreements')).toHaveValue(
        'Server agreement'
    );
    expect(previewMock).toHaveBeenCalledTimes(1);
    expect(applyMock).not.toHaveBeenCalled();
});

it.each(['preview', 'apply'] as const)(
    'preserves the draft and requires an explicit route reload when %s conflict refetch fails',
    async (stage) => {
        const user = userEvent.setup(),
            reload = jest
                .fn()
                .mockRejectedValueOnce(new Error('network down'))
                .mockResolvedValue({
                    uid: NOTE_UID,
                    content: 'Server agreement',
                    etag: ETAG_2,
                });
        previewMock.mockResolvedValue({
            summary: { operation_count: 1, effect_count: 1 },
            preview_hash: 'a'.repeat(64),
            impact_hash: null,
            protected_options: {},
            normalized_effects: [],
        });
        if (stage === 'preview')
            previewMock.mockRejectedValueOnce(
                new PlannerHttpError(412, 'STALE_VERSION', 'stale', {})
            );
        else
            applyMock.mockRejectedValueOnce(
                new PlannerHttpError(412, 'STALE_VERSION', 'stale', {})
            );
        render(
            <AgreementsEditor
                agreement={{
                    uid: NOTE_UID,
                    content: 'Original',
                    etag: ETAG_1,
                }}
                reload={reload}
            />
        );
        await user.clear(screen.getByLabelText('Life Planner agreements'));
        await user.type(
            screen.getByLabelText('Life Planner agreements'),
            'My draft'
        );
        await user.click(
            screen.getByRole('button', { name: 'Preview agreement' })
        );
        if (stage === 'apply')
            await user.click(
                await screen.findByRole('button', { name: 'Apply changes' })
            );
        expect(
            await screen.findByText(/authoritative reload failed: network down/)
        ).toBeVisible();
        expect(screen.getByLabelText('Life Planner agreements')).toHaveValue(
            'My draft'
        );
        expect(
            screen.getByRole('button', { name: 'Preview agreement' })
        ).toBeDisabled();
        await user.click(
            screen.getByRole('button', { name: 'Reload planner data' })
        );
        const conflictDialog = await screen.findByRole('dialog', {
            name: 'Agreement changed elsewhere',
        });
        expect(conflictDialog).toBeVisible();
        expect(within(conflictDialog).getByText('My draft')).toBeVisible();
    }
);

it('latches a committed agreement until exact canonical recovery succeeds and never reapplies', async () => {
    let recover = false;
    const user = userEvent.setup(),
        reload = jest.fn().mockImplementation(async () => {
            if (!recover) throw new Error('network down');
            return { uid: NOTE_UID, content: 'My draft', etag: ETAG_3 };
        });
    contextMock.mockImplementation(async () => {
        if (!recover) throw new Error('network down');
        return {
            agreement: { uid: NOTE_UID, content: 'My draft', etag: ETAG_3 },
        } as any;
    });
    previewMock.mockResolvedValue({
        summary: { operation_count: 1, effect_count: 1 },
        preview_hash: 'a'.repeat(64),
        impact_hash: null,
        protected_options: {},
        normalized_effects: [],
    });
    applyMock.mockResolvedValue({
        contract_version: 1,
        request_id: '00000000-0000-4000-8000-000000001504',
        context_etag: null,
        effects: [],
    });
    render(
        <AgreementsEditor
            agreement={{ uid: NOTE_UID, content: 'Original', etag: ETAG_1 }}
            reload={reload}
        />
    );
    await user.clear(screen.getByLabelText('Life Planner agreements'));
    await user.type(
        screen.getByLabelText('Life Planner agreements'),
        'My draft'
    );
    await user.click(screen.getByRole('button', { name: 'Preview agreement' }));
    await user.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
        'recovery failed'
    );
    expect(screen.getByLabelText('Life Planner agreements')).toHaveValue(
        'My draft'
    );
    recover = true;
    await user.click(
        screen.getByRole('button', { name: 'Reload planner data' })
    );
    expect(screen.getByLabelText('Life Planner agreements')).toHaveValue(
        'My draft'
    );
    expect(applyMock).toHaveBeenCalledTimes(1);
});

it('requires Back before a prepared agreement draft may change', async () => {
    previewMock.mockResolvedValue({
        summary: { operation_count: 1, effect_count: 1 },
        preview_hash: 'a'.repeat(64),
        impact_hash: null,
        protected_options: {},
        normalized_effects: [],
    });
    const user = userEvent.setup();
    render(
        <AgreementsEditor
            agreement={{ uid: NOTE_UID, content: 'Original', etag: ETAG_1 }}
            reload={jest.fn()}
        />
    );
    await user.clear(screen.getByLabelText('Life Planner agreements'));
    await user.type(
        screen.getByLabelText('Life Planner agreements'),
        'First draft'
    );
    await user.click(screen.getByRole('button', { name: 'Preview agreement' }));
    expect(
        await screen.findByRole('dialog', { name: 'Confirm planner changes' })
    ).toBeVisible();
    expect(screen.getByLabelText('Life Planner agreements')).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByLabelText('Life Planner agreements')).toBeEnabled();
    await user.type(
        screen.getByLabelText('Life Planner agreements'),
        ' changed'
    );
});

it('coalesces same-turn agreement preview and apply activations', async () => {
    let releasePreview!: (value: any) => void,
        releaseApply!: (value: any) => void;
    previewMock.mockImplementationOnce(
        () => new Promise((resolve) => (releasePreview = resolve))
    );
    applyMock.mockImplementationOnce(
        () => new Promise((resolve) => (releaseApply = resolve))
    );
    const user = userEvent.setup(),
        reload = jest.fn().mockResolvedValue({
            uid: NOTE_UID,
            content: 'Draft',
            etag: ETAG_3,
        });
    render(
        <AgreementsEditor
            agreement={{ uid: NOTE_UID, content: 'Original', etag: ETAG_1 }}
            reload={reload}
        />
    );
    await user.clear(screen.getByLabelText('Life Planner agreements'));
    await user.type(screen.getByLabelText('Life Planner agreements'), 'Draft');
    const preview = screen.getByRole('button', {
        name: 'Preview agreement',
    });
    act(() => {
        preview.click();
        preview.click();
    });
    expect(previewMock).toHaveBeenCalledTimes(1);
    await act(async () =>
        releasePreview({
            summary: { operation_count: 1, effect_count: 1 },
            preview_hash: 'a'.repeat(64),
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
            request_id: '00000000-0000-4000-8000-000000001503',
            context_etag: null,
            effects: [],
        })
    );
});

it('retains late preparation across a full route and host remount', async () => {
    let release!: (value: any) => void;
    previewMock.mockImplementation(
        () => new Promise((resolve) => (release = resolve))
    );
    const first = render(
        <AgreementsEditor
            agreement={{ uid: NOTE_UID, content: 'Original', etag: ETAG_1 }}
            reload={jest.fn()}
        />
    );
    await userEvent.clear(screen.getByLabelText('Life Planner agreements'));
    await userEvent.type(
        screen.getByLabelText('Life Planner agreements'),
        'Draft'
    );
    await userEvent.click(
        screen.getByRole('button', { name: 'Preview agreement' })
    );
    first.unmount();
    await act(async () =>
        release({
            summary: { operation_count: 1, effect_count: 1 },
            preview_hash: 'a'.repeat(64),
            impact_hash: null,
            protected_options: {},
            normalized_effects: [],
        })
    );
    render(
        <AgreementsEditor
            agreement={{ uid: NOTE_UID, content: 'Original', etag: ETAG_1 }}
            reload={jest.fn()}
        />
    );
    expect(
        await screen.findByRole('dialog', { name: 'Confirm planner changes' })
    ).toBeVisible();
    expect(applyMock).not.toHaveBeenCalled();
});

it('routes a conflict from a detached agreement editor through the fresh host instead of its stale reload closure', async () => {
    previewMock.mockResolvedValue({
        summary: { operation_count: 1, effect_count: 1 },
        preview_hash: 'a'.repeat(64),
        impact_hash: null,
        protected_options: {},
        normalized_effects: [],
    });
    applyMock.mockRejectedValueOnce(
        new PlannerHttpError(412, 'STALE_VERSION', 'stale')
    );
    const staleReload = jest.fn().mockResolvedValue({
            uid: NOTE_UID,
            content: 'stale route',
            etag: ETAG_2,
        }),
        first = render(
            <AgreementsEditor
                agreement={{
                    uid: NOTE_UID,
                    content: 'Original',
                    etag: ETAG_1,
                }}
                reload={staleReload}
            />
        );
    await userEvent.clear(screen.getByLabelText('Life Planner agreements'));
    await userEvent.type(
        screen.getByLabelText('Life Planner agreements'),
        'Draft'
    );
    await userEvent.click(
        screen.getByRole('button', { name: 'Preview agreement' })
    );
    expect(
        await screen.findByRole('dialog', { name: 'Confirm planner changes' })
    ).toBeVisible();
    first.unmount();
    const freshReload = jest.fn().mockResolvedValue({
        uid: NOTE_UID,
        content: 'Canonical',
        etag: ETAG_2,
    });
    render(
        <AgreementsEditor
            agreement={{ uid: NOTE_UID, content: 'Original', etag: ETAG_1 }}
            reload={freshReload}
        />
    );
    await userEvent.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    await waitFor(() => expect(freshReload).toHaveBeenCalledTimes(1));
    expect(staleReload).not.toHaveBeenCalled();
    expect(applyMock).toHaveBeenCalledTimes(1);
});

it('recovers a late committed agreement through the fresh host without a second Apply', async () => {
    let release!: (value: any) => void;
    previewMock.mockResolvedValue({
        summary: { operation_count: 1, effect_count: 1 },
        preview_hash: 'a'.repeat(64),
        impact_hash: null,
        protected_options: {},
        normalized_effects: [],
    });
    applyMock.mockImplementation(
        () => new Promise((resolve) => (release = resolve))
    );
    const firstReload = jest.fn().mockResolvedValue({
            uid: NOTE_UID,
            content: 'Draft',
            etag: ETAG_3,
        }),
        first = render(
            <AgreementsEditor
                agreement={{
                    uid: NOTE_UID,
                    content: 'Original',
                    etag: ETAG_1,
                }}
                reload={firstReload}
            />
        );
    await userEvent.clear(screen.getByLabelText('Life Planner agreements'));
    await userEvent.type(
        screen.getByLabelText('Life Planner agreements'),
        'Draft'
    );
    await userEvent.click(
        screen.getByRole('button', { name: 'Preview agreement' })
    );
    await userEvent.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    first.unmount();
    await act(async () =>
        release({
            contract_version: 1,
            request_id: '00000000-0000-4000-8000-000000001505',
            context_etag: null,
            effects: [
                {
                    type: 'agreement_update',
                    target_type: 'agreement',
                    uid: NOTE_UID,
                    before: null,
                    after: { etag: ETAG_3 },
                },
            ],
        })
    );
    const freshReload = jest.fn().mockResolvedValue({
        uid: NOTE_UID,
        content: 'Draft',
        etag: ETAG_3,
    });
    render(
        <AgreementsEditor
            agreement={{ uid: NOTE_UID, content: 'Original', etag: ETAG_1 }}
            reload={freshReload}
        />
    );
    await userEvent.click(
        await screen.findByRole('button', { name: 'Reload planner data' })
    );
    expect(applyMock).toHaveBeenCalledTimes(1);
    expect(freshReload).toHaveBeenCalled();
});

it('treats agreement Apply-time 422 as definitive and never offers exact replay', async () => {
    previewMock.mockResolvedValue({
        summary: { operation_count: 1, effect_count: 1 },
        preview_hash: 'a'.repeat(64),
        impact_hash: null,
        protected_options: {},
        normalized_effects: [],
    });
    applyMock.mockRejectedValueOnce(
        new PlannerHttpError(422, 'VALIDATION_FAILED', 'invalid agreement')
    );
    render(
        <AgreementsEditor
            agreement={{ uid: NOTE_UID, content: 'Original', etag: ETAG_1 }}
            reload={jest.fn()}
        />
    );
    await userEvent.clear(screen.getByLabelText('Life Planner agreements'));
    await userEvent.type(
        screen.getByLabelText('Life Planner agreements'),
        'Draft'
    );
    await userEvent.click(
        screen.getByRole('button', { name: 'Preview agreement' })
    );
    await userEvent.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
        'invalid agreement'
    );
    expect(
        screen.queryByRole('button', { name: /Retry exact/i })
    ).not.toBeInTheDocument();
    expect(applyMock).toHaveBeenCalledTimes(1);
});

it('never publishes an agreement loaded for a previous owner after auth changes', async () => {
    let resolveContext!: (value: any) => void;
    getPlannerContextMock.mockImplementationOnce(
        () => new Promise((resolve) => (resolveContext = resolve))
    );
    render(<LifePlannerPlanningTab isActive />);
    await waitFor(() =>
        expect(getPlannerContextMock).toHaveBeenCalledWith(
            {
                from: expect.any(String),
                to: expect.any(String),
            },
            'owner-1'
        )
    );
    ownerMock.mockReturnValue({ uid: 'owner-2', timezone: 'UTC' } as any);
    await act(async () =>
        resolveContext({
            agreement: {
                uid: NOTE_UID,
                content: 'Owner one secret',
                etag: ETAG_1,
            },
        })
    );
    expect(
        screen.queryByLabelText('Life Planner agreements')
    ).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(
        'Loading Life Planner'
    );
    expect(screen.queryByText('Owner one secret')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(previewMock).not.toHaveBeenCalled();
    expect(applyMock).not.toHaveBeenCalled();
});
