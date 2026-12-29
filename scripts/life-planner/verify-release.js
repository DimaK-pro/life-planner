#!/usr/bin/env node
'use strict';
const fs = require('node:fs'),
    path = require('node:path'),
    { execFileSync } = require('node:child_process'),
    {
        appArtifact,
        hermesArtifact,
        inspectBackupPair,
        loadPrevious,
        sha256File,
        filesUnder,
        treeHash,
    } = require('./generate-release');
const SHA = /^[0-9a-f]{64}$/,
    COMMIT = /^[0-9a-f]{40}$/,
    IMAGE = /^sha256:[0-9a-f]{64}$/,
    CONFIG = /^[0-9a-f]{64}\.json$/,
    VERSION = /^[0-9]{14}$/;
const object = (value) =>
        value && typeof value === 'object' && !Array.isArray(value),
    exact = (value, names) =>
        object(value) &&
        JSON.stringify(Object.keys(value).sort()) ===
            JSON.stringify([...names].sort());
function validApp(v) {
    return (
        exact(v, [
            'commit',
            'local_image_id',
            'docker_archive_sha256',
            'docker_config_filename',
            'schema_version',
        ]) &&
        COMMIT.test(v.commit) &&
        IMAGE.test(v.local_image_id) &&
        SHA.test(v.docker_archive_sha256) &&
        CONFIG.test(v.docker_config_filename) &&
        VERSION.test(v.schema_version)
    );
}
function validHermes(v) {
    return (
        exact(v, [
            'source_commit',
            'compatible_tag',
            'bundle_archive_sha256',
            'bundle_tree_sha256',
        ]) &&
        v.source_commit === 'd8778557d325ba4ad5c7da02ec9717c7e7b72e66' &&
        v.compatible_tag === 'v1.1.2' &&
        SHA.test(v.bundle_archive_sha256) &&
        SHA.test(v.bundle_tree_sha256)
    );
}
function validBackup(v) {
    return (
        exact(v, [
            'pair_manifest_sha256',
            'tree_digest',
            'app_commit',
            'schema_version',
        ]) &&
        SHA.test(v.pair_manifest_sha256) &&
        SHA.test(v.tree_digest) &&
        COMMIT.test(v.app_commit) &&
        VERSION.test(v.schema_version)
    );
}
function validPrevious(p) {
    return (
        exact(p, [
            'manifest_filename',
            'manifest_sha256',
            'app',
            'hermes',
            'backup',
        ]) &&
        p.manifest_filename === `${p.app?.commit}.json` &&
        SHA.test(p.manifest_sha256 || '') &&
        validApp(p.app) &&
        validHermes(p.hermes) &&
        validBackup(p.backup) &&
        p.backup.app_commit === p.app.commit &&
        p.backup.schema_version === p.app.schema_version
    );
}
function validRollback(r, p) {
    return (
        exact(r, [
            'target_app_commit',
            'target_schema_version',
            'target_backup_tree_digest',
            'whole_pair_restore_required',
        ]) &&
        r.target_app_commit === p?.app?.commit &&
        r.target_schema_version === p?.app?.schema_version &&
        r.target_backup_tree_digest === p?.backup?.tree_digest &&
        r.whole_pair_restore_required === true
    );
}
function validateRelease(v) {
    const errors = [];
    if (
        !exact(v, [
            'schema',
            'release_kind',
            'upstream_baseline_commit',
            'app',
            'hermes',
            'backup',
            'previous_release',
            'rollback',
            'generated_at',
        ]) ||
        v.schema !== 'life-planner-local-release-v2'
    )
        errors.push('schema');
    if (
        v?.upstream_baseline_commit !==
        'da64a5892b77b70ee6d67648453bd989437b7575'
    )
        errors.push('upstream');
    if (!validApp(v?.app)) errors.push('app');
    if (!validHermes(v?.hermes)) errors.push('hermes');
    if (
        !validBackup(v?.backup) ||
        v?.backup?.app_commit !== v?.app?.commit ||
        v?.backup?.schema_version !== v?.app?.schema_version
    )
        errors.push('backup');
    if (v?.release_kind === 'bootstrap') {
        if (v.previous_release !== null || v.rollback !== null)
            errors.push('release_branch');
    } else if (v?.release_kind === 'update') {
        if (
            !validPrevious(v.previous_release) ||
            !validRollback(v.rollback, v.previous_release)
        )
            errors.push('release_branch');
    } else errors.push('release_branch');
    if (!Number.isFinite(Date.parse(v?.generated_at || '')))
        errors.push('generated_at');
    return { valid: errors.length === 0, errors };
}
function same(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
}
function verifyArtifactBindings({
    file,
    root,
    imageArchive,
    hermesArchive,
    backupPair,
    previousManifest,
    previousImageArchive,
    previousHermesArchive,
    previousBackupPair,
}) {
    const value = JSON.parse(fs.readFileSync(file, 'utf8')),
        validation = validateRelease(value);
    if (!validation.valid)
        throw new Error(`INVALID_RELEASE:${validation.errors.join(',')}`);
    if (path.basename(file) !== `${value.app.commit}.json`)
        throw new Error('RELEASE_FILENAME_MISMATCH');
    if (
        !same(
            appArtifact(
                value.app.commit,
                value.app.schema_version,
                imageArchive
            ),
            value.app
        )
    )
        throw new Error('CURRENT_IMAGE_MISMATCH');
    if (
        !same(hermesArtifact(hermesArchive), value.hermes) ||
        value.hermes.bundle_tree_sha256 !==
            treeHash(filesUnder(path.join(root, 'integrations/hermes')))
    )
        throw new Error('CURRENT_HERMES_MISMATCH');
    if (!same(inspectBackupPair(backupPair), value.backup))
        throw new Error('CURRENT_BACKUP_MISMATCH');
    const supplied = [
        previousManifest,
        previousImageArchive,
        previousHermesArchive,
        previousBackupPair,
    ];
    if (value.release_kind === 'bootstrap') {
        if (supplied.some(Boolean))
            throw new Error('BOOTSTRAP_PREVIOUS_FORBIDDEN');
        return sha256File(file);
    }
    if (!supplied.every(Boolean)) throw new Error('UPDATE_PREVIOUS_REQUIRED');
    const previous = loadPrevious({
        manifestFile: previousManifest,
        imageArchive: previousImageArchive,
        hermesArchive: previousHermesArchive,
        backupPair: previousBackupPair,
    });
    if (
        !same(previous, value.previous_release) ||
        value.previous_release.manifest_sha256 !== sha256File(previousManifest)
    )
        throw new Error('PREVIOUS_RELEASE_MISMATCH');
    if (
        !same(value.rollback, {
            target_app_commit: previous.app.commit,
            target_schema_version: previous.app.schema_version,
            target_backup_tree_digest: previous.backup.tree_digest,
            whole_pair_restore_required: true,
        })
    )
        throw new Error('ROLLBACK_BINDING_MISMATCH');
    return sha256File(file);
}
function verifyLocalBindings({
    file,
    root,
    imageArchive,
    hermesArchive,
    backupPair,
    previousManifest,
    previousImageArchive,
    previousHermesArchive,
    previousBackupPair,
    gitStatus = () =>
        execFileSync(
            'git',
            ['status', '--porcelain', '--untracked-files=all'],
            { cwd: root, encoding: 'utf8' }
        ),
    gitHead = () =>
        execFileSync('git', ['rev-parse', 'HEAD'], {
            cwd: root,
            encoding: 'utf8',
        }).trim(),
    carrierCommit = () =>
        execFileSync(
            'git',
            ['log', '-1', '--format=%H', '--', path.relative(root, file)],
            { cwd: root, encoding: 'utf8' }
        ).trim(),
    carrierParent = (commit) =>
        execFileSync('git', ['rev-parse', `${commit}^`], {
            cwd: root,
            encoding: 'utf8',
        }).trim(),
    carrierFiles = (commit) =>
        execFileSync(
            'git',
            ['diff-tree', '--no-commit-id', '--name-only', '-r', commit],
            { cwd: root, encoding: 'utf8' }
        )
            .trim()
            .split('\n')
            .filter(Boolean),
}) {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (value.release_kind !== 'update')
        throw new Error('CARRIER_REQUIRES_UPDATE');
    verifyArtifactBindings({
        file,
        root,
        imageArchive,
        hermesArchive,
        backupPair,
        previousManifest,
        previousImageArchive,
        previousHermesArchive,
        previousBackupPair,
    });
    const relative = `deploy/releases/${value.app.commit}.json`;
    if (path.relative(root, file) !== relative)
        throw new Error('RELEASE_FILENAME_MISMATCH');
    if (gitStatus() !== '') throw new Error('RELEASE_REQUIRES_CLEAN_CARRIER');
    const carrier = carrierCommit();
    if (carrier !== gitHead()) throw new Error('CARRIER_NOT_HEAD');
    if (carrierParent(carrier) !== value.app.commit)
        throw new Error('CARRIER_PARENT_MISMATCH');
    if (!same(carrierFiles(carrier), [relative]))
        throw new Error('CARRIER_CONTENT_MISMATCH');
    return sha256File(file);
}
function arg(name) {
    const index = process.argv.indexOf(name);
    if (index < 0 || !process.argv[index + 1])
        throw new Error(`missing ${name}`);
    return process.argv[index + 1];
}
function optional(name) {
    const index = process.argv.indexOf(name);
    return index < 0 ? undefined : path.resolve(arg(name));
}
function main() {
    const root = path.resolve(arg('--repo-root')),
        options = {
            root,
            file: path.resolve(arg('--manifest')),
            imageArchive: path.resolve(arg('--image-archive')),
            hermesArchive: path.resolve(arg('--hermes-archive')),
            backupPair: path.resolve(arg('--backup-pair')),
            previousManifest: optional('--previous-manifest'),
            previousImageArchive: optional('--previous-image-archive'),
            previousHermesArchive: optional('--previous-hermes-archive'),
            previousBackupPair: optional('--previous-backup-pair'),
        };
    const digest = process.argv.includes('--artifacts-only')
        ? verifyArtifactBindings(options)
        : verifyLocalBindings(options);
    process.stdout.write(digest + '\n');
}
module.exports = {
    validateRelease,
    verifyArtifactBindings,
    verifyLocalBindings,
};
if (require.main === module) {
    try {
        main();
    } catch (error) {
        console.error(error.message);
        process.exit(1);
    }
}
