import {
    Template,
    MarketplaceTemplate,
    CloneTemplateOptions,
    SaveAsTemplateOptions,
} from '../entities/Template';
import { Project } from '../entities/Project';
import { handleAuthResponse } from './authUtils';
import { getApiPath } from '../config/paths';

export const fetchTemplates = async (): Promise<Template[]> => {
    const response = await fetch(getApiPath('templates'), {
        credentials: 'include',
        headers: { Accept: 'application/json' },
    });
    await handleAuthResponse(response, 'Failed to fetch templates.');
    const data = await response.json();
    return data.templates || [];
};

export const fetchTemplate = async (uid: string): Promise<Template> => {
    const response = await fetch(getApiPath(`template/${uid}`), {
        credentials: 'include',
        headers: { Accept: 'application/json' },
    });
    await handleAuthResponse(response, 'Failed to fetch template.');
    return await response.json();
};

export const createTemplate = async (
    data: Partial<Template>
): Promise<Template> => {
    void data;
    throw new Error('LIFE_PLANNER_NATIVE_WRITE_DISABLED');
};

export const updateTemplate = async (
    uid: string,
    data: Partial<Template>
): Promise<Template> => {
    void uid;
    void data;
    throw new Error('LIFE_PLANNER_NATIVE_WRITE_DISABLED');
};

export const deleteTemplate = async (uid: string): Promise<void> => {
    void uid;
    throw new Error('LIFE_PLANNER_NATIVE_WRITE_DISABLED');
};

export const saveProjectAsTemplate = async (
    projectUid: string,
    options: SaveAsTemplateOptions = {}
): Promise<Template> => {
    void projectUid;
    void options;
    throw new Error('LIFE_PLANNER_NATIVE_WRITE_DISABLED');
};

export const cloneTemplate = async (
    templateUid: string,
    options: CloneTemplateOptions = {}
): Promise<Project> => {
    void templateUid;
    void options;
    throw new Error('LIFE_PLANNER_NATIVE_WRITE_DISABLED');
};

export const fetchMarketplaceTemplates = async (
    query: Record<string, string> = {}
): Promise<MarketplaceTemplate[]> => {
    const qs = new URLSearchParams(query).toString();
    const url = `marketplace/templates${qs ? '?' + qs : ''}`;
    const response = await fetch(getApiPath(url), {
        credentials: 'include',
        headers: { Accept: 'application/json' },
    });
    await handleAuthResponse(
        response,
        'Failed to fetch marketplace templates.'
    );
    const data = await response.json();
    return data.templates || [];
};

export const fetchMarketplaceTemplate = async (
    uid: string
): Promise<MarketplaceTemplate> => {
    const response = await fetch(getApiPath(`marketplace/templates/${uid}`), {
        credentials: 'include',
        headers: { Accept: 'application/json' },
    });
    await handleAuthResponse(response, 'Failed to fetch marketplace template.');
    return await response.json();
};

export const installMarketplaceTemplate = async (
    uid: string
): Promise<Template> => {
    void uid;
    throw new Error('LIFE_PLANNER_NATIVE_WRITE_DISABLED');
};
