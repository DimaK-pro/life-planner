import { Tag } from '../entities/Tag';
import { handleAuthResponse } from './authUtils';
import { extractUidFromSlug } from './slugUtils';
import { getApiPath } from '../config/paths';

export const fetchTags = async (): Promise<Tag[]> => {
    try {
        const response = await fetch(getApiPath('tags'), {
            credentials: 'include',
            headers: {
                Accept: 'application/json',
                'Cache-Control': 'no-cache',
            },
        });
        await handleAuthResponse(response, 'Failed to fetch tags.');
        return await response.json();
    } catch (error) {
        console.error('Tags fetch error:', error);
        // Return empty array to prevent UI from breaking
        return [];
    }
};

export const createTag = async (tagData: Tag): Promise<Tag> => {
    void tagData;
    throw new Error('LIFE_PLANNER_NATIVE_WRITE_DISABLED');
};

export const updateTag = async (tagUid: string, tagData: Tag): Promise<Tag> => {
    void tagUid;
    void tagData;
    throw new Error('LIFE_PLANNER_NATIVE_WRITE_DISABLED');
};

export const deleteTag = async (tagUid: string): Promise<void> => {
    void tagUid;
    throw new Error('LIFE_PLANNER_NATIVE_WRITE_DISABLED');
};

export const fetchTagBySlug = async (uidSlug: string): Promise<Tag> => {
    // Extract uid from uidSlug using proper extraction function
    const uid = extractUidFromSlug(uidSlug);

    const response = await fetch(
        getApiPath(`tag?uid=${encodeURIComponent(uid)}`),
        {
            credentials: 'include',
            headers: {
                Accept: 'application/json',
            },
        }
    );

    await handleAuthResponse(response, 'Failed to fetch tag.');
    return await response.json();
};
