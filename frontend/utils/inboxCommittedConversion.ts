import { processInboxItem } from './inboxService';
import { useStore } from '../store/useStore';
import { getCurrentUser } from './userUtils';
export type InboxCommittedKind = 'task' | 'project';
export class InboxCommittedConversionLocked extends Error {
    constructor() {
        super('INBOX_COMMITTED_CONVERSION_LOCKED');
        this.name = 'InboxCommittedConversionLocked';
    }
}
export class InboxFilingError extends Error {
    readonly cause: unknown;
    constructor(cause: unknown) {
        super(
            `INBOX_COMMITTED_FILING_FAILED: ${cause instanceof Error ? cause.message : 'unknown error'}`
        );
        this.name = 'InboxFilingError';
        this.cause = cause;
    }
}
interface Entry {
    ownerUid: string;
    inboxUid: string;
    kind: InboxCommittedKind;
    targetUid: string | null;
    phase: 'claimed' | 'committed' | 'filing' | 'publication' | 'failed';
    promise?: Promise<void>;
    error?: unknown;
}
export interface InboxCommittedSnapshotEntry {
    key: string;
    inboxUid: string;
    kind: InboxCommittedKind;
    targetUid: string | null;
    phase: Entry['phase'];
    message: string | null;
}
export interface InboxCommittedSnapshot {
    version: number;
    ownerUid: string | null;
    entries: readonly InboxCommittedSnapshotEntry[];
}
const byOwner = new Map<string, Map<string, Entry>>(),
    completedByOwner = new Map<
        string,
        Map<string, { kind: InboxCommittedKind; targetUid: string }>
    >(),
    listeners = new Set<() => void>();
let closeGuardInstalled = false;
const guardCommittedInboxClose = (event: BeforeUnloadEvent) => {
    const pending = [...byOwner.values()].some((entries) =>
        [...entries.values()].some((entry) => Boolean(entry.targetUid))
    );
    if (!pending) return;
    event.preventDefault();
    event.returnValue = '';
};
const ensureCommittedInboxCloseGuard = () => {
    if (closeGuardInstalled || typeof window === 'undefined') return;
    window.addEventListener('beforeunload', guardCommittedInboxClose);
    closeGuardInstalled = true;
};
let selectedOwnerUid: string | null = null,
    version = 0,
    snapshot: InboxCommittedSnapshot = {
        version: 0,
        ownerUid: null,
        entries: [],
    };
const assertInboxOwner = (ownerUid: string) => {
    if (getCurrentUser()?.uid !== ownerUid)
        throw new Error('INBOX_PROCESS_OWNER_CHANGED');
};
const entryKey = (inboxUid: string) => inboxUid,
    ownerEntries = (ownerUid: string) => {
        let entries = byOwner.get(ownerUid);
        if (!entries) {
            entries = new Map();
            byOwner.set(ownerUid, entries);
        }
        return entries;
    },
    completedEntries = (ownerUid: string) => {
        let entries = completedByOwner.get(ownerUid);
        if (!entries) {
            entries = new Map();
            completedByOwner.set(ownerUid, entries);
        }
        return entries;
    };
const emit = (ownerUid: string | null = selectedOwnerUid) => {
    if (ownerUid !== selectedOwnerUid) return;
    version++;
    const entries = ownerUid
        ? [...ownerEntries(ownerUid)].map(([key, row]) => ({
              key,
              inboxUid: row.inboxUid,
              kind: row.kind,
              targetUid: row.targetUid,
              phase: row.phase,
              message: row.error instanceof Error ? row.error.message : null,
          }))
        : [];
    snapshot = { version, ownerUid, entries };
    for (const listener of listeners) listener();
};
export const subscribeInboxCommittedConversions = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
};
export const getInboxCommittedConversionSnapshot = () => snapshot;
export const selectInboxCommittedConversionOwner = (
    ownerUid: string | null
) => {
    selectedOwnerUid = ownerUid;
    emit(ownerUid);
};
export const __resetInboxCommittedConversionsForTests = () => {
    if (closeGuardInstalled && typeof window !== 'undefined') {
        window.removeEventListener('beforeunload', guardCommittedInboxClose);
    }
    closeGuardInstalled = false;
    byOwner.clear();
    completedByOwner.clear();
    selectedOwnerUid = null;
    emit(null);
};
export const hasInboxConversion = (ownerUid: string, inboxUid: string) =>
    ownerEntries(ownerUid).has(entryKey(inboxUid));
export const hasCommittedInboxConversion = (
    ownerUid: string,
    inboxUid: string,
    kind?: InboxCommittedKind
) => {
    const entry = ownerEntries(ownerUid).get(entryKey(inboxUid));
    return Boolean(
        entry?.targetUid && (kind === undefined || entry.kind === kind)
    );
};
export function claimInboxConversion(
    ownerUid: string,
    inboxUid: string,
    kind: InboxCommittedKind,
    allowExistingClaim = false
): string {
    if (!ownerUid || !inboxUid)
        throw new Error('INBOX_CONVERSION_IDENTITY_REQUIRED');
    const key = entryKey(inboxUid),
        entries = ownerEntries(ownerUid),
        existing = entries.get(key);
    if (completedEntries(ownerUid).has(key))
        throw new InboxCommittedConversionLocked();
    if (existing) {
        if (
            existing.kind !== kind ||
            existing.phase !== 'claimed' ||
            !allowExistingClaim
        )
            throw new InboxCommittedConversionLocked();
        return key;
    }
    entries.set(key, {
        ownerUid,
        inboxUid,
        kind,
        targetUid: null,
        phase: 'claimed',
    });
    emit(ownerUid);
    return key;
}
export function releaseInboxConversionClaim(
    ownerUid: string,
    inboxUid: string,
    kind: InboxCommittedKind
): void {
    const entries = ownerEntries(ownerUid),
        key = entryKey(inboxUid),
        entry = entries.get(key);
    if (entry?.kind === kind && entry.phase === 'claimed') {
        entries.delete(key);
        emit(ownerUid);
    }
}
export function registerCommittedInboxConversion(
    ownerUid: string,
    inboxUid: string,
    kind: InboxCommittedKind,
    targetUid: string
): string {
    if (!ownerUid || !inboxUid || !targetUid)
        throw new Error('INBOX_COMMITTED_IDENTITY_REQUIRED');
    ensureCommittedInboxCloseGuard();
    const key = entryKey(inboxUid),
        entries = ownerEntries(ownerUid),
        completed = completedEntries(ownerUid).get(key),
        existing = entries.get(key);
    if (completed) {
        if (completed.kind !== kind || completed.targetUid !== targetUid)
            throw new InboxCommittedConversionLocked();
        return key;
    }
    if (existing) {
        if (
            existing.kind !== kind ||
            (existing.targetUid !== null && existing.targetUid !== targetUid)
        )
            throw new InboxCommittedConversionLocked();
        if (existing.phase === 'claimed') {
            existing.targetUid = targetUid;
            existing.phase = 'committed';
            existing.error = undefined;
            emit(ownerUid);
        }
        return key;
    }
    entries.set(key, {
        ownerUid,
        inboxUid,
        kind,
        targetUid,
        phase: 'committed',
    });
    emit(ownerUid);
    return key;
}
export function publishCommittedInboxConversion(
    ownerUid: string,
    key: string
): void {
    assertInboxOwner(ownerUid);
    const entries = ownerEntries(ownerUid),
        entry = entries.get(key);
    if (!entry?.targetUid || entry.phase !== 'publication')
        throw new InboxCommittedConversionLocked();
    useStore.getState().inboxStore.removeInboxItemByUid(entry.inboxUid);
    entries.delete(key);
    completedEntries(ownerUid).set(key, {
        kind: entry.kind,
        targetUid: entry.targetUid,
    });
    emit(ownerUid);
}
export async function retryCommittedInboxConversion(
    ownerUid: string,
    key: string
): Promise<void> {
    const entries = ownerEntries(ownerUid),
        entry = entries.get(key);
    if (!entry?.targetUid || entry.phase === 'claimed')
        throw new InboxCommittedConversionLocked();
    if (entry.promise) return entry.promise;
    if (entry.phase === 'publication') {
        publishCommittedInboxConversion(ownerUid, key);
        return;
    }
    let resolve!: () => void, reject!: (error: unknown) => void;
    const promise = new Promise<void>((yes, no) => {
        resolve = yes;
        reject = no;
    });
    // Claim the flight before notifying observers, which may synchronously retry.
    entry.promise = promise;
    void (async () => {
        try {
            entry.phase = 'filing';
            entry.error = undefined;
            emit(ownerUid);
            assertInboxOwner(ownerUid);
            await processInboxItem(entry.inboxUid, ownerUid);
            if (entries.get(key) !== entry) return;
            entry.phase = 'publication';
            entry.error = undefined;
            emit(ownerUid);
            assertInboxOwner(ownerUid);
            publishCommittedInboxConversion(ownerUid, key);
        } catch (caught) {
            if (entries.get(key) === entry && entry.phase !== 'publication') {
                entry.phase = 'failed';
                entry.error = new InboxFilingError(caught);
                emit(ownerUid);
                throw entry.error;
            }
            throw caught;
        } finally {
            entry.promise = undefined;
        }
    })().then(resolve, reject);
    return promise;
}
export const retryCommittedInboxConversionForCurrentOwner = async (
    ownerUid: string,
    inboxUid: string,
    kind: InboxCommittedKind
) => {
    if (!hasCommittedInboxConversion(ownerUid, inboxUid, kind))
        throw new InboxCommittedConversionLocked();
    return retryCommittedInboxConversion(ownerUid, entryKey(inboxUid));
};
