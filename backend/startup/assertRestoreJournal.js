'use strict';
const fs = require('node:fs'),
    path = require('node:path'),
    {
        openDirectory,
        openChildDirectory,
        readChild,
    } = require('./verifyRuntimeGeneration');
const KEYS = [
    'live_child',
    'old_app_commit',
    'old_generation_id',
    'old_image_id',
    'old_schema_version',
    'old_session_fingerprint',
    'old_sqlite_version',
    'phase',
    'push_reenrollment_required',
    'restore_id',
    'safety_child',
    'schema',
    'staged_child',
    'target_app_commit',
    'target_generation_id',
    'target_image_id',
    'target_schema_version',
    'target_session_fingerprint',
    'target_sqlite_version',
    'target_tree_digest',
];
const GENERATION_KEYS = [
    'app_commit',
    'generation_id',
    'hermes_archive_sha256',
    'hermes_tree_digest',
    'image_archive_sha256',
    'image_id',
    'release_manifest_sha256',
    'runtime_config_digest',
    'schema',
    'schema_version',
    'session_fingerprint',
    'tree_digest',
];
const same = (actual, expected) =>
        JSON.stringify(actual) === JSON.stringify(expected),
    name = (value) =>
        typeof value === 'string' &&
        /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(value),
    hex = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value),
    identity = (left, right) =>
        left.dev === right.dev &&
        left.ino === right.ino &&
        left.mode === right.mode;
function jsonChild(directory, child, label) {
    try {
        return JSON.parse(
            readChild(directory, child, 1024 * 1024).value.toString('utf8')
        );
    } catch (error) {
        if (error.code === 'ENOENT') throw error;
        throw new Error(label, { cause: error });
    }
}
function generation(directory) {
    const value = jsonChild(
        directory,
        '.life-planner-instance.json',
        'RESTORE_GENERATION_NOT_REGULAR'
    );
    if (
        !same(Object.keys(value).sort(), GENERATION_KEYS) ||
        value.schema !== 'life-planner-instance-generation-v1' ||
        !name(value.generation_id) ||
        !hex(value.session_fingerprint) ||
        !hex(value.tree_digest) ||
        !hex(value.release_manifest_sha256) ||
        !hex(value.image_archive_sha256) ||
        !hex(value.hermes_archive_sha256) ||
        !hex(value.hermes_tree_digest) ||
        !hex(value.runtime_config_digest) ||
        !/^[0-9a-f]{40}$/.test(value.app_commit) ||
        !/^[0-9]{14}$/.test(value.schema_version) ||
        !/^sha256:[0-9a-f]{64}$/.test(value.image_id)
    )
        throw new Error('RESTORE_GENERATION_INVALID');
    return value;
}
function assertRestoreJournalReady({
    operationsRoot,
    dbPath,
    mode = 'normal',
    restoreId = null,
    nodeEnv = process.env.NODE_ENV,
}) {
    if (mode === 'disabled') {
        if (nodeEnv !== 'test' || restoreId !== null)
            throw new Error('RESTORE_JOURNAL_DISABLE_FORBIDDEN');
        return true;
    }
    if (
        !['normal', 'stage', 'post-promote', 'rollback'].includes(mode) ||
        typeof operationsRoot !== 'string' ||
        !path.isAbsolute(operationsRoot) ||
        typeof dbPath !== 'string' ||
        !path.isAbsolute(dbPath)
    )
        throw new Error('RESTORE_JOURNAL_MODE');
    const rootPath = path.resolve(operationsRoot),
        root = openDirectory(rootPath);
    let expected, databaseParent;
    try {
        if (
            readChild(
                root,
                '.life-planner-operations-root',
                128
            ).value.toString('utf8') !== 'life-planner-operations-root-v1\n'
        )
            throw new Error('RESTORE_OPERATIONS_MARKER');
        const entries = fs.readdirSync(`/proc/self/fd/${root.fd}`);
        if (entries.some((value) => /^\.restore-journal\..+\.tmp$/.test(value)))
            throw new Error('RESTORE_JOURNAL_TEMPORARY_PRESENT');
        let value = null;
        try {
            value = jsonChild(
                root,
                'restore-journal.json',
                'RESTORE_JOURNAL_NOT_REGULAR'
            );
        } catch (error) {
            if (error.code !== 'ENOENT') throw error;
        }
        if (mode === 'normal' && value !== null)
            throw new Error('RESTORE_ACTIVE_JOURNAL');
        if (mode !== 'normal' && value === null)
            throw new Error('RESTORE_JOURNAL_REQUIRED');
        if (
            value !== null &&
            (!same(Object.keys(value).sort(), KEYS) ||
                value.schema !== 'life-planner-restore-journal-v1' ||
                !name(restoreId) ||
                value.restore_id !== restoreId ||
                value.live_child !== 'live-instance' ||
                value.staged_child !== `restore-staged-${restoreId}` ||
                value.safety_child !== 'recovery-retention/displaced-safety')
        )
            throw new Error('RESTORE_JOURNAL_AUTHORITY');
        const rules =
                value === null
                    ? {
                          normal: {
                              child: 'live-instance',
                              phase: null,
                              id: null,
                          },
                      }
                    : {
                          stage: {
                              child: `restore-staged-${restoreId}`,
                              phase: 'prepared',
                              id: value.target_generation_id,
                          },
                          'post-promote': {
                              child: 'live-instance',
                              phase: 'promoted',
                              id: value.target_generation_id,
                          },
                          rollback: {
                              child: 'live-instance',
                              phase: 'rolled-back',
                              id: value.old_generation_id,
                          },
                      },
            rule = rules[mode];
        if (!rule || (value !== null && value.phase !== rule.phase))
            throw new Error('RESTORE_JOURNAL_MODE_MISMATCH');
        expected = openChildDirectory(root, rule.child);
        databaseParent = openDirectory(path.dirname(dbPath));
        const marker = generation(expected);
        if (
            !identity(expected.stat, databaseParent.stat) ||
            (rule.id !== null && marker.generation_id !== rule.id)
        )
            throw new Error('RESTORE_JOURNAL_MODE_MISMATCH');
        const rootCurrent = fs.lstatSync(rootPath),
            childCurrent = fs.lstatSync(
                `/proc/self/fd/${root.fd}/${rule.child}`
            );
        if (
            !identity(root.stat, rootCurrent) ||
            !identity(expected.stat, childCurrent)
        )
            throw new Error('RESTORE_JOURNAL_CHANGED');
        return true;
    } finally {
        if (databaseParent) fs.closeSync(databaseParent.fd);
        if (expected) fs.closeSync(expected.fd);
        fs.closeSync(root.fd);
    }
}
module.exports = { assertRestoreJournalReady };
