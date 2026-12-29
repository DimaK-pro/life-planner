import type { McpTokenList } from './mcpTokenService';
export type McpRevokeCleanup = 'old' | 'unrecoverable' | 'failed';
export interface McpIssueDispatch {
    issueReceipt: string;
    baseEtag: string;
}
interface McpIssuedMeta extends McpIssueDispatch {
    credentialId: number;
    credentialPrefix: string;
    tokenSetEtag: string;
    refreshed: boolean;
}
export type McpTokenHandoff =
    | { kind: 'idle' }
    | ({ kind: 'issuing' | 'ambiguous' | 'blocked' } & McpIssueDispatch)
    | ({
          kind: 'issued' | 'testing' | 'verified' | 'failed' | 'unrecoverable';
      } & McpIssuedMeta);
export interface McpTokenRevokeAttempt {
    id: number;
    credentialPrefix: string;
    receipt: string;
    tokenSetEtag: string;
    cleanup: McpRevokeCleanup;
    phase: 'revoking' | 'ambiguous' | 'committed';
}
type CleanupReconciliation = Pick<
    McpTokenRevokeAttempt,
    'id' | 'credentialPrefix' | 'cleanup'
>;
export interface McpTokenHandoffSnapshot {
    version: number;
    handoff: McpTokenHandoff;
    revokes: readonly McpTokenRevokeAttempt[];
    tokens: McpTokenList['api_keys'];
    tokenSetEtag: string;
    busy: boolean;
    needsReload: boolean;
    message: string;
    cleanupReconciliation: CleanupReconciliation | null;
}
interface OwnerState {
    snapshot: McpTokenHandoffSnapshot;
    revokes: Map<number, McpTokenRevokeAttempt>;
    operation: symbol | null;
    listeners: Set<() => void>;
}
const HASH = /^[0-9a-f]{64}$/;
const UUID =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const PREFIX = /^tt_[0-9a-f]{9}$/;
const RAW = /tt_[0-9a-f]{64}/gi;
const freeze = <T>(value: T): T => {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
        for (const child of Object.values(value)) freeze(child);
        Object.freeze(value);
    }
    return value;
};
const validInstant = (value: unknown): value is string => {
    if (typeof value !== 'string' || !Number.isFinite(Date.parse(value)))
        return false;
    const canonical = new Date(value).toISOString();
    return value === canonical || value === canonical.replace('.000Z', 'Z');
};
export const isMcpCredentialIdentity = (
    value: unknown
): value is { id: number; credential_prefix: string } => {
    if (!value || typeof value !== 'object') return false;
    const credential = value as Record<string, unknown>;
    return (
        Number.isSafeInteger(credential.id) &&
        Number(credential.id) > 0 &&
        typeof credential.credential_prefix === 'string' &&
        PREFIX.test(credential.credential_prefix)
    );
};
const redactedList = (value: McpTokenList): McpTokenList => {
    if (
        !value ||
        !HASH.test(value.mcp_token_set_etag) ||
        !Array.isArray(value.api_keys)
    )
        throw new Error('MCP_TOKEN_LIST_INVALID');
    const ids = new Set<number>();
    const rows = value.api_keys.map((row) => {
        if (
            !row ||
            !Number.isSafeInteger(row.id) ||
            row.id < 1 ||
            ids.has(row.id) ||
            typeof row.token_prefix !== 'string' ||
            !PREFIX.test(row.token_prefix) ||
            typeof row.name !== 'string' ||
            row.name.length < 1 ||
            row.name.length > 100 ||
            row.name.match(RAW) ||
            !validInstant(row.created_at) ||
            ![row.expires_at, row.revoked_at].every(
                (date) => date === null || validInstant(date)
            )
        )
            throw new Error('MCP_TOKEN_ROW_INVALID');
        ids.add(row.id);
        return {
            id: row.id,
            name: row.name,
            token_prefix: row.token_prefix,
            created_at: row.created_at,
            expires_at: row.expires_at,
            revoked_at: row.revoked_at,
        };
    });
    return freeze({
        api_keys: rows,
        mcp_token_set_etag: value.mcp_token_set_etag,
    });
};
const EMPTY: McpTokenHandoffSnapshot = freeze({
        version: 0,
        handoff: { kind: 'idle' },
        revokes: [],
        tokens: [],
        tokenSetEtag: '',
        busy: false,
        needsReload: true,
        message: '',
        cleanupReconciliation: null,
    }),
    owners = new Map<string, OwnerState>();
const stateFor = (ownerUid: string): OwnerState => {
    let state = owners.get(ownerUid);
    if (!state) {
        state = {
            snapshot: freeze({ ...EMPTY }),
            revokes: new Map(),
            operation: null,
            listeners: new Set(),
        };
        owners.set(ownerUid, state);
    }
    return state;
};
const emit = (
    state: OwnerState,
    patch: Partial<Omit<McpTokenHandoffSnapshot, 'version' | 'revokes'>> = {}
) => {
    state.snapshot = freeze({
        ...state.snapshot,
        ...patch,
        version: state.snapshot.version + 1,
        revokes: [...state.revokes.values()].sort((a, b) => a.id - b.id),
        message: (patch.message ?? state.snapshot.message).replace(
            RAW,
            '[redacted]'
        ),
    });
    for (const listener of state.listeners) listener();
};
const issued = (
    handoff: McpTokenHandoff
): handoff is Extract<McpTokenHandoff, { credentialId: number }> =>
    handoff.kind === 'issued' ||
    handoff.kind === 'testing' ||
    handoff.kind === 'verified' ||
    handoff.kind === 'failed' ||
    handoff.kind === 'unrecoverable';
const matchingIssue = (handoff: McpTokenHandoff, dispatch: McpIssueDispatch) =>
    handoff.kind === 'issuing' &&
    handoff.issueReceipt === dispatch.issueReceipt &&
    handoff.baseEtag === dispatch.baseEtag;
const terminalIssueDispatch = (
    state: OwnerState,
    dispatch: McpIssueDispatch
): McpIssueDispatch => {
    if (
        !matchingIssue(state.snapshot.handoff, dispatch) ||
        !UUID.test(dispatch.issueReceipt) ||
        !HASH.test(dispatch.baseEtag)
    )
        throw new Error('MCP_ISSUE_DISPATCH_MISMATCH');
    return { issueReceipt: dispatch.issueReceipt, baseEtag: dispatch.baseEtag };
};
export const subscribeMcpTokenHandoff = (
    ownerUid: string,
    listener: () => void
) => {
    const state = stateFor(ownerUid);
    state.listeners.add(listener);
    return () => state.listeners.delete(listener);
};
export const getMcpTokenHandoffSnapshot = (ownerUid: string | null) =>
    ownerUid ? stateFor(ownerUid).snapshot : EMPTY;
export const claimMcpTokenOperation = (ownerUid: string): symbol | null => {
    const state = stateFor(ownerUid);
    if (state.operation) return null;
    const operation = Symbol('mcp-token-operation');
    state.operation = operation;
    emit(state, { busy: true });
    return operation;
};
export const releaseMcpTokenOperation = (
    ownerUid: string,
    operation: symbol
) => {
    const state = stateFor(ownerUid);
    if (state.operation === operation) {
        state.operation = null;
        emit(state, { busy: false });
    }
};
export const beginMcpTokenIssue = (
    ownerUid: string,
    baseEtag: string
): McpIssueDispatch => {
    const state = stateFor(ownerUid),
        handoff = state.snapshot.handoff;
    if (state.snapshot.needsReload || state.snapshot.cleanupReconciliation)
        throw new Error('MCP_TOKEN_LIST_RELOAD_REQUIRED');
    let dispatch: McpIssueDispatch;
    if (handoff.kind === 'idle') {
        if (
            !HASH.test(baseEtag) ||
            baseEtag !== state.snapshot.tokenSetEtag ||
            state.revokes.size
        )
            throw new Error('MCP_TOKEN_SET_ETAG_MISMATCH');
        dispatch = { issueReceipt: crypto.randomUUID(), baseEtag };
    } else if (handoff.kind === 'ambiguous')
        dispatch = {
            issueReceipt: handoff.issueReceipt,
            baseEtag: handoff.baseEtag,
        };
    else throw new Error('MCP_TOKEN_ISSUE_LOCKED');
    emit(state, { handoff: { kind: 'issuing', ...dispatch }, message: '' });
    return freeze(dispatch);
};
export const markMcpTokenIssueAmbiguous = (
    ownerUid: string,
    dispatch: McpIssueDispatch,
    message: string
) => {
    const state = stateFor(ownerUid);
    if (matchingIssue(state.snapshot.handoff, dispatch))
        emit(state, {
            handoff: { kind: 'ambiguous', ...dispatch },
            needsReload: false,
            message: `${message}. Retry uses the same issue receipt.`,
        });
};
export const markMcpTokenIssueDefinitive = (
    ownerUid: string,
    dispatch: McpIssueDispatch,
    message: string
) => {
    const state = stateFor(ownerUid);
    if (matchingIssue(state.snapshot.handoff, dispatch))
        emit(state, { handoff: { kind: 'idle' }, needsReload: true, message });
};
export const markMcpTokenIssueProtocolBlocked = (
    ownerUid: string,
    dispatch: McpIssueDispatch,
    message: string
) => {
    const state = stateFor(ownerUid);
    if (matchingIssue(state.snapshot.handoff, dispatch))
        emit(state, {
            handoff: { kind: 'blocked', ...dispatch },
            needsReload: true,
            message,
        });
};
export const recordMcpTokenIssued = (
    ownerUid: string,
    dispatch: McpIssueDispatch,
    credential: { id: number; credential_prefix: string },
    rawUsable: boolean
) => {
    const state = stateFor(ownerUid),
        meta: McpIssuedMeta = {
            ...terminalIssueDispatch(state, dispatch),
            credentialId: credential.id,
            credentialPrefix: credential.credential_prefix,
            tokenSetEtag: dispatch.baseEtag,
            refreshed: false,
        };
    if (!isMcpCredentialIdentity(credential))
        throw new Error('MCP_CREDENTIAL_IDENTITY_INVALID');
    emit(state, {
        handoff: { kind: rawUsable ? 'issued' : 'unrecoverable', ...meta },
        needsReload: !rawUsable,
        message: rawUsable
            ? 'Copy this token now. It will not be shown again.'
            : `Issued credential ${credential.id} (${credential.credential_prefix}) completed after its screen was gone. The raw token was discarded; revoke this exact unrecoverable credential before reissuing.`,
    });
};
export const recordMcpTokenUnrecoverable = (
    ownerUid: string,
    dispatch: McpIssueDispatch,
    credential: { id: number; credential_prefix: string }
) => {
    const state = stateFor(ownerUid),
        meta: McpIssuedMeta = {
            ...terminalIssueDispatch(state, dispatch),
            credentialId: credential.id,
            credentialPrefix: credential.credential_prefix,
            tokenSetEtag: dispatch.baseEtag,
            refreshed: false,
        };
    if (!isMcpCredentialIdentity(credential))
        throw new Error('MCP_CREDENTIAL_IDENTITY_INVALID');
    emit(state, {
        handoff: { kind: 'unrecoverable', ...meta },
        needsReload: true,
        message: `Secret is unavailable for credential ${credential.id} (${credential.credential_prefix}). Revoke this exact unrecoverable credential before reissuing.`,
    });
};
export const markMcpTokenTesting = (ownerUid: string) => {
    const state = stateFor(ownerUid),
        handoff = state.snapshot.handoff;
    if (handoff.kind === 'issued')
        emit(state, { handoff: { ...handoff, kind: 'testing' }, message: '' });
};
export const markMcpTokenVerified = (ownerUid: string) => {
    const state = stateFor(ownerUid),
        handoff = state.snapshot.handoff;
    if (handoff.kind === 'testing')
        emit(state, {
            handoff: { ...handoff, kind: 'verified' },
            message: 'Connected · 3 planner tools',
        });
};
export const markMcpTokenFailed = (ownerUid: string, message: string) => {
    const state = stateFor(ownerUid),
        handoff = state.snapshot.handoff;
    if (handoff.kind === 'testing')
        emit(state, { handoff: { ...handoff, kind: 'failed' }, message });
};
export const markMcpTokenSecretLost = (ownerUid: string) => {
    const state = stateFor(ownerUid),
        handoff = state.snapshot.handoff;
    if (handoff.kind === 'issued' || handoff.kind === 'testing')
        emit(state, {
            handoff: { ...handoff, kind: 'unrecoverable' },
            needsReload: state.snapshot.needsReload || !handoff.refreshed,
            message: `The one-time secret for credential ${handoff.credentialId} (${handoff.credentialPrefix}) left component memory. Revoke this exact unrecoverable credential before reissuing.`,
        });
};
const settleRevoke = (
    handoff: McpTokenHandoff,
    attempt: CleanupReconciliation,
    etag: string
): McpTokenHandoff => {
    if (
        (attempt.cleanup === 'failed' || attempt.cleanup === 'unrecoverable') &&
        issued(handoff) &&
        handoff.credentialId === attempt.id
    )
        return { kind: 'idle' };
    return issued(handoff)
        ? { ...handoff, tokenSetEtag: etag, refreshed: true }
        : handoff;
};
export const acceptMcpTokenList = (ownerUid: string, list: McpTokenList) => {
    list = redactedList(list);
    const state = stateFor(ownerUid);
    let handoff = state.snapshot.handoff,
        message = state.snapshot.message,
        needsReload = false;
    if (issued(handoff)) {
        const credentialId = handoff.credentialId,
            replacement = list.api_keys.find((row) => row.id === credentialId);
        if (
            !replacement ||
            replacement.token_prefix !== handoff.credentialPrefix
        )
            throw new Error('MCP_REPLACEMENT_TARGET_MISMATCH');
        handoff = {
            ...handoff,
            tokenSetEtag: list.mcp_token_set_etag,
            refreshed: true,
        };
    }
    const cleanup = state.snapshot.cleanupReconciliation;
    if (cleanup) {
        const row = list.api_keys.find(
            (candidate) => candidate.id === cleanup.id
        );
        if (!row || row.token_prefix !== cleanup.credentialPrefix)
            throw new Error('MCP_REVOKE_TARGET_MISMATCH');
        if (row.revoked_at) {
            handoff = settleRevoke(handoff, cleanup, list.mcp_token_set_etag);
            message = `Credential ${cleanup.id} is authoritatively revoked. Cleanup complete.`;
        } else {
            message = `Credential ${cleanup.id} remains active. Review and explicitly select it again.`;
        }
    }
    for (const [id, attempt] of [...state.revokes]) {
        const row = list.api_keys.find((candidate) => candidate.id === id);
        if (row && row.token_prefix !== attempt.credentialPrefix)
            throw new Error('MCP_REVOKE_TARGET_MISMATCH');
        if (
            (attempt.phase === 'committed' || attempt.phase === 'ambiguous') &&
            row?.revoked_at
        ) {
            state.revokes.delete(id);
            handoff = settleRevoke(handoff, attempt, list.mcp_token_set_etag);
            message =
                attempt.cleanup === 'old'
                    ? `Credential ${id} revoked.`
                    : attempt.cleanup === 'failed'
                      ? `Failed replacement credential ${id} revoked. You may explicitly issue again.`
                      : `Unrecoverable credential ${id} revoked. You may explicitly issue again.`;
        } else if (attempt.phase === 'committed') {
            needsReload = true;
            message = `Credential ${id} revoke receipt committed, but the authoritative row is not revoked. Reload; never resend this revoke.`;
        } else if (attempt.phase === 'ambiguous') {
            message = `Credential ${id} remains active. Retry this exact row with the same revoke receipt.`;
        }
    }
    emit(state, {
        handoff,
        tokens: list.api_keys,
        tokenSetEtag: list.mcp_token_set_etag,
        needsReload,
        message,
        cleanupReconciliation: null,
    });
    return state.snapshot;
};
export const beginMcpTokenRevoke = (
    ownerUid: string,
    id: number,
    cleanup: McpRevokeCleanup,
    tokenSetEtag: string
): McpTokenRevokeAttempt => {
    const state = stateFor(ownerUid),
        existing = state.revokes.get(id);
    if (state.snapshot.needsReload || state.snapshot.cleanupReconciliation)
        throw new Error('MCP_TOKEN_LIST_RELOAD_REQUIRED');
    if (existing) {
        if (existing.phase !== 'ambiguous' || existing.cleanup !== cleanup)
            throw new Error(
                existing.phase === 'committed'
                    ? 'MCP_REVOKE_COMMITTED_RECONCILE_ONLY'
                    : 'MCP_REVOKE_LOCKED'
            );
        const retry = { ...existing, phase: 'revoking' as const };
        state.revokes.set(id, retry);
        emit(state, { needsReload: false, message: '' });
        return retry;
    }
    if (state.revokes.size) throw new Error('MCP_REVOKE_ATTEMPT_LOCKED');
    const row = state.snapshot.tokens.find((candidate) => candidate.id === id);
    if (!row) throw new Error('MCP_REVOKE_TARGET_REQUIRED');
    const attempt: McpTokenRevokeAttempt = {
        id,
        credentialPrefix: row.token_prefix,
        cleanup,
        tokenSetEtag,
        receipt: crypto.randomUUID(),
        phase: 'revoking',
    };
    state.revokes.set(id, attempt);
    emit(state, { message: '' });
    return attempt;
};
export const markMcpTokenRevokeAmbiguous = (
    ownerUid: string,
    id: number,
    message: string
) => {
    const state = stateFor(ownerUid),
        attempt = state.revokes.get(id);
    if (attempt?.phase === 'revoking') {
        state.revokes.set(id, { ...attempt, phase: 'ambiguous' });
        emit(state, {
            needsReload: true,
            message: `${message}. Reconcile the list; an active row retries with the same revoke receipt.`,
        });
    }
};
export const markMcpTokenRevokeCommitted = (
    ownerUid: string,
    id: number,
    credential: unknown
) => {
    const state = stateFor(ownerUid),
        attempt = state.revokes.get(id);
    if (attempt?.phase === 'revoking') {
        if (
            !isMcpCredentialIdentity(credential) ||
            credential.id !== id ||
            credential.credential_prefix !== attempt.credentialPrefix ||
            !validInstant((credential as { revoked_at?: unknown }).revoked_at)
        )
            throw new Error('MCP_REVOKE_RECEIPT_MISMATCH');
        state.revokes.set(id, { ...attempt, phase: 'committed' });
        emit(state, {
            needsReload: true,
            message: `Credential ${id} revoke committed. Reload the authoritative list; never resend this revoke.`,
        });
    }
};
export const markMcpTokenRevokeDefinitive = (
    ownerUid: string,
    id: number,
    message: string
) => {
    const state = stateFor(ownerUid),
        attempt = state.revokes.get(id);
    if (!attempt) return;
    state.revokes.delete(id);
    emit(state, {
        needsReload: true,
        message,
        cleanupReconciliation: {
            id,
            credentialPrefix: attempt.credentialPrefix,
            cleanup: attempt.cleanup,
        },
    });
};
export const setMcpTokenHandoffFailure = (
    ownerUid: string,
    message: string,
    needsReload = true
) => emit(stateFor(ownerUid), { message, needsReload });
export const finishMcpTokenHandoff = (ownerUid: string) => {
    const state = stateFor(ownerUid);
    if (
        state.snapshot.handoff.kind !== 'verified' ||
        state.revokes.size ||
        state.snapshot.cleanupReconciliation ||
        state.snapshot.needsReload
    )
        throw new Error('MCP_HANDOFF_NOT_FINISHED');
    emit(state, { handoff: { kind: 'idle' }, message: 'Handoff complete.' });
};
export const __resetMcpTokenHandoffRegistryForTests = () => {
    owners.clear();
};
