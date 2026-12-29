'use strict';
const {
    createUidSlug,
    extractUidFromSlug,
    isValidUid,
} = require('../../../utils/slug-utils');
const LEGACY = '0123456789abcde';
const UUID = '123e4567-e89b-42d3-a456-426614174000';

it.each([
    [LEGACY, LEGACY],
    [`${LEGACY}-legacy-project`, LEGACY],
    [UUID, UUID],
    [`${UUID}-studio-launch`, UUID],
])('extracts the complete canonical UID from %s', (input, expected) => {
    expect(extractUidFromSlug(input)).toBe(expected);
});

it.each([
    [LEGACY, true],
    [UUID, true],
    [`${UUID}-studio-launch`, false],
    ['123e4567-e89b-52d3-a456-426614174000', false],
    ['123e4567-e89b-42d3-7456-426614174000', false],
    [UUID.toUpperCase(), false],
    [`x${UUID}`, false],
    [`${UUID}x`, false],
])(
    'validates only exact legacy or lowercase UUID-v4 UID %s',
    (input, expected) => {
        expect(isValidUid(input)).toBe(expected);
    }
);

it('keeps the complete UUID when it creates a slug', () => {
    expect(createUidSlug(UUID, 'Studio Launch')).toBe(`${UUID}-studio-launch`);
    expect(extractUidFromSlug(`${UUID}x-studio-launch`)).not.toBe(UUID);
});
