import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getApiPath } from '../config/paths';
import { PlannerBrand } from './Planner/PlannerNavigation';

interface AboutProps {
    isDarkMode?: boolean;
}

const About: React.FC<AboutProps> = ({ isDarkMode = false }) => {
    const { t } = useTranslation();
    const [version, setVersion] = useState<string>();

    useEffect(() => {
        fetch(getApiPath('version'))
            .then((response) => response.json())
            .then((data) => {
                if (data.version) setVersion(data.version);
            })
            .catch((error) => console.error('Error fetching version:', error));
    }, []);

    return (
        <section className="mx-auto w-full max-w-2xl pb-8">
            <h1 className="mb-8 text-3xl font-semibold tracking-tight">
                {t('about.title', 'About')}
            </h1>
            <div className="flex flex-wrap items-center justify-between gap-3">
                <PlannerBrand dark={isDarkMode} />
                {version && (
                    <span className="text-sm text-[var(--muted)]">
                        {t('about.version', 'Version')} {version}
                    </span>
                )}
            </div>
            <p className="mt-4 leading-relaxed">
                {t(
                    'about.description',
                    'Keep tasks, projects and goals in one calendar. Plan your day and week, find free time and adjust your schedule.'
                )}
            </p>
            <footer className="mt-8 border-t border-[var(--line)] pt-5 text-sm text-[var(--muted)]">
                <div className="flex flex-wrap items-center gap-2">
                    <a
                        href="https://github.com/chrisvel/tududi"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-[var(--accent)] hover:underline"
                    >
                        {t('about.originalProject', 'Original project')}
                    </a>
                    ·
                    <a
                        href="https://github.com/chrisvel"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-[var(--accent)] hover:underline"
                    >
                        Chris Veleris
                    </a>
                    · <span>{t('about.license', 'MIT')}</span>
                </div>
                <details className="mt-3">
                    <summary className="cursor-pointer py-2">
                        {t('about.community', 'Community')}
                    </summary>
                    <div className="flex flex-wrap gap-5 py-2 text-[var(--accent)]">
                        <a
                            href="https://tududi.com"
                            target="_blank"
                            rel="noopener noreferrer"
                            className="hover:underline"
                        >
                            {t('about.originalProject', 'Original project')}
                        </a>
                        <a
                            href="https://reddit.com/r/tududi"
                            target="_blank"
                            rel="noopener noreferrer"
                            className="hover:underline"
                        >
                            Reddit
                        </a>
                        <a
                            href="https://discord.gg/fkbeJ9CmcH"
                            target="_blank"
                            rel="noopener noreferrer"
                            className="hover:underline"
                        >
                            Discord
                        </a>
                    </div>
                </details>
            </footer>
        </section>
    );
};

export default About;
