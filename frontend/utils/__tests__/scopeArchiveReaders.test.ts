import { fetchProjects } from '../projectsService';
import { fetchGoals } from '../goalsService';
import { fetchAreas } from '../areasService';
import { PlannerHttpError } from '../plannerService';
const fetchMock = jest.fn();
Object.defineProperty(global, 'fetch', {
    configurable: true,
    value: fetchMock,
});
const response = (data: unknown, status = 200) => ({
    ok: status === 200,
    status,
    json: async () => data,
});
const rows = Array.from({ length: 53 }, (_, i) => ({
    uid: `row-${i}`,
    name: `Row ${i}`,
}));
beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (url: string) =>
        response(
            url.startsWith('/api/projects')
                ? { projects: rows }
                : url.startsWith('/api/goals')
                  ? { goals: rows }
                  : rows
        )
    );
});
it('maps exact archive filters for all three scope readers', async () => {
    await fetchProjects('all', '', 'only');
    await fetchGoals(undefined, 'only');
    await fetchAreas('only');
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
        '/api/projects?archive=only',
        '/api/goals?archive=only',
        '/api/areas?archive=only',
    ]);
});
it('omits the filter for active and serializes all explicitly', async () => {
    await fetchProjects('all', '', 'active');
    await fetchGoals(undefined, 'all');
    await fetchAreas('all');
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
        '/api/projects',
        '/api/goals?archive=all',
        '/api/areas?archive=all',
    ]);
});
it.each(['projects', 'goals', 'areas'] as const)(
    'pages the actual unpaginated %s endpoint without repeating or losing row 26',
    async (kind) => {
        const read = (offset: number) =>
            kind === 'projects'
                ? fetchProjects('all', '', 'only', { offset, limit: 26 })
                : kind === 'goals'
                  ? fetchGoals(undefined, 'only', { offset, limit: 26 })
                  : fetchAreas('only', { offset, limit: 26 });
        expect(await read(0)).toEqual(rows.slice(0, 26));
        expect(await read(25)).toEqual(rows.slice(25, 51));
        expect(await read(50)).toEqual(rows.slice(50));
    }
);
it.each([401, 403])(
    'keeps auth failure %s in the caller without scheduling a hard redirect',
    async (status) => {
        jest.useFakeTimers();
        try {
            fetchMock.mockResolvedValue(
                response({ code: 'AUTH_REQUIRED' }, status)
            );
            for (const read of [
                () => fetchProjects(),
                () => fetchGoals(),
                () => fetchAreas(),
            ])
                await expect(read()).rejects.toBeInstanceOf(PlannerHttpError);
            expect(jest.getTimerCount()).toBe(0);
        } finally {
            jest.useRealTimers();
        }
    }
);
it('retains legacy raw project rows and rejects malformed collections', async () => {
    fetchMock.mockResolvedValueOnce(response(rows));
    expect(await fetchProjects()).toEqual(rows);
    fetchMock.mockResolvedValue(response({ wrong: [] }));
    await expect(fetchAreas()).rejects.toThrow('ARCHIVE_ROWS_INVALID');
});
it('preserves independent filters and validates pagination before reading', async () => {
    await fetchProjects('active', 'area uid', 'only', {
        offset: 25,
        limit: 26,
    });
    await fetchGoals('area uid', 'all');
    expect(fetchMock.mock.calls[0][0]).toBe(
        '/api/projects?state=active&area=area+uid&archive=only&offset=25&limit=26'
    );
    expect(fetchMock.mock.calls[1][0]).toBe(
        '/api/goals?area_uid=area+uid&archive=all'
    );
    fetchMock.mockClear();
    await expect(fetchAreas('only', { offset: -1, limit: 26 })).rejects.toThrow(
        'ARCHIVE_PAGE_INVALID'
    );
    expect(fetchMock).not.toHaveBeenCalled();
});

it.each([
    { offset: -1, limit: 26 },
    { offset: 0.5, limit: 26 },
    { offset: 0, limit: 0 },
    { offset: 0, limit: 52 },
])('rejects invalid Goal pages before fetching: %j', async (page) => {
    await expect(fetchGoals(undefined, 'only', page)).rejects.toThrow(
        'ARCHIVE_PAGE_INVALID'
    );
    expect(fetchMock).not.toHaveBeenCalled();
});

it('rejects malformed Goal collections without publishing rows', async () => {
    fetchMock.mockResolvedValue(
        response({ goals: { uid: 'not-a-collection' } })
    );
    await expect(fetchGoals()).rejects.toThrow('ARCHIVE_ROWS_INVALID');
});
