import { plannerText } from '../../../utils/plannerTranslation';
import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { KeyIcon } from '@heroicons/react/24/outline';
import type { ApiKeySummary } from '../../../utils/apiKeysService';
interface Props {
    isActive: boolean;
    apiKeys: ApiKeySummary[];
    apiKeysLoading: boolean;
    revokeInFlightId: number | null;
    onRevokeApiKey(key: ApiKeySummary): void | Promise<void>;
    getApiKeyStatus(key: ApiKeySummary): { label: string; className: string };
    formatDateTime(value: string | null): string;
}
const ApiKeysTab: React.FC<Props> = ({
    isActive,
    apiKeys,
    apiKeysLoading,
    revokeInFlightId,
    onRevokeApiKey,
    getApiKeyStatus,
    formatDateTime,
}) => {
    const { t } = useTranslation(),
        revokeOwner = useRef<number | null>(null),
        mounted = useRef(true),
        active = useRef(isActive),
        [localBusy, setLocalBusy] = useState<number | null>(null),
        [error, setError] = useState<string | null>(null);
    active.current = isActive;
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);
    const revoke = async (key: ApiKeySummary) => {
        if (revokeOwner.current !== null || revokeInFlightId !== null) return;
        revokeOwner.current = key.id;
        setLocalBusy(key.id);
        setError(null);
        try {
            await onRevokeApiKey(key);
        } catch {
            if (mounted.current && active.current)
                setError(
                    'Unable to revoke this key. Review the row and retry.'
                );
        } finally {
            if (revokeOwner.current === key.id) revokeOwner.current = null;
            if (mounted.current) setLocalBusy(null);
        }
    };
    if (!isActive) return null;
    return (
        <section className="min-w-0 text-gray-900 dark:text-gray-100">
            <h3 className="mb-4 flex items-center text-xl font-semibold">
                <KeyIcon className="mr-3 h-6 w-6 text-blue-500" />
                {t('profile.apiKeys.title', 'API Keys')}
            </h3>
            <p className="mb-6 text-sm text-gray-600 dark:text-gray-300">
                {plannerText(
                    'Existing legacy keys are redacted here. New Life Planner credentials are issued only in Life Planner access.'
                )}
            </p>
            {error && (
                <p
                    role="alert"
                    className="mb-4 text-sm text-red-600 dark:text-red-400"
                >
                    {plannerText(error)}
                </p>
            )}
            {apiKeysLoading ? (
                <p
                    role="status"
                    className="text-sm text-gray-600 dark:text-gray-300"
                >
                    {plannerText('Loading API keys...')}
                </p>
            ) : apiKeys.length > 0 ? (
                <div
                    role="region"
                    aria-label={plannerText('Legacy API keys')}
                    tabIndex={0}
                    className="lp-pref-ledger max-w-full overflow-x-auto focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600"
                >
                    <table className="min-w-full text-left text-sm">
                        <thead className="border-b border-gray-200 text-gray-600 dark:border-gray-700 dark:text-gray-300">
                            <tr>
                                {[
                                    'Name',
                                    'Prefix',
                                    'Status',
                                    'Last used',
                                    'Expires',
                                    'Action',
                                ].map((label) => (
                                    <th
                                        key={plannerText(label)}
                                        scope="col"
                                        className="whitespace-nowrap px-3 py-3 font-medium"
                                    >
                                        {label}
                                    </th>
                                ))}
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-200 dark:divide-gray-700">
                            {apiKeys.map((key) => {
                                const status = getApiKeyStatus(key),
                                    busy =
                                        localBusy === key.id ||
                                        revokeInFlightId === key.id;
                                return (
                                    <tr key={key.id}>
                                        <td
                                            data-label={plannerText('Name')}
                                            className="max-w-52 break-words px-3 py-3"
                                        >
                                            {key.name}
                                        </td>
                                        <td
                                            data-label={plannerText('Prefix')}
                                            className="px-3 py-3"
                                        >
                                            <code className="whitespace-nowrap text-xs">
                                                {key.token_prefix}…
                                            </code>
                                        </td>
                                        <td
                                            data-label={plannerText('Status')}
                                            className={`whitespace-nowrap px-3 py-3 ${status.className}`}
                                        >
                                            {status.label}
                                        </td>
                                        <td
                                            data-label={plannerText(
                                                'Last used'
                                            )}
                                            className="whitespace-nowrap px-3 py-3 text-gray-600 dark:text-gray-300"
                                        >
                                            {formatDateTime(key.last_used_at)}
                                        </td>
                                        <td
                                            data-label={plannerText('Expires')}
                                            className="whitespace-nowrap px-3 py-3 text-gray-600 dark:text-gray-300"
                                        >
                                            {formatDateTime(key.expires_at)}
                                        </td>
                                        <td
                                            data-label={plannerText('Action')}
                                            className="px-3 py-3"
                                        >
                                            {!key.revoked_at && (
                                                <button
                                                    type="button"
                                                    disabled={
                                                        localBusy !== null ||
                                                        revokeInFlightId !==
                                                            null
                                                    }
                                                    onClick={() =>
                                                        void revoke(key)
                                                    }
                                                    className="whitespace-nowrap rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-700 hover:bg-gray-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-50 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-800"
                                                >
                                                    {plannerText(
                                                        busy
                                                            ? 'Revoking…'
                                                            : 'Revoke legacy key'
                                                    )}
                                                </button>
                                            )}
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            ) : (
                <p className="text-sm text-gray-600 dark:text-gray-300">
                    {plannerText('No legacy API keys.')}
                </p>
            )}
        </section>
    );
};
export default ApiKeysTab;
