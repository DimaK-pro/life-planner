#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const MARKER = 'finalize-restored-instance.json';
const QUARANTINE_PREFIX = `.${MARKER}.consuming-`;
const CONSUMED_PREFIX = `.${MARKER}.consumed-`;
const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');

function existingMarker(parentPath, fsApi) {
    const entries = fsApi.readdirSync(parentPath);
    const quarantined = entries.filter((name) =>
        name.startsWith(QUARANTINE_PREFIX)
    );
    const hasCanonical = entries.includes(MARKER);
    if ((hasCanonical && quarantined.length) || quarantined.length > 1)
        throw new Error('RESTORE_FINALIZATION_MARKER_AMBIGUOUS');
    if (hasCanonical)
        return { markerPath: path.join(parentPath, MARKER), canonical: true };
    if (quarantined.length)
        return {
            markerPath: path.join(parentPath, quarantined[0]),
            canonical: false,
        };
    return null;
}

function openMarker(file, fsApi) {
    const fd = fsApi.openSync(
        file,
        fs.constants.O_RDONLY |
            fs.constants.O_NONBLOCK |
            fs.constants.O_NOFOLLOW
    );
    const stat = fsApi.fstatSync(fd);
    if (!stat.isFile()) {
        fsApi.closeSync(fd);
        throw new Error('RESTORE_FINALIZATION_MARKER_NOT_REGULAR');
    }
    let value;
    try {
        value = JSON.parse(fsApi.readFileSync(fd, 'utf8'));
    } catch (error) {
        fsApi.closeSync(fd);
        throw error;
    }
    return { fd, stat, value };
}

function assertSameMarker(markerPath, expected, fsApi) {
    const current = openMarker(markerPath, fsApi);
    try {
        if (
            current.stat.dev !== expected.dev ||
            current.stat.ino !== expected.ino
        )
            throw new Error('RESTORE_FINALIZATION_MARKER_CHANGED');
    } finally {
        fsApi.closeSync(current.fd);
    }
}

async function finalizeRestoredInstance({
    sequelize,
    ApiToken,
    dbPath,
    sessionSecret,
    fsApi = fs,
    now = () => new Date(),
}) {
    const parentPath = path.dirname(path.resolve(dbPath));
    const candidate = existingMarker(parentPath, fsApi);
    if (!candidate) return false;
    let opened;
    let claimedPath = candidate.markerPath;
    try {
        opened = openMarker(candidate.markerPath, fsApi);
    } catch (error) {
        if (error.code === 'ENOENT')
            throw new Error('RESTORE_FINALIZATION_MARKER_CHANGED');
        throw error;
    }
    const value = opened.value;
    if (
        JSON.stringify(Object.keys(value).sort()) !==
            JSON.stringify([
                'new_session_fingerprint',
                'restore_id',
                'revoke_all_api_tokens',
                'revoke_push',
                'schema',
            ]) ||
        value.schema !== 'life-planner-restore-finalization-v1' ||
        value.revoke_all_api_tokens !== true ||
        sha(Buffer.from(sessionSecret)) !== value.new_session_fingerprint
    ) {
        fsApi.closeSync(opened.fd);
        throw new Error('RESTORE_FINALIZATION_CONTRACT');
    }
    try {
        await sequelize.transaction(
            { type: 'IMMEDIATE' },
            async (transaction) => {
                await ApiToken.update(
                    { revoked_at: now() },
                    { where: { revoked_at: null }, transaction }
                );
                if (value.revoke_push)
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

async function main() {
    const { sequelize, ApiToken } = require('../models');
    const { getConfig } = require('../config/config');
    const config = getConfig();
    await finalizeRestoredInstance({
        sequelize,
        ApiToken,
        dbPath: path.resolve(__dirname, '..', config.dbFile),
        sessionSecret: config.secret,
    });
    await sequelize.close();
}

if (require.main === module)
    main().catch((error) => {
        console.error(error.message);
        process.exit(1);
    });

module.exports = { finalizeRestoredInstance };
