import React, { useEffect } from 'react';
import {
    ArchiveBoxIcon,
    CalendarIcon,
    InboxIcon,
} from '@heroicons/react/24/outline';
import { useTranslation } from 'react-i18next';
import { useStore } from '../../store/useStore';
import { loadInboxItemsToStore } from '../../utils/inboxService';
import { plannerText } from '../../utils/plannerTranslation';
import { usePlannerRoute } from '../Planner/PlannerNavigation';

interface SidebarNavProps {
    handleNavClick: (path: string, title: string) => void;
}

const SidebarNav: React.FC<SidebarNavProps> = ({ handleNavClick }) => {
    const { t } = useTranslation();
    const { view, date } = usePlannerRoute();
    const inboxCount = useStore((state) => state.inboxStore.pagination.total);

    useEffect(() => {
        loadInboxItemsToStore(false).catch(console.error);
    }, []);

    const links = [
        {
            view: 'inbox',
            path: '/inbox',
            title: t('sidebar.inbox', 'Inbox'),
            icon: InboxIcon,
        },
        {
            view: 'month',
            path: '/calendar?view=month' + (date ? '&date=' + date : ''),
            title: plannerText('Month'),
            icon: CalendarIcon,
        },
        {
            view: 'trash',
            path: '/trash',
            title: plannerText('Trash'),
            icon: ArchiveBoxIcon,
        },
    ];

    return (
        <ul className="flex flex-col gap-px">
            {links.map(({ view: id, path, title, icon: Icon }) => (
                <li key={id}>
                    <button
                        type="button"
                        onClick={() => handleNavClick(path, title)}
                        aria-current={id === view ? 'page' : undefined}
                        data-testid={'sidebar-nav-' + id}
                        className="w-full hover:bg-gray-100 dark:hover:bg-gray-800"
                    >
                        <Icon aria-hidden="true" />
                        <span className="flex-1 text-left">{title}</span>
                        {id === 'inbox' && inboxCount > 0 && (
                            <span className="lp-extra-count">
                                {inboxCount > 99 ? '99+' : inboxCount}
                            </span>
                        )}
                    </button>
                </li>
            ))}
        </ul>
    );
};

export default SidebarNav;
