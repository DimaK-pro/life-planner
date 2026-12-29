import {
    blockNotice,
    pollDesktopReminders,
} from '../../utils/desktopReminders';
import { plannerText } from '../../utils/plannerTranslation';
import React, { useState, useRef, useEffect } from 'react';
import {
    BellIcon,
    CheckIcon,
    XMarkIcon,
    InformationCircleIcon,
    ExclamationTriangleIcon,
    ExclamationCircleIcon,
    CheckCircleIcon,
} from '@heroicons/react/24/outline';
import { useTranslation } from 'react-i18next';
import { useNavigate, useLocation } from 'react-router-dom';
import { getApiPath } from '../../config/paths';
import { fetchWithCsrf } from '../../utils/csrfService';

interface Notification {
    id: number;
    uid: string;
    title: string;
    message: string;
    level: 'info' | 'warning' | 'error' | 'success';
    source: string;
    read_at: string | null;
    created_at: string;
    data?: {
        block_uid?: string;
        local_start?: string;
        reminder_for_start_at?: string;
        taskUid?: string;
        projectUid?: string;
        [key: string]: any;
    };
}

const NotificationsDropdown: React.FC = () => {
    const { t } = useTranslation();
    const navigate = useNavigate();
    const location = useLocation();
    const [isOpen, setIsOpen] = useState(false);
    const [unreadCount, setUnreadCount] = useState(0);
    const [notifications, setNotifications] = useState<Notification[]>([]);
    const [loading, setLoading] = useState(false);
    const dropdownRef = useRef<HTMLDivElement>(null);

    const fetchUnreadCount = async () => {
        try {
            const response = await fetch(
                getApiPath('notifications/unread-count'),
                {
                    credentials: 'include',
                }
            );
            if (response.ok) {
                const data = await response.json();
                setUnreadCount(data.count || 0);
            }
        } catch (error) {
            console.error('Error fetching unread count:', error);
        }
    };

    const fetchNotifications = async () => {
        setLoading(true);
        try {
            const response = await fetch(
                getApiPath('notifications?limit=20&includeRead=true'),
                {
                    credentials: 'include',
                }
            );
            if (response.ok) {
                const data = await response.json();
                setNotifications(data.notifications || []);
            }
        } catch (error) {
            console.error('Error fetching notifications:', error);
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        const refresh = () => {
            void fetchUnreadCount();
            void pollDesktopReminders().catch(() => undefined);
        };
        refresh();
        const interval = setInterval(refresh, 30000);
        return () => clearInterval(interval);
    }, []);

    useEffect(() => {
        if (isOpen) {
            fetchNotifications();
        }
    }, [isOpen]);

    const handleToggle = () => {
        setIsOpen(!isOpen);
    };

    const handleMarkAsRead = async (uid: string) => {
        try {
            const response = await fetchWithCsrf(
                getApiPath(`notifications/${uid}/read`),
                {
                    method: 'POST',
                    credentials: 'include',
                }
            );

            if (response.ok) {
                const data = await response.json();
                const updatedNotification: Notification | undefined =
                    data.notification;
                if (updatedNotification) {
                    setNotifications((prev) =>
                        prev.map((n) =>
                            n.uid === uid
                                ? {
                                      ...n,
                                      read_at: updatedNotification.read_at,
                                  }
                                : n
                        )
                    );
                }
                fetchUnreadCount();
            }
        } catch (error) {
            console.error('Error marking notification as read:', error);
        }
    };

    const handleMarkAllAsRead = async () => {
        try {
            const response = await fetchWithCsrf(
                getApiPath('notifications/mark-all-read'),
                {
                    method: 'POST',
                    credentials: 'include',
                }
            );

            if (response.ok) {
                const now = new Date().toISOString();
                setNotifications((prev) =>
                    prev.map((n) => ({ ...n, read_at: now }))
                );
                setUnreadCount(0);
            }
        } catch (error) {
            console.error('Error marking all notifications as read:', error);
        }
    };

    const handleDelete = async (uid: string) => {
        try {
            const response = await fetchWithCsrf(
                getApiPath(`notifications/${uid}`),
                {
                    method: 'DELETE',
                    credentials: 'include',
                }
            );
            if (response.ok) {
                setNotifications((prev) => prev.filter((n) => n.uid !== uid));
                fetchUnreadCount();
            }
        } catch (error) {
            console.error('Error deleting notification:', error);
        }
    };

    const getLevelIcon = (level: string) => {
        const Icon =
            level === 'warning'
                ? ExclamationTriangleIcon
                : level === 'error'
                  ? ExclamationCircleIcon
                  : level === 'success'
                    ? CheckCircleIcon
                    : InformationCircleIcon;
        return <Icon data-level={level} />;
    };
    const formatTimestamp = (timestamp: string) => {
        const date = new Date(timestamp);
        const now = new Date();
        const diff = now.getTime() - date.getTime();
        const minutes = Math.floor(diff / 60000);
        const hours = Math.floor(diff / 3600000);
        const days = Math.floor(diff / 86400000);

        if (minutes < 1) return t('notifications.justNow', 'Just now');
        if (minutes < 60)
            return t('notifications.minutesAgo', '{{count}} min ago', {
                count: minutes,
            });
        if (hours < 24)
            return t('notifications.hoursAgo', '{{count}}h ago', {
                count: hours,
            });
        if (days < 7)
            return t('notifications.daysAgo', '{{count}}d ago', {
                count: days,
            });
        return date.toLocaleDateString();
    };

    const handleNotificationClick = (notification: Notification) => {
        const reminder = blockNotice(notification);
        if (reminder) {
            setIsOpen(false);
            if (!notification.read_at) void handleMarkAsRead(notification.uid);
            navigate(reminder.path);
        } else if (notification.data?.taskUid) {
            setIsOpen(false);
            navigate(`/task/${notification.data.taskUid}`, {
                state: { from: location.pathname + location.search },
            });
        } else if (notification.data?.projectUid) {
            setIsOpen(false);
            navigate(`/project/${notification.data.projectUid}`);
        }
    };

    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (
                dropdownRef.current &&
                !dropdownRef.current.contains(event.target as Node)
            ) {
                setIsOpen(false);
            }
        };

        if (isOpen) {
            document.addEventListener('mousedown', handleClickOutside);
        }

        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
        };
    }, [isOpen]);

    useEffect(() => {
        if (!isOpen) return;
        const key = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                setIsOpen(false);
                dropdownRef.current?.querySelector('button')?.focus();
            }
        };
        window.addEventListener('keydown', key);
        return () => window.removeEventListener('keydown', key);
    }, [isOpen]);
    return (
        <div className="lp-alerts" ref={dropdownRef}>
            <button
                type="button"
                onClick={handleToggle}
                className="lp-tool"
                aria-expanded={isOpen}
                aria-label={
                    t('profile.notifications') +
                    (unreadCount ? ' · ' + unreadCount : '')
                }
            >
                <BellIcon />
                {unreadCount > 0 && (
                    <span className="lp-unread">
                        {unreadCount > 99 ? '99+' : unreadCount}
                    </span>
                )}
            </button>
            {isOpen && (
                <section
                    className="lp-flyout lp-alert-list"
                    aria-label={t('profile.notifications')}
                >
                    <header>
                        <h3>{t('notifications.title', 'Notifications')}</h3>
                        {unreadCount > 0 && (
                            <button type="button" onClick={handleMarkAllAsRead}>
                                {t(
                                    'notifications.markAllRead',
                                    'Mark all as read'
                                )}
                            </button>
                        )}
                    </header>
                    <button
                        className="lp-alert-settings"
                        type="button"
                        onClick={() => {
                            setIsOpen(false);
                            navigate(
                                '/profile?section=life-planner-notifications'
                            );
                        }}
                    >
                        {plannerText('Set up notifications')}
                    </button>
                    <div className="lp-alert-scroll">
                        {loading || notifications.length === 0 ? (
                            <p role="status">
                                {loading
                                    ? t('notifications.loading', 'Loading...')
                                    : t(
                                          'notifications.noNotifications',
                                          'No notifications yet'
                                      )}
                            </p>
                        ) : (
                            notifications.map((notification) => {
                                const reminder = blockNotice(notification);
                                const target =
                                    reminder ||
                                    notification.data?.taskUid ||
                                    notification.data?.projectUid;
                                const text = (
                                    <>
                                        <strong>{notification.title}</strong>
                                        <span>
                                            {reminder
                                                ? plannerText('Start time') +
                                                  ' · ' +
                                                  reminder.label
                                                : notification.message}
                                        </span>
                                        <time
                                            dateTime={notification.created_at}
                                        >
                                            {formatTimestamp(
                                                notification.created_at
                                            )}
                                        </time>
                                    </>
                                );
                                return (
                                    <article
                                        key={notification.uid}
                                        data-unread={!notification.read_at}
                                    >
                                        {getLevelIcon(notification.level)}
                                        {target ? (
                                            <button
                                                type="button"
                                                className="lp-alert-body"
                                                onClick={() =>
                                                    handleNotificationClick(
                                                        notification
                                                    )
                                                }
                                            >
                                                {text}
                                            </button>
                                        ) : (
                                            <div className="lp-alert-body">
                                                {text}
                                            </div>
                                        )}
                                        <div className="lp-alert-options">
                                            {!notification.read_at && (
                                                <button
                                                    type="button"
                                                    onClick={() =>
                                                        handleMarkAsRead(
                                                            notification.uid
                                                        )
                                                    }
                                                    title={t(
                                                        'notifications.markAsRead',
                                                        'Mark as read'
                                                    )}
                                                    aria-label={t(
                                                        'notifications.markAsRead',
                                                        'Mark as read'
                                                    )}
                                                >
                                                    <CheckIcon />
                                                </button>
                                            )}
                                            <button
                                                type="button"
                                                onClick={() =>
                                                    handleDelete(
                                                        notification.uid
                                                    )
                                                }
                                                title={t(
                                                    'notifications.delete',
                                                    'Delete'
                                                )}
                                                aria-label={t(
                                                    'notifications.delete',
                                                    'Delete'
                                                )}
                                            >
                                                <XMarkIcon />
                                            </button>
                                        </div>
                                    </article>
                                );
                            })
                        )}
                    </div>
                </section>
            )}
        </div>
    );
};
export default NotificationsDropdown;
