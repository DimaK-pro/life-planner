import { plannerText } from '../../utils/plannerTranslation';
import React, { useEffect, useRef, useState } from 'react';
import {
    TagIcon,
    Squares2X2Icon,
    EllipsisVerticalIcon,
    ShareIcon,
} from '@heroicons/react/24/outline';
import BannerBadge from '../Shared/BannerBadge';
import { Project } from '../../entities/Project';
import { Area } from '../../entities/Area';
import { useNavigate } from 'react-router-dom';
import { TFunction } from 'i18next';
import {
    getCreatorFromBannerUrl,
    isPresetBanner,
} from '../../utils/bannersService';
import { getAssetPath } from '../../config/paths';

interface ProjectBannerProps {
    project: Project;
    areas: Area[];
    t: TFunction;
    getStatusIcon: (status: string) => React.ReactNode;
    onEditClick: () => void;
    onShareClick: () => void;
    onSaveAsTemplate?: () => void;
}

const ProjectBanner: React.FC<ProjectBannerProps> = ({
    project,
    areas,
    t,
    getStatusIcon,
    onEditClick,
    onShareClick,
    onSaveAsTemplate,
}) => {
    const navigate = useNavigate();
    const [dropdownOpen, setDropdownOpen] = useState(false);
    const dropdownRef = useRef<HTMLDivElement>(null);
    const justOpenedRef = useRef(false);

    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (justOpenedRef.current) {
                justOpenedRef.current = false;
                return;
            }
            if (
                dropdownRef.current &&
                !dropdownRef.current.contains(event.target as Node)
            ) {
                setDropdownOpen(false);
            }
        };
        if (dropdownOpen) {
            const id = setTimeout(
                () =>
                    document.addEventListener('mousedown', handleClickOutside),
                100
            );
            return () => {
                clearTimeout(id);
                document.removeEventListener('mousedown', handleClickOutside);
            };
        }
        return () =>
            document.removeEventListener('mousedown', handleClickOutside);
    }, [dropdownOpen]);

    const creatorName =
        project.image_url && isPresetBanner(project.image_url)
            ? getCreatorFromBannerUrl(project.image_url)
            : null;

    return (
        <div className="w-full">
            <div
                className={
                    'lp-project-hero relative group' +
                    (project.image_url ? ' illustrated' : '')
                }
            >
                {project.image_url && (
                    <img
                        src={getAssetPath(project.image_url)}
                        alt={project.name}
                        className="lp-project-photo"
                    />
                )}
                {creatorName && (
                    <div className="lp-project-credit absolute top-2 right-2 bg-black bg-opacity-60 text-white text-xs px-2 py-1 rounded backdrop-blur-sm">
                        {plannerText('Photo by')} {creatorName}
                    </div>
                )}

                <div className="lp-project-content">
                    <div className="min-w-0">
                        <div className="lp-project-kicker">
                            {t('projects.title', 'Projects')}
                        </div>
                        <h1 className="project-banner-name">{project.name}</h1>
                        {project.description && (
                            <p className="project-banner-desc">
                                {project.description}
                            </p>
                        )}
                    </div>
                </div>

                <div className="lp-project-meta">
                    {project.status && (
                        <BannerBadge>
                            {getStatusIcon(project.status)}
                            <span className="text-xs text-white/90 font-medium">
                                {t(`projectStatus.${project.status}`)}
                            </span>
                        </BannerBadge>
                    )}

                    {project.tags && project.tags.length > 0 && (
                        <BannerBadge>
                            <TagIcon className="h-3 w-3 text-white/70 flex-shrink-0 mt-0.5" />
                            <span className="text-xs text-white/90 font-medium">
                                {project.tags.map((tag, index) => (
                                    <React.Fragment
                                        key={tag.uid || tag.id || index}
                                    >
                                        <button
                                            onClick={() => {
                                                if (tag.uid) {
                                                    const slug = tag.name
                                                        .toLowerCase()
                                                        .replace(
                                                            /[^a-z0-9]+/g,
                                                            '-'
                                                        )
                                                        .replace(/^-|-$/g, '');
                                                    navigate(
                                                        `/tag/${tag.uid}-${slug}`
                                                    );
                                                } else {
                                                    navigate(
                                                        `/tag/${encodeURIComponent(tag.name)}`
                                                    );
                                                }
                                            }}
                                            className="hover:text-blue-200 transition-colors cursor-pointer"
                                        >
                                            {tag.name}
                                        </button>
                                        {index <
                                            (project.tags?.length || 0) - 1 && (
                                            <span className="text-white/60">
                                                ,{' '}
                                            </span>
                                        )}
                                    </React.Fragment>
                                ))}
                            </span>
                        </BannerBadge>
                    )}

                    {(project.area || (project as any).Area) && (
                        <BannerBadge>
                            <Squares2X2Icon className="h-3 w-3 text-white/70 flex-shrink-0 mt-0.5" />
                            <button
                                onClick={() => {
                                    const projectArea =
                                        project.area || (project as any).Area;
                                    const areaUid =
                                        projectArea.uid ||
                                        areas.find(
                                            (a) => a.id === projectArea.id
                                        )?.uid;
                                    if (!areaUid) return;
                                    const areaSlug = projectArea.name
                                        .toLowerCase()
                                        .replace(/[^a-z0-9]+/g, '-')
                                        .replace(/^-|-$/g, '');
                                    navigate(`/area/${areaUid}-${areaSlug}`);
                                }}
                                className="text-xs text-white/90 hover:text-white transition-colors cursor-pointer font-medium underline underline-offset-2"
                            >
                                {(project.area || (project as any).Area)?.name}
                            </button>
                        </BannerBadge>
                    )}

                    {project.is_shared && (
                        <BannerBadge>
                            <ShareIcon className="h-3 w-3 text-inherit flex-shrink-0 mt-0.5" />
                            <span className="text-xs text-white/90 font-medium">
                                {t('projects.shared', plannerText('Shared'))}
                            </span>
                        </BannerBadge>
                    )}
                </div>

                <div className="lp-project-tools absolute bottom-2 right-2 flex items-center space-x-2 transition-opacity duration-300">
                    <div className="relative" ref={dropdownRef}>
                        <button
                            type="button"
                            onClick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                justOpenedRef.current = true;
                                setDropdownOpen((v) => !v);
                            }}
                            className="p-2 bg-black bg-opacity-50 text-white hover:bg-opacity-70 rounded-full transition-all duration-200 backdrop-blur-sm"
                            title={t(
                                'project.moreOptions',
                                plannerText('More options')
                            )}
                        >
                            <EllipsisVerticalIcon className="h-5 w-5" />
                        </button>
                        {dropdownOpen && (
                            <div className="absolute right-0 bottom-full mb-2 w-48 bg-white dark:bg-gray-800 shadow-lg rounded-md z-30">
                                <button
                                    onClick={(e) => {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        onEditClick();
                                        setDropdownOpen(false);
                                    }}
                                    className="block px-4 py-2 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-600 w-full text-left rounded-t-md"
                                >
                                    {t('projectItem.edit', 'Edit')}
                                </button>
                                <button
                                    onClick={(e) => {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        onShareClick();
                                        setDropdownOpen(false);
                                    }}
                                    className="block px-4 py-2 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-600 w-full text-left"
                                >
                                    {t('projectItem.share', 'Share')}
                                </button>
                                {onSaveAsTemplate && (
                                    <button
                                        onClick={(e) => {
                                            e.preventDefault();
                                            e.stopPropagation();
                                            onSaveAsTemplate();
                                            setDropdownOpen(false);
                                        }}
                                        className="block px-4 py-2 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-600 w-full text-left"
                                    >
                                        {t(
                                            'projectItem.saveAsTemplate',
                                            'Save as Template'
                                        )}
                                    </button>
                                )}
                            </div>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
};

export default ProjectBanner;
