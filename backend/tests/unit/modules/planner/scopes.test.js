const {
    scopeProjection,
    computeScopeEtag,
    normalizeScopeOperation,
} = require('../../../../modules/planner/domain/scopes');
const AREA_UID = '00000000-0000-4000-8000-000000000463';
test('area projection is closed and ETag binds owner', () => {
    const row = {
        uid: AREA_UID,
        name: 'A',
        description: null,
        color: '#fff',
        archived_at: null,
        user_id: 7,
        unrelated: 'x',
    };
    expect(Object.keys(scopeProjection('area', row))).toEqual([
        'uid',
        'name',
        'description',
        'color',
        'archived_at',
    ]);
    expect(
        computeScopeEtag({ ownerUid: 'owner-a', scopeType: 'area', row })
    ).not.toBe(
        computeScopeEtag({ ownerUid: 'owner-b', scopeType: 'area', row })
    );
});
test('create requires UUID-v4 and update accepts native persisted UID', () => {
    expect(
        normalizeScopeOperation({
            type: 'scope_update',
            scope_type: 'area',
            uid: '0123456789abcde',
            expected_etag: 'e'.repeat(64),
            name: 'Native',
        }).uid
    ).toBe('0123456789abcde');
    expect(() =>
        normalizeScopeOperation({
            type: 'scope_create',
            scope_type: 'area',
            uid: 'native',
            expected_absent: true,
            name: 'Bad',
        })
    ).toThrow(expect.objectContaining({ code: 'INVALID_SCOPE' }));
});
