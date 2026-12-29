import React from 'react';
import { Location } from 'react-router-dom';
import { UsersIcon } from '@heroicons/react/24/outline';
import { useTranslation } from 'react-i18next';
interface SidebarAdminProps {
    handleNavClick: (path: string, title: string) => void;
    location: Location;
    currentUser: { is_admin?: boolean };
}
const SidebarAdmin: React.FC<SidebarAdminProps> = ({
    handleNavClick,
    location,
    currentUser,
}) => {
    const { t } = useTranslation();
    if (currentUser?.is_admin !== true) return null;
    const active = location.pathname.startsWith('/admin');
    return (
        <ul className="flex flex-col gap-1">
            <li
                className={`flex items-center rounded-[8px] px-[10px] py-[4px] text-[10.5px] font-semibold uppercase cursor-pointer hover:bg-gray-100 dark:hover:bg-[oklch(24%_0.015_250)] ${active ? 'bg-gray-100 text-gray-900 dark:text-white' : 'text-gray-400'}`}
                onClick={() =>
                    handleNavClick(
                        '/admin/users',
                        t('admin.userManagement', 'User Management')
                    )
                }
            >
                <UsersIcon className="h-[14px] w-[14px] mr-[6px]" />
                {t('admin.userManagement', 'User Management')}
            </li>
        </ul>
    );
};
export default SidebarAdmin;
