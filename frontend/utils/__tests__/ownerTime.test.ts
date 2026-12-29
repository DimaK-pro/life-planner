import {
    __ownerTimeMetricsForTests,
    __resetOwnerTimeMetricsForTests,
    ownerCalendarRange,
    ownerDateRangeInstants,
    ownerDateStartInstant,
    ownerLocalDate,
    ownerLocalWeekday,
    ownerWallTimeToInstant,
} from '../ownerTime';
it('uses owner date when browser/host date differs', () => {
    expect(
        ownerLocalDate(new Date('2026-09-01T10:30:00Z'), 'Pacific/Kiritimati')
    ).toBe('2026-09-02');
    expect(ownerLocalWeekday('2026-09-02')).toBe('wed');
    expect(ownerCalendarRange('week', '2026-09-02')).toEqual({
        from: '2026-08-31',
        to: '2026-09-06',
    });
});
it('rejects a DST gap and requires an ambiguity choice', () => {
    expect(() =>
        ownerWallTimeToInstant('2026-03-08T02:30', 'America/New_York')
    ).toThrow('OWNER_TIME_DST_GAP');
    expect(() =>
        ownerWallTimeToInstant('2026-11-01T01:30', 'America/New_York')
    ).toThrow('OWNER_TIME_DST_AMBIGUOUS');
    expect(
        ownerWallTimeToInstant(
            '2026-11-01T01:30',
            'America/New_York',
            'earlier'
        )
    ).toBe('2026-11-01T05:30:00.000Z');
    expect(
        ownerWallTimeToInstant('2026-11-01T01:30', 'America/New_York', 'later')
    ).toBe('2026-11-01T06:30:00.000Z');
});
it('converts a complete day with bounded formatter work', () => {
    __resetOwnerTimeMetricsForTests();
    for (let hour = 0; hour < 24; hour++)
        ownerWallTimeToInstant(
            `2026-09-01T${String(hour).padStart(2, '0')}:00`,
            'America/New_York'
        );
    expect(__ownerTimeMetricsForTests()).toEqual({
        formatCalls: expect.any(Number),
        formatterConstructions: 1,
    });
    expect(__ownerTimeMetricsForTests().formatCalls).toBeLessThanOrEqual(
        24 * 16
    );
});
it('advances a skipped canonical midnight but still rejects the same editable wall gap', () => {
    expect(() =>
        ownerWallTimeToInstant('2026-09-06T00:00', 'America/Santiago')
    ).toThrow('OWNER_TIME_DST_GAP');
    expect(ownerDateStartInstant('2026-09-06', 'America/Santiago')).toBe(
        '2026-09-06T04:00:00.000Z'
    );
    expect(
        ownerDateRangeInstants('2026-09-06', '2026-09-06', 'America/Santiago')
    ).toEqual({
        startAt: '2026-09-06T04:00:00.000Z',
        endAt: '2026-09-07T03:00:00.000Z',
    });
});
