import React, { useEffect, useRef } from 'react';
import { XMarkIcon } from '@heroicons/react/24/outline';
import { plannerText as label } from '../../utils/plannerTranslation';
import type { PlannerContextEnvelope } from '../../entities/PlannerContext';
import NewTask, { type NewTaskScheduleDraft } from '../Task/NewTask';

export function QuickTask({
    create,
    onClose,
    context,
}: {
    create: (name: string, schedule?: NewTaskScheduleDraft) => Promise<void>;
    onClose: () => void;
    context: PlannerContextEnvelope | null;
}) {
    const dialog = useRef<HTMLDialogElement>(null);
    useEffect(() => {
        const el = dialog.current;
        el?.showModal();
        return () => el?.close();
    }, []);
    return (
        <dialog
            ref={dialog}
            className="lp-quick-create"
            aria-labelledby="lp-new-title"
            onCancel={onClose}
        >
            <header>
                <h2 id="lp-new-title">{label('New task')}</h2>
                <button
                    type="button"
                    aria-label={label('Close')}
                    onClick={onClose}
                >
                    <XMarkIcon width={22} />
                </button>
            </header>
            <NewTask
                allowRecurrence
                focusTitle
                context={context}
                disabled={!context}
                onTaskCreate={async (name, schedule) => {
                    // A native dialog in the top layer would block the shared preview.
                    // Keep the draft mounted until the original request is settled.
                    const el = dialog.current;
                    el?.close();
                    try {
                        await create(name, schedule);
                        onClose();
                    } catch (error) {
                        if (el?.isConnected && !el.open) el.showModal();
                        throw error;
                    }
                }}
            />
        </dialog>
    );
}
