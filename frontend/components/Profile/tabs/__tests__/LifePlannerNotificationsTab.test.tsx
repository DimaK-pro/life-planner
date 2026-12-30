import React from 'react';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import LifePlannerNotificationsTab from '../LifePlannerNotificationsTab';
import {
    disablePlannerPush,
    enablePlannerPush,
    reconcilePlannerPush,
    sendPlannerPushTest,
} from '../../../../utils/pushService';

jest.mock('../../../../utils/pushService', () => ({
    acceptedVisiblePushTest: jest.fn(() => false),
    sendPlannerPushTest: jest.fn(async () => ({ accepted: 0, failed: 1 })),
    reconcilePlannerPush: jest.fn(async () => null),
    enablePlannerPush: jest.fn(async () => ({
        uid: '00000000-0000-4000-8000-0000000000f4',
        version: 1,
        subscriptionSetEtag: 'set-1',
        subscription: {},
        testEvidence: {
            title: 'Life Planner reminders are enabled',
            deep_link: '/calendar?block=00000000-0000-4000-8000-0000000000f4',
            local_start: '2026-09-01T09:00:00Z',
        },
    })),
    disablePlannerPush: jest.fn(),
}));

const originalNotification = Object.getOwnPropertyDescriptor(
        globalThis,
        'Notification'
    ),
    originalServiceWorker = Object.getOwnPropertyDescriptor(
        navigator,
        'serviceWorker'
    );
const restore = (
    target: object,
    key: string,
    descriptor: PropertyDescriptor | undefined
) => {
    if (descriptor) Object.defineProperty(target, key, descriptor);
    else Reflect.deleteProperty(target, key);
};

afterEach(() => {
    restore(globalThis, 'Notification', originalNotification);
    restore(navigator, 'serviceWorker', originalServiceWorker);
    jest.clearAllMocks();
});

it.each([undefined, null])(
    'keeps an inactive tab inert when Notification is %s',
    (notification) => {
        Object.defineProperty(globalThis, 'Notification', {
            configurable: true,
            value: notification,
        });
        const view = render(<LifePlannerNotificationsTab isActive={false} />);

        expect(view.container).toBeEmptyDOMElement();
        expect(reconcilePlannerPush).not.toHaveBeenCalled();
        expect(enablePlannerPush).not.toHaveBeenCalled();
        expect(disablePlannerPush).not.toHaveBeenCalled();
    }
);

it.each([undefined, null])(
    'shows unavailable without requesting permission or enrolling when Notification is %s',
    (notification) => {
        Object.defineProperty(globalThis, 'Notification', {
            configurable: true,
            value: notification,
        });

        render(<LifePlannerNotificationsTab isActive />);

        expect(
            screen.getByText(
                'Block reminders are not supported in this browser'
            )
        ).toBeVisible();
        expect(
            screen.getByRole('button', { name: 'Enable block reminders' })
        ).toBeDisabled();
        expect(reconcilePlannerPush).not.toHaveBeenCalled();
        expect(enablePlannerPush).not.toHaveBeenCalled();
        expect(disablePlannerPush).not.toHaveBeenCalled();
    }
);

it('does not read service-worker readiness or reconcile while inactive', () => {
    const ready = jest.fn();
    Object.defineProperty(globalThis, 'Notification', {
        configurable: true,
        value: { permission: 'default', requestPermission: jest.fn() },
    });
    Object.defineProperty(navigator, 'serviceWorker', {
        configurable: true,
        value: {
            get ready() {
                ready();
                return Promise.resolve({});
            },
        },
    });

    const view = render(<LifePlannerNotificationsTab isActive={false} />);

    expect(view.container).toBeEmptyDOMElement();
    expect(ready).not.toHaveBeenCalled();
    expect(reconcilePlannerPush).not.toHaveBeenCalled();
    expect(enablePlannerPush).not.toHaveBeenCalled();
});

it.each([undefined, null])(
    'shows unavailable without requesting permission or enrolling when serviceWorker is %s',
    (serviceWorker) => {
        const requestPermission = jest.fn(async () => 'granted');
        Object.defineProperty(globalThis, 'Notification', {
            configurable: true,
            value: { permission: 'default', requestPermission },
        });
        Object.defineProperty(navigator, 'serviceWorker', {
            configurable: true,
            value: serviceWorker,
        });

        render(<LifePlannerNotificationsTab isActive />);

        expect(
            screen.getByText(
                'Block reminders are not supported in this browser'
            )
        ).toBeVisible();
        expect(
            screen.getByRole('button', { name: 'Enable block reminders' })
        ).toBeDisabled();
        expect(requestPermission).not.toHaveBeenCalled();
        expect(reconcilePlannerPush).not.toHaveBeenCalled();
        expect(enablePlannerPush).not.toHaveBeenCalled();
        expect(disablePlannerPush).not.toHaveBeenCalled();
    }
);

it('requests permission only from Enable and marks enabled after service test', async () => {
    const requestPermission = jest.fn(async () => 'granted');
    Object.defineProperty(global, 'Notification', {
        configurable: true,
        value: { permission: 'default', requestPermission },
    });
    Object.defineProperty(navigator, 'serviceWorker', {
        value: { ready: Promise.resolve({}) },
        configurable: true,
    });

    render(<LifePlannerNotificationsTab isActive />);
    expect(requestPermission).not.toHaveBeenCalled();
    await screen.findByText('Not enabled');
    await act(async () => {
        await userEvent.click(
            screen.getByRole('button', { name: 'Enable block reminders' })
        );
    });
    expect(await screen.findByText('Enabled and tested')).toBeVisible();
    expect(screen.queryByText(/2026-09-01T09:00:00Z/)).toBeNull();
});

it('forgets a previous test if the subscription is gone on return', async () => {
    Object.defineProperty(global, 'Notification', {
        configurable: true,
        value: { permission: 'granted' },
    });
    Object.defineProperty(navigator, 'serviceWorker', {
        value: { ready: Promise.resolve({}) },
        configurable: true,
    });
    const view = render(<LifePlannerNotificationsTab isActive />);
    await screen.findByText('Not enabled');
    await userEvent.click(
        await screen.findByRole('button', { name: 'Enable block reminders' })
    );
    expect(await screen.findByText('Enabled and tested')).toBeVisible();
    view.rerender(<LifePlannerNotificationsTab isActive={false} />);
    view.rerender(<LifePlannerNotificationsTab isActive />);
    expect(await screen.findByText('Not enabled')).toBeVisible();
    expect(screen.queryByText(/Test shown:/)).toBeNull();
    expect(screen.queryByText('Disable block reminders')).toBeNull();
    expect(enablePlannerPush).toHaveBeenCalledTimes(1);
});

it('only sends an extra test on demand and refreshes a retired subscription', async () => {
    Object.defineProperty(global, 'Notification', {
        configurable: true,
        value: { permission: 'granted' },
    });
    Object.defineProperty(navigator, 'serviceWorker', {
        value: { ready: Promise.resolve({}) },
        configurable: true,
    });
    (reconcilePlannerPush as jest.Mock).mockResolvedValueOnce({
        subscriptionSetEtag: 'set-1',
    });
    render(<LifePlannerNotificationsTab isActive />);
    const testButton = await screen.findByRole('button', {
        name: 'Send a test to all devices',
    });
    expect(sendPlannerPushTest).not.toHaveBeenCalled();
    await userEvent.click(testButton);
    expect(await screen.findByText('Not enabled')).toBeVisible();
    expect(sendPlannerPushTest).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Disable block reminders')).toBeNull();
    expect(screen.queryByText('Enabled and tested')).toBeNull();
});

it('never prompts again when denied', () => {
    Object.defineProperty(global, 'Notification', {
        configurable: true,
        value: { permission: 'denied', requestPermission: jest.fn() },
    });
    render(<LifePlannerNotificationsTab isActive />);
    expect(
        screen.getByRole('button', { name: 'Enable block reminders' })
    ).toBeDisabled();
});

it('keeps reminders enabled when server-first disable cleanup fails', async () => {
    Object.defineProperty(global, 'Notification', {
        configurable: true,
        value: { permission: 'granted', requestPermission: jest.fn() },
    });
    Object.defineProperty(navigator, 'serviceWorker', {
        value: { ready: Promise.resolve({}) },
        configurable: true,
    });
    (disablePlannerPush as jest.Mock).mockRejectedValueOnce(
        new Error('STALE_SUBSCRIPTION_SET')
    );

    render(<LifePlannerNotificationsTab isActive />);
    await screen.findByText('Not enabled');
    await act(async () => {
        await userEvent.click(
            screen.getByRole('button', { name: 'Enable block reminders' })
        );
    });
    await screen.findByRole('button', { name: 'Disable block reminders' });
    await act(async () => {
        await userEvent.click(
            screen.getByRole('button', { name: 'Disable block reminders' })
        );
    });
    expect(await screen.findByText('STALE_SUBSCRIPTION_SET')).toBeVisible();
    expect(
        screen.getByRole('button', { name: 'Disable block reminders' })
    ).toBeVisible();
});
