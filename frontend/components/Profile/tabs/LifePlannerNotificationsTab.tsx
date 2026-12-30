import {
    isLocalPilot,
    localNoticesEnabled,
    setLocalNotices,
} from '../../../utils/desktopReminders';
import {
    plannerText,
    usePlannerLanguage,
} from '../../../utils/plannerTranslation';
import React, { useEffect, useState } from 'react';
import { BellAlertIcon } from '@heroicons/react/24/outline';
import {
    acceptedVisiblePushTest,
    disablePlannerPush,
    enablePlannerPush,
    reconcilePlannerPush,
    sendPlannerPushTest,
    type PushEnableResult,
} from '../../../utils/pushService';

const buttonClass =
    'max-w-full rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-50 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 dark:hover:bg-gray-600';

const supportsPlannerPush = () =>
    typeof Notification !== 'undefined' &&
    Notification !== null &&
    typeof navigator !== 'undefined' &&
    navigator.serviceWorker != null;

function LocalReminders() {
    const [active, setActive] = useState(localNoticesEnabled);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const available = typeof Notification !== 'undefined';
    async function toggle() {
        setBusy(true);
        setError('');
        try {
            const on = await setLocalNotices(
                !active,
                plannerText('Test notification on this computer')
            );
            setActive(on);
            if (!on && !active)
                setError(
                    plannerText(
                        'Allow notifications in browser and system settings.'
                    )
                );
        } catch {
            setError(
                plannerText('Could not show a notification on this device.')
            );
        } finally {
            setBusy(false);
        }
    }
    return (
        <section
            className="space-y-4"
            aria-label={plannerText('Desktop notifications')}
        >
            <h2 className="text-xl font-semibold">
                {plannerText('Desktop notifications')}
            </h2>
            <p>
                {plannerText(
                    'Keep the local planner open. Alerts show the task name and start time, including on the lock screen.'
                )}
            </p>
            <p>
                {plannerText(
                    'Schedule a block at least ten minutes ahead. Muted blocks and dates without a time do not send alerts.'
                )}
            </p>
            <p role="status">
                {plannerText(
                    active
                        ? 'Desktop alerts enabled while the site is open'
                        : 'Not enabled'
                )}
            </p>
            {available && Notification.permission !== 'denied' ? (
                <button
                    className={buttonClass}
                    type="button"
                    disabled={busy}
                    onClick={toggle}
                >
                    {plannerText(
                        active
                            ? 'Disable desktop notifications'
                            : 'Enable and test on this computer'
                    )}
                </button>
            ) : (
                <p>
                    {plannerText(
                        available
                            ? 'Allow notifications in browser and system settings.'
                            : 'Block reminders are not supported in this browser'
                    )}
                </p>
            )}
            {error && <p role="alert">{error}</p>}
        </section>
    );
}

export default function LifePlannerNotificationsTab({
    isActive,
}: {
    isActive: boolean;
}): React.ReactElement | null {
    usePlannerLanguage();
    const pushSupported = supportsPlannerPush(),
        [enabled, setEnabled] = useState<PushEnableResult | null>(null);
    const [status, setStatus] = useState(
        !pushSupported
            ? 'Block reminders are not supported in this browser'
            : Notification.permission === 'denied'
              ? 'Permission denied in this browser'
              : 'Not enabled'
    );
    const [busy, setBusy] = useState(false);
    const [checking, setChecking] = useState(false);

    useEffect(() => {
        if (
            isLocalPilot() ||
            !isActive ||
            !pushSupported ||
            Notification.permission === 'denied'
        )
            return;
        let active = true;
        setChecking(true);
        setEnabled(null);
        setStatus('Checking reminder status');
        void navigator.serviceWorker.ready
            .then(reconcilePlannerPush)
            .then((result) => {
                if (!active) return;
                setEnabled(result);
                setStatus(result ? 'Enabled on this browser' : 'Not enabled');
            })
            .catch(() => {
                if (active) setStatus('Unable to verify reminder status');
            })
            .finally(() => {
                if (active) setChecking(false);
            });
        return () => {
            active = false;
        };
    }, [isActive, pushSupported]);

    async function enable(): Promise<void> {
        if (!pushSupported) return;
        setBusy(true);
        try {
            const registration = await navigator.serviceWorker.ready;
            const result = await enablePlannerPush(
                registration,
                plannerText('Life Planner test notification')
            );
            setEnabled(result);
            setStatus('Enabled and tested');
        } catch (error) {
            setStatus(
                error instanceof Error ? error.message : 'Push setup failed'
            );
        } finally {
            setBusy(false);
        }
    }

    async function testDelivery(): Promise<void> {
        if (!enabled || busy) return;
        setBusy(true);
        setStatus('Sending test notification');
        try {
            const result = await sendPlannerPushTest(
                enabled.subscriptionSetEtag,
                plannerText('Life Planner test notification')
            );
            if (!acceptedVisiblePushTest(result))
                throw new Error('PUSH_TEST_NOT_ACCEPTED');
            setStatus('Enabled and tested');
        } catch {
            // A 404/410 may have retired this device. Refresh without resending.
            try {
                const current = await reconcilePlannerPush(
                    await navigator.serviceWorker.ready
                );
                setEnabled(current);
                setStatus(current ? 'PUSH_TEST_NOT_ACCEPTED' : 'Not enabled');
            } catch {
                setStatus('Unable to verify reminder status');
            }
        } finally {
            setBusy(false);
        }
    }

    async function disable(): Promise<void> {
        if (!enabled) return;
        setBusy(true);
        try {
            await disablePlannerPush(
                enabled.subscription,
                enabled.uid,
                enabled.version,
                enabled.subscriptionSetEtag
            );
            setEnabled(null);
            setStatus('Not enabled');
        } catch (error) {
            setStatus(
                error instanceof Error
                    ? error.message
                    : 'Unable to disable block reminders'
            );
        } finally {
            setBusy(false);
        }
    }

    if (!isActive) return null;
    if (isLocalPilot()) return <LocalReminders />;
    return (
        <section aria-labelledby="life-planner-reminders-heading">
            <h2
                id="life-planner-reminders-heading"
                className="mb-2 flex items-center text-xl font-semibold text-gray-900 dark:text-white"
            >
                <BellAlertIcon className="mr-3 h-6 w-6 text-purple-500" />
                {plannerText('Block reminders')}
            </h2>
            <p className="mb-6 text-sm text-gray-600 dark:text-gray-400">
                {plannerText(
                    'Receive a visible reminder for scheduled Life Planner blocks.'
                )}
            </p>
            <p className="mb-3 text-sm">
                {plannerText(
                    'Schedule a block at least ten minutes ahead. Muted blocks and dates without a time do not send alerts.'
                )}
            </p>
            <p className="mb-4 text-sm">
                {plannerText(
                    'On iPhone add this site to your Home Screen, open its icon and enable alerts there. Allow Lock Screen, Notification Center and Banners in Settings.'
                )}
            </p>
            <div className="rounded-lg border border-blue-200 bg-blue-50 p-4 dark:border-blue-800 dark:bg-blue-900/20">
                <p
                    aria-live="polite"
                    className="text-sm text-blue-900 dark:text-blue-100"
                >
                    {plannerText(status)}
                </p>
                <div className="mt-4 flex flex-wrap gap-2">
                    {enabled && (
                        <button
                            type="button"
                            className={buttonClass}
                            disabled={busy || checking}
                            onClick={testDelivery}
                        >
                            {plannerText('Send a test to all devices')}
                        </button>
                    )}
                    {enabled ? (
                        <button
                            type="button"
                            className={buttonClass}
                            disabled={busy || checking}
                            onClick={disable}
                        >
                            {plannerText('Disable block reminders')}
                        </button>
                    ) : (
                        <button
                            type="button"
                            className={`${buttonClass} !border-blue-600 !bg-blue-600 !text-white hover:!bg-blue-700`}
                            disabled={
                                busy ||
                                checking ||
                                !pushSupported ||
                                Notification.permission === 'denied'
                            }
                            onClick={enable}
                        >
                            {plannerText('Enable block reminders')}
                        </button>
                    )}
                </div>
            </div>
        </section>
    );
}
