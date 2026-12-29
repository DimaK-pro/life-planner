import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import {
    FolderIcon,
    SunIcon,
    CalendarIcon,
    CalendarDaysIcon,
    CheckCircleIcon,
    ChevronLeftIcon,
    ChevronRightIcon,
    SwatchIcon,
    Cog6ToothIcon,
    XMarkIcon,
    LockClosedIcon,
    ArrowsRightLeftIcon,
} from '@heroicons/react/24/outline';
import { getAssetPath } from '../../config/paths';
import { calendarToneLabels } from '../../utils/plannerVisuals';
import { plannerText as label } from '../../utils/plannerTranslation';
import {
    addOwnerLocalDays,
    addOwnerLocalMonths,
    ownerLocalDate,
    ownerCalendarRange,
    type FirstDayOfWeek,
} from '../../utils/ownerTime';

export const PlannerBrand = ({ dark }: { dark: boolean }) => (
    <span className="lp-brand">
        <img
            alt=""
            src={getAssetPath(dark ? 'pace-dark.svg?v=lp4' : 'pace.svg?v=lp4')}
            width="200"
            height="160"
        />
        Life Planner
    </span>
);

const routes = [
    { view: 'today', label: 'Today', icon: SunIcon, path: '/today' },
    {
        view: 'day',
        label: 'Day',
        icon: CalendarIcon,
        path: '/calendar?view=day',
    },
    {
        view: 'week',
        label: 'Week',
        icon: CalendarDaysIcon,
        path: '/calendar?view=week',
    },
    { view: 'tasks', label: 'Tasks', icon: CheckCircleIcon, path: '/tasks' },
    {
        view: 'projects',
        label: 'Projects',
        icon: FolderIcon,
        path: '/projects',
    },
];

export function usePlannerRoute() {
    const { pathname, search } = useLocation();
    const q = new URLSearchParams(search);
    const date = pathname === '/calendar' ? q.get('date') : null;
    const valid =
        date &&
        /^\d{4}-\d{2}-\d{2}$/.test(date) &&
        Number.isFinite(Date.parse(date)) &&
        new Date(date).toISOString().slice(0, 10) === date;
    const view =
        pathname === '/calendar'
            ? (q.get('view') ?? 'month')
            : pathname.startsWith('/project/')
              ? 'projects'
              : pathname.startsWith('/task/')
                ? 'tasks'
                : pathname.slice(1);
    return { view, date: valid ? date : null };
}

export function PlannerNavigation({
    mobile,
    close,
}: {
    mobile?: boolean;
    close?: () => void;
}) {
    useTranslation('planner');
    const { view, date } = usePlannerRoute(),
        navigate = useNavigate();
    return (
        <nav
            className={'lp-switch lp-nav ' + (mobile ? 'lp-bottom' : 'lp-menu')}
            aria-label={label('Main navigation')}
        >
            {routes.map(({ view: id, label: name, icon: Icon, path }) => {
                const preserveDate = date && path.startsWith('/calendar');
                return (
                    <button
                        key={id}
                        type="button"
                        aria-current={id === view ? 'page' : undefined}
                        data-testid={
                            (mobile ? 'bottom-nav-' : 'sidebar-nav-') + id
                        }
                        onClick={() => {
                            navigate(
                                path + (preserveDate ? '&date=' + date : '')
                            );
                            close?.();
                        }}
                    >
                        <Icon aria-hidden="true" />
                        {label(name)}
                    </button>
                );
            })}
        </nav>
    );
}

export function MiniCalendar({
    timezone,
    firstDay = 1,
    close,
}: {
    timezone: string;
    firstDay?: FirstDayOfWeek;
    close: () => void;
}) {
    const { i18n } = useTranslation('planner');
    const locale = i18n.language || 'en',
        navigate = useNavigate();
    const { date, view } = usePlannerRoute();
    const [today, setToday] = useState(() =>
        ownerLocalDate(new Date(), timezone)
    );
    useEffect(() => {
        const update = () => setToday(ownerLocalDate(new Date(), timezone));
        update();
        const timer = window.setInterval(update, 30000);
        return () => window.clearInterval(timer);
    }, [timezone]);
    const selected = date || today;
    const [month, setMonth] = useState(selected.slice(0, 7) + '-01');
    useEffect(() => setMonth(selected.slice(0, 7) + '-01'), [selected, view]);
    const { from, to } = ownerCalendarRange('week', selected, firstDay);
    const gridStart = ownerCalendarRange('week', month, firstDay).from;
    const gridEnd = ownerCalendarRange(
        'week',
        addOwnerLocalDays(addOwnerLocalMonths(month, 1), -1),
        firstDay
    ).to;
    const days =
        Math.round((Date.parse(gridEnd) - Date.parse(gridStart)) / 86400000) +
        1;
    const format = (options: Intl.DateTimeFormatOptions) =>
        new Intl.DateTimeFormat(locale, { timeZone: 'UTC', ...options });
    const weekday = format({ weekday: 'short' }),
        long = format({ day: 'numeric', month: 'long', year: 'numeric' });
    const caption = format({ month: 'long', year: 'numeric' })
        .format(new Date(month))
        .replace(/\s*г\.$/, '');
    const open = (kind: string, value: string) => {
        navigate('/calendar?view=' + kind + '&date=' + value);
        close();
    };
    return (
        <section className="lp-mini" aria-label={label('Calendar dates')}>
            <div className="lp-mini-title">
                <button
                    type="button"
                    title={label('Calendar overview')}
                    onClick={() => open('month', month)}
                >
                    {caption}
                </button>
                {[-1, 1].map((n) => (
                    <button
                        type="button"
                        key={n}
                        aria-label={label(
                            n === 1 ? 'Next month' : 'Previous month'
                        )}
                        onClick={() =>
                            setMonth((m) => addOwnerLocalMonths(m, n))
                        }
                    >
                        {n === 1 ? <ChevronRightIcon /> : <ChevronLeftIcon />}
                    </button>
                ))}
            </div>
            <div className="lp-mini-grid">
                {Array.from({ length: 7 }, (_, i) => (
                    <span key={i}>
                        {weekday.format(
                            new Date(addOwnerLocalDays(gridStart, i))
                        )}
                    </span>
                ))}
                {Array.from({ length: days }, (_, i) => {
                    const day = addOwnerLocalDays(gridStart, i),
                        active = day >= from && day <= to;
                    return (
                        <button
                            type="button"
                            key={day}
                            aria-label={long.format(new Date(day))}
                            aria-current={day === today ? 'date' : undefined}
                            aria-pressed={day === selected}
                            data-dim={day.slice(0, 7) !== month.slice(0, 7)}
                            data-week={active}
                            onClick={() => open('day', day)}
                        >
                            <span>{Number(day.slice(-2))}</span>
                        </button>
                    );
                })}
            </div>
        </section>
    );
}

export function PlannerTools({ close }: { close: () => void }) {
    const dialog = useRef<HTMLDialogElement>(null);
    const navigate = useNavigate();
    const [panel, setPanel] = useState<'settings' | 'legend'>('legend');
    function open(which: typeof panel) {
        setPanel(which);
        dialog.current?.showModal();
    }
    function go(path: string) {
        dialog.current?.close();
        close();
        navigate(path);
    }
    return (
        <div className="lp-side-tools">
            <button type="button" onClick={() => open('legend')}>
                <SwatchIcon />
                {label('Calendar legend')}
            </button>
            <button type="button" onClick={() => open('settings')}>
                <Cog6ToothIcon />
                {label('Settings')}
            </button>
            <dialog
                ref={dialog}
                className="lp-panel"
                aria-labelledby="lp-tools-title"
                onClick={(e) => {
                    if (e.target === e.currentTarget) dialog.current?.close();
                }}
            >
                <div>
                    <header>
                        <h2 id="lp-tools-title">
                            {label(
                                panel === 'legend'
                                    ? 'Calendar legend'
                                    : 'Settings'
                            )}
                        </h2>
                        <button
                            type="button"
                            aria-label={label('Close')}
                            onClick={() => dialog.current?.close()}
                        >
                            <XMarkIcon />
                        </button>
                    </header>
                    {panel === 'settings' ? (
                        <>
                            <button onClick={() => go('/today?setup=1')}>
                                <CalendarDaysIcon />
                                {label('Plan settings')}
                                <ChevronRightIcon />
                            </button>
                            <button onClick={() => go('/profile')}>
                                <Cog6ToothIcon />
                                {label('Account settings')}
                                <ChevronRightIcon />
                            </button>
                        </>
                    ) : (
                        <div className="lp-legend">
                            <span>
                                <i style={{ background: 'var(--sunrise)' }} />
                                {label('Current activity')}
                            </span>
                            {Object.entries(calendarToneLabels).map(
                                ([tone, title]) => (
                                    <span key={tone}>
                                        <i className={tone} />
                                        {label(title)}
                                    </span>
                                )
                            )}
                            <span>
                                <i />
                                {label('Free time')}
                            </span>
                            <span>
                                <ArrowsRightLeftIcon />
                                {label('Can move')}
                            </span>
                            <span>
                                <LockClosedIcon />
                                {label('Fixed time')}
                            </span>
                        </div>
                    )}
                </div>
            </dialog>
        </div>
    );
}
