import {
    plannerText,
    usePlannerLanguage,
} from '../../../utils/plannerTranslation';
import React, { useEffect, useRef, useSyncExternalStore } from 'react';
import { KeyIcon } from '@heroicons/react/24/outline';
import { PlannerHttpError } from '../../../utils/plannerService';
import { getCurrentUser } from '../../../utils/userUtils';
import {
    issueMcpToken,
    listMcpTokens,
    probeMcpToken,
    revokeMcpToken,
    type McpTokenList,
    type McpIssueResult,
} from '../../../utils/mcpTokenService';
import {
    acceptMcpTokenList,
    isMcpCredentialIdentity,
    beginMcpTokenIssue,
    beginMcpTokenRevoke,
    claimMcpTokenOperation,
    finishMcpTokenHandoff,
    getMcpTokenHandoffSnapshot,
    markMcpTokenFailed,
    markMcpTokenIssueAmbiguous,
    markMcpTokenIssueDefinitive,
    markMcpTokenIssueProtocolBlocked,
    markMcpTokenRevokeAmbiguous,
    markMcpTokenRevokeCommitted,
    markMcpTokenRevokeDefinitive,
    markMcpTokenSecretLost,
    markMcpTokenTesting,
    markMcpTokenVerified,
    recordMcpTokenIssued,
    recordMcpTokenUnrecoverable,
    releaseMcpTokenOperation,
    setMcpTokenHandoffFailure,
    subscribeMcpTokenHandoff,
    type McpRevokeCleanup,
} from '../../../utils/mcpTokenHandoffRegistry';
// Translate only display templates. IDs and token prefixes stay outside i18n.
function accessMessage(message: string): string {
    const credential = /(credential) (\d+)(?: \(([a-zA-Z0-9_]+)\))?/i.exec(
        message
    );
    if (!credential) return plannerText(message);
    const [match, kind, id, prefix] = credential;
    const template = message.replace(
        match,
        kind + ' {id}' + (prefix ? ' ({prefix})' : '')
    );
    return plannerText(template)
        .replace('{id}', id)
        .replace('{prefix}', prefix ?? '');
}
const definiteNoCommit = (caught: unknown) =>
    caught instanceof PlannerHttpError &&
    caught.status >= 400 &&
    caught.status < 500 &&
    caught.status !== 408;
const buttonClass =
    'max-w-full rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-50 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 dark:hover:bg-gray-600';
const LifePlannerAccessTab: React.FC<{ isActive: boolean }> = ({
    isActive,
}) => {
    usePlannerLanguage();
    const ownerUid = getCurrentUser()?.uid ?? null;
    const raw = useRef<{
            ownerUid: string;
            generation: number;
            value: string;
        } | null>(null),
        generation = useRef(0),
        active = useRef(false);
    const snapshot = useSyncExternalStore(
        (listener) =>
            ownerUid
                ? subscribeMcpTokenHandoff(ownerUid, listener)
                : () => undefined,
        () => getMcpTokenHandoffSnapshot(ownerUid),
        () => getMcpTokenHandoffSnapshot(ownerUid)
    );
    const handoff = snapshot.handoff,
        tokens = snapshot.tokens,
        current = (token: number) =>
            active.current &&
            generation.current === token &&
            getCurrentUser()?.uid === ownerUid;
    const readList = async (
        _token: number,
        owner: string
    ): Promise<McpTokenList> => {
        if (getCurrentUser()?.uid !== owner)
            throw new Error('MCP_TOKEN_OWNER_CHANGED');
        const fresh = await listMcpTokens();
        acceptMcpTokenList(owner, fresh);
        return fresh;
    };
    useEffect(() => {
        const token = ++generation.current;
        active.current = isActive;
        raw.current = null;
        if (!ownerUid || !isActive)
            return () => {
                active.current = false;
                raw.current = null;
            };
        const owner = ownerUid,
            operation = claimMcpTokenOperation(owner);
        if (operation)
            void readList(token, owner)
                .catch((caught) =>
                    setMcpTokenHandoffFailure(
                        owner,
                        caught instanceof Error
                            ? `Credential-list reload failed: ${caught.message}`
                            : 'Credential-list reload failed'
                    )
                )
                .finally(() => releaseMcpTokenOperation(owner, operation));
        return () => {
            if (generation.current === token) generation.current++;
            active.current = false;
            raw.current = null;
            markMcpTokenSecretLost(owner);
        };
    }, [isActive, ownerUid]);
    const issue = async () => {
        if (
            !ownerUid ||
            !current(generation.current) ||
            snapshot.needsReload ||
            (handoff.kind !== 'idle' && handoff.kind !== 'ambiguous')
        )
            return;
        const owner = ownerUid,
            operation = claimMcpTokenOperation(owner);
        if (!operation) return;
        let dispatch;
        try {
            dispatch = beginMcpTokenIssue(owner, snapshot.tokenSetEtag);
        } catch {
            releaseMcpTokenOperation(owner, operation);
            return;
        }
        const token = generation.current;
        try {
            let result: McpIssueResult | null = await issueMcpToken({
                name: 'Hermes replacement',
                expiresAt: null,
                tokenSetEtag: dispatch.baseEtag,
                idempotencyKey: dispatch.issueReceipt,
            });
            const rawUsable = current(token),
                credential = result.credential;
            if (
                !isMcpCredentialIdentity(credential) ||
                typeof result.token !== 'string' ||
                !/^tt_[0-9a-f]{64}$/.test(result.token) ||
                result.token.slice(0, 12) !== credential.credential_prefix
            )
                throw new Error('MCP_ISSUE_RECEIPT_INVALID');
            if (rawUsable)
                raw.current = {
                    ownerUid: owner,
                    generation: token,
                    value: result.token,
                };
            recordMcpTokenIssued(owner, dispatch, credential, rawUsable);
            result = null;
            if (rawUsable)
                try {
                    await readList(token, owner);
                } catch (caught) {
                    setMcpTokenHandoffFailure(
                        owner,
                        `Token issued and retained on this screen; credential-list refresh failed: ${caught instanceof Error ? caught.message : 'unknown error'}.`
                    );
                }
        } catch (caught) {
            if (
                raw.current?.ownerUid === owner &&
                raw.current.generation === token
            )
                raw.current = null;
            if (
                caught instanceof PlannerHttpError &&
                caught.code === 'SECRET_NOT_REPLAYABLE'
            ) {
                const credential = (caught.details as any)?.credential;
                if (isMcpCredentialIdentity(credential)) {
                    if (
                        raw.current?.ownerUid === owner &&
                        raw.current.generation === token
                    )
                        raw.current = null;
                    recordMcpTokenUnrecoverable(owner, dispatch, credential);
                    if (current(token))
                        try {
                            await readList(token, owner);
                        } catch (reloadError) {
                            setMcpTokenHandoffFailure(
                                owner,
                                `Credential ${credential.id} (${credential.credential_prefix}) is unrecoverable; list reload failed: ${reloadError instanceof Error ? reloadError.message : 'unknown error'}.`
                            );
                        }
                } else {
                    markMcpTokenIssueProtocolBlocked(
                        owner,
                        dispatch,
                        'SECRET_NOT_REPLAYABLE response lacked exact credential id/prefix; reload and contact support.'
                    );
                    if (current(token))
                        try {
                            await readList(token, owner);
                        } catch (reloadError) {
                            setMcpTokenHandoffFailure(
                                owner,
                                `Credential identity is unrecoverable and list reload failed: ${reloadError instanceof Error ? reloadError.message : 'unknown error'}. Contact support; do not issue another credential.`
                            );
                        }
                }
            } else if (definiteNoCommit(caught)) {
                if (
                    raw.current?.ownerUid === owner &&
                    raw.current.generation === token
                )
                    raw.current = null;
                markMcpTokenIssueDefinitive(
                    owner,
                    dispatch,
                    'Credential set changed. Review the fresh list and explicitly issue again.'
                );
                if (current(token))
                    try {
                        await readList(token, owner);
                    } catch (reloadError) {
                        setMcpTokenHandoffFailure(
                            owner,
                            `Credential reconciliation failed: ${reloadError instanceof Error ? reloadError.message : 'unknown error'}.`
                        );
                    }
            } else
                markMcpTokenIssueAmbiguous(
                    owner,
                    dispatch,
                    caught instanceof Error
                        ? caught.message
                        : 'Network ambiguity'
                );
        } finally {
            releaseMcpTokenOperation(owner, operation);
        }
    };
    const refresh = async () => {
        if (!ownerUid || !current(generation.current)) return;
        const owner = ownerUid,
            operation = claimMcpTokenOperation(owner);
        if (!operation) return;
        const token = generation.current;
        try {
            await readList(token, owner);
        } catch (caught) {
            setMcpTokenHandoffFailure(
                owner,
                caught instanceof Error
                    ? `Refresh failed: ${caught.message}`
                    : 'Refresh failed'
            );
        } finally {
            releaseMcpTokenOperation(owner, operation);
        }
    };
    const verify = async (copy: boolean) => {
        if (
            !ownerUid ||
            !current(generation.current) ||
            handoff.kind !== 'issued' ||
            raw.current?.ownerUid !== ownerUid
        )
            return;
        const owner = ownerUid,
            operation = claimMcpTokenOperation(owner);
        if (!operation) return;
        const token = generation.current,
            captured = raw.current.value;
        raw.current = null;
        markMcpTokenTesting(owner);
        try {
            if (copy) await navigator.clipboard.writeText(captured);
            if (!current(token)) {
                markMcpTokenSecretLost(owner);
                return;
            }
            await probeMcpToken(captured);
            if (current(token)) markMcpTokenVerified(owner);
            else markMcpTokenSecretLost(owner);
        } catch (caught) {
            if (current(token))
                markMcpTokenFailed(
                    owner,
                    caught instanceof Error
                        ? caught.message
                        : 'Connection test failed'
                );
            else markMcpTokenSecretLost(owner);
        } finally {
            releaseMcpTokenOperation(owner, operation);
        }
    };
    const revokeExact = async (id: number) => {
        if (
            !ownerUid ||
            !current(generation.current) ||
            !('refreshed' in handoff) ||
            !handoff.refreshed ||
            snapshot.needsReload
        )
            return;
        const cleanup: McpRevokeCleanup | null =
            handoff.kind === 'verified' && id !== handoff.credentialId
                ? 'old'
                : handoff.kind === 'unrecoverable' &&
                    id === handoff.credentialId
                  ? 'unrecoverable'
                  : handoff.kind === 'failed' && id === handoff.credentialId
                    ? 'failed'
                    : null;
        if (!cleanup) return;
        const owner = ownerUid,
            operation = claimMcpTokenOperation(owner);
        if (!operation) return;
        let attempt;
        try {
            attempt = beginMcpTokenRevoke(
                owner,
                id,
                cleanup,
                handoff.tokenSetEtag
            );
        } catch {
            releaseMcpTokenOperation(owner, operation);
            return;
        }
        const token = generation.current;
        try {
            const result = await revokeMcpToken({
                id,
                tokenSetEtag: attempt.tokenSetEtag,
                idempotencyKey: attempt.receipt,
            });
            markMcpTokenRevokeCommitted(owner, id, result.credential);
            if (current(token))
                try {
                    await readList(token, owner);
                } catch (reloadError) {
                    setMcpTokenHandoffFailure(
                        owner,
                        `Credential ${id} revoke committed, but authoritative refresh failed: ${reloadError instanceof Error ? reloadError.message : 'unknown error'}. Reload reconciles without repeating revoke.`
                    );
                }
        } catch (caught) {
            if (definiteNoCommit(caught)) {
                markMcpTokenRevokeDefinitive(
                    owner,
                    id,
                    `Credential ${id} changed. Reload and explicitly select this row again.`
                );
                if (current(token))
                    try {
                        await readList(token, owner);
                    } catch (reloadError) {
                        setMcpTokenHandoffFailure(
                            owner,
                            `Credential ${id} conflict reload failed: ${reloadError instanceof Error ? reloadError.message : 'unknown error'}.`
                        );
                    }
            } else {
                markMcpTokenRevokeAmbiguous(
                    owner,
                    id,
                    caught instanceof Error
                        ? caught.message
                        : `Network ambiguity for credential ${id}`
                );
                if (current(token))
                    try {
                        await readList(token, owner);
                    } catch (reloadError) {
                        setMcpTokenHandoffFailure(
                            owner,
                            `Credential ${id} revoke is ambiguous and list reload failed: ${reloadError instanceof Error ? reloadError.message : 'unknown error'}.`
                        );
                    }
            }
        } finally {
            releaseMcpTokenOperation(owner, operation);
        }
    };
    const pendingRevoke = snapshot.revokes[0] ?? null,
        oldActive =
            handoff.kind === 'verified'
                ? tokens.filter(
                      (row) =>
                          !row.revoked_at && row.id !== handoff.credentialId
                  )
                : [];
    if (!isActive) return null;
    if (!ownerUid)
        return <p role="alert">{plannerText('Owner session unavailable.')}</p>;
    return (
        <section className="min-w-0 space-y-4 text-gray-900 dark:text-gray-100">
            <div>
                <h2 className="flex items-center gap-3 text-xl font-semibold">
                    <KeyIcon
                        aria-hidden="true"
                        className="h-6 w-6 shrink-0 text-indigo-500"
                    />
                    {plannerText('Life Planner access')}
                </h2>
                <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">
                    {plannerText(
                        'Connect Hermes to your planner. A new token is shown once; test it before choosing which old credentials to revoke.'
                    )}
                </p>
            </div>
            <ul className="divide-y divide-gray-200 border-y border-gray-200 dark:divide-gray-700 dark:border-gray-700">
                {tokens.map((token) => (
                    <li
                        key={token.id}
                        className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3 text-sm"
                    >
                        <span className="min-w-0 break-words font-medium">
                            {token.name} ·{' '}
                            <code className="font-normal text-gray-600 dark:text-gray-300">
                                {token.token_prefix}
                            </code>
                        </span>
                        <span className="text-xs text-gray-500 dark:text-gray-400">
                            {plannerText(
                                token.revoked_at ? 'Revoked' : 'Not revoked'
                            )}
                        </span>
                    </li>
                ))}
            </ul>
            <button
                className={`${buttonClass} !border-blue-600 !bg-blue-600 !text-white hover:!bg-blue-700`}
                type="button"
                disabled={
                    snapshot.busy ||
                    snapshot.needsReload ||
                    (handoff.kind !== 'idle' && handoff.kind !== 'ambiguous')
                }
                onClick={() => void issue()}
            >
                {plannerText('Issue replacement')}
            </button>
            {handoff.kind === 'issued' &&
                raw.current?.ownerUid === ownerUid && (
                    <div className="space-y-3">
                        <output
                            aria-label={plannerText('New Hermes token')}
                            className="block max-w-full select-all break-all rounded-lg border border-gray-300 bg-gray-50 p-3 font-mono text-sm leading-6 dark:border-gray-600 dark:bg-gray-900"
                        >
                            {raw.current.value}
                        </output>
                        <div className="flex flex-wrap gap-2">
                            <button
                                className={buttonClass}
                                type="button"
                                disabled={snapshot.busy}
                                onClick={() => void verify(false)}
                            >
                                {plannerText('Test connection')}
                            </button>
                            <button
                                className={buttonClass}
                                type="button"
                                disabled={snapshot.busy}
                                onClick={() => void verify(true)}
                            >
                                {plannerText('Copy and test connection')}
                            </button>
                        </div>
                    </div>
                )}
            {handoff.kind !== 'idle' &&
                'refreshed' in handoff &&
                !handoff.refreshed &&
                !snapshot.needsReload && (
                    <button
                        className={buttonClass}
                        type="button"
                        disabled={snapshot.busy}
                        onClick={() => void refresh()}
                    >
                        {plannerText('Refresh credential list')}
                    </button>
                )}
            {snapshot.needsReload && (
                <button
                    className={buttonClass}
                    type="button"
                    disabled={snapshot.busy}
                    onClick={() => void refresh()}
                >
                    {plannerText('Reload credential list')}
                </button>
            )}
            {handoff.kind === 'unrecoverable' && (
                <button
                    className={`${buttonClass} !text-red-600 dark:!text-red-400`}
                    type="button"
                    disabled={
                        snapshot.busy ||
                        snapshot.needsReload ||
                        !handoff.refreshed
                    }
                    onClick={() => void revokeExact(handoff.credentialId)}
                >
                    {plannerText('Revoke unrecoverable')} {handoff.credentialId}{' '}
                    · {handoff.credentialPrefix}
                </button>
            )}
            {handoff.kind === 'failed' && (
                <button
                    className={`${buttonClass} !text-red-600 dark:!text-red-400`}
                    type="button"
                    disabled={
                        snapshot.busy ||
                        snapshot.needsReload ||
                        !handoff.refreshed
                    }
                    onClick={() => void revokeExact(handoff.credentialId)}
                >
                    {plannerText('Revoke failed replacement')}{' '}
                    {handoff.credentialId}
                </button>
            )}
            {handoff.kind === 'verified' && (
                <fieldset
                    className="flex flex-wrap gap-2 border-t border-gray-200 pt-4 dark:border-gray-700"
                    disabled={
                        snapshot.busy ||
                        snapshot.needsReload ||
                        !handoff.refreshed
                    }
                >
                    <legend className="mb-2 text-sm font-medium">
                        {plannerText('Choose old credentials to revoke')}
                    </legend>
                    {oldActive.map((row) => (
                        <button
                            className={`${buttonClass} !text-red-600 dark:!text-red-400`}
                            key={row.id}
                            type="button"
                            disabled={
                                pendingRevoke !== null &&
                                pendingRevoke.id !== row.id
                            }
                            onClick={() => void revokeExact(row.id)}
                        >
                            {plannerText('Revoke')} {row.name} · {row.id}
                        </button>
                    ))}
                    {oldActive.length === 0 && pendingRevoke === null && (
                        <button
                            className={buttonClass}
                            type="button"
                            onClick={() => {
                                if (current(generation.current))
                                    finishMcpTokenHandoff(ownerUid);
                            }}
                        >
                            {plannerText('Finish handoff')}
                        </button>
                    )}
                </fieldset>
            )}
            {snapshot.message && (
                <p
                    role="status"
                    className="break-words text-sm leading-6 text-gray-600 dark:text-gray-300"
                >
                    {accessMessage(snapshot.message)}
                </p>
            )}
        </section>
    );
};
export default LifePlannerAccessTab;
