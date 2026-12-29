import { MemoryRouter } from 'react-router-dom';
jest.mock('../../../../i18n', () => ({
    __esModule: true,
    default: { language: 'en', t: (key: string) => key, on: () => undefined },
}));
import ProfileSettings from '../../ProfileSettings';
import { fetchApiKeys, revokeApiKey } from '../../../../utils/apiKeysService';
import { getFeatureFlags } from '../../../../utils/featureFlags';
const mockProfileSuccess = jest.fn(),
    mockProfileError = jest.fn();
jest.mock('../../../../utils/apiKeysService', () => ({
    fetchApiKeys: jest.fn(),
    revokeApiKey: jest.fn(),
}));
jest.mock('../../../../utils/featureFlags', () => ({
    getFeatureFlags: jest.fn(),
}));
jest.mock('../../../Shared/ToastContext', () => ({
    useToast: () => ({
        showSuccessToast: mockProfileSuccess,
        showErrorToast: mockProfileError,
    }),
}));
jest.mock('react-i18next', () => {
    const t = (key: string, fallback?: unknown) =>
        typeof fallback === 'string' ? fallback : key;
    const i18n = {
        language: 'en',
        on: () => undefined,
        off: () => undefined,
        changeLanguage: async () => undefined,
    };
    return { useTranslation: () => ({ t, i18n }) };
});
// Keep the real Profile credential composition; unrelated inactive panels are fixture leaves.
jest.mock('../GeneralTab', () => () => null);
jest.mock('../AppearanceTab', () => () => null);
jest.mock('../SecurityTab', () => () => null);
jest.mock('../OIDCTab', () => () => null);
jest.mock('../FeaturesTab', () => () => null);
jest.mock('../TelegramTab', () => () => null);
jest.mock('../NotificationsTab', () => () => null);
jest.mock('../KeyboardShortcutsTab', () => () => null);
jest.mock('../McpTab', () => () => null);
jest.mock('../CalDAVTab', () => () => null);
jest.mock('../AIAssistantTab', () => () => null);

import React from 'react';
import {
    act,
    fireEvent,
    render,
    screen,
    waitFor,
} from '@testing-library/react';
import realUserEvent from '@testing-library/user-event';
const userEvent = {
    click: async (...args: Parameters<typeof realUserEvent.click>) => {
        await act(async () => {
            await realUserEvent.click(...args);
        });
    },
    setup: () => {
        const user = realUserEvent.setup();
        return {
            ...user,
            click: async (...args: Parameters<typeof user.click>) => {
                await act(async () => {
                    await user.click(...args);
                });
            },
        };
    },
};
import LifePlannerAccessTab from '../LifePlannerAccessTab';
import ApiKeysTab from '../ApiKeysTab';
import {
    issueMcpToken,
    listMcpTokens,
    probeMcpToken,
    revokeMcpToken,
} from '../../../../utils/mcpTokenService';
import {
    __resetMcpTokenHandoffRegistryForTests,
    getMcpTokenHandoffSnapshot,
    acceptMcpTokenList,
    setMcpTokenHandoffFailure,
    beginMcpTokenIssue,
    recordMcpTokenIssued,
} from '../../../../utils/mcpTokenHandoffRegistry';
import { PlannerHttpError } from '../../../../utils/plannerService';
import { getCurrentUser } from '../../../../utils/userUtils';
jest.mock('../../../../utils/mcpTokenService');
jest.mock('../../../../utils/userUtils', () => ({ getCurrentUser: jest.fn() }));
const listMock = listMcpTokens as jest.MockedFunction<typeof listMcpTokens>;
const issueMock = issueMcpToken as jest.MockedFunction<typeof issueMcpToken>;
const probeMock = probeMcpToken as jest.MockedFunction<typeof probeMcpToken>;
const revokeMock = revokeMcpToken as jest.MockedFunction<typeof revokeMcpToken>;
const ownerMock = getCurrentUser as jest.MockedFunction<typeof getCurrentUser>;
const rawToken = (id: number, fill: string) =>
    `tt_${String(id).padStart(9, '0')}${fill.repeat(55)}`;
const token = (id: number) => ({
    id,
    name: `Hermes ${id}`,
    token_prefix: `tt_${String(id).padStart(9, '0')}`,
    created_at: '2026-09-01T00:00:00.000Z',
    expires_at: null,
    revoked_at: null,
});
beforeEach(() => {
    __resetMcpTokenHandoffRegistryForTests();
    jest.resetAllMocks();
    ownerMock.mockReturnValue({ uid: 'owner-1', timezone: 'UTC' } as any);
});
it('clears the one-time secret after probe and when the tab deactivates', async () => {
    listMock
        .mockResolvedValueOnce({
            api_keys: [token(1)],
            mcp_token_set_etag: 'a'.repeat(64),
        })
        .mockResolvedValue({
            api_keys: [token(1), token(2)],
            mcp_token_set_etag: 'b'.repeat(64),
        });
    issueMock.mockResolvedValue({
        token: rawToken(2, 'b'),
        credential: { ...token(2), credential_prefix: 'tt_000000002' },
    });
    probeMock.mockResolvedValue([
        'get_planner_context',
        'preview_planner_changes',
        'apply_planner_changes',
    ]);
    revokeMock.mockResolvedValue({
        credential: {
            ...token(1),
            credential_prefix: 'tt_000000001',
            revoked_at: '2026-09-01T01:00:00.000Z',
        },
    });
    const view = render(<LifePlannerAccessTab isActive />);
    await userEvent.click(
        await screen.findByRole('button', { name: 'Issue replacement' })
    );
    expect(screen.getByLabelText('New Hermes token')).toHaveTextContent(
        rawToken(2, 'b')
    );
    await userEvent.click(
        screen.getByRole('button', { name: 'Test connection' })
    );
    expect(
        await screen.findByText('Connected · 3 planner tools')
    ).toBeVisible();
    expect(screen.queryByLabelText('New Hermes token')).not.toBeInTheDocument();
    expect(
        screen.getByRole('button', { name: 'Revoke Hermes 1 · 1' })
    ).toBeEnabled();
    await act(async () => {
        view.rerender(<LifePlannerAccessTab isActive={false} />);
    });
    await act(async () => {
        view.rerender(<LifePlannerAccessTab isActive />);
    });
    expect(screen.queryByLabelText('New Hermes token')).not.toBeInTheDocument();
});
it('copies and probes from one captured value, then clears it even on failure', async () => {
    const writeText = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText },
    });
    listMock
        .mockResolvedValueOnce({
            api_keys: [token(1)],
            mcp_token_set_etag: 'a'.repeat(64),
        })
        .mockResolvedValue({
            api_keys: [token(1), token(2)],
            mcp_token_set_etag: 'b'.repeat(64),
        });
    issueMock.mockResolvedValue({
        token: rawToken(2, 'c'),
        credential: { ...token(2), credential_prefix: 'tt_000000002' },
    });
    probeMock.mockRejectedValue(new Error('MCP_HTTP_503'));
    const view = render(<LifePlannerAccessTab isActive />);
    await userEvent.click(
        await screen.findByRole('button', { name: 'Issue replacement' })
    );
    await userEvent.click(
        screen.getByRole('button', { name: 'Copy and test connection' })
    );
    expect(writeText).toHaveBeenCalledWith(rawToken(2, 'c'));
    expect(probeMock).toHaveBeenCalledWith(rawToken(2, 'c'));
    expect(screen.queryByLabelText('New Hermes token')).not.toBeInTheDocument();
    view.unmount();
});
it.each(['probe', 'clipboard'] as const)(
    'revokes the exact failed replacement after %s failure before permitting another issue',
    async (failure) => {
        const user = userEvent.setup();
        const writeText =
            failure === 'clipboard'
                ? jest.fn().mockRejectedValue(new Error('clipboard denied'))
                : jest.fn().mockResolvedValue(undefined);
        Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: { writeText },
        });
        listMock
            .mockResolvedValueOnce({
                api_keys: [token(1)],
                mcp_token_set_etag: 'a'.repeat(64),
            })
            .mockResolvedValueOnce({
                api_keys: [token(1), token(2)],
                mcp_token_set_etag: 'b'.repeat(64),
            })
            .mockResolvedValueOnce({
                api_keys: [
                    token(1),
                    { ...token(2), revoked_at: '2026-09-01T01:00:00Z' },
                ],
                mcp_token_set_etag: 'c'.repeat(64),
            });
        issueMock.mockResolvedValue({
            token: rawToken(2, 'c'),
            credential: { ...token(2), credential_prefix: 'tt_000000002' },
        });
        probeMock.mockImplementation(async () => {
            if (failure === 'probe') throw new Error('MCP_HTTP_503');
            return [
                'get_planner_context',
                'preview_planner_changes',
                'apply_planner_changes',
            ];
        });
        revokeMock.mockResolvedValue({
            credential: {
                ...token(2),
                credential_prefix: 'tt_000000002',
                revoked_at: '2026-09-01T01:00:00Z',
            },
        });
        render(<LifePlannerAccessTab isActive />);
        await user.click(
            await screen.findByRole('button', { name: 'Issue replacement' })
        );
        const verifyButton = await screen.findByRole('button', {
            name:
                failure === 'clipboard'
                    ? 'Copy and test connection'
                    : 'Test connection',
        });
        await waitFor(() => expect(verifyButton).toBeEnabled());
        await user.click(verifyButton);
        const cleanup = await screen.findByRole('button', {
            name: 'Revoke failed replacement 2',
        });
        await waitFor(() => expect(cleanup).toBeEnabled());
        expect(
            screen.queryByLabelText('New Hermes token')
        ).not.toBeInTheDocument();
        await user.click(cleanup);
        expect(revokeMock).toHaveBeenCalledWith(
            expect.objectContaining({
                id: 2,
                tokenSetEtag: 'b'.repeat(64),
                idempotencyKey: expect.any(String),
            })
        );
        await waitFor(() =>
            expect(
                screen.getByRole('button', { name: 'Issue replacement' })
            ).toBeEnabled()
        );
        if (failure === 'clipboard') expect(probeMock).not.toHaveBeenCalled();
        else expect(probeMock).toHaveBeenCalledTimes(1);
    }
);
it('reconciles a committed failed-replacement revoke without sending it twice after refresh failure', async () => {
    Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: jest.fn().mockResolvedValue(undefined) },
    });
    listMock
        .mockResolvedValueOnce({
            api_keys: [token(1)],
            mcp_token_set_etag: 'a'.repeat(64),
        })
        .mockResolvedValueOnce({
            api_keys: [token(1), token(2)],
            mcp_token_set_etag: 'b'.repeat(64),
        })
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValueOnce({
            api_keys: [
                token(1),
                { ...token(2), revoked_at: '2026-09-01T01:00:00Z' },
            ],
            mcp_token_set_etag: 'c'.repeat(64),
        });
    issueMock.mockResolvedValue({
        token: rawToken(2, 'c'),
        credential: { ...token(2), credential_prefix: 'tt_000000002' },
    });
    probeMock.mockRejectedValue(new Error('MCP_HTTP_503'));
    revokeMock.mockResolvedValue({
        credential: {
            ...token(2),
            credential_prefix: 'tt_000000002',
            revoked_at: '2026-09-01T01:00:00Z',
        },
    });
    const user = userEvent.setup();
    render(<LifePlannerAccessTab isActive />);
    await user.click(
        await screen.findByRole('button', { name: 'Issue replacement' })
    );
    const verifyButton = await screen.findByRole('button', {
        name: 'Test connection',
    });
    await waitFor(() => expect(verifyButton).toBeEnabled());
    await user.click(verifyButton);
    const cleanup = await screen.findByRole('button', {
        name: 'Revoke failed replacement 2',
    });
    await waitFor(() => expect(cleanup).toBeEnabled());
    await user.click(cleanup);
    expect(
        await screen.findByText(/revoke committed.*refresh failed/i)
    ).toBeVisible();
    expect(revokeMock).toHaveBeenCalledTimes(1);
    await user.click(
        screen.getByRole('button', { name: 'Reload credential list' })
    );
    expect(revokeMock).toHaveBeenCalledTimes(1);
    await waitFor(() =>
        expect(
            screen.getByRole('button', { name: 'Issue replacement' })
        ).toBeEnabled()
    );
});
it('renders the one-time secret before a failing refresh and never issues again accidentally', async () => {
    let rejectRefresh!: (error: Error) => void;
    listMock
        .mockResolvedValueOnce({
            api_keys: [token(1)],
            mcp_token_set_etag: 'a'.repeat(64),
        })
        .mockReturnValueOnce(
            new Promise((_, reject) => {
                rejectRefresh = reject;
            })
        );
    issueMock.mockResolvedValue({
        token: rawToken(2, 'd'),
        credential: { ...token(2), credential_prefix: 'tt_000000002' },
    });
    const user = userEvent.setup();
    render(<LifePlannerAccessTab isActive />);
    await user.click(
        await screen.findByRole('button', { name: 'Issue replacement' })
    );
    expect(await screen.findByLabelText('New Hermes token')).toHaveTextContent(
        rawToken(2, 'd')
    );
    expect(
        screen.getByRole('button', { name: 'Issue replacement' })
    ).toBeDisabled();
    await act(async () => {
        rejectRefresh(new Error('offline'));
    });
    expect(await screen.findByText(/Token issued and retained/)).toBeVisible();
    expect(issueMock).toHaveBeenCalledTimes(1);
});
it('reuses one issue and exact-row revoke receipt across network and 5xx ambiguity', async () => {
    listMock
        .mockResolvedValueOnce({
            api_keys: [token(1)],
            mcp_token_set_etag: 'a'.repeat(64),
        })
        .mockResolvedValue({
            api_keys: [token(1), token(2)],
            mcp_token_set_etag: 'b'.repeat(64),
        });
    issueMock
        .mockRejectedValueOnce(
            new PlannerHttpError(503, 'UPSTREAM_TIMEOUT', 'timeout')
        )
        .mockResolvedValueOnce({
            token: rawToken(2, 'e'),
            credential: { ...token(2), credential_prefix: 'tt_000000002' },
        });
    probeMock.mockResolvedValue([
        'get_planner_context',
        'preview_planner_changes',
        'apply_planner_changes',
    ]);
    revokeMock
        .mockRejectedValueOnce(
            new PlannerHttpError(503, 'UPSTREAM_TIMEOUT', 'timeout')
        )
        .mockResolvedValueOnce({
            credential: {
                ...token(1),
                credential_prefix: 'tt_000000001',
                revoked_at: '2026-09-01T01:00:00.000Z',
            },
        });
    const user = userEvent.setup();
    render(<LifePlannerAccessTab isActive />);
    await user.click(
        await screen.findByRole('button', { name: 'Issue replacement' })
    );
    await screen.findByText(/same issue receipt/);
    await user.click(screen.getByRole('button', { name: 'Issue replacement' }));
    await user.click(
        await screen.findByRole('button', { name: 'Test connection' })
    );
    await user.click(
        screen.getByRole('button', { name: 'Revoke Hermes 1 · 1' })
    );
    await screen.findByText(/same revoke receipt/);
    await user.click(
        screen.getByRole('button', { name: 'Revoke Hermes 1 · 1' })
    );
    expect(issueMock.mock.calls[0][0].idempotencyKey).toBe(
        issueMock.mock.calls[1][0].idempotencyKey
    );
    expect(revokeMock.mock.calls[0][0]).toMatchObject({ id: 1 });
    expect(revokeMock.mock.calls[0][0].idempotencyKey).toBe(
        revokeMock.mock.calls[1][0].idempotencyKey
    );
});
it('turns a late issue success across unmount/remount into exact unrecoverable cleanup', async () => {
    let resolveIssue!: (value: any) => void;
    listMock
        .mockResolvedValueOnce({
            api_keys: [token(1)],
            mcp_token_set_etag: 'a'.repeat(64),
        })
        .mockResolvedValueOnce({
            api_keys: [token(1), token(2)],
            mcp_token_set_etag: 'b'.repeat(64),
        })
        .mockResolvedValueOnce({
            api_keys: [
                token(1),
                { ...token(2), revoked_at: '2026-09-01T01:00:00Z' },
            ],
            mcp_token_set_etag: 'c'.repeat(64),
        });
    issueMock.mockReturnValue(
        new Promise((resolve) => {
            resolveIssue = resolve;
        })
    );
    revokeMock.mockResolvedValue({
        credential: {
            ...token(2),
            credential_prefix: 'tt_000000002',
            revoked_at: '2026-09-01T01:00:00Z',
        },
    });
    const user = userEvent.setup(),
        first = render(<LifePlannerAccessTab isActive />);
    await user.click(
        await screen.findByRole('button', { name: 'Issue replacement' })
    );
    first.unmount();
    render(<LifePlannerAccessTab isActive />);
    expect(
        screen.getByRole('button', { name: 'Issue replacement' })
    ).toBeDisabled();
    await act(async () => {
        resolveIssue({
            token: rawToken(2, 'f'),
            credential: { ...token(2), credential_prefix: 'tt_000000002' },
        });
    });
    expect(screen.queryByLabelText('New Hermes token')).not.toBeInTheDocument();
    expect(JSON.stringify(getMcpTokenHandoffSnapshot('owner-1'))).not.toContain(
        rawToken(2, 'f')
    );
    await user.click(
        await screen.findByRole('button', { name: 'Reload credential list' })
    );
    const cleanup = await screen.findByRole('button', {
        name: 'Revoke unrecoverable 2 · tt_000000002',
    });
    expect(
        screen.getByRole('button', { name: 'Issue replacement' })
    ).toBeDisabled();
    await user.click(cleanup);
    expect(revokeMock).toHaveBeenCalledWith(
        expect.objectContaining({
            id: 2,
            tokenSetEtag: 'b'.repeat(64),
            idempotencyKey: expect.any(String),
        })
    );
    expect(
        await screen.findByRole('button', { name: 'Issue replacement' })
    ).toBeEnabled();
    expect(issueMock).toHaveBeenCalledTimes(1);
});
it('retains the exact issue receipt across a network-ambiguous unmount/remount', async () => {
    let rejectIssue!: (error: Error) => void;
    listMock
        .mockResolvedValueOnce({
            api_keys: [token(1)],
            mcp_token_set_etag: 'a'.repeat(64),
        })
        .mockResolvedValueOnce({
            api_keys: [token(1), token(2)],
            mcp_token_set_etag: 'b'.repeat(64),
        });
    issueMock
        .mockReturnValueOnce(
            new Promise((_, reject) => {
                rejectIssue = reject;
            })
        )
        .mockResolvedValueOnce({
            token: rawToken(2, 'e'),
            credential: { ...token(2), credential_prefix: 'tt_000000002' },
        });
    const user = userEvent.setup(),
        first = render(<LifePlannerAccessTab isActive />);
    await user.click(
        await screen.findByRole('button', { name: 'Issue replacement' })
    );
    const receipt = issueMock.mock.calls[0][0].idempotencyKey;
    first.unmount();
    render(<LifePlannerAccessTab isActive />);
    expect(
        screen.getByRole('button', { name: 'Issue replacement' })
    ).toBeDisabled();
    await act(async () => {
        rejectIssue(new TypeError('offline'));
    });
    const retry = screen.getByRole('button', { name: 'Issue replacement' });
    await waitFor(() => expect(retry).toBeEnabled());
    await user.click(retry);
    expect(issueMock.mock.calls[1][0]).toMatchObject({
        idempotencyKey: receipt,
        tokenSetEtag: 'a'.repeat(64),
    });
    expect(await screen.findByLabelText('New Hermes token')).toHaveTextContent(
        rawToken(2, 'e')
    );
});
it('reconciles a late committed revoke after unmount by list only', async () => {
    let resolveRevoke!: (value: any) => void;
    listMock
        .mockResolvedValueOnce({
            api_keys: [token(1)],
            mcp_token_set_etag: 'a'.repeat(64),
        })
        .mockResolvedValueOnce({
            api_keys: [token(1), token(2)],
            mcp_token_set_etag: 'b'.repeat(64),
        })
        .mockResolvedValueOnce({
            api_keys: [
                { ...token(1), revoked_at: '2026-09-01T01:00:00Z' },
                token(2),
            ],
            mcp_token_set_etag: 'c'.repeat(64),
        });
    issueMock.mockResolvedValue({
        token: rawToken(2, 'd'),
        credential: { ...token(2), credential_prefix: 'tt_000000002' },
    });
    probeMock.mockResolvedValue([
        'get_planner_context',
        'preview_planner_changes',
        'apply_planner_changes',
    ]);
    revokeMock.mockReturnValue(
        new Promise((resolve) => {
            resolveRevoke = resolve;
        })
    );
    const user = userEvent.setup(),
        first = render(<LifePlannerAccessTab isActive />);
    await user.click(
        await screen.findByRole('button', { name: 'Issue replacement' })
    );
    await user.click(
        await screen.findByRole('button', { name: 'Test connection' })
    );
    await user.click(
        await screen.findByRole('button', { name: 'Revoke Hermes 1 · 1' })
    );
    first.unmount();
    render(<LifePlannerAccessTab isActive />);
    await act(async () => {
        resolveRevoke({
            credential: {
                ...token(1),
                credential_prefix: 'tt_000000001',
                revoked_at: '2026-09-01T01:00:00Z',
            },
        });
    });
    await user.click(
        await screen.findByRole('button', { name: 'Reload credential list' })
    );
    expect(revokeMock).toHaveBeenCalledTimes(1);
    expect(
        await screen.findByRole('button', { name: 'Finish handoff' })
    ).toBeEnabled();
});
it('retains an ambiguous exact-row revoke receipt across unmount/remount', async () => {
    let rejectRevoke!: (error: Error) => void;
    listMock
        .mockResolvedValueOnce({
            api_keys: [token(1)],
            mcp_token_set_etag: 'a'.repeat(64),
        })
        .mockResolvedValueOnce({
            api_keys: [token(1), token(2)],
            mcp_token_set_etag: 'b'.repeat(64),
        })
        .mockResolvedValueOnce({
            api_keys: [token(1), token(2)],
            mcp_token_set_etag: 'b'.repeat(64),
        })
        .mockResolvedValueOnce({
            api_keys: [
                { ...token(1), revoked_at: '2026-09-01T01:00:00Z' },
                token(2),
            ],
            mcp_token_set_etag: 'c'.repeat(64),
        });
    issueMock.mockResolvedValue({
        token: rawToken(2, 'c'),
        credential: { ...token(2), credential_prefix: 'tt_000000002' },
    });
    probeMock.mockResolvedValue([
        'get_planner_context',
        'preview_planner_changes',
        'apply_planner_changes',
    ]);
    revokeMock
        .mockReturnValueOnce(
            new Promise((_, reject) => {
                rejectRevoke = reject;
            })
        )
        .mockResolvedValueOnce({
            credential: {
                ...token(1),
                credential_prefix: 'tt_000000001',
                revoked_at: '2026-09-01T01:00:00Z',
            },
        });
    const user = userEvent.setup(),
        first = render(<LifePlannerAccessTab isActive />);
    await user.click(
        await screen.findByRole('button', { name: 'Issue replacement' })
    );
    await user.click(
        await screen.findByRole('button', { name: 'Test connection' })
    );
    await user.click(
        await screen.findByRole('button', { name: 'Revoke Hermes 1 · 1' })
    );
    const receipt = revokeMock.mock.calls[0][0].idempotencyKey;
    first.unmount();
    render(<LifePlannerAccessTab isActive />);
    await act(async () => {
        rejectRevoke(new TypeError('offline'));
    });
    await user.click(
        await screen.findByRole('button', { name: 'Reload credential list' })
    );
    const retry = await screen.findByRole('button', {
        name: 'Revoke Hermes 1 · 1',
    });
    await waitFor(() => expect(retry).toBeEnabled());
    await user.click(retry);
    expect(revokeMock.mock.calls[1][0]).toMatchObject({
        id: 1,
        idempotencyKey: receipt,
        tokenSetEtag: 'b'.repeat(64),
    });
    expect(
        await screen.findByRole('button', { name: 'Finish handoff' })
    ).toBeEnabled();
});
it('uses a new receipt after semantic conflict and locks issue when reconciliation reload fails', async () => {
    listMock
        .mockResolvedValueOnce({
            api_keys: [token(1)],
            mcp_token_set_etag: 'a'.repeat(64),
        })
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValueOnce({
            api_keys: [token(1)],
            mcp_token_set_etag: 'b'.repeat(64),
        });
    issueMock.mockRejectedValueOnce(
        new PlannerHttpError(412, 'STALE_VERSION', 'stale')
    );
    const user = userEvent.setup();
    render(<LifePlannerAccessTab isActive />);
    await user.click(
        await screen.findByRole('button', { name: 'Issue replacement' })
    );
    expect(
        await screen.findByRole('button', { name: 'Issue replacement' })
    ).toBeDisabled();
    expect(
        screen.getByRole('button', { name: 'Reload credential list' })
    ).toBeEnabled();
    await user.click(
        screen.getByRole('button', { name: 'Reload credential list' })
    );
    expect(
        screen.getByRole('button', { name: 'Issue replacement' })
    ).toBeEnabled();
    expect(issueMock).toHaveBeenCalledTimes(1);
});
it('requires exact unrecoverable credential revoke before a new issue', async () => {
    listMock
        .mockResolvedValueOnce({
            api_keys: [token(1)],
            mcp_token_set_etag: 'a'.repeat(64),
        })
        .mockResolvedValueOnce({
            api_keys: [token(1), token(7)],
            mcp_token_set_etag: 'b'.repeat(64),
        })
        .mockResolvedValueOnce({
            api_keys: [
                token(1),
                { ...token(7), revoked_at: '2026-09-01T01:00:00Z' },
            ],
            mcp_token_set_etag: 'c'.repeat(64),
        });
    issueMock.mockRejectedValueOnce(
        new PlannerHttpError(409, 'SECRET_NOT_REPLAYABLE', 'lost', {
            credential: { id: 7, credential_prefix: 'tt_000000007' },
        })
    );
    revokeMock.mockResolvedValue({
        credential: {
            ...token(7),
            credential_prefix: 'tt_000000007',
            revoked_at: '2026-09-01T01:00:00Z',
        },
    });
    const user = userEvent.setup();
    render(<LifePlannerAccessTab isActive />);
    await user.click(
        await screen.findByRole('button', { name: 'Issue replacement' })
    );
    expect(
        await screen.findByText(/credential 7 \(tt_000000007\)/i)
    ).toBeVisible();
    expect(
        screen.getByRole('button', { name: 'Issue replacement' })
    ).toBeDisabled();
    await user.click(
        screen.getByRole('button', {
            name: 'Revoke unrecoverable 7 · tt_000000007',
        })
    );
    expect(revokeMock).toHaveBeenCalledWith(
        expect.objectContaining({ id: 7, tokenSetEtag: 'b'.repeat(64) })
    );
    expect(
        await screen.findByRole('button', { name: 'Issue replacement' })
    ).toBeEnabled();
});
it('fails closed when SECRET_NOT_REPLAYABLE omits the exact cleanup identity', async () => {
    listMock
        .mockResolvedValueOnce({
            api_keys: [token(1)],
            mcp_token_set_etag: 'a'.repeat(64),
        })
        .mockResolvedValueOnce({
            api_keys: [token(1), token(7)],
            mcp_token_set_etag: 'b'.repeat(64),
        });
    issueMock.mockRejectedValueOnce(
        new PlannerHttpError(409, 'SECRET_NOT_REPLAYABLE', 'lost', {
            credential: {},
        })
    );
    const user = userEvent.setup();
    render(<LifePlannerAccessTab isActive />);
    await user.click(
        await screen.findByRole('button', { name: 'Issue replacement' })
    );
    expect(
        await screen.findByText(
            /lacked exact credential id\/prefix.*contact support/i
        )
    ).toBeVisible();
    expect(getMcpTokenHandoffSnapshot('owner-1').handoff.kind).toBe('blocked');
    expect(
        screen.getByRole('button', { name: 'Issue replacement' })
    ).toBeDisabled();
    expect(
        screen.queryByRole('button', { name: /Revoke unrecoverable/ })
    ).not.toBeInTheDocument();
    expect(issueMock).toHaveBeenCalledTimes(1);
});
it('never chooses the first active old token implicitly', async () => {
    listMock
        .mockResolvedValueOnce({
            api_keys: [token(1), token(3)],
            mcp_token_set_etag: 'a'.repeat(64),
        })
        .mockResolvedValue({
            api_keys: [token(1), token(2), token(3)],
            mcp_token_set_etag: 'b'.repeat(64),
        });
    issueMock.mockResolvedValue({
        token: rawToken(2, 'f'),
        credential: { ...token(2), credential_prefix: 'tt_000000002' },
    });
    probeMock.mockResolvedValue([
        'get_planner_context',
        'preview_planner_changes',
        'apply_planner_changes',
    ]);
    revokeMock.mockResolvedValue({
        credential: {
            ...token(3),
            credential_prefix: 'tt_000000003',
            revoked_at: '2026-09-01T01:00:00Z',
        },
    });
    const user = userEvent.setup();
    render(<LifePlannerAccessTab isActive />);
    await user.click(
        await screen.findByRole('button', { name: 'Issue replacement' })
    );
    await user.click(screen.getByRole('button', { name: 'Test connection' }));
    expect(
        screen.getByRole('button', { name: 'Revoke Hermes 1 · 1' })
    ).toBeVisible();
    await user.click(
        screen.getByRole('button', { name: 'Revoke Hermes 3 · 3' })
    );
    expect(revokeMock).toHaveBeenCalledTimes(1);
    expect(revokeMock).toHaveBeenCalledWith(expect.objectContaining({ id: 3 }));
});
it('never repeats a committed exact revoke when its authoritative list refresh fails', async () => {
    listMock
        .mockResolvedValueOnce({
            api_keys: [token(1)],
            mcp_token_set_etag: 'a'.repeat(64),
        })
        .mockResolvedValueOnce({
            api_keys: [token(1), token(7)],
            mcp_token_set_etag: 'b'.repeat(64),
        })
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValueOnce({
            api_keys: [
                token(1),
                { ...token(7), revoked_at: '2026-09-01T01:00:00Z' },
            ],
            mcp_token_set_etag: 'c'.repeat(64),
        });
    issueMock.mockRejectedValue(
        new PlannerHttpError(409, 'SECRET_NOT_REPLAYABLE', 'lost', {
            credential: { id: 7, credential_prefix: 'tt_000000007' },
        })
    );
    revokeMock.mockResolvedValue({
        credential: {
            ...token(7),
            credential_prefix: 'tt_000000007',
            revoked_at: '2026-09-01T01:00:00Z',
        } as any,
    });
    const user = userEvent.setup();
    render(<LifePlannerAccessTab isActive />);
    await user.click(
        await screen.findByRole('button', { name: 'Issue replacement' })
    );
    await user.click(
        await screen.findByRole('button', {
            name: 'Revoke unrecoverable 7 · tt_000000007',
        })
    );
    expect(
        await screen.findByText(/revoke committed.*refresh failed/i)
    ).toBeVisible();
    expect(revokeMock).toHaveBeenCalledTimes(1);
    await user.click(
        screen.getByRole('button', { name: 'Reload credential list' })
    );
    expect(revokeMock).toHaveBeenCalledTimes(1);
    expect(
        await screen.findByRole('button', { name: 'Issue replacement' })
    ).toBeEnabled();
});
it('claims one same-turn replacement issue', async () => {
    let release!: (value: any) => void;
    listMock
        .mockResolvedValueOnce({
            api_keys: [token(1)],
            mcp_token_set_etag: 'a'.repeat(64),
        })
        .mockResolvedValue({
            api_keys: [token(1), token(2)],
            mcp_token_set_etag: 'b'.repeat(64),
        });
    issueMock.mockImplementation(
        () =>
            new Promise((resolve) => {
                release = resolve;
            })
    );
    render(<LifePlannerAccessTab isActive />);
    const issue = await screen.findByRole('button', {
        name: 'Issue replacement',
    });
    await waitFor(() => expect(issue).toBeEnabled());
    fireEvent.click(issue);
    fireEvent.click(issue);
    expect(issueMock).toHaveBeenCalledTimes(1);
    await act(async () => {
        release({
            token: rawToken(2, '9'),
            credential: { ...token(2), credential_prefix: 'tt_000000002' },
        });
    });
    expect(await screen.findByLabelText('New Hermes token')).toBeVisible();
});
it('publishes a late initial list into the owner registry so a remount issues with its exact ETag', async () => {
    let releaseList!: (value: any) => void;
    listMock.mockImplementationOnce(
        () =>
            new Promise((resolve) => {
                releaseList = resolve;
            })
    );
    issueMock.mockImplementation(() => new Promise<never>(() => undefined));
    const first = render(<LifePlannerAccessTab isActive />);
    first.unmount();
    render(<LifePlannerAccessTab isActive />);
    await act(async () => {
        releaseList({
            api_keys: [token(1)],
            mcp_token_set_etag: 'b'.repeat(64),
        });
    });
    const issue = await screen.findByRole('button', {
        name: 'Issue replacement',
    });
    await waitFor(() => expect(issue).toBeEnabled());
    fireEvent.click(issue);
    expect(issueMock).toHaveBeenCalledWith(
        expect.objectContaining({ tokenSetEtag: 'b'.repeat(64) })
    );
});
it('claims one same-turn credential-list refresh, including the initial-load race', async () => {
    let release!: (value: any) => void;
    listMock.mockRejectedValueOnce(new Error('offline')).mockImplementationOnce(
        () =>
            new Promise((resolve) => {
                release = resolve;
            })
    );
    render(<LifePlannerAccessTab isActive />);
    await screen.findByText(/Credential-list reload failed/);
    const reload = screen.getByRole('button', {
        name: 'Reload credential list',
    });
    await waitFor(() => expect(reload).toBeEnabled());
    fireEvent.click(reload);
    fireEvent.click(reload);
    expect(listMock).toHaveBeenCalledTimes(2);
    await act(async () => {
        release({ api_keys: [token(1)], mcp_token_set_etag: 'b'.repeat(64) });
    });
});
it('claims one same-turn exact credential revoke', async () => {
    let release!: (value: any) => void;
    listMock
        .mockResolvedValueOnce({
            api_keys: [token(1)],
            mcp_token_set_etag: 'a'.repeat(64),
        })
        .mockResolvedValueOnce({
            api_keys: [token(1), token(2)],
            mcp_token_set_etag: 'b'.repeat(64),
        })
        .mockResolvedValueOnce({
            api_keys: [
                { ...token(1), revoked_at: '2026-09-01T01:00:00Z' },
                token(2),
            ],
            mcp_token_set_etag: 'c'.repeat(64),
        });
    issueMock.mockResolvedValue({
        token: rawToken(2, '8'),
        credential: { ...token(2), credential_prefix: 'tt_000000002' },
    });
    probeMock.mockResolvedValue([
        'get_planner_context',
        'preview_planner_changes',
        'apply_planner_changes',
    ]);
    revokeMock.mockImplementation(
        () =>
            new Promise((resolve) => {
                release = resolve;
            })
    );
    const user = userEvent.setup();
    render(<LifePlannerAccessTab isActive />);
    const issue = await screen.findByRole('button', {
        name: 'Issue replacement',
    });
    await waitFor(() => expect(issue).toBeEnabled());
    await user.click(issue);
    const verify = await screen.findByRole('button', {
        name: 'Test connection',
    });
    await waitFor(() => expect(verify).toBeEnabled());
    await user.click(verify);
    const revoke = await screen.findByRole('button', {
        name: 'Revoke Hermes 1 · 1',
    });
    await waitFor(() => expect(revoke).toBeEnabled());
    fireEvent.click(revoke);
    fireEvent.click(revoke);
    expect(revokeMock).toHaveBeenCalledTimes(1);
    await act(async () => {
        release({
            credential: {
                ...token(1),
                credential_prefix: 'tt_000000001',
                revoked_at: '2026-09-01T01:00:00Z',
            },
        });
    });
});
it('claims one same-turn legacy revoke-row activation', async () => {
    const revoke = jest.fn();
    render(
        <ApiKeysTab
            isActive
            apiKeys={[{ ...token(1), etag: 'a'.repeat(64) } as any]}
            apiKeysLoading={false}
            revokeInFlightId={null}
            onRevokeApiKey={revoke}
            getApiKeyStatus={() => ({ label: 'Active', className: '' })}
            formatDateTime={(value) => value ?? 'Never'}
        />
    );
    const button = screen.getByRole('button', { name: 'Revoke legacy key' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(revoke).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }));
    await act(async () => undefined);
});

it('keeps a late issue bound to owner A cleanup without reading owner B credentials or exposing the raw value', async () => {
    let release!: (value: any) => void;
    listMock.mockResolvedValue({
        api_keys: [token(1)],
        mcp_token_set_etag: 'a'.repeat(64),
    });
    issueMock.mockImplementation(
        () =>
            new Promise((resolve) => {
                release = resolve;
            })
    );
    render(<LifePlannerAccessTab isActive />);
    const issue = await screen.findByRole('button', {
        name: 'Issue replacement',
    });
    await waitFor(() => expect(issue).toBeEnabled());
    await userEvent.click(issue);
    ownerMock.mockReturnValue({ uid: 'owner-2', timezone: 'UTC' } as any);
    await act(async () => {
        release({
            token: rawToken(2, 'a'),
            credential: { ...token(2), credential_prefix: 'tt_000000002' },
        });
    });
    expect(screen.queryByLabelText('New Hermes token')).not.toBeInTheDocument();
    expect(listMock).toHaveBeenCalledTimes(2);
    // Only B's mount may start the second read; A's issue continuation must not.
    expect(getMcpTokenHandoffSnapshot('owner-1').handoff).toMatchObject({
        kind: 'unrecoverable',
        credentialId: 2,
    });
    expect(getMcpTokenHandoffSnapshot('owner-1').needsReload).toBe(true);
    expect(JSON.stringify(getMcpTokenHandoffSnapshot('owner-1'))).not.toContain(
        rawToken(2, 'a')
    );
});

it('does not probe owner A raw value after the owner changes during clipboard permission', async () => {
    let release!: () => void;
    const user = userEvent.setup();
    Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
            writeText: jest.fn(
                () =>
                    new Promise<void>((resolve) => {
                        release = resolve;
                    })
            ),
        },
    });
    listMock
        .mockResolvedValueOnce({
            api_keys: [token(1)],
            mcp_token_set_etag: 'a'.repeat(64),
        })
        .mockResolvedValue({
            api_keys: [token(1), token(2)],
            mcp_token_set_etag: 'b'.repeat(64),
        });
    issueMock.mockResolvedValue({
        token: rawToken(2, 'c'),
        credential: { ...token(2), credential_prefix: 'tt_000000002' },
    });
    render(<LifePlannerAccessTab isActive />);
    await user.click(
        await screen.findByRole('button', { name: 'Issue replacement' })
    );
    await user.click(
        await screen.findByRole('button', { name: 'Copy and test connection' })
    );
    ownerMock.mockReturnValue({ uid: 'owner-2', timezone: 'UTC' } as any);
    await act(async () => {
        release();
    });
    expect(probeMock).not.toHaveBeenCalled();
    expect(getMcpTokenHandoffSnapshot('owner-1').handoff).toMatchObject({
        kind: 'unrecoverable',
        credentialId: 2,
    });
    expect(screen.queryByLabelText('New Hermes token')).not.toBeInTheDocument();
});

it('refuses issue from a displayed owner A button after the current owner changes before React rerenders', async () => {
    listMock.mockResolvedValue({
        api_keys: [token(1)],
        mcp_token_set_etag: 'a'.repeat(64),
    });
    render(<LifePlannerAccessTab isActive />);
    const issue = await screen.findByRole('button', {
        name: 'Issue replacement',
    });
    await waitFor(() => expect(issue).toBeEnabled());
    ownerMock.mockReturnValue({ uid: 'owner-2', timezone: 'UTC' } as any);
    fireEvent.click(issue);
    expect(issueMock).not.toHaveBeenCalled();
});

it('stores a detached immutable redacted credential projection and strips raw values from recovery messages', () => {
    const incoming = {
        api_keys: [{ ...token(1), token: rawToken(1, 'a') }],
        mcp_token_set_etag: 'a'.repeat(64),
    };
    acceptMcpTokenList('owner-1', incoming);
    incoming.api_keys[0].name = 'Mutated caller value';
    const snapshot = getMcpTokenHandoffSnapshot('owner-1');
    expect(snapshot.tokens[0].name).toBe('Hermes 1');
    expect(JSON.stringify(snapshot)).not.toContain(rawToken(1, 'a'));
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.tokens[0])).toBe(true);
    setMcpTokenHandoffFailure(
        'owner-1',
        `Probe failed for ${rawToken(1, 'a')}`
    );
    expect(JSON.stringify(getMcpTokenHandoffSnapshot('owner-1'))).not.toContain(
        rawToken(1, 'a')
    );
});

it('rejects a malformed credential list without replacing its last authoritative snapshot', () => {
    const good = { api_keys: [token(1)], mcp_token_set_etag: 'a'.repeat(64) };
    acceptMcpTokenList('owner-1', good);
    const before = getMcpTokenHandoffSnapshot('owner-1');
    expect(() =>
        acceptMcpTokenList('owner-1', {
            ...good,
            api_keys: [token(1), token(1)],
        })
    ).toThrow();
    expect(getMcpTokenHandoffSnapshot('owner-1')).toBe(before);
});

it('does not treat a different credential revoke receipt as committed and retries the exact selected row', async () => {
    listMock
        .mockResolvedValueOnce({
            api_keys: [token(1)],
            mcp_token_set_etag: 'a'.repeat(64),
        })
        .mockResolvedValueOnce({
            api_keys: [token(1), token(2)],
            mcp_token_set_etag: 'b'.repeat(64),
        })
        .mockResolvedValueOnce({
            api_keys: [token(1), token(2)],
            mcp_token_set_etag: 'b'.repeat(64),
        })
        .mockResolvedValue({
            api_keys: [
                { ...token(1), revoked_at: '2026-09-01T01:00:00Z' },
                token(2),
            ],
            mcp_token_set_etag: 'c'.repeat(64),
        });
    issueMock.mockResolvedValue({
        token: rawToken(2, 'c'),
        credential: { ...token(2), credential_prefix: 'tt_000000002' },
    });
    probeMock.mockResolvedValue([
        'get_planner_context',
        'preview_planner_changes',
        'apply_planner_changes',
    ]);
    revokeMock
        .mockResolvedValueOnce({
            credential: {
                ...token(3),
                credential_prefix: 'tt_000000003',
                revoked_at: '2026-09-01T01:00:00Z',
            },
        })
        .mockResolvedValue({
            credential: {
                ...token(1),
                credential_prefix: 'tt_000000001',
                revoked_at: '2026-09-01T01:00:00Z',
            },
        });
    render(<LifePlannerAccessTab isActive />);
    await userEvent.click(
        await screen.findByRole('button', { name: 'Issue replacement' })
    );
    await userEvent.click(
        await screen.findByRole('button', { name: 'Test connection' })
    );
    await userEvent.click(
        await screen.findByRole('button', { name: 'Revoke Hermes 1 · 1' })
    );
    expect(getMcpTokenHandoffSnapshot('owner-1').revokes[0]).toMatchObject({
        id: 1,
        phase: 'ambiguous',
    });
    expect(
        screen.queryByRole('button', { name: 'Finish handoff' })
    ).not.toBeInTheDocument();
    const retry = await screen.findByRole('button', {
        name: 'Revoke Hermes 1 · 1',
    });
    await waitFor(() => expect(retry).toBeEnabled());
    await userEvent.click(retry);
    expect(revokeMock).toHaveBeenCalledTimes(2);
    expect(revokeMock.mock.calls[1][0]).toEqual(revokeMock.mock.calls[0][0]);
    expect(
        await screen.findByRole('button', { name: 'Finish handoff' })
    ).toBeEnabled();
});

it('freezes issue receipts and refuses a terminal result for another dispatch', () => {
    acceptMcpTokenList('owner-1', {
        api_keys: [token(1)],
        mcp_token_set_etag: 'a'.repeat(64),
    });
    const dispatch = beginMcpTokenIssue('owner-1', 'a'.repeat(64));
    expect(Object.isFrozen(dispatch)).toBe(true);
    expect(() =>
        recordMcpTokenIssued(
            'owner-1',
            {
                ...dispatch,
                issueReceipt: '00000000-0000-4000-8000-000000000999',
            },
            { id: 2, credential_prefix: 'tt_000000002' },
            false
        )
    ).toThrow();
    expect(getMcpTokenHandoffSnapshot('owner-1').handoff).toMatchObject({
        kind: 'issuing',
        issueReceipt: dispatch.issueReceipt,
    });
});

it('requires the exact issued credential prefix in an authoritative recovery list', () => {
    acceptMcpTokenList('owner-1', {
        api_keys: [token(1)],
        mcp_token_set_etag: 'a'.repeat(64),
    });
    const dispatch = beginMcpTokenIssue('owner-1', 'a'.repeat(64));
    recordMcpTokenIssued(
        'owner-1',
        dispatch,
        { id: 2, credential_prefix: 'tt_000000002' },
        false
    );
    const before = getMcpTokenHandoffSnapshot('owner-1');
    expect(() =>
        acceptMcpTokenList('owner-1', {
            api_keys: [token(1), { ...token(2), token_prefix: 'tt_000000003' }],
            mcp_token_set_etag: 'b'.repeat(64),
        })
    ).toThrow();
    expect(getMcpTokenHandoffSnapshot('owner-1')).toBe(before);
    expect(before.handoff).toMatchObject({
        kind: 'unrecoverable',
        credentialId: 2,
        credentialPrefix: 'tt_000000002',
        refreshed: false,
    });
});

it('reconciles an exact cleanup already revoked elsewhere after409 and a failed reload without resending revoke', async () => {
    listMock
        .mockResolvedValueOnce({
            api_keys: [token(1)],
            mcp_token_set_etag: 'a'.repeat(64),
        })
        .mockResolvedValueOnce({
            api_keys: [token(1), token(7)],
            mcp_token_set_etag: 'b'.repeat(64),
        })
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValue({
            api_keys: [
                token(1),
                { ...token(7), revoked_at: '2026-09-01T01:00:00Z' },
            ],
            mcp_token_set_etag: 'c'.repeat(64),
        });
    issueMock.mockRejectedValue(
        new PlannerHttpError(409, 'SECRET_NOT_REPLAYABLE', 'lost', {
            credential: { id: 7, credential_prefix: 'tt_000000007' },
        })
    );
    revokeMock.mockRejectedValue(
        new PlannerHttpError(409, 'TOKEN_ALREADY_REVOKED', 'already revoked')
    );
    render(<LifePlannerAccessTab isActive />);
    await userEvent.click(
        await screen.findByRole('button', { name: 'Issue replacement' })
    );
    await userEvent.click(
        await screen.findByRole('button', {
            name: 'Revoke unrecoverable 7 · tt_000000007',
        })
    );
    expect(getMcpTokenHandoffSnapshot('owner-1').revokes).toHaveLength(0);
    expect(
        screen.getByRole('button', { name: 'Issue replacement' })
    ).toBeDisabled();
    await userEvent.click(
        await screen.findByRole('button', { name: 'Reload credential list' })
    );
    expect(
        screen.getByRole('button', { name: 'Issue replacement' })
    ).toBeEnabled();
    expect(revokeMock).toHaveBeenCalledTimes(1);
    expect(issueMock).toHaveBeenCalledTimes(1);
});

it.each([
    { id: 0, credential_prefix: 'tt_000000007' },
    { id: 7, credential_prefix: rawToken(7, 'a') },
])(
    'keeps malformed unrecoverable identity support-only across list reload and tab remount %#',
    async (credential) => {
        listMock.mockResolvedValue({
            api_keys: [token(1), token(7)],
            mcp_token_set_etag: 'a'.repeat(64),
        });
        issueMock.mockRejectedValue(
            new PlannerHttpError(409, 'SECRET_NOT_REPLAYABLE', 'lost', {
                credential,
            })
        );
        const view = render(<LifePlannerAccessTab isActive />);
        await userEvent.click(
            await screen.findByRole('button', { name: 'Issue replacement' })
        );
        expect(getMcpTokenHandoffSnapshot('owner-1').handoff.kind).toBe(
            'blocked'
        );
        view.rerender(<LifePlannerAccessTab isActive={false} />);
        view.rerender(<LifePlannerAccessTab isActive />);
        await waitFor(() => expect(listMock).toHaveBeenCalledTimes(3));
        expect(
            screen.getByRole('button', { name: 'Issue replacement' })
        ).toBeDisabled();
        expect(
            screen.queryByRole('button', { name: /Revoke unrecoverable/ })
        ).not.toBeInTheDocument();
        expect(
            JSON.stringify(getMcpTokenHandoffSnapshot('owner-1'))
        ).not.toContain(rawToken(7, 'a'));
        expect(issueMock).toHaveBeenCalledTimes(1);
    }
);

describe('actual Profile legacy credential owner boundary', () => {
    const legacyListMock = fetchApiKeys as jest.MockedFunction<
            typeof fetchApiKeys
        >,
        legacyRevokeMock = revokeApiKey as jest.MockedFunction<
            typeof revokeApiKey
        >;
    const legacyRow = () => ({
        id: 77,
        name: 'Owner A private legacy key',
        token_prefix: 'tt_aaaaaaa77',
        created_at: '2026-09-01T00:00:00Z',
        updated_at: '2026-09-01T00:00:00Z',
        last_used_at: null,
        expires_at: null,
        revoked_at: null,
        etag: 'a'.repeat(64),
    });
    const profileView = (uid: string) => (
        <MemoryRouter initialEntries={['/profile?section=api-keys']}>
            <ProfileSettings
                currentUser={{ uid, email: 'disposable@example.test' }}
            />
        </MemoryRouter>
    );
    let savedFetch: typeof global.fetch;
    beforeEach(() => {
        savedFetch = global.fetch;
        (getFeatureFlags as jest.Mock).mockResolvedValue({});
        Object.defineProperty(global, 'fetch', {
            configurable: true,
            value: jest.fn(async () => ({
                ok: true,
                json: async () => ({
                    name: 'Owner',
                    timezone: 'UTC',
                    features: {},
                    ui_settings: {},
                }),
            })),
        });
    });
    afterEach(() => {
        Object.defineProperty(global, 'fetch', {
            configurable: true,
            value: savedFetch,
        });
    });
    it('does not publish a late legacy list into a replacement owner profile', async () => {
        let release!: (value: ReturnType<typeof legacyRow>[]) => void;
        legacyListMock.mockReturnValue(
            new Promise((resolve) => {
                release = resolve;
            })
        );
        const view = render(profileView('owner-1'));
        await waitFor(() => expect(legacyListMock).toHaveBeenCalledTimes(1));
        ownerMock.mockReturnValue({ uid: 'owner-2', timezone: 'UTC' } as any);
        view.rerender(profileView('owner-2'));
        await act(async () => {
            release([legacyRow()]);
        });
        expect(
            screen.queryByText('Owner A private legacy key')
        ).not.toBeInTheDocument();
        expect(
            screen.queryByRole('button', { name: 'Revoke legacy key' })
        ).not.toBeInTheDocument();
        expect(legacyRevokeMock).not.toHaveBeenCalled();
    });
    it('hides an already loaded owner legacy row when the profile owner changes', async () => {
        legacyListMock.mockResolvedValue([legacyRow()]);
        const view = render(profileView('owner-1'));
        expect(
            await screen.findByText('Owner A private legacy key')
        ).toBeVisible();
        ownerMock.mockReturnValue({ uid: 'owner-2', timezone: 'UTC' } as any);
        view.rerender(profileView('owner-2'));
        expect(
            screen.queryByText('Owner A private legacy key')
        ).not.toBeInTheDocument();
        expect(
            screen.queryByRole('button', { name: 'Revoke legacy key' })
        ).not.toBeInTheDocument();
        expect(legacyRevokeMock).not.toHaveBeenCalled();
    });
    it('keeps a late legacy revoke result and success notice out of a replacement owner', async () => {
        let release!: (value: ReturnType<typeof legacyRow>) => void;
        legacyListMock.mockResolvedValue([legacyRow()]);
        legacyRevokeMock.mockReturnValue(
            new Promise((resolve) => {
                release = resolve;
            })
        );
        const user = userEvent.setup(),
            view = render(profileView('owner-1'));
        await user.click(
            await screen.findByRole('button', { name: 'Revoke legacy key' })
        );
        expect(legacyRevokeMock).toHaveBeenCalledWith({
            id: 77,
            etag: 'a'.repeat(64),
        });
        ownerMock.mockReturnValue({ uid: 'owner-2', timezone: 'UTC' } as any);
        view.rerender(profileView('owner-2'));
        await act(async () => {
            release({
                ...legacyRow(),
                revoked_at: '2026-09-01T01:00:00Z',
            } as any);
        });
        expect(mockProfileSuccess).not.toHaveBeenCalled();
        expect(mockProfileError).not.toHaveBeenCalled();
        expect(
            screen.queryByText('Owner A private legacy key')
        ).not.toBeInTheDocument();
    });
});

it('contains a rejected legacy revoke callback and allows an explicit retry', async () => {
    const revoke = jest
        .fn()
        .mockRejectedValueOnce(new Error('disposable failure'))
        .mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(
        <ApiKeysTab
            isActive
            apiKeys={[{ ...token(1), etag: 'a'.repeat(64) } as any]}
            apiKeysLoading={false}
            revokeInFlightId={null}
            onRevokeApiKey={revoke}
            getApiKeyStatus={() => ({ label: 'Active', className: '' })}
            formatDateTime={(value) => value ?? 'Never'}
        />
    );
    await user.click(screen.getByRole('button', { name: 'Revoke legacy key' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
        'Unable to revoke this key'
    );
    await user.click(screen.getByRole('button', { name: 'Revoke legacy key' }));
    expect(revoke).toHaveBeenCalledTimes(2);
});

it.each([
    [
        'network',
        () => new TypeError('late owner A network failure'),
        'ambiguous',
    ],
    [
        'definitive',
        () => new PlannerHttpError(412, 'TOKEN_SET_STALE', 'stale'),
        'idle',
    ],
    [
        'unrecoverable',
        () =>
            new PlannerHttpError(409, 'SECRET_NOT_REPLAYABLE', 'lost', {
                credential: { id: 2, credential_prefix: 'tt_000000002' },
            }),
        'unrecoverable',
    ],
    [
        'malformed',
        () => new PlannerHttpError(409, 'SECRET_NOT_REPLAYABLE', 'lost', {}),
        'blocked',
    ],
] as const)(
    'preserves owner B one-time secret after a late owner A %s issue failure',
    async (_kind, failure, phase) => {
        let rejectA!: (error: unknown) => void;
        let issuedB = false;
        listMock.mockImplementation(async () =>
            getCurrentUser()?.uid === 'owner-1'
                ? { api_keys: [token(1)], mcp_token_set_etag: 'a'.repeat(64) }
                : {
                      api_keys: issuedB ? [token(3)] : [],
                      mcp_token_set_etag: (issuedB ? 'c' : 'b').repeat(64),
                  }
        );
        issueMock
            .mockImplementationOnce(
                () =>
                    new Promise((_resolve, reject) => {
                        rejectA = reject;
                    })
            )
            .mockImplementationOnce(async () => {
                issuedB = true;
                return {
                    token: rawToken(3, 'b'),
                    credential: {
                        ...token(3),
                        credential_prefix: 'tt_000000003',
                    },
                };
            });
        probeMock.mockResolvedValue([
            'get_planner_context',
            'preview_planner_changes',
            'apply_planner_changes',
        ]);
        const view = render(<LifePlannerAccessTab isActive />);
        await waitFor(() =>
            expect(
                screen.getByRole('button', { name: 'Issue replacement' })
            ).toBeEnabled()
        );
        await userEvent.click(
            screen.getByRole('button', { name: 'Issue replacement' })
        );
        expect(issueMock).toHaveBeenCalledTimes(1);
        ownerMock.mockReturnValue({ uid: 'owner-2', timezone: 'UTC' } as any);
        view.rerender(<LifePlannerAccessTab isActive />);
        await waitFor(() =>
            expect(
                screen.getByRole('button', { name: 'Issue replacement' })
            ).toBeEnabled()
        );
        await userEvent.click(
            screen.getByRole('button', { name: 'Issue replacement' })
        );
        expect(screen.getByLabelText('New Hermes token')).toHaveTextContent(
            rawToken(3, 'b')
        );
        await act(async () => rejectA(failure()));
        view.rerender(<LifePlannerAccessTab isActive />);
        expect(screen.getByLabelText('New Hermes token')).toHaveTextContent(
            rawToken(3, 'b')
        );
        expect(getMcpTokenHandoffSnapshot('owner-1').handoff.kind).toBe(phase);
        expect(getMcpTokenHandoffSnapshot('owner-2').handoff.kind).toBe(
            'issued'
        );
        await userEvent.click(
            screen.getByRole('button', { name: 'Test connection' })
        );
        expect(probeMock).toHaveBeenCalledWith(rawToken(3, 'b'));
        expect(screen.getByText('Connected · 3 planner tools')).toBeVisible();
        expect(issueMock).toHaveBeenCalledTimes(2);
        expect(
            JSON.stringify(getMcpTokenHandoffSnapshot('owner-1'))
        ).not.toContain(rawToken(3, 'b'));
        expect(
            JSON.stringify(getMcpTokenHandoffSnapshot('owner-2'))
        ).not.toContain(rawToken(3, 'b'));
    }
);
