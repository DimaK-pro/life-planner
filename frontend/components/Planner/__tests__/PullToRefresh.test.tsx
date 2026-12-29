import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import PullToRefresh, { usePullRefresh } from '../PullToRefresh';

function Page({ read }: { read: () => Promise<unknown> }) {
    usePullRefresh(read);
    return (
        <section>
            <div>Day</div>
            <input aria-label="Draft" defaultValue="Keep me" />
            <div draggable>Move</div>
        </section>
    );
}

function mount(read = jest.fn().mockResolvedValue(undefined)) {
    render(
        <PullToRefresh route="">
            <Page read={read} />
        </PullToRefresh>
    );
    return {
        read,
        day: screen.getByText('Day'),
        draft: screen.getByLabelText('Draft'),
    };
}
function pull(node: Element, dy = 115, dx = 0, cancel = false) {
    const point = { identifier: 1, clientX: 100, clientY: 100 };
    fireEvent.touchStart(node, { touches: [point] });
    fireEvent.touchMove(node, {
        touches: [{ ...point, clientX: 100 + dx, clientY: 100 + dy }],
    });
    if (cancel) fireEvent.touchCancel(node);
    else fireEvent.touchEnd(node, { touches: [] });
}

it('reads once after release, retaining local input across refresh', async () => {
    const { day, read, draft } = mount();
    fireEvent.change(draft, { target: { value: 'Still editing' } });
    pull(day);
    expect(screen.getByRole('status')).toHaveTextContent('Refreshing');
    pull(day);
    expect(read).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Refreshed')).toBeVisible();
    expect(draft).toHaveValue('Still editing');
    expect(screen.getByLabelText('Draft')).toBe(draft);
});
it('leaves nested and outer scroll, horizontal swipes, short pulls and cancellation alone', () => {
    const { day, read } = mount();
    day.parentElement!.scrollTop = 90;
    pull(day);
    day.parentElement!.scrollTop = 0;
    day.closest('.lp-viewport')!.scrollTop = 25;
    pull(day);
    day.closest('.lp-viewport')!.scrollTop = 0;
    pull(day, 110, 150);
    pull(day, 23);
    pull(day, -110);
    pull(day, 100, 0, true);
    expect(read).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
});
it('does not interrupt editing, dragging or dialogs', () => {
    const { day, read, draft } = mount();
    pull(draft);
    pull(screen.getByText('Move'));
    draft.focus();
    pull(day);
    draft.blur();
    render(<dialog open />);
    pull(day);
    expect(read).not.toHaveBeenCalled();
});
it('reports a failed read without retrying', async () => {
    const { day, read } = mount(
        jest.fn().mockRejectedValue(new Error('offline'))
    );
    pull(day);
    expect(await screen.findByText('Refresh failed')).toBeVisible();
    expect(read).toHaveBeenCalledTimes(1);
});
