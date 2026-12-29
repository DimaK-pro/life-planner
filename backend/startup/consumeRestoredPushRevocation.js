'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');

const MARKER = 'revoke-push-subscriptions-on-start';
const QUARANTINE_PREFIX = `.${MARKER}.consuming-`;
const CONSUMED_PREFIX = `.${MARKER}.consumed-`;
const EXPECTED = Buffer.from('required\n');

function existingMarker(parentPath, fsApi) {
    const entries = fsApi.readdirSync(parentPath),
        quarantined = entries.filter((name) =>
            name.startsWith(QUARANTINE_PREFIX)
        ),
        hasCanonical = entries.includes(MARKER);
    if ((hasCanonical && quarantined.length) || quarantined.length > 1)
        throw new Error('RESTORE_PUSH_MARKER_AMBIGUOUS');
    if (hasCanonical)
        return { markerPath: path.join(parentPath, MARKER), canonical: true };
    if (quarantined.length)
        return {
            markerPath: path.join(parentPath, quarantined[0]),
            canonical: false,
        };
    return null;
}

function openMarker(markerPath, fsApi) {
    const fd = fsApi.openSync(
        markerPath,
        fs.constants.O_RDONLY |
            fs.constants.O_NOFOLLOW |
            fs.constants.O_NONBLOCK
    );
    const stat = fsApi.fstatSync(fd);
    if (!stat.isFile()) {
        fsApi.closeSync(fd);
        throw new Error('RESTORE_PUSH_MARKER_NOT_REGULAR');
    }
    const value = fsApi.readFileSync(fd);
    if (!value.equals(EXPECTED)) {
        fsApi.closeSync(fd);
        throw new Error('RESTORE_PUSH_MARKER_INVALID');
    }
    return { fd, stat };
}

function assertSameMarker(markerPath, expected, fsApi) {
    const current = openMarker(markerPath, fsApi);
    try {
        if (
            current.stat.dev !== expected.dev ||
            current.stat.ino !== expected.ino
        )
            throw new Error('RESTORE_PUSH_MARKER_CHANGED');
    } finally {
        fsApi.closeSync(current.fd);
    }
}

async function consumeRestoredPushRevocation({
    sequelize,
    dbPath,
    fsApi = fs,
}) {
    const parentPath = path.dirname(path.resolve(dbPath)),
        candidate = existingMarker(parentPath, fsApi);
    if (!candidate) return false;
    let opened,
        claimedPath = candidate.markerPath;
    try {
        opened = openMarker(candidate.markerPath, fsApi);
    } catch (error) {
        if (error.code === 'ENOENT')
            throw new Error('RESTORE_PUSH_MARKER_CHANGED');
        throw error;
    }
    try {
        await sequelize.transaction(
            { type: 'IMMEDIATE' },
            async (transaction) => {
                await sequelize.query(
                    'UPDATE web_push_subscriptions SET revoked_at=CURRENT_TIMESTAMP, version=version+1, updated_at=CURRENT_TIMESTAMP WHERE revoked_at IS NULL',
                    { transaction }
                );
            }
        );
        if (candidate.canonical) {
            claimedPath = path.join(
                parentPath,
                `${QUARANTINE_PREFIX}${crypto.randomBytes(16).toString('hex')}`
            );
            fsApi.renameSync(candidate.markerPath, claimedPath);
        }
        assertSameMarker(claimedPath, opened.stat, fsApi);
        const consumedPath = path.join(
            parentPath,
            `${CONSUMED_PREFIX}${crypto.randomBytes(16).toString('hex')}`
        );
        fsApi.renameSync(claimedPath, consumedPath);
        assertSameMarker(consumedPath, opened.stat, fsApi);
        const parent = fsApi.openSync(
            parentPath,
            fs.constants.O_RDONLY |
                fs.constants.O_DIRECTORY |
                fs.constants.O_NOFOLLOW
        );
        try {
            fsApi.fsyncSync(parent);
        } finally {
            fsApi.closeSync(parent);
        }
    } finally {
        fsApi.closeSync(opened.fd);
    }
    return true;
}

module.exports = { consumeRestoredPushRevocation };
