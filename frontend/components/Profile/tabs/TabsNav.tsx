import React, { useRef, useState } from 'react';
import { ChevronDownIcon } from '@heroicons/react/24/outline';

interface TabConfig {
    id: string;
    name: string;
    icon: React.ReactNode;
    featureFlag?: string; // Optional feature flag to conditionally show tab
}

interface TabsNavProps {
    tabs: TabConfig[];
    activeTab: string;
    onChange: (id: string) => void;
}

const TabsNav: React.FC<TabsNavProps> = ({ tabs, activeTab, onChange }) => {
    const [expanded, setExpanded] = useState(false);
    const opener = useRef<HTMLButtonElement>(null);
    const current = tabs.find((tab) => tab.id === activeTab) ?? tabs[0];
    const close = () => {
        setExpanded(false);
        if (opener.current?.offsetWidth) opener.current.focus();
    };
    return (
        <nav
            className="lp-profile-nav"
            aria-labelledby="lp-profile-title"
            onKeyDown={(event) => {
                if (event.key === 'Escape' && expanded) {
                    event.preventDefault();
                    close();
                }
            }}
        >
            <button
                type="button"
                ref={opener}
                className="lp-profile-opener"
                aria-controls="lp-profile-tabs"
                aria-expanded={expanded}
                onClick={() => setExpanded(!expanded)}
            >
                {current?.icon}
                <span>{current?.name}</span>
                <ChevronDownIcon />
            </button>
            <div className="lp-switch lp-profile-tabs" id="lp-profile-tabs">
                {tabs.map((tab) => (
                    <button
                        type="button"
                        key={tab.id}
                        aria-pressed={activeTab === tab.id}
                        onClick={() => {
                            onChange(tab.id);
                            close();
                        }}
                    >
                        <span>{tab.icon}</span>
                        <span>{tab.name}</span>
                    </button>
                ))}
            </div>
        </nav>
    );
};

export type { TabConfig };
export default TabsNav;
