import {
    plannerText,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import React, { useEffect, useRef, useSyncExternalStore } from 'react';
import { getCurrentUser } from '../../utils/userUtils';
import {
    getInboxCommittedConversionSnapshot,
    retryCommittedInboxConversion,
    selectInboxCommittedConversionOwner,
    subscribeInboxCommittedConversions,
} from '../../utils/inboxCommittedConversion';
export const useInboxCommittedConversions = () =>
    useSyncExternalStore(
        subscribeInboxCommittedConversions,
        getInboxCommittedConversionSnapshot,
        getInboxCommittedConversionSnapshot
    );
export default function InboxCommittedConversionHost() {
    usePlannerLanguage();

    const ownerUid = getCurrentUser()?.uid ?? null,
        snapshot = useInboxCommittedConversions(),
        auto = useRef(new Set<string>());
    useEffect(() => {
        selectInboxCommittedConversionOwner(ownerUid);
        return () => selectInboxCommittedConversionOwner(null);
    }, [ownerUid]);
    useEffect(() => {
        if (!ownerUid || snapshot.ownerUid !== ownerUid) return;
        for (const entry of snapshot.entries) {
            if (
                (entry.phase !== 'committed' &&
                    entry.phase !== 'publication') ||
                auto.current.has(entry.key)
            )
                continue;
            auto.current.add(entry.key);
            void retryCommittedInboxConversion(ownerUid, entry.key).catch(
                () => undefined
            );
        }
    }, [ownerUid, snapshot.ownerUid, snapshot.entries]);
    if (
        !ownerUid ||
        snapshot.ownerUid !== ownerUid ||
        snapshot.entries.length === 0
    )
        return null;
    return (
        <aside
            role="status"
            aria-label={plannerText('Inbox filing recovery')}
            className="mx-auto my-4 w-full max-w-3xl rounded-lg border border-gray-200 bg-gray-50 px-4 py-3 text-sm text-gray-700 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-200"
        >
            {snapshot.entries.map((entry) => (
                <div
                    key={entry.key}
                    className="space-y-2 py-2 first:pt-0 last:pb-0"
                >
                    <p>
                        {entry.phase === 'claimed'
                            ? plannerText(
                                  'This Inbox conversion is sealed by its exact planner attempt.'
                              )
                            : entry.phase === 'publication'
                              ? plannerText(
                                    'Inbox processing committed; only same-owner list publication remains.'
                                )
                              : entry.kind === 'task'
                                ? plannerText(
                                      'The Task is already committed; only Inbox filing remains.'
                                  )
                                : plannerText(
                                      'The Project is already committed; only Inbox filing remains.'
                                  )}
                    </p>
                    {entry.message && (
                        <p
                            role="alert"
                            className="break-words text-red-600 dark:text-red-400"
                        >
                            {entry.message}
                        </p>
                    )}
                    {entry.phase !== 'claimed' && (
                        <button
                            type="button"
                            className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-50 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100 dark:hover:bg-gray-700"
                            disabled={entry.phase === 'filing'}
                            onClick={() =>
                                void retryCommittedInboxConversion(
                                    ownerUid,
                                    entry.key
                                ).catch(() => undefined)
                            }
                        >
                            {entry.phase === 'publication'
                                ? plannerText('Publish processed Inbox row')
                                : plannerText('Retry Inbox filing')}
                        </button>
                    )}
                </div>
            ))}
        </aside>
    );
}
