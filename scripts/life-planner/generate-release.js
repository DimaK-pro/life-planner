#!/usr/bin/env node
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const UPSTREAM = 'da64a5892b77b70ee6d67648453bd989437b7575';
const HERMES_COMMIT = 'd8778557d325ba4ad5c7da02ec9717c7e7b72e66';
const HERMES_TAG = 'v1.1.2';
const sha256 = (value) =>
    crypto.createHash('sha256').update(value).digest('hex');
function sameIdentity(left, right) {
    return (
        left.dev === right.dev &&
        left.ino === right.ino &&
        left.mode === right.mode
    );
}
function assertDirectory(directory) {
    const before = fs.lstatSync(directory);
    if (!before.isDirectory() || before.isSymbolicLink())
        throw new Error('ARTIFACT_DIRECTORY_REQUIRED');
    const fd = fs.openSync(
        directory,
        fs.constants.O_RDONLY |
            fs.constants.O_DIRECTORY |
            fs.constants.O_NOFOLLOW
    );
    try {
        const opened = fs.fstatSync(fd),
            after = fs.lstatSync(directory);
        if (!sameIdentity(before, opened) || !sameIdentity(opened, after))
            throw new Error('ARTIFACT_IDENTITY_CHANGED');
        return opened;
    } finally {
        fs.closeSync(fd);
    }
}
function readRegular(file) {
    const before = fs.lstatSync(file);
    if (!before.isFile() || before.isSymbolicLink())
        throw new Error('ARTIFACT_REGULAR_FILE_REQUIRED');
    const fd = fs.openSync(
        file,
        fs.constants.O_RDONLY |
            fs.constants.O_NONBLOCK |
            fs.constants.O_NOFOLLOW
    );
    try {
        const opened = fs.fstatSync(fd);
        if (!opened.isFile() || !sameIdentity(before, opened))
            throw new Error('ARTIFACT_IDENTITY_CHANGED');
        const bytes = fs.readFileSync(fd),
            closed = fs.fstatSync(fd),
            after = fs.lstatSync(file);
        if (
            !sameIdentity(opened, closed) ||
            !sameIdentity(closed, after) ||
            closed.size !== bytes.length
        )
            throw new Error('ARTIFACT_IDENTITY_CHANGED');
        return bytes;
    } finally {
        fs.closeSync(fd);
    }
}
const sha256File = (file) => sha256(readRegular(file));
function filesUnder(root) {
    assertDirectory(root);
    const rows = [];
    (function walk(directory, prefix = '') {
        const directoryIdentity = fs.lstatSync(directory);
        for (const name of fs.readdirSync(directory).sort()) {
            const absolute = path.join(directory, name),
                relative = prefix ? `${prefix}/${name}` : name,
                st = fs.lstatSync(absolute);
            if (st.isSymbolicLink())
                throw new Error('ARTIFACT_SYMLINK_FORBIDDEN');
            if (st.isDirectory()) {
                assertDirectory(absolute);
                walk(absolute, relative);
            } else if (st.isFile()) rows.push([relative, sha256File(absolute)]);
            else throw new Error('ARTIFACT_SPECIAL_FILE');
        }
        if (!sameIdentity(directoryIdentity, fs.lstatSync(directory)))
            throw new Error('ARTIFACT_IDENTITY_CHANGED');
    })(root);
    return rows;
}
const treeHash = (rows) =>
    sha256(
        Buffer.concat(
            rows.flatMap(([name, digest]) => [
                Buffer.from(name),
                Buffer.from([0]),
                Buffer.from(digest),
                Buffer.from([0]),
            ])
        )
    );
function inspectDockerArchive(archive, expectedCommit) {
    const members = execFileSync('tar', ['-tf', archive], {
            encoding: 'utf8',
        })
            .split('\n')
            .filter(Boolean),
        memberSet = new Set(members),
        readMember = (name) => {
            if (!memberSet.has(name)) throw new Error('INVALID_DOCKER_ARCHIVE');
            return execFileSync('tar', ['-xOf', archive, name]);
        },
        value = JSON.parse(readMember('manifest.json').toString('utf8'));
    if (
        !Array.isArray(value) ||
        value.length !== 1 ||
        typeof value[0].Config !== 'string' ||
        !Array.isArray(value[0].Layers) ||
        !value[0].Layers.every((entry) => typeof entry === 'string') ||
        !Array.isArray(value[0].RepoTags) ||
        !value[0].RepoTags.every((entry) => typeof entry === 'string')
    )
        throw new Error('INVALID_DOCKER_ARCHIVE');
    const classic = /^([A-Za-z0-9._-]+)\.json$/.exec(value[0].Config),
        oci = /^blobs\/sha256\/([0-9a-f]{64})$/.exec(value[0].Config);
    if (!classic && !oci) throw new Error('INVALID_DOCKER_ARCHIVE');
    const config = readMember(value[0].Config),
        digest = sha256(config),
        expected = `${digest}.json`;
    if ((classic || oci)[1] !== digest)
        throw new Error('DOCKER_CONFIG_DIGEST_FILENAME_MISMATCH');
    if (
        expectedCommit &&
        !value[0].RepoTags.includes(`life-planner-local:${expectedCommit}`)
    )
        throw new Error('DOCKER_ARCHIVE_COMMIT_TAG_MISMATCH');
    const hasIndex = memberSet.has('index.json'),
        hasLayout = memberSet.has('oci-layout');
    if ((oci && (!hasIndex || !hasLayout)) || (!oci && (hasIndex || hasLayout)))
        throw new Error('INVALID_DOCKER_ARCHIVE');
    let imageId = `sha256:${digest}`;
    if (oci) {
        const layout = JSON.parse(readMember('oci-layout').toString('utf8')),
            index = JSON.parse(readMember('index.json').toString('utf8')),
            descriptorDigest = /^sha256:([0-9a-f]{64})$/,
            ociImageManifest = 'application/vnd.oci.image.manifest.v1+json',
            dockerImageManifest =
                'application/vnd.docker.distribution.manifest.v2+json',
            ociImageIndex = 'application/vnd.oci.image.index.v1+json';
        if (
            layout.imageLayoutVersion !== '1.0.0' ||
            index.schemaVersion !== 2 ||
            index.mediaType !== 'application/vnd.oci.image.index.v1+json' ||
            !Array.isArray(index.manifests) ||
            index.manifests.length !== 1
        )
            throw new Error('INVALID_DOCKER_ARCHIVE');
        const seen = new Set(),
            inspectDescriptor = (descriptor, depth = 0) => {
                const match =
                    descriptor &&
                    descriptorDigest.exec(descriptor.digest || '');
                if (
                    !match ||
                    !Number.isSafeInteger(descriptor.size) ||
                    descriptor.size < 0 ||
                    typeof descriptor.mediaType !== 'string' ||
                    depth > 8 ||
                    seen.has(descriptor.digest)
                )
                    throw new Error('INVALID_DOCKER_ARCHIVE');
                seen.add(descriptor.digest);
                const bytes = readMember(`blobs/sha256/${match[1]}`);
                if (
                    bytes.length !== descriptor.size ||
                    sha256(bytes) !== match[1]
                )
                    throw new Error('DOCKER_DESCRIPTOR_DIGEST_MISMATCH');
                const document = JSON.parse(bytes.toString('utf8'));
                if (
                    descriptor.mediaType === ociImageManifest ||
                    descriptor.mediaType === dockerImageManifest
                ) {
                    const configMatch =
                        document.config &&
                        descriptorDigest.exec(document.config.digest || '');
                    const expectedConfigMediaType =
                        descriptor.mediaType === ociImageManifest
                            ? 'application/vnd.oci.image.config.v1+json'
                            : 'application/vnd.docker.container.image.v1+json';
                    if (
                        document.schemaVersion !== 2 ||
                        document.mediaType !== descriptor.mediaType ||
                        !configMatch ||
                        document.config.mediaType !== expectedConfigMediaType ||
                        !Number.isSafeInteger(document.config.size) ||
                        !Array.isArray(document.layers)
                    )
                        throw new Error('INVALID_DOCKER_ARCHIVE');
                    const manifestConfig = readMember(
                        `blobs/sha256/${configMatch[1]}`
                    );
                    if (
                        manifestConfig.length !== document.config.size ||
                        sha256(manifestConfig) !== configMatch[1]
                    )
                        throw new Error('DOCKER_DESCRIPTOR_DIGEST_MISMATCH');
                    return configMatch[1] === digest ? 1 : 0;
                }
                if (
                    descriptor.mediaType !== ociImageIndex ||
                    document.schemaVersion !== 2 ||
                    document.mediaType !== ociImageIndex ||
                    !Array.isArray(document.manifests) ||
                    document.manifests.length === 0
                )
                    throw new Error('INVALID_DOCKER_ARCHIVE');
                return document.manifests.reduce(
                    (count, child) =>
                        count + inspectDescriptor(child, depth + 1),
                    0
                );
            };
        const top = index.manifests[0];
        if (inspectDescriptor(top) !== 1)
            throw new Error('DOCKER_CONFIG_NOT_UNIQUELY_LINKED');
        imageId = top.digest;
    }
    return { imageId, configFile: expected };
}
function inspectHermesArchive(archive) {
    const listed = execFileSync('tar', ['-tf', archive], { encoding: 'utf8' })
            .split('\n')
            .filter(Boolean),
        seen = new Set(),
        rows = [];
    for (const member of listed) {
        if (member.endsWith('/')) continue;
        if (
            !member.startsWith('life-planner-hermes/') ||
            member.includes('..') ||
            seen.has(member)
        )
            throw new Error('INVALID_HERMES_ARCHIVE');
        seen.add(member);
        const relative = member.slice('life-planner-hermes/'.length);
        if (!relative) throw new Error('INVALID_HERMES_ARCHIVE');
        rows.push([
            relative,
            sha256(execFileSync('tar', ['-xOf', archive, member])),
        ]);
    }
    rows.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    if (rows.length === 0) throw new Error('EMPTY_HERMES_ARCHIVE');
    return { archiveSha256: sha256File(archive), treeSha256: treeHash(rows) };
}
function inspectBackupPair(pair) {
    const helper = path.join(__dirname, 'safe-pair.py'),
        result = execFileSync(
            'python3',
            [helper, 'inspect-release', '--pair', path.resolve(pair)],
            { encoding: 'utf8' }
        );
    const value = JSON.parse(result);
    if (
        !/^[0-9a-f]{64}$/.test(value.pair_manifest_sha256) ||
        !/^[0-9a-f]{64}$/.test(value.tree_digest) ||
        !/^[0-9a-f]{40}$/.test(value.app_commit) ||
        !/^[0-9]{14}$/.test(value.schema_version) ||
        Object.keys(value).sort().join(',') !==
            'app_commit,pair_manifest_sha256,schema_version,tree_digest'
    )
        throw new Error('INVALID_BACKUP_INSPECTION');
    return value;
}
function appArtifact(commit, schemaVersion, imageArchive) {
    const image = inspectDockerArchive(imageArchive, commit);
    return {
        commit,
        local_image_id: image.imageId,
        docker_archive_sha256: sha256File(imageArchive),
        docker_config_filename: image.configFile,
        schema_version: schemaVersion,
    };
}
function hermesArtifact(archive) {
    const value = inspectHermesArchive(archive);
    return {
        source_commit: HERMES_COMMIT,
        compatible_tag: HERMES_TAG,
        bundle_archive_sha256: value.archiveSha256,
        bundle_tree_sha256: value.treeSha256,
    };
}
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
function loadPrevious({
    manifestFile,
    imageArchive,
    hermesArchive,
    backupPair,
}) {
    const { validateRelease } = require('./verify-release');
    const value = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    if (
        !validateRelease(value).valid ||
        path.basename(manifestFile) !== `${value.app.commit}.json`
    )
        throw new Error('INVALID_PREVIOUS_MANIFEST');
    const app = appArtifact(
        value.app.commit,
        value.app.schema_version,
        imageArchive
    );
    const hermes = hermesArtifact(hermesArchive);
    const backup = inspectBackupPair(backupPair);
    if (
        !same(app, value.app) ||
        !same(hermes, value.hermes) ||
        !same(backup, value.backup)
    )
        throw new Error('PREVIOUS_ARTIFACT_MISMATCH');
    return {
        manifest_filename: path.basename(manifestFile),
        manifest_sha256: sha256File(manifestFile),
        app,
        hermes,
        backup,
    };
}
function generateRelease({
    releaseKind,
    root,
    output,
    imageArchive,
    imageId,
    hermesArchive,
    backupPair,
    schemaVersion,
    previousManifest,
    previousImageArchive,
    previousHermesArchive,
    previousBackupPair,
    generatedAt = new Date().toISOString(),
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
}) {
    if (!['bootstrap', 'update'].includes(releaseKind))
        throw new Error('RELEASE_KIND_REQUIRED');
    if (gitStatus() !== '') throw new Error('RELEASE_REQUIRES_CLEAN_HEAD');
    const commit = gitHead(),
        app = appArtifact(commit, schemaVersion, imageArchive);
    if (app.local_image_id !== imageId)
        throw new Error('CURRENT_IMAGE_ID_MISMATCH');
    const hermes = hermesArtifact(hermesArchive),
        workspaceTree = treeHash(
            filesUnder(path.join(root, 'integrations/hermes'))
        );
    if (hermes.bundle_tree_sha256 !== workspaceTree)
        throw new Error('CURRENT_HERMES_WORKTREE_MISMATCH');
    const backup = inspectBackupPair(backupPair);
    if (backup.app_commit !== commit || backup.schema_version !== schemaVersion)
        throw new Error('CURRENT_BACKUP_IDENTITY_MISMATCH');
    let previous = null,
        rollback = null,
        target;
    if (releaseKind === 'bootstrap') {
        if (
            [
                previousManifest,
                previousImageArchive,
                previousHermesArchive,
                previousBackupPair,
            ].some(Boolean) ||
            !output
        )
            throw new Error('BOOTSTRAP_ARGUMENT_MISMATCH');
        target = path.resolve(output);
        const relative = path.relative(root, target);
        if (
            path.basename(target) !== `${commit}.json` ||
            path.isAbsolute(relative) ||
            (relative !== '..' && !relative.startsWith(`..${path.sep}`))
        )
            throw new Error('BOOTSTRAP_MANIFEST_MUST_BE_EXTERNAL');
    } else {
        if (
            ![
                previousManifest,
                previousImageArchive,
                previousHermesArchive,
                previousBackupPair,
            ].every(Boolean)
        )
            throw new Error('UPDATE_ARGUMENT_MISMATCH');
        previous = loadPrevious({
            manifestFile: previousManifest,
            imageArchive: previousImageArchive,
            hermesArchive: previousHermesArchive,
            backupPair: previousBackupPair,
        });
        rollback = {
            target_app_commit: previous.app.commit,
            target_schema_version: previous.app.schema_version,
            target_backup_tree_digest: previous.backup.tree_digest,
            whole_pair_restore_required: true,
        };
        target = output
            ? path.resolve(output)
            : path.join(root, 'deploy/releases', `${commit}.json`);
        if (output) {
            const relative = path.relative(root, target);
            if (
                path.basename(target) !== `${commit}.json` ||
                path.isAbsolute(relative) ||
                (relative !== '..' && !relative.startsWith(`..${path.sep}`))
            )
                throw new Error('PROSPECTIVE_MANIFEST_MUST_BE_EXTERNAL');
        }
    }
    const value = {
        schema: 'life-planner-local-release-v2',
        release_kind: releaseKind,
        upstream_baseline_commit: UPSTREAM,
        app,
        hermes,
        backup,
        previous_release: previous,
        rollback,
        generated_at: generatedAt,
    };
    const validation = require('./verify-release').validateRelease(value);
    if (!validation.valid)
        throw new Error(`INVALID_RELEASE:${validation.errors.join(',')}`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, JSON.stringify(value, null, 2) + '\n', {
        flag: 'wx',
        mode: 0o644,
    });
    return target;
}
function arg(name, required = true) {
    const index = process.argv.indexOf(name);
    if (index < 0 || !process.argv[index + 1]) {
        if (!required) return undefined;
        throw new Error(`missing ${name}`);
    }
    return process.argv[index + 1];
}
function main() {
    const root = path.resolve(arg('--repo-root')),
        releaseKind = arg('--release-kind');
    const optionalPath = (name) => {
        const value = arg(name, false);
        return value ? path.resolve(value) : undefined;
    };
    process.stdout.write(
        generateRelease({
            releaseKind,
            root,
            output: optionalPath('--output'),
            imageArchive: path.resolve(arg('--image-archive')),
            imageId: arg('--image-id'),
            hermesArchive: path.resolve(arg('--hermes-archive')),
            backupPair: path.resolve(arg('--backup-pair')),
            schemaVersion: arg('--schema-version'),
            previousManifest: optionalPath('--previous-manifest'),
            previousImageArchive: optionalPath('--previous-image-archive'),
            previousHermesArchive: optionalPath('--previous-hermes-archive'),
            previousBackupPair: optionalPath('--previous-backup-pair'),
        }) + '\n'
    );
}
module.exports = {
    generateRelease,
    inspectDockerArchive,
    inspectHermesArchive,
    inspectBackupPair,
    sha256File,
    filesUnder,
    treeHash,
    appArtifact,
    hermesArtifact,
    loadPrevious,
};
if (require.main === module) {
    try {
        main();
    } catch (error) {
        console.error(error.message);
        process.exit(1);
    }
}
