import React, { useState } from 'react';
import {
    act,
    fireEvent,
    render,
    screen,
    waitFor,
    within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import PlannerPreviewDialog from '../PlannerPreviewDialog';
const click = async (element: HTMLElement) => {
    await act(async () => {
        await userEvent.click(element);
    });
};
const BLOCK_UID = '00000000-0000-4000-8000-000000000406';
const preview = {
    summary: { operation_count: 1, effect_count: 1 },
    preview_hash: '1'.repeat(64),
    impact_hash: '2'.repeat(64),
    normalized_effects: [],
    protected_options: {
        [BLOCK_UID]: {
            expected_version: 1,
            choices: ['keep', 'cancel'] as const,
        },
    },
} as any;
function Host({ apply }: { apply: () => Promise<void> }) {
    const [open, setOpen] = useState(false),
        [choices, setChoices] = useState<Record<string, 'keep' | 'cancel'>>({});
    return (
        <>
            <button onClick={() => setOpen(true)}>Open exact preview</button>
            {open && (
                <PlannerPreviewDialog
                    open
                    title="Confirm exact preview"
                    preview={preview}
                    choices={choices}
                    busy={false}
                    onChoice={(uid, value) =>
                        setChoices((current) => ({ ...current, [uid]: value }))
                    }
                    onApply={async () => {
                        try {
                            await apply();
                        } catch {
                            // The owning controller retains an unknown attempt.
                        }
                    }}
                    onClose={() => setOpen(false)}
                />
            )}
        </>
    );
}
it('locks choices synchronously after a lost response and retries the frozen choice', async () => {
    const apply = jest
        .fn()
        .mockRejectedValueOnce(new Error('timeout'))
        .mockResolvedValueOnce(undefined);
    render(<Host apply={apply} />);
    await click(screen.getByRole('button', { name: 'Open exact preview' }));
    await click(await screen.findByLabelText(`Keep Affected schedule block 1`));
    await click(screen.getByRole('button', { name: 'Apply changes' }));
    expect(await screen.findByRole('status')).toHaveTextContent('sealed');
    expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled();
    expect(
        screen.getByLabelText(`Cancel Affected schedule block 1`)
    ).toBeDisabled();
    fireEvent.click(screen.getByLabelText(`Cancel Affected schedule block 1`));
    expect(
        screen.getByLabelText(`Keep Affected schedule block 1`)
    ).toBeChecked();
    await click(screen.getByRole('button', { name: 'Apply changes' }));
    expect(apply).toHaveBeenCalledTimes(2);
});
it('traps focus and restores the exact trigger after Back', async () => {
    render(<Host apply={async () => undefined} />);
    const trigger = screen.getByRole('button', { name: 'Open exact preview' });
    trigger.focus();
    await click(trigger);
    const dialog = await screen.findByRole('dialog', {
            name: 'Confirm exact preview',
        }),
        first = screen.getByRole('button', { name: 'Close preview' });
    await click(await screen.findByLabelText('Keep Affected schedule block 1'));
    const last = screen.getByRole('button', { name: 'Apply changes' });
    expect(last).toBeEnabled();
    last.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(first).toHaveFocus();
    first.focus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(last).toHaveFocus();
    await click(screen.getByRole('button', { name: 'Back' }));
    expect(dialog).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
});
it('locks Escape, close, and Back without disabling exact Apply retry', async () => {
    const close = jest.fn(),
        apply = jest.fn().mockResolvedValue(undefined);
    render(
        <PlannerPreviewDialog
            open
            title="Ambiguous create"
            preview={preview}
            choices={{ [BLOCK_UID]: 'keep' }}
            busy={false}
            backDisabled
            backMessage="Retry exact request"
            error="Response lost. Retry these changes."
            onChoice={jest.fn()}
            onApply={apply}
            onClose={close}
        />
    );
    expect(
        screen.getByRole('button', { name: 'Close preview' })
    ).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Apply changes' })).toBeEnabled();
    expect(
        screen.getByLabelText('Cancel Affected schedule block 1')
    ).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('Retry exact request');
    expect(
        within(screen.getByRole('dialog')).getByRole('alert')
    ).toHaveTextContent('Response lost. Retry these changes.');
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Close preview' }));
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(close).not.toHaveBeenCalled();
    await click(screen.getByRole('button', { name: 'Apply changes' }));
    expect(apply).toHaveBeenCalledTimes(1);
});
it('claims same-turn Apply activation synchronously', async () => {
    let release!: () => void;
    const apply = jest.fn(
        () =>
            new Promise<void>((resolve) => {
                release = resolve;
            })
    );
    render(
        <PlannerPreviewDialog
            open
            title="One apply"
            preview={preview}
            choices={{ [BLOCK_UID]: 'keep' }}
            busy={false}
            onChoice={jest.fn()}
            onApply={apply}
            onClose={jest.fn()}
        />
    );
    const button = screen.getByRole('button', { name: 'Apply changes' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(apply).toHaveBeenCalledTimes(1);
    await act(async () => {
        release();
    });
});

it('seals choice and dismissal callbacks before the Apply handler returns', async () => {
    let release!: () => void;
    const onChoice = jest.fn(),
        onClose = jest.fn();
    const apply = jest.fn(() => {
        screen.getByLabelText('Cancel Affected schedule block 1').click();
        screen.getByRole('button', { name: 'Back' }).click();
        screen.getByRole('button', { name: 'Close preview' }).click();
        fireEvent.keyDown(document, { key: 'Escape' });
        return new Promise<void>((resolve) => {
            release = resolve;
        });
    });
    render(
        <PlannerPreviewDialog
            open
            title="Immediate seal"
            preview={preview}
            choices={{ [BLOCK_UID]: 'keep' }}
            busy={false}
            onChoice={onChoice}
            onApply={apply}
            onClose={onClose}
        />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Apply changes' }));
    expect(apply).toHaveBeenCalledTimes(1);
    expect(onChoice).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => {
        release();
    });
});

it('retains the displayed exact preview and choices during a sealed prop refresh', async () => {
    let release!: () => void;
    const apply = jest.fn(
        () =>
            new Promise<void>((resolve) => {
                release = resolve;
            })
    );
    const props = {
        open: true,
        title: 'Original preview',
        preview,
        choices: { [BLOCK_UID]: 'keep' as const },
        busy: false,
        onChoice: jest.fn(),
        onApply: apply,
        onClose: jest.fn(),
    };
    const { rerender } = render(<PlannerPreviewDialog {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Apply changes' }));
    rerender(
        <PlannerPreviewDialog
            {...props}
            title="Changed preview"
            preview={{
                ...preview,
                preview_hash: '3'.repeat(64),
                summary: { operation_count: 2, effect_count: 2 },
            }}
            choices={{ [BLOCK_UID]: 'cancel' }}
        />
    );
    expect(
        screen.getByRole('dialog', { name: 'Original preview' })
    ).toBeVisible();
    expect(screen.getByText('Actions · 1 / Changes · 1')).toBeVisible();
    expect(
        screen.getByLabelText('Keep Affected schedule block 1')
    ).toBeChecked();
    expect(
        screen.getByLabelText('Cancel Affected schedule block 1')
    ).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled();
    await act(async () => {
        release();
    });
});

it.each(['rejected', 'synchronously thrown'])(
    'owns a %s Apply callback and keeps the exact retry available',
    async (mode) => {
        const apply = jest
            .fn()
            .mockImplementationOnce(() => {
                const error = new Error('Apply response lost');
                if (mode === 'synchronously thrown') throw error;
                return Promise.reject(error);
            })
            .mockResolvedValueOnce(undefined);
        render(
            <PlannerPreviewDialog
                open
                title="Retryable failure"
                preview={preview}
                choices={{ [BLOCK_UID]: 'keep' }}
                busy={false}
                onChoice={jest.fn()}
                onApply={apply}
                onClose={jest.fn()}
            />
        );
        fireEvent.click(screen.getByRole('button', { name: 'Apply changes' }));
        expect(await screen.findByRole('alert')).toHaveTextContent(
            'Apply response lost'
        );
        expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled();
        await act(async () => {
            screen.getByRole('button', { name: 'Apply changes' }).click();
        });
        expect(apply).toHaveBeenCalledTimes(2);
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        expect(
            screen.getByLabelText('Keep Affected schedule block 1')
        ).toBeChecked();
    }
);

it('does not let an old closed dialog settle the current activation or error', async () => {
    let rejectOld!: (error: Error) => void, resolveCurrent!: () => void;
    const oldApply = jest.fn(
        () =>
            new Promise<void>((_, reject) => {
                rejectOld = reject;
            })
    );
    const currentApply = jest.fn(
        () =>
            new Promise<void>((resolve) => {
                resolveCurrent = resolve;
            })
    );
    const props = {
        open: true,
        title: 'Previous owner',
        preview,
        choices: { [BLOCK_UID]: 'keep' as const },
        busy: false,
        onChoice: jest.fn(),
        onApply: oldApply,
        onClose: jest.fn(),
    };
    const { rerender } = render(<PlannerPreviewDialog {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Apply changes' }));
    rerender(<PlannerPreviewDialog {...props} open={false} />);
    rerender(
        <PlannerPreviewDialog
            {...props}
            title="Current owner"
            onApply={currentApply}
        />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Apply changes' }));
    expect(currentApply).toHaveBeenCalledTimes(1);
    await act(async () => {
        rejectOld(new Error('Old owner response lost'));
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Apply changes' }));
    expect(currentApply).toHaveBeenCalledTimes(1);
    await act(async () => {
        resolveCurrent();
    });
});

it('contains focus while busy and traps only enabled controls for an exact retry', async () => {
    const props = {
        open: false,
        title: 'Busy confirmation',
        preview,
        choices: { [BLOCK_UID]: 'keep' as const },
        busy: true,
        backDisabled: true,
        onChoice: jest.fn(),
        onApply: jest.fn().mockResolvedValue(undefined),
        onClose: jest.fn(),
    };
    const { rerender } = render(
        <>
            <button>Outside action</button>
            <PlannerPreviewDialog {...props} />
        </>
    );
    const outside = screen.getByRole('button', { name: 'Outside action' });
    outside.focus();
    rerender(
        <>
            <button>Outside action</button>
            <PlannerPreviewDialog {...props} open />
        </>
    );
    const dialog = screen.getByRole('dialog', { name: 'Busy confirmation' });
    await waitFor(() =>
        expect(dialog).toContainElement(document.activeElement as HTMLElement)
    );
    expect(document.activeElement).toHaveAttribute('tabindex', '-1');
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toHaveAttribute('tabindex', '-1');
    rerender(
        <>
            <button>Outside action</button>
            <PlannerPreviewDialog {...props} open busy={false} />
        </>
    );
    outside.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    const retry = within(dialog).getByRole('button', { name: 'Apply changes' });
    expect(retry).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(retry).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(retry).toHaveFocus();
});

it('explains server lifecycle effects, conditional choices, and unchanged descendants without technical labels', () => {
    const taskUid = 'nativeTask01',
        childUid = 'nativeChild01',
        flexibleUid = '00000000-0000-4000-8000-000000000407',
        lockedUid = '00000000-0000-4000-8000-000000000408';
    const impact = {
        ...preview,
        summary: { operation_count: 1, effect_count: 4 },
        normalized_effects: [
            {
                type: 'task_lifecycle',
                target_type: 'task',
                uid: taskUid,
                before: { archived_at: null },
                after: { archived_at: 'apply_transaction_time_v1' },
                open_descendant_uids: [childUid],
            },
            {
                type: 'block_cancel',
                target_type: 'schedule_block',
                uid: flexibleUid,
                before: { state: 'scheduled' },
                after: { state: 'cancelled' },
                condition: null,
            },
            {
                type: 'block_cancel',
                target_type: 'schedule_block',
                uid: BLOCK_UID,
                before: { state: 'scheduled' },
                after: { state: 'cancelled' },
                condition: { choice_key: BLOCK_UID, equals: 'cancel' },
            },
            {
                type: 'block_retained',
                target_type: 'schedule_block',
                uid: lockedUid,
                before: { state: 'scheduled' },
                after: { state: 'scheduled' },
                reason: 'locked',
            },
        ],
    };
    function ImpactHost() {
        const [choices, setChoices] = useState<
            Record<string, 'keep' | 'cancel'>
        >({});
        return (
            <PlannerPreviewDialog
                open
                title="Archive impact"
                preview={impact}
                choices={choices}
                busy={false}
                labels={{
                    [taskUid]: 'Reading plan',
                    [childUid]: 'Read chapter two',
                    [flexibleUid]: 'Evening walk',
                    [BLOCK_UID]: 'Dinner',
                    [lockedUid]: 'Flight',
                }}
                onChoice={(uid, value) => setChoices({ [uid]: value })}
                onApply={async () => undefined}
                onClose={jest.fn()}
            />
        );
    }
    render(<ImpactHost />);
    const effects = screen.getByRole('list', { name: 'Planned effects' });
    expect(effects).toHaveTextContent('Archive · Reading plan');
    expect(effects).toHaveTextContent('Cancel · Evening walk');
    expect(effects).toHaveTextContent(
        'Choose whether to keep or cancel · Dinner'
    );
    expect(
        screen.getByRole('heading', { name: 'Locked blocks stay unchanged' })
    ).toBeVisible();
    expect(screen.getByText('Flight')).toBeVisible();
    expect(
        screen.getByRole('heading', { name: 'Open subtasks stay unchanged' })
    ).toBeVisible();
    expect(screen.getByText('Read chapter two')).toBeVisible();
    fireEvent.click(screen.getByLabelText('Keep Dinner'));
    expect(effects).toHaveTextContent('Keep unchanged · Dinner');
    const text = screen.getByRole('dialog').textContent;
    for (const internal of [
        taskUid,
        childUid,
        flexibleUid,
        BLOCK_UID,
        lockedUid,
        'task_lifecycle',
        'block_cancel',
        'schedule_block',
    ])
        expect(text).not.toContain(internal);
});
