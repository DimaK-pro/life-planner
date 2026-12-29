import { keepLinks, prose } from '../../utils/plannerFocus';
import {
    plannerText,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import React, { useEffect, useRef, useState } from 'react';
import type { PlannerAgreement } from '../../entities/PlannerContext';
import {
    applyPlannerChanges,
    applyPreparedPlannerAttempt,
    deepFreezePlannerValue,
    preparePlannerAttempt,
    previewPlannerChanges,
    type PlannerOperation,
} from '../../utils/plannerService';
import { materializeAgreementEffect } from '../../utils/plannerEffectMapper';
import { getCurrentUser } from '../../utils/userUtils';
import {
    requestRouteOwnedPreparedScope,
    usePreparedScopeRequestLocked,
    type ScopeStaleReconciler,
} from '../Planner/PreparedScopeRequestHost';
import {
    afterScopeCommit,
    loadPlannerOwnerContext,
} from '../../utils/scopePlannerAdapter';

type AgreementConflict = { server: PlannerAgreement; draft: string };

export const agreementUpdateOperation = (
    agreement: Pick<PlannerAgreement, 'uid' | 'etag'>,
    content: string
): PlannerOperation => ({
    type: 'agreement_update',
    note_uid: agreement.uid,
    expected_note_etag: agreement.etag,
    content,
});

export interface AgreementsEditorProps {
    agreement: PlannerAgreement;
    reload(): Promise<PlannerAgreement>;
}

const AgreementsEditor: React.FC<AgreementsEditorProps> = ({
    agreement,
    reload,
}) => {
    usePlannerLanguage();

    const [base, setBase] = useState(agreement);
    const [draft, setDraft] = useState(prose(agreement.content));
    const [conflict, setConflict] = useState<AgreementConflict | null>(null);
    const [busy, setBusy] = useState(false);
    const requestLocked = usePreparedScopeRequestLocked();
    const [error, setError] = useState<string | null>(null);
    const mounted = useRef(true);
    const operationBusy = useRef(false);
    const draftRef = useRef(draft);
    draftRef.current = draft;

    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);

    useEffect(() => {
        operationBusy.current = false;
        setBase(agreement);
        setDraft(prose(agreement.content));
        setConflict(null);
        setError(null);
        setBusy(false);
    }, [agreement.uid, agreement.etag, agreement.content]);

    const ensureRouteOwner = (ownerUid: string) => {
        if (!mounted.current) throw new Error('AGREEMENT_ROUTE_DETACHED');
        if (getCurrentUser()?.uid !== ownerUid)
            throw new Error('AGREEMENT_ROUTE_OWNER_CHANGED');
    };
    const readRouteAgreement = async (ownerUid: string) => {
        ensureRouteOwner(ownerUid);
        const server = await reload();
        ensureRouteOwner(ownerUid);
        return server;
    };

    const begin = async (candidate = base) => {
        if (requestLocked || operationBusy.current) return;
        operationBusy.current = true;
        const ownerUid = getCurrentUser()?.uid;
        if (!ownerUid) {
            operationBusy.current = false;
            if (mounted.current) setError('SCOPE_OWNER_REQUIRED');
            return;
        }
        const candidateDraft = draftRef.current;
        const frozenBase = deepFreezePlannerValue({ ...candidate });
        const readCanonical = async () => {
            const canonical = (await loadPlannerOwnerContext()).agreement;
            if (!canonical || canonical.uid !== frozenBase.uid)
                throw new Error('AGREEMENT_REFETCH_MISMATCH');
            return canonical;
        };
        if (mounted.current) {
            setBusy(true);
            setError(null);
        }
        const stale: ScopeStaleReconciler = async () => {
            try {
                const server = await readRouteAgreement(ownerUid);
                setBase(server);
                setConflict({ server, draft: candidateDraft });
                setError(null);
            } catch (caught) {
                if (mounted.current && getCurrentUser()?.uid === ownerUid)
                    setConflict(null);
                throw caught;
            }
        };
        try {
            const result = await requestRouteOwnedPreparedScope({
                mounted,
                factory: () =>
                    preparePlannerAttempt(
                        {
                            changes: [
                                agreementUpdateOperation(
                                    frozenBase,
                                    keepLinks(
                                        frozenBase.content,
                                        candidateDraft
                                    )
                                ),
                            ],
                        },
                        {
                            preview: previewPlannerChanges,
                            newRequestId: () => crypto.randomUUID(),
                        }
                    ),
                apply: async (prepared, choices) => {
                    const applied = await applyPreparedPlannerAttempt(
                        prepared,
                        choices,
                        { apply: applyPlannerChanges }
                    );
                    return afterScopeCommit(
                        [frozenBase.uid],
                        () =>
                            materializeAgreementEffect({
                                result: applied,
                                uid: frozenBase.uid,
                                expectedEtag: frozenBase.etag,
                                current: frozenBase as PlannerAgreement,
                                read: readCanonical,
                            }),
                        readCanonical
                    );
                },
                onCommitted: async (canonical) => {
                    const published = await readRouteAgreement(ownerUid);
                    if (
                        published.uid !== canonical.uid ||
                        published.etag !== canonical.etag
                    )
                        throw new Error('AGREEMENT_REFETCH_MISMATCH');
                    setBase(published);
                    setDraft(prose(published.content));
                    setConflict(null);
                },
                onStale: stale,
                targetUids: () => [frozenBase.uid],
            });
            if (
                result !== null &&
                mounted.current &&
                getCurrentUser()?.uid === ownerUid
            )
                setError(null);
        } catch (caught) {
            if (mounted.current && getCurrentUser()?.uid === ownerUid)
                setError(
                    caught instanceof Error
                        ? caught.message
                        : plannerText('Unable to apply agreement')
                );
        } finally {
            operationBusy.current = false;
            if (mounted.current && getCurrentUser()?.uid === ownerUid)
                setBusy(false);
        }
    };

    const useServer = () => {
        if (!conflict) return;
        setBase(conflict.server);
        setDraft(prose(conflict.server.content));
        setConflict(null);
    };
    const keepDraft = async () => {
        if (!conflict) return;
        const server = conflict.server;
        setBase(server);
        setConflict(null);
        await begin(server);
    };

    const surfaceLocked = busy || requestLocked;
    return (
        <section aria-busy={surfaceLocked} className="lp-pref-agreements">
            <label
                htmlFor="planner-agreement"
                className="block text-sm font-medium"
            >
                {plannerText('Life Planner agreements')}
            </label>
            <textarea
                id="planner-agreement"
                value={draft}
                disabled={surfaceLocked}
                onChange={(event) => setDraft(event.target.value)}
                rows={8}
                className="mt-2 w-full rounded-lg border border-gray-300 bg-white p-3 dark:border-gray-600 dark:bg-gray-900"
            />
            <button
                type="button"
                disabled={surfaceLocked || draft === prose(base.content)}
                onClick={() => void begin()}
                className="mt-2 rounded-lg bg-blue-600 px-3 py-2 text-sm text-white disabled:opacity-50"
            >
                {plannerText('Preview agreement')}
            </button>
            {conflict && (
                <div
                    role="dialog"
                    aria-label={plannerText('Agreement changed elsewhere')}
                    className="mt-4 border-l-2 border-amber-500 pl-3"
                >
                    <h3>{plannerText('Agreement changed elsewhere')}</h3>
                    <p>{plannerText('Server version')}</p>
                    <pre className="whitespace-pre-wrap">
                        {prose(conflict.server.content)}
                    </pre>
                    <p>{plannerText('Draft version')}</p>
                    <pre className="whitespace-pre-wrap">{conflict.draft}</pre>
                    <button
                        type="button"
                        disabled={surfaceLocked}
                        onClick={useServer}
                    >
                        {plannerText('Use server version')}
                    </button>
                    <button
                        type="button"
                        disabled={surfaceLocked}
                        onClick={() => void keepDraft()}
                    >
                        {plannerText('Keep my draft')}
                    </button>
                </div>
            )}
            {error && <p role="alert">{error}</p>}
        </section>
    );
};

export default AgreementsEditor;
