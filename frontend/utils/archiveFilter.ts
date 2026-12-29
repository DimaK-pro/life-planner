import { getApiPath } from '../config/paths';
import { getDefaultHeaders } from './authUtils';
import { PlannerHttpError } from './plannerService';
export type ArchiveFilter = 'active' | 'only' | 'all';
export interface ArchivePage {
    offset: number;
    limit: number;
}
export function appendArchiveFilter(
    params: URLSearchParams,
    archive: ArchiveFilter
): void {
    if (!['active', 'only', 'all'].includes(archive))
        throw new Error('ARCHIVE_FILTER_INVALID');
    if (archive !== 'active') params.set('archive', archive);
}
export function appendArchivePage(
    params: URLSearchParams,
    page?: ArchivePage
): void {
    if (!page) return;
    if (
        !Number.isInteger(page.offset) ||
        page.offset < 0 ||
        !Number.isInteger(page.limit) ||
        page.limit < 1 ||
        page.limit > 51
    )
        throw new Error('ARCHIVE_PAGE_INVALID');
    params.set('offset', String(page.offset));
    params.set('limit', String(page.limit));
}
// Scope list endpoints return the complete native collection, ignoring pagination.
// Keep the public page request explicit and slice that collection exactly once.
export function sliceArchiveRows<T>(rows: unknown, page?: ArchivePage): T[] {
    if (!Array.isArray(rows)) throw new Error('ARCHIVE_ROWS_INVALID');
    return page ? rows.slice(page.offset, page.offset + page.limit) : rows;
}
export async function readArchiveJson(path: string): Promise<any> {
    const response = await fetch(getApiPath(path), {
        credentials: 'include',
        headers: getDefaultHeaders(),
    });
    if (!response.ok) {
        let body: any;
        try {
            body = await response.json();
        } catch {
            body = null;
        }
        throw new PlannerHttpError(
            response.status,
            body?.code ?? 'ARCHIVE_READ_FAILED',
            body?.message ?? body?.error ?? 'Unable to read archived records',
            body?.details
        );
    }
    return response.json();
}
