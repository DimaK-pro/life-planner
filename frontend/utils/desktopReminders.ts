import { getCurrentUser } from './userUtils';
import { getApiPath } from '../config/paths';

export type BellItem = {
    uid: string;
    title: string;
    created_at: string;
    read_at?: string | null;
    data?: {
        block_uid?: string;
        local_start?: string;
        reminder_for_start_at?: string;
    };
};
export const isLocalPilot = () =>
    ['localhost', '127.0.0.1'].includes(location.hostname) &&
    location.port === '4180';

export function blockNotice(item: BellItem) {
    const uid = item.data?.block_uid;
    const when = item.data?.local_start;
    if (
        typeof uid !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
            uid
        ) ||
        typeof when !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:/.test(when) ||
        !Number.isFinite(Date.parse(when))
    )
        return null;
    const day = when.slice(0, 10);
    return {
        label: when.slice(11, 16) + ' · ' + day.split('-').reverse().join('.'),
        path: '/calendar?view=day&date=' + day + '&block=' + uid,
        link: '/calendar?block=' + uid,
    };
}

// The pilot has no real push provider. Only a visible user gesture opts this
// browser in. Store a per-owner start time and short-lived IDs, never titles.
const key = (owner: string) => 'lp-local-notices-v1:' + owner;
export function localNoticesEnabled() {
    const owner = getCurrentUser()?.uid;
    return !!(
        isLocalPilot() &&
        owner &&
        typeof Notification !== 'undefined' &&
        Notification.permission === 'granted' &&
        localStorage.getItem(key(owner))
    );
}
export async function setLocalNotices(enabled: boolean, testMessage: string) {
    const owner = getCurrentUser()?.uid;
    if (!isLocalPilot() || !owner) return false;
    if (!enabled) {
        localStorage.removeItem(key(owner));
        return false;
    }
    const permission =
        Notification.permission === 'granted'
            ? 'granted'
            : await Notification.requestPermission();
    if (permission !== 'granted' || getCurrentUser()?.uid !== owner)
        return false;
    const registration = await navigator.serviceWorker?.getRegistration();
    if (getCurrentUser()?.uid !== owner) return false;
    const options = { body: testMessage, tag: 'lp-local-test' };
    if (registration?.active)
        await registration.showNotification('Life Planner', options);
    else new Notification('Life Planner', options);
    if (getCurrentUser()?.uid !== owner) return false;
    localStorage.setItem(
        key(owner),
        JSON.stringify({ since: Date.now(), seen: [] })
    );
    return true;
}
export async function pollDesktopReminders() {
    const owner = getCurrentUser()?.uid;
    if (!owner || !localNoticesEnabled()) return;
    const response = await fetch(
        getApiPath('notifications?limit=50&includeRead=false&type=reminder'),
        {
            credentials: 'include',
            cache: 'no-store',
        }
    );
    if (!response.ok) return;
    const items: BellItem[] = (await response.json()).notifications ?? [];
    const registration = await navigator.serviceWorker?.getRegistration();
    const deliver = async () => {
        for (const item of items) {
            if (getCurrentUser()?.uid !== owner || !localNoticesEnabled())
                return;
            const notice = blockNotice(item);
            const state = JSON.parse(localStorage.getItem(key(owner))!);
            if (
                !notice ||
                item.read_at ||
                !item.uid ||
                state.seen.includes(item.uid) ||
                !(Date.parse(item.created_at) >= state.since) ||
                !(Date.parse(item.data!.local_start!) > Date.now())
            )
                continue;
            const options = {
                body: notice.label,
                tag:
                    'life-planner:' +
                    item.data!.block_uid +
                    ':' +
                    item.data!.reminder_for_start_at,
                data: { deep_link: notice.link },
            };
            if (registration?.active)
                await registration.showNotification(item.title, options);
            else {
                const shown = new Notification(item.title, options);
                shown.onclick = () => {
                    if (getCurrentUser()?.uid === owner)
                        window.location.assign(notice.path);
                };
            }
            if (getCurrentUser()?.uid !== owner || !localNoticesEnabled())
                return;
            const current = JSON.parse(localStorage.getItem(key(owner))!);
            if (state.since !== current.since) return;
            current.seen = [...current.seen, item.uid].slice(-100);
            localStorage.setItem(key(owner), JSON.stringify(current));
        }
    };
    if (navigator.locks) await navigator.locks.request(key(owner), deliver);
    else await deliver();
}
