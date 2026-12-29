/**
 * @jest-environment jsdom
 * @jest-environment-options {"url": "http://127.0.0.1:4180/"}
 */
import {
    blockNotice,
    localNoticesEnabled,
    pollDesktopReminders,
    setLocalNotices,
} from '../desktopReminders';
import { clearCurrentUser, setCurrentUser } from '../userUtils';
import type { User } from '../../entities/User';

const now = '2026-12-28T07:00:00.000Z';
const uid = '00000000-0000-4000-8000-0000000000f5';
const notice = {
    uid,
    title: 'Получить счёт',
    created_at: now,
    data: {
        block_uid: uid,
        local_start: '2026-12-28T10:10:00+03:00',
        reminder_for_start_at: '2026-12-28T07:10:00.000Z',
    },
};

test('a bell item links to the owner day and rejects malformed block IDs', () => {
    expect(blockNotice(notice)).toMatchObject({
        path: '/calendar?view=day&date=2026-12-28&block=' + uid,
        label: '10:10 · 28.12.2026',
    });
    expect(
        blockNotice({
            ...notice,
            data: { ...notice.data, block_uid: uid + '&other=1' },
        })
    ).toBeNull();
});

test('only new unread alerts appear once and are cleared on owner change or logout', async () => {
    jest.useFakeTimers().setSystemTime(new Date(now));
    const show = jest.fn();
    const original = window.Notification;
    const fetch = window.fetch;
    window.Notification = Object.assign(show, {
        permission: 'granted',
    }) as unknown as typeof Notification;
    const notifications = [
        { ...notice, uid: 'old', created_at: '2026-12-28T06:59:59Z' },
        { ...notice, uid: 'read', read_at: now },
        notice,
    ];
    window.fetch = jest.fn(async () => ({
        ok: true,
        json: async () => ({ notifications }),
    })) as unknown as typeof window.fetch;
    try {
        setCurrentUser({ uid: 'first' } as User);
        await pollDesktopReminders();
        expect(window.fetch).not.toHaveBeenCalled();
        expect(await setLocalNotices(true, 'test')).toBe(true);
        show.mockClear();
        await pollDesktopReminders();
        await pollDesktopReminders();
        expect(show).toHaveBeenCalledTimes(1);
        expect(show).toHaveBeenCalledWith(
            notice.title,
            expect.objectContaining({ body: '10:10 · 28.12.2026' })
        );
        expect(JSON.stringify(localStorage)).not.toContain(notice.title);
        setCurrentUser({ uid: 'second' } as User);
        expect(localNoticesEnabled()).toBe(false);
        setCurrentUser({ uid: 'first' } as User);
        expect(localNoticesEnabled()).toBe(false);
        await setLocalNotices(true, 'test');
        clearCurrentUser();
        expect(localStorage.getItem('lp-local-notices-v1:first')).toBeNull();
    } finally {
        window.fetch = fetch;
        window.Notification = original;
        jest.useRealTimers();
        clearCurrentUser();
    }
});
