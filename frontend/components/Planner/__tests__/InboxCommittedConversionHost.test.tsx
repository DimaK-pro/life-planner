import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import InboxCommittedConversionHost from '../InboxCommittedConversionHost';
import {
    __resetInboxCommittedConversionsForTests,
    claimInboxConversion,
    getInboxCommittedConversionSnapshot,
    hasCommittedInboxConversion,
    InboxCommittedConversionLocked,
    registerCommittedInboxConversion,
    retryCommittedInboxConversion,
    selectInboxCommittedConversionOwner,
    subscribeInboxCommittedConversions,
    retryCommittedInboxConversionForCurrentOwner,
} from '../../../utils/inboxCommittedConversion';
import { processInboxItem } from '../../../utils/inboxService';
import { getCurrentUser } from '../../../utils/userUtils';
import { useStore } from '../../../store/useStore';
jest.mock('../../../utils/inboxService', () => ({
    processInboxItem: jest.fn(),
}));
jest.mock('../../../utils/userUtils', () => ({ getCurrentUser: jest.fn() }));
jest.mock('../../../store/useStore', () => {
    const useStore = Object.assign(jest.fn(), { getState: jest.fn() });
    return { useStore };
});
const processMock = processInboxItem as jest.MockedFunction<
        typeof processInboxItem
    >,
    ownerMock = getCurrentUser as jest.MockedFunction<typeof getCurrentUser>,
    storeMock = useStore as unknown as { getState: jest.Mock },
    removeInboxItemByUid = jest.fn();
beforeEach(() => {
    __resetInboxCommittedConversionsForTests();
    jest.clearAllMocks();
    ownerMock.mockReturnValue({ uid: 'owner-1', timezone: 'UTC' } as any);
    storeMock.getState.mockReturnValue({
        inboxStore: { removeInboxItemByUid },
    });
});
it.each(['task', 'project'] as const)(
    'retains a committed %s target and retries only raw Inbox filing after remount',
    async (kind) => {
        processMock
            .mockRejectedValueOnce(new Error('filing offline'))
            .mockResolvedValueOnce({ uid: 'inbox-1' } as any);
        registerCommittedInboxConversion(
            'owner-1',
            'inbox-1',
            kind,
            `${kind}-uid`
        );
        const first = render(<InboxCommittedConversionHost />);
        expect(await screen.findByRole('alert')).toHaveTextContent(
            'filing offline'
        );
        first.unmount();
        render(<InboxCommittedConversionHost />);
        await act(async () => {
            await userEvent.click(
                await screen.findByRole('button', {
                    name: 'Retry Inbox filing',
                })
            );
        });
        await waitFor(() =>
            expect(getInboxCommittedConversionSnapshot().entries).toHaveLength(
                0
            )
        );
        expect(processMock.mock.calls).toEqual([
            ['inbox-1', 'owner-1'],
            ['inbox-1', 'owner-1'],
        ]);
        expect(removeInboxItemByUid).toHaveBeenCalledTimes(1);
    }
);
it('coalesces same-turn raw filing and publishes the Inbox removal once', async () => {
    let release!: (value: any) => void;
    processMock.mockImplementationOnce(
        () =>
            new Promise((resolve) => {
                release = resolve;
            })
    );
    selectInboxCommittedConversionOwner('owner-1');
    const key = registerCommittedInboxConversion(
            'owner-1',
            'inbox-2',
            'task',
            'task-2'
        ),
        first = retryCommittedInboxConversion('owner-1', key),
        second = retryCommittedInboxConversion('owner-1', key);
    expect(processMock).toHaveBeenCalledTimes(1);
    await act(async () => release({ uid: 'inbox-2' }));
    await expect(Promise.all([first, second])).resolves.toEqual([
        undefined,
        undefined,
    ]);
    expect(removeInboxItemByUid).toHaveBeenCalledTimes(1);
});
it('retains a known process success as publication-only across auth switch and never resends it', async () => {
    let release!: (value: any) => void;
    processMock.mockImplementationOnce(
        () =>
            new Promise((resolve) => {
                release = resolve;
            })
    );
    registerCommittedInboxConversion(
        'owner-1',
        'inbox-late',
        'task',
        'task-late'
    );
    const first = render(<InboxCommittedConversionHost />);
    await waitFor(() =>
        expect(getInboxCommittedConversionSnapshot().entries[0]?.phase).toBe(
            'filing'
        )
    );
    first.unmount();
    ownerMock.mockReturnValue({ uid: 'owner-2', timezone: 'UTC' } as any);
    const second = render(<InboxCommittedConversionHost />);
    await act(async () => release({ uid: 'inbox-late' }));
    expect(processMock).toHaveBeenCalledTimes(1);
    expect(removeInboxItemByUid).not.toHaveBeenCalled();
    expect(getInboxCommittedConversionSnapshot()).toMatchObject({
        ownerUid: 'owner-2',
        entries: [],
    });
    second.unmount();
    ownerMock.mockReturnValue({ uid: 'owner-1', timezone: 'UTC' } as any);
    render(<InboxCommittedConversionHost />);
    await waitFor(() =>
        expect(removeInboxItemByUid).toHaveBeenCalledWith('inbox-late')
    );
    expect(processMock).toHaveBeenCalledTimes(1);
    expect(getInboxCommittedConversionSnapshot().entries).toHaveLength(0);
});
it.each([
    ['task', 'project'],
    ['project', 'task'],
] as const)(
    'keeps a terminal tombstone across committed %s and fresh %s claims',
    async (firstKind, otherKind) => {
        processMock.mockResolvedValue({ uid: 'inbox-shared' } as any);
        selectInboxCommittedConversionOwner('owner-1');
        const key = registerCommittedInboxConversion(
            'owner-1',
            'inbox-shared',
            firstKind,
            `${firstKind}-uid`
        );
        await retryCommittedInboxConversion('owner-1', key);
        expect(
            hasCommittedInboxConversion('owner-1', 'inbox-shared', otherKind)
        ).toBe(false);
        expect(() =>
            registerCommittedInboxConversion(
                'owner-1',
                'inbox-shared',
                otherKind,
                `${otherKind}-uid`
            )
        ).toThrow(InboxCommittedConversionLocked);
        expect(() =>
            claimInboxConversion('owner-1', 'inbox-shared', otherKind)
        ).toThrow(InboxCommittedConversionLocked);
    }
);
it('coalesces only the Task service claim while rejecting a second Project activation before dispatch', () => {
    expect(() =>
        claimInboxConversion('owner-1', 'inbox-task', 'task')
    ).not.toThrow();
    expect(() =>
        claimInboxConversion('owner-1', 'inbox-task', 'task', true)
    ).not.toThrow();
    expect(() =>
        claimInboxConversion('owner-1', 'inbox-project', 'project')
    ).not.toThrow();
    expect(() =>
        claimInboxConversion('owner-1', 'inbox-project', 'project')
    ).toThrow(InboxCommittedConversionLocked);
});

jest.mock('../../../utils/csrfService', () => ({ getCsrfToken: jest.fn() }));
const csrfMock = jest.requireMock('../../../utils/csrfService')
    .getCsrfToken as jest.Mock;
const authUtils = jest.requireActual<typeof import('../../../utils/authUtils')>(
    '../../../utils/authUtils'
);
const processInboxItemTransport = jest.requireActual<
    typeof import('../../../utils/inboxService')
>('../../../utils/inboxService').processInboxItem;

describe('owner-captured raw Inbox transport', () => {
    const originalFetch = global.fetch;
    beforeEach(() => {
        csrfMock.mockReset().mockResolvedValue('test-csrf');
        global.fetch = jest.fn();
    });
    afterEach(() => {
        global.fetch = originalFetch;
        jest.restoreAllMocks();
    });
    it.each([
        { uid: 'another-inbox', content: 'Other', status: 'processed' },
        { uid: 'inbox-invalid', content: 'Unprocessed', status: 'added' },
    ])('rejects an unconfirmed raw process result %#', async (body) => {
        (global.fetch as jest.Mock).mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => body,
        });
        await expect(
            processInboxItemTransport('inbox-invalid', 'owner-1')
        ).rejects.toThrow('Inbox filing returned an invalid result.');
    });
    it('retains late valid JSON success for only the original owner publication', async () => {
        let release!: (body: unknown) => void;
        const bodyPromise = new Promise((resolve) => {
            release = resolve;
        });
        (global.fetch as jest.Mock).mockResolvedValue({
            ok: true,
            status: 200,
            json: () => bodyPromise,
        });
        processMock.mockImplementationOnce(processInboxItemTransport);
        selectInboxCommittedConversionOwner('owner-1');
        const key = registerCommittedInboxConversion(
            'owner-1',
            'inbox-json',
            'task',
            'task-json'
        );
        const pending = retryCommittedInboxConversion('owner-1', key);
        const rejected = expect(pending).rejects.toThrow(
            'INBOX_PROCESS_OWNER_CHANGED'
        );
        await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(1));
        ownerMock.mockReturnValue({ uid: 'owner-2', timezone: 'UTC' } as any);
        selectInboxCommittedConversionOwner('owner-2');
        release({
            uid: 'inbox-json',
            content: 'Captured',
            status: 'processed',
        });
        await rejected;
        expect(removeInboxItemByUid).not.toHaveBeenCalled();
        expect(getInboxCommittedConversionSnapshot()).toMatchObject({
            ownerUid: 'owner-2',
            entries: [],
        });
        ownerMock.mockReturnValue({ uid: 'owner-1', timezone: 'UTC' } as any);
        selectInboxCommittedConversionOwner('owner-1');
        expect(getInboxCommittedConversionSnapshot().entries[0]).toMatchObject({
            phase: 'publication',
            targetUid: 'task-json',
        });
        await retryCommittedInboxConversion('owner-1', key);
        expect(global.fetch).toHaveBeenCalledTimes(1);
        expect(processMock).toHaveBeenCalledTimes(1);
        expect(removeInboxItemByUid).toHaveBeenCalledWith('inbox-json');
    });
    it('retains a safe authentication error without the legacy full-page redirect', async () => {
        const legacyAuth = jest
            .spyOn(authUtils, 'handleAuthResponse')
            .mockRejectedValue(new Error('LEGACY_REDIRECT'));
        (global.fetch as jest.Mock).mockResolvedValue({
            ok: false,
            status: 401,
            json: async () => ({ error: 'unsafe server error' }),
        });
        await expect(
            processInboxItemTransport('inbox-auth', 'owner-1')
        ).rejects.toMatchObject({
            status: 401,
            message: 'Authentication required to finish Inbox filing.',
        });
        expect(legacyAuth).not.toHaveBeenCalled();
    });
    it('refuses dispatch if the owner changes while CSRF is pending', async () => {
        let release!: (csrf: string) => void;
        csrfMock.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    release = resolve;
                })
        );
        (global.fetch as jest.Mock).mockResolvedValue({
            ok: true,
            json: async () => ({
                uid: 'inbox-owner',
                content: 'Captured',
                status: 'processed',
            }),
        });
        const pending = processInboxItemTransport('inbox-owner', 'owner-1');
        ownerMock.mockReturnValue({ uid: 'owner-2', timezone: 'UTC' } as any);
        release('test-csrf');
        await expect(pending).rejects.toThrow('INBOX_PROCESS_OWNER_CHANGED');
        expect(global.fetch).not.toHaveBeenCalled();
    });
});

it('coalesces a reentrant filing activation before subscriber notification', async () => {
    processMock.mockResolvedValue({ uid: 'inbox-reentrant' } as any);
    selectInboxCommittedConversionOwner('owner-1');
    const key = registerCommittedInboxConversion(
        'owner-1',
        'inbox-reentrant',
        'task',
        'task-reentrant'
    );
    let repeated: Promise<void> | undefined;
    let requested = false;
    const unsubscribe = subscribeInboxCommittedConversions(() => {
        if (
            !requested &&
            getInboxCommittedConversionSnapshot().entries[0]?.phase === 'filing'
        ) {
            requested = true;
            repeated = retryCommittedInboxConversion('owner-1', key);
        }
    });
    const first = retryCommittedInboxConversion('owner-1', key);
    unsubscribe();
    await expect(Promise.all([first, repeated])).resolves.toEqual([
        undefined,
        undefined,
    ]);
    expect(processMock).toHaveBeenCalledTimes(1);
    expect(removeInboxItemByUid).toHaveBeenCalledTimes(1);
});

it.each([
    ['task', 'project'],
    ['project', 'task'],
] as const)(
    'rejects a %s committed target being retried as %s',
    async (kind, otherKind) => {
        processMock.mockResolvedValue({ uid: 'inbox-purpose' } as any);
        selectInboxCommittedConversionOwner('owner-1');
        const key = registerCommittedInboxConversion(
            'owner-1',
            'inbox-purpose',
            kind,
            'target-purpose'
        );
        expect(
            hasCommittedInboxConversion('owner-1', 'inbox-purpose', otherKind)
        ).toBe(false);
        await expect(
            retryCommittedInboxConversionForCurrentOwner(
                'owner-1',
                'inbox-purpose',
                otherKind
            )
        ).rejects.toBeInstanceOf(InboxCommittedConversionLocked);
        expect(processMock).not.toHaveBeenCalled();
        expect(removeInboxItemByUid).not.toHaveBeenCalled();
        expect(
            hasCommittedInboxConversion('owner-1', 'inbox-purpose', kind)
        ).toBe(true);
        expect(hasCommittedInboxConversion('owner-1', 'inbox-purpose')).toBe(
            true
        );
        expect(getInboxCommittedConversionSnapshot().entries[0]).toMatchObject({
            key,
            kind,
            targetUid: 'target-purpose',
            phase: 'committed',
        });
    }
);

it('protects document close for committed Inbox work across host loss and another owner until publication', async () => {
    const closing = () => {
        const event = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(event);
        return event.defaultPrevented;
    };
    claimInboxConversion('owner-1', 'unsubmitted-inbox', 'task');
    expect(closing()).toBe(false);
    let rejectFiling!: (error: Error) => void;
    let rejected = false;
    processMock
        .mockImplementationOnce(
            () =>
                new Promise((_resolve, reject) => {
                    rejectFiling = reject;
                })
        )
        .mockResolvedValueOnce({ uid: 'inbox-close' } as any);
    registerCommittedInboxConversion(
        'owner-1',
        'inbox-close',
        'task',
        'task-close'
    );
    const first = render(<InboxCommittedConversionHost />);
    await waitFor(() =>
        expect(
            getInboxCommittedConversionSnapshot().entries.find(
                (entry) => entry.inboxUid === 'inbox-close'
            )?.phase
        ).toBe('filing')
    );
    try {
        expect(closing()).toBe(true);
        first.unmount();
        ownerMock.mockReturnValue({ uid: 'owner-2', timezone: 'UTC' } as any);
        const second = render(<InboxCommittedConversionHost />);
        expect(
            screen.queryByRole('status', { name: 'Inbox filing recovery' })
        ).not.toBeInTheDocument();
        expect(closing()).toBe(true);
        await act(async () => {
            rejected = true;
            rejectFiling(new Error('filing offline'));
        });
        expect(closing()).toBe(true);
        expect(getInboxCommittedConversionSnapshot()).toMatchObject({
            ownerUid: 'owner-2',
            entries: [],
        });
        second.unmount();
        ownerMock.mockReturnValue({ uid: 'owner-1', timezone: 'UTC' } as any);
        render(<InboxCommittedConversionHost />);
        const retry = await screen.findByRole('button', {
            name: 'Retry Inbox filing',
        });
        expect(
            getInboxCommittedConversionSnapshot().entries.find(
                (entry) => entry.inboxUid === 'inbox-close'
            )
        ).toMatchObject({
            targetUid: 'task-close',
            kind: 'task',
            phase: 'failed',
        });
        await act(async () => {
            await userEvent.click(retry);
        });
        await waitFor(() =>
            expect(removeInboxItemByUid).toHaveBeenCalledWith('inbox-close')
        );
        expect(closing()).toBe(false);
        expect(processMock.mock.calls).toEqual([
            ['inbox-close', 'owner-1'],
            ['inbox-close', 'owner-1'],
        ]);
    } finally {
        if (!rejected)
            await act(async () => rejectFiling(new Error('test cleanup')));
    }
});
