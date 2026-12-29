import React from 'react';
import { Link } from 'react-router-dom';
import { PlannerBrand } from '../Planner/PlannerNavigation';

interface SidebarHeaderProps {
    isDarkMode: boolean;
}

const SidebarHeader: React.FC<SidebarHeaderProps> = ({ isDarkMode }) => {
    return (
        <div className="flex justify-center mb-6 mt-2">
            <Link
                to="/"
                className="flex justify-center items-center mb-2 no-underline"
            >
                <PlannerBrand dark={isDarkMode} />
            </Link>
        </div>
    );
};

export default SidebarHeader;
