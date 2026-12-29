import {
    plannerText,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import React, { useEffect, useRef } from 'react';
import type { PreparedScopeOperations } from '../../utils/scopePlannerAdapter';
import type { PreparedScopeController } from '../../hooks/usePreparedScopeRequest';
import PlannerPreviewDialog from './PlannerPreviewDialog';
interface Props<P extends PreparedScopeOperations, T> {
    title: string;
    controller: PreparedScopeController<P, T>;
    labels?: Readonly<Record<string, string>>;
    onSignIn?: () => void;
}
export default function PreparedScopeRequestDialog<
    P extends PreparedScopeOperations,
    T,
>({ title, controller, labels = {}, onSignIn }: Props<P, T>) {
    usePlannerLanguage();

    const recovery = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!controller.needsReload) return;
        const previous = document.activeElement;
        const controls = () =>
            Array.from(
                recovery.current?.querySelectorAll<HTMLButtonElement>(
                    'button:not(:disabled)'
                ) ?? []
            );
        const focus = () => (controls()[0] ?? recovery.current)?.focus();
        queueMicrotask(focus);
        const trap = (event: KeyboardEvent) => {
            if (event.key !== 'Tab') return;
            const buttons = controls();
            const first = buttons[0],
                last = buttons[buttons.length - 1];
            if (
                !buttons.includes(
                    document.activeElement as HTMLButtonElement
                ) ||
                (event.shiftKey && document.activeElement === first) ||
                (!event.shiftKey && document.activeElement === last)
            ) {
                event.preventDefault();
                (event.shiftKey
                    ? (last ?? recovery.current)
                    : (first ?? recovery.current)
                )?.focus();
            }
        };
        document.addEventListener('keydown', trap);
        return () => {
            document.removeEventListener('keydown', trap);
            if (previous instanceof HTMLElement && previous.isConnected)
                previous.focus();
        };
    }, [controller.needsReload]);
    return (
        <>
            {controller.error &&
                !controller.prepared &&
                !controller.needsReload && (
                    <p role="alert">{controller.error}</p>
                )}
            {controller.needsReload && (
                <div
                    role="alertdialog"
                    aria-modal="true"
                    aria-labelledby="planner-recovery-title"
                    aria-describedby="planner-recovery-description"
                    aria-busy={controller.busy}
                    className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4"
                >
                    <div
                        ref={recovery}
                        tabIndex={-1}
                        className="w-full max-w-lg rounded-lg bg-white p-5 text-gray-900 shadow-xl dark:bg-gray-800 dark:text-gray-100"
                    >
                        <h2
                            id="planner-recovery-title"
                            className="text-lg font-semibold"
                        >
                            {plannerText('Planner action recovery')}
                        </h2>
                        <p
                            id="planner-recovery-description"
                            role={controller.error ? 'alert' : undefined}
                            className="mt-2 text-sm text-gray-600 dark:text-gray-300"
                        >
                            {controller.error ??
                                plannerText(
                                    'Reload planner data before continuing.'
                                )}
                        </p>
                        <div className="mt-4 flex flex-wrap gap-3">
                            <button
                                type="button"
                                disabled={controller.busy}
                                onClick={() => void controller.reloadNow()}
                                className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-50"
                            >
                                {plannerText('Reload planner data')}
                            </button>
                            {onSignIn && (
                                <button
                                    type="button"
                                    disabled={controller.busy}
                                    onClick={onSignIn}
                                    className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium hover:bg-gray-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600 dark:border-gray-600 dark:hover:bg-gray-700"
                                >
                                    {plannerText('Sign in to retry')}
                                </button>
                            )}
                        </div>
                    </div>
                </div>
            )}
            {controller.prepared && (
                <PlannerPreviewDialog
                    open
                    title={title}
                    preview={controller.prepared.preview}
                    choices={controller.choices}
                    labels={labels}
                    busy={controller.busy}
                    backDisabled={controller.backLocked}
                    error={controller.error}
                    backMessage="The Apply outcome is unknown. Retry uses this exact frozen request; Back cannot create a new attempt."
                    onChoice={controller.choose}
                    onApply={controller.applyNow}
                    onClose={controller.back}
                />
            )}
        </>
    );
}
