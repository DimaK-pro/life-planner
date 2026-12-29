import React, {
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import {
    plannerText,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import { getApiPath } from '../../config/paths';
import { getDefaultHeaders } from '../../utils/authUtils';
import {
    ArchiveBoxIcon,
    ExclamationTriangleIcon,
    ClockIcon,
    NoSymbolIcon,
    CheckCircleIcon,
} from '@heroicons/react/24/outline';

interface StalledProject {
    id: number;
    name: string;
    area: string | null;
    last_activity: string;
    days_stale: number;
}

interface WaitingForProject {
    id: number;
    name: string;
    area: string | null;
    waiting_since: string;
    days_waiting: number;
}

interface ActionDebtProject {
    id: number;
    name: string;
    status: string;
    area: string | null;
}

interface WeekData {
    week: string;
    label: string;
    count: number;
}

interface AreaBalance {
    id: number;
    name: string;
    completed: number;
    open: number;
}

interface GtdReport {
    weekly_review: {
        inbox_count: number;
        stalled_projects: StalledProject[];
        waiting_for: WaitingForProject[];
    };
    project_health: {
        action_debt: ActionDebtProject[];
        total_projects: number;
    };
    completion_trends: {
        weeks: WeekData[];
    };
    area_balance: AreaBalance[];
}

const CHART_MARGINS = { top: 16, right: 8, bottom: 32, left: 32 };

function badgeColor(level: number) {
    return level === 2
        ? 'bg-[var(--primary)] text-white'
        : level === 1
          ? 'bg-[var(--select)] text-[var(--lp-switch-ink)]'
          : 'bg-[var(--mist)] text-[var(--accent)]';
}
function staleBadgeColor(days: number) {
    return badgeColor(days >= 30 ? 2 : days >= 21 ? 1 : 0);
}
function waitBadgeColor(days: number) {
    return badgeColor(days >= 14 ? 2 : days >= 7 ? 1 : 0);
}

// The service sends calendar dates and preformatted English labels. A
// compact date also fits every column on a narrow phone.
function weekLabel(row: WeekData) {
    const parts = /^\d{4}-(\d{2})-(\d{2})$/.exec(row.week);
    return parts ? parts[2] + '.' + parts[1] : plannerText(row.label);
}

function BarChart({ weeks }: { weeks: WeekData[] }) {
    const containerRef = useRef<HTMLDivElement>(null);
    const [width, setWidth] = useState(400);
    const HEIGHT = 160;

    useLayoutEffect(() => {
        const el = containerRef.current;
        if (!el) return;
        const ro = new ResizeObserver((entries) => {
            const w = entries[0].contentRect.width;
            if (w > 0) setWidth(w);
        });
        ro.observe(el);
        return () => ro.disconnect();
    }, []);

    const plotW = width - CHART_MARGINS.left - CHART_MARGINS.right;
    const plotH = HEIGHT - CHART_MARGINS.top - CHART_MARGINS.bottom;
    const maxCount = useMemo(
        () => Math.max(...weeks.map((w) => w.count), 1),
        [weeks]
    );
    const barWidth = plotW / weeks.length;
    const BAR_GAP = 4;

    const yTicks = useMemo(() => {
        const top = maxCount;
        const mid = Math.round(maxCount / 2);
        return [0, mid, top].filter((v, i, arr) => arr.indexOf(v) === i);
    }, [maxCount]);

    return (
        <div ref={containerRef} className="w-full" style={{ height: HEIGHT }}>
            <svg
                width={width}
                role="img"
                aria-label={
                    plannerText('Task completion') +
                    ' · ' +
                    weeks.map((w) => weekLabel(w) + ' — ' + w.count).join(', ')
                }
                height={HEIGHT}
                style={{
                    display: 'block',
                    maxWidth: '100%',
                    overflow: 'visible',
                }}
            >
                {yTicks.map((tick) => {
                    const y =
                        CHART_MARGINS.top + plotH - (tick / maxCount) * plotH;
                    return (
                        <g key={tick}>
                            <line
                                x1={CHART_MARGINS.left}
                                y1={y}
                                x2={CHART_MARGINS.left + plotW}
                                y2={y}
                                stroke="currentColor"
                                className="text-gray-100 dark:text-gray-800"
                                strokeWidth={1}
                            />
                            <text
                                x={CHART_MARGINS.left - 4}
                                y={y + 3}
                                textAnchor="end"
                                fontSize={10}
                                fill="currentColor"
                                className="text-gray-400 dark:text-gray-500"
                            >
                                {tick}
                            </text>
                        </g>
                    );
                })}

                {weeks.map((w, i) => {
                    const barH =
                        maxCount === 0 ? 0 : (w.count / maxCount) * plotH;
                    const x = CHART_MARGINS.left + i * barWidth + BAR_GAP / 2;
                    const y = CHART_MARGINS.top + plotH - barH;
                    const bw = barWidth - BAR_GAP;
                    const isRecent = i >= weeks.length - 2;
                    return (
                        <g key={w.week}>
                            <title>
                                {weekLabel(w)} · {w.count}
                            </title>
                            <rect
                                x={x}
                                y={barH === 0 ? y - 1 : y}
                                width={bw}
                                height={barH === 0 ? 2 : barH}
                                rx={2}
                                className={
                                    isRecent
                                        ? 'fill-[var(--accent)]'
                                        : 'fill-[var(--blue)]'
                                }
                                opacity={barH === 0 ? 0.3 : 1}
                            />
                            {w.count > 0 && (
                                <text
                                    x={x + bw / 2}
                                    y={y - 4}
                                    textAnchor="middle"
                                    fontSize={10}
                                    fontWeight={isRecent ? '600' : '400'}
                                    fill="currentColor"
                                    className={
                                        isRecent
                                            ? 'text-[var(--accent)]'
                                            : 'text-[var(--muted)]'
                                    }
                                >
                                    {w.count}
                                </text>
                            )}
                            <text
                                x={x + bw / 2}
                                y={CHART_MARGINS.top + plotH + 14}
                                textAnchor="middle"
                                fontSize={10}
                                fill="currentColor"
                                className="text-gray-400 dark:text-gray-500"
                            >
                                {weekLabel(w)}
                            </text>
                        </g>
                    );
                })}
            </svg>
        </div>
    );
}

function AreaBalanceChart({ areas }: { areas: AreaBalance[] }) {
    const maxTotal = useMemo(
        () => Math.max(...areas.map((a) => a.completed + a.open), 1),
        [areas]
    );

    const sorted = useMemo(
        () =>
            [...areas].sort((a, b) => {
                const rateA = a.completed / Math.max(a.completed + a.open, 1);
                const rateB = b.completed / Math.max(b.completed + b.open, 1);
                return rateB - rateA;
            }),
        [areas]
    );

    return (
        <div className="space-y-4">
            {sorted.map((area, idx) => {
                const total = area.completed + area.open;
                const completedPct = (area.completed / maxTotal) * 100;
                const openPct = (area.open / maxTotal) * 100;
                const rate =
                    total > 0 ? Math.round((area.completed / total) * 100) : 0;
                const isTop = idx === 0 && area.completed > 0;
                const isBottom = idx === sorted.length - 1 && sorted.length > 1;
                return (
                    <div key={area.id}>
                        <div className="flex flex-wrap gap-1 justify-between items-center mb-1.5">
                            <div className="flex items-center flex-wrap gap-1.5 min-w-0">
                                <span className="text-sm text-gray-700 dark:text-gray-300 truncate">
                                    {area.name}
                                </span>
                                {isTop && (
                                    <span className="text-xs text-[var(--accent)] font-medium whitespace-nowrap">
                                        {plannerText('Highest completion')}
                                    </span>
                                )}
                                {isBottom && rate < 20 && (
                                    <span className="text-xs text-[var(--accent)] font-medium whitespace-nowrap">
                                        {plannerText('Needs attention')}
                                    </span>
                                )}
                            </div>
                            <div className="flex items-center gap-3 flex-shrink-0">
                                <span className="text-xs text-gray-400 dark:text-gray-500 whitespace-nowrap">
                                    {plannerText('Completed count')}{' '}
                                    {area.completed} ·{' '}
                                    {plannerText('Open count')} {area.open}
                                </span>
                                <span className="text-sm font-semibold tabular-nums whitespace-nowrap text-[var(--accent)]">
                                    {rate}%
                                </span>
                            </div>
                        </div>
                        <div className="flex h-2 rounded overflow-hidden bg-gray-100 dark:bg-gray-800">
                            <div
                                className="bg-[var(--accent)] transition-colors"
                                style={{ width: `${completedPct}%` }}
                            />
                            <div
                                className="bg-[var(--edge)] transition-colors"
                                style={{ width: `${openPct}%` }}
                            />
                        </div>
                    </div>
                );
            })}
        </div>
    );
}

type Tab = 'weekly' | 'trends';

const ReportsPage: React.FC = () => {
    const { t } = useTranslation();
    usePlannerLanguage();
    const [report, setReport] = useState<GtdReport | null>(null);
    const [loading, setLoading] = useState(true);
    const [activeTab, setActiveTab] = useState<Tab>('weekly');

    useEffect(() => {
        fetch(getApiPath('reports/gtd'), {
            credentials: 'include',
            headers: getDefaultHeaders(),
        })
            .then((r) => r.json())
            .then(setReport)
            .catch(console.error)
            .finally(() => setLoading(false));
    }, []);

    if (loading) {
        return (
            <div className="flex items-center justify-center py-24">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-500" />
            </div>
        );
    }

    if (!report || !report.weekly_review) {
        return (
            <div className="lp-section lp-insights">
                <p className="text-sm text-gray-500">
                    {plannerText('Failed to load reports.')}
                </p>
            </div>
        );
    }

    const { weekly_review, project_health, completion_trends, area_balance } =
        report;
    const { action_debt, total_projects } = project_health;

    const totalCompleted = completion_trends.weeks.reduce(
        (s, w) => s + w.count,
        0
    );
    const avgPerWeek = Math.round(
        totalCompleted / completion_trends.weeks.length
    );
    const bestWeek = completion_trends.weeks.reduce(
        (best, w) => (w.count > best.count ? w : best),
        completion_trends.weeks[0]
    );

    const tabs: { id: Tab; label: string }[] = [
        { id: 'weekly', label: plannerText('Weekly review') },
        { id: 'trends', label: plannerText('Trends') },
    ];

    const oldestWait =
        weekly_review.waiting_for.length > 0
            ? weekly_review.waiting_for[0]
            : null;

    return (
        <div className="lp-section lp-insights">
            <div className="lp-insight-head">
                <h2 className="text-2xl font-light">
                    {t('sidebar.reports', 'Reports')}
                </h2>
                <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-[var(--mist)] text-[var(--accent)]">
                    {plannerText('Report preview')}
                </span>
            </div>

            <div className="lp-report-tabs lp-switch">
                {tabs.map((tab) => (
                    <button
                        key={tab.id}
                        onClick={() => setActiveTab(tab.id)}
                        aria-pressed={activeTab === tab.id}
                    >
                        {tab.label}
                    </button>
                ))}
            </div>

            {activeTab === 'weekly' && (
                <div className="space-y-6">
                    {/* Stat cards */}
                    <div className="lp-report-numbers">
                        <div className="lp-report-panel flex items-start gap-3">
                            <ArchiveBoxIcon className="h-8 w-8 flex-shrink-0 mt-0.5 text-[var(--accent)]" />
                            <div>
                                <p className="text-2xl font-semibold text-gray-900 dark:text-white">
                                    {weekly_review.inbox_count}
                                </p>
                                <p className="text-xs text-gray-500 dark:text-gray-400">
                                    {t(
                                        'sidebar.inbox',
                                        plannerText('Inbox items')
                                    )}
                                </p>
                                <p className="text-xs mt-1 break-words text-[var(--muted)]">
                                    {weekly_review.inbox_count === 0
                                        ? plannerText('Inbox zero')
                                        : plannerText('To process')}
                                </p>
                            </div>
                        </div>

                        <div className="lp-report-panel flex items-start gap-3">
                            <ExclamationTriangleIcon className="h-8 w-8 flex-shrink-0 mt-0.5 text-[var(--accent)]" />
                            <div>
                                <p className="text-2xl font-semibold text-gray-900 dark:text-white">
                                    {weekly_review.stalled_projects.length}
                                </p>
                                <p className="text-xs text-gray-500 dark:text-gray-400">
                                    {plannerText('Stalled projects')}
                                </p>
                                <p className="text-xs mt-1 break-words text-[var(--muted)]">
                                    {weekly_review.stalled_projects.length === 0
                                        ? plannerText('All projects moving')
                                        : plannerText(
                                              'No activity for 14 days or more'
                                          )}
                                </p>
                            </div>
                        </div>

                        <div className="lp-report-panel flex items-start gap-3">
                            <ClockIcon className="h-8 w-8 flex-shrink-0 mt-0.5 text-[var(--accent)]" />
                            <div>
                                <p className="text-2xl font-semibold text-gray-900 dark:text-white">
                                    {weekly_review.waiting_for.length}
                                </p>
                                <p className="text-xs text-gray-500 dark:text-gray-400">
                                    {plannerText('Waiting projects')}
                                </p>
                                <p className="text-xs mt-1 break-words text-[var(--muted)]">
                                    {oldestWait
                                        ? plannerText('Longest wait') +
                                          ' · ' +
                                          oldestWait.name +
                                          ' (' +
                                          oldestWait.days_waiting +
                                          ' ' +
                                          plannerText('d') +
                                          ')'
                                        : plannerText('Nothing pending')}
                                </p>
                            </div>
                        </div>
                    </div>

                    {/* Stalled + Waiting detail cards */}
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                        {weekly_review.stalled_projects.length > 0 && (
                            <div className="lp-report-panel">
                                <h4 className="text-xs font-semibold uppercase tracking-wider text-gray-400 dark:text-gray-500 mb-3">
                                    {plannerText('Stalled projects')}
                                </h4>
                                <ul className="space-y-2.5">
                                    {weekly_review.stalled_projects.map((p) => (
                                        <li
                                            key={p.id}
                                            className="flex flex-wrap justify-between items-start gap-2"
                                        >
                                            <div className="min-w-0">
                                                <p className="text-sm text-gray-800 dark:text-gray-200 break-words">
                                                    {p.name}
                                                </p>
                                                {p.area && (
                                                    <p className="text-xs text-gray-400 dark:text-gray-500 mt-0.5">
                                                        {p.area}
                                                    </p>
                                                )}
                                            </div>
                                            <span
                                                className={`text-xs font-medium px-1.5 py-0.5 rounded whitespace-nowrap flex-shrink-0 ${staleBadgeColor(p.days_stale)}`}
                                            >
                                                {p.days_stale}{' '}
                                                {plannerText('days inactive')}
                                            </span>
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        )}

                        {weekly_review.waiting_for.length > 0 && (
                            <div className="lp-report-panel">
                                <h4 className="text-xs font-semibold uppercase tracking-wider text-gray-400 dark:text-gray-500 mb-3">
                                    {plannerText('Waiting projects')}
                                </h4>
                                <ul className="space-y-2.5">
                                    {weekly_review.waiting_for.map((p) => (
                                        <li
                                            key={p.id}
                                            className="flex flex-wrap justify-between items-start gap-2"
                                        >
                                            <div className="min-w-0">
                                                <p className="text-sm text-gray-800 dark:text-gray-200 break-words">
                                                    {p.name}
                                                </p>
                                                {p.area && (
                                                    <p className="text-xs text-gray-400 dark:text-gray-500 mt-0.5">
                                                        {p.area}
                                                    </p>
                                                )}
                                            </div>
                                            <span
                                                className={`text-xs font-medium px-1.5 py-0.5 rounded whitespace-nowrap flex-shrink-0 ${waitBadgeColor(p.days_waiting)}`}
                                            >
                                                {p.days_waiting}{' '}
                                                {plannerText('days waiting')}
                                            </span>
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        )}

                        {weekly_review.stalled_projects.length === 0 &&
                            weekly_review.waiting_for.length === 0 && (
                                <div className="lg:col-span-2 lp-report-panel flex items-center gap-2">
                                    <CheckCircleIcon className="h-5 w-5 text-[var(--accent)] flex-shrink-0" />
                                    <p className="text-sm text-[var(--accent)]">
                                        {plannerText(
                                            'No stalled or waiting projects.'
                                        )}
                                    </p>
                                </div>
                            )}
                    </div>

                    {/* Project Health */}
                    <div>
                        <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-400 dark:text-gray-500 mb-3">
                            {plannerText('Project health')}
                        </h3>
                        <div className="lp-report-panel">
                            {action_debt.length === 0 ? (
                                <div className="flex items-center gap-2">
                                    <CheckCircleIcon className="h-5 w-5 text-[var(--accent)] flex-shrink-0" />
                                    <p className="text-sm text-[var(--accent)]">
                                        {total_projects > 0
                                            ? plannerText(
                                                  'All active projects have a next action.'
                                              ) +
                                              ' ' +
                                              plannerText('Active projects') +
                                              ' · ' +
                                              total_projects
                                            : plannerText(
                                                  'No active projects.'
                                              )}
                                    </p>
                                </div>
                            ) : (
                                <>
                                    <div className="flex items-center justify-between mb-3">
                                        <div className="flex items-center gap-2">
                                            <NoSymbolIcon className="h-4 w-4 text-[var(--accent)] flex-shrink-0" />
                                            <p className="text-sm text-gray-600 dark:text-gray-400">
                                                {plannerText(
                                                    'Projects without a next action'
                                                )}{' '}
                                                · {action_debt.length}{' '}
                                                {plannerText('of')}{' '}
                                                {total_projects}
                                            </p>
                                        </div>
                                    </div>
                                    {/* Progress bar */}
                                    <div className="w-full h-1.5 bg-gray-100 dark:bg-gray-800 rounded overflow-hidden mb-4">
                                        <div
                                            className="h-full bg-[var(--accent)] rounded"
                                            style={{
                                                width: `${((total_projects - action_debt.length) / total_projects) * 100}%`,
                                            }}
                                        />
                                    </div>
                                    <ul className="space-y-2">
                                        {action_debt.map((p) => (
                                            <li
                                                key={p.id}
                                                className="flex items-center flex-wrap justify-between text-sm gap-2"
                                            >
                                                <span className="text-gray-800 dark:text-gray-200 truncate">
                                                    {p.name}
                                                </span>
                                                <div className="flex items-center gap-2 flex-shrink-0">
                                                    {p.area && (
                                                        <span className="text-xs text-gray-400 dark:text-gray-500">
                                                            {p.area}
                                                        </span>
                                                    )}
                                                    <span className="text-xs px-1.5 py-0.5 rounded bg-gray-100 dark:bg-gray-800 text-gray-500 dark:text-gray-400">
                                                        {t(
                                                            'projectStatus.' +
                                                                p.status,
                                                            plannerText(
                                                                p.status.replace(
                                                                    /_/g,
                                                                    ' '
                                                                )
                                                            )
                                                        )}
                                                    </span>
                                                </div>
                                            </li>
                                        ))}
                                    </ul>
                                </>
                            )}
                        </div>
                    </div>
                </div>
            )}

            {activeTab === 'trends' && (
                <div className="space-y-6">
                    {/* Completion Trends */}
                    <div>
                        <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-400 dark:text-gray-500 mb-3">
                            {plannerText('Task completion')} ·{' '}
                            {plannerText('8 weeks')}
                        </h3>
                        <div className="lp-report-panel">
                            {totalCompleted === 0 ? (
                                <p className="text-sm text-gray-500 dark:text-gray-400 italic">
                                    {plannerText(
                                        'No completed tasks in the past 8 weeks.'
                                    )}
                                </p>
                            ) : (
                                <>
                                    <div className="grid grid-cols-3 gap-3 mb-4 sm:gap-6">
                                        <div>
                                            <p className="text-xl font-semibold text-gray-900 dark:text-white">
                                                {totalCompleted}
                                            </p>
                                            <p className="text-xs text-gray-400 dark:text-gray-500">
                                                {plannerText('Total completed')}
                                            </p>
                                        </div>
                                        <div>
                                            <p className="text-xl font-semibold text-gray-900 dark:text-white">
                                                {avgPerWeek}
                                            </p>
                                            <p className="text-xs text-gray-400 dark:text-gray-500">
                                                {plannerText('Weekly average')}
                                            </p>
                                        </div>
                                        {bestWeek.count > 0 && (
                                            <div>
                                                <p className="text-xl font-semibold text-[var(--accent)]">
                                                    {bestWeek.count}
                                                </p>
                                                <p className="text-xs text-gray-400 dark:text-gray-500">
                                                    {plannerText('Best week')} ·{' '}
                                                    {weekLabel(bestWeek)}
                                                </p>
                                            </div>
                                        )}
                                    </div>
                                    <BarChart weeks={completion_trends.weeks} />
                                </>
                            )}
                        </div>
                    </div>

                    {/* Area Balance */}
                    <div>
                        <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-400 dark:text-gray-500 mb-3">
                            {plannerText('Area balance')} ·{' '}
                            {plannerText('Last 30 days')}
                        </h3>
                        <div className="lp-report-panel">
                            {area_balance.length === 0 ? (
                                <p className="text-sm text-gray-500 dark:text-gray-400 italic">
                                    {plannerText(
                                        'Assign tasks to areas to see their balance.'
                                    )}
                                </p>
                            ) : (
                                <>
                                    <div className="flex items-center flex-wrap gap-3 mb-4 text-xs text-gray-400 dark:text-gray-500">
                                        <span className="flex items-center gap-1">
                                            <span className="inline-block w-3 h-2 rounded bg-[var(--accent)]" />
                                            {plannerText(
                                                'Completed in 30 days'
                                            )}
                                        </span>
                                        <span className="flex items-center gap-1">
                                            <span className="inline-block w-3 h-2 rounded bg-[var(--edge)]" />
                                            {plannerText('Open tasks')}
                                        </span>
                                        <span className="flex items-center gap-1 ml-auto">
                                            % · {plannerText('Completion rate')}
                                        </span>
                                    </div>
                                    <AreaBalanceChart areas={area_balance} />
                                </>
                            )}
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default ReportsPage;
