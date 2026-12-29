'use strict';
const crypto = require('node:crypto'),
    fs = require('node:fs'),
    path = require('node:path');
const RO =
        fs.constants.O_RDONLY |
        fs.constants.O_NONBLOCK |
        fs.constants.O_NOFOLLOW,
    DIR =
        fs.constants.O_RDONLY |
        fs.constants.O_DIRECTORY |
        fs.constants.O_NOFOLLOW;
const SHA = /^[0-9a-f]{64}$/,
    COMMIT = /^[0-9a-f]{40}$/,
    IMAGE = /^sha256:[0-9a-f]{64}$/,
    NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const MARKER_KEYS = [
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
const SELECTION_KEYS = [
    'app_commit',
    'hermes_archive_sha256',
    'hermes_tree_digest',
    'image_archive_sha256',
    'image_id',
    'release_manifest_sha256',
    'schema',
];
const exact = (value, keys) =>
        value &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        JSON.stringify(Object.keys(value).sort()) ===
            JSON.stringify([...keys].sort()),
    sha = (value) => crypto.createHash('sha256').update(value).digest('hex');
function printableSession(value) {
    if (
        value.length < 32 ||
        value.length > 1024 ||
        [...value].some((byte) => byte < 0x20 || byte > 0x7e)
    )
        throw new Error('GENERATION_SESSION_SECRET_TEXT');
    return value.toString('ascii');
}
function name(value) {
    if (
        typeof value !== 'string' ||
        value.includes('/') ||
        value === '.' ||
        value === '..' ||
        value.includes('\0')
    )
        throw new Error('GENERATION_CHILD_NAME');
    return value;
}
function stable(left, right) {
    return (
        left.dev === right.dev &&
        left.ino === right.ino &&
        left.mode === right.mode &&
        left.size === right.size &&
        left.mtimeMs === right.mtimeMs &&
        left.ctimeMs === right.ctimeMs
    );
}
function childPath(directory, child) {
    return `/proc/self/fd/${directory.fd}/${name(child)}`;
}
function openDirectory(directory) {
    const before = fs.lstatSync(directory);
    if (!before.isDirectory() || before.isSymbolicLink())
        throw new Error('GENERATION_DIRECTORY_TYPE');
    const fd = fs.openSync(directory, DIR),
        opened = fs.fstatSync(fd);
    if (opened.dev !== before.dev || opened.ino !== before.ino) {
        fs.closeSync(fd);
        throw new Error('GENERATION_DIRECTORY_CHANGED');
    }
    return { fd, path: directory, stat: opened };
}
function openChildDirectory(parent, child) {
    const file = childPath(parent, child),
        fd = fs.openSync(file, DIR);
    try {
        const opened = fs.fstatSync(fd),
            current = fs.lstatSync(file);
        if (
            !opened.isDirectory() ||
            !current.isDirectory() ||
            current.isSymbolicLink() ||
            opened.dev !== current.dev ||
            opened.ino !== current.ino
        )
            throw new Error(`GENERATION_DIRECTORY_CHANGED:${child}`);
        return {
            fd,
            path: path.join(parent.path, child),
            stat: opened,
            parent,
            name: child,
        };
    } catch (error) {
        fs.closeSync(fd);
        throw error;
    }
}
function readChild(directory, child, limit = 2 * 1024 * 1024 * 1024) {
    const file = childPath(directory, child),
        fd = fs.openSync(file, RO);
    try {
        const opened = fs.fstatSync(fd);
        if (!opened.isFile() || opened.size < 1 || opened.size > limit)
            throw new Error(`GENERATION_FILE_TYPE:${child}`);
        const value = fs.readFileSync(fd),
            closed = fs.fstatSync(fd),
            current = fs.lstatSync(file);
        if (
            value.length !== opened.size ||
            !stable(opened, closed) ||
            !stable(opened, current) ||
            !current.isFile() ||
            current.isSymbolicLink()
        )
            throw new Error(`GENERATION_FILE_CHANGED:${child}`);
        return { value, stat: opened };
    } finally {
        fs.closeSync(fd);
    }
}
function optionalChild(directory, child, limit) {
    try {
        return readChild(directory, child, limit);
    } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
    }
}
function jsonChild(directory, name, keys) {
    const value = JSON.parse(
        readChild(directory, name, 1024 * 1024).value.toString('utf8')
    );
    if (!exact(value, keys)) throw new Error(`GENERATION_JSON_SCHEMA:${name}`);
    return value;
}
function openVerifiedGeneration({
    operationsRoot,
    child = 'live-instance',
    expectedImageId = null,
}) {
    const root = fs.realpathSync(operationsRoot);
    if (
        child !== 'live-instance' &&
        !/^restore-staged-[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(child)
    )
        throw new Error('GENERATION_CHILD');
    const rootDirectory = openDirectory(root);
    let generationDirectory, runtime;
    try {
        generationDirectory = openChildDirectory(rootDirectory, child);
        const marker = jsonChild(
            generationDirectory,
            '.life-planner-instance.json',
            MARKER_KEYS
        );
        if (
            marker.schema !== 'life-planner-instance-generation-v1' ||
            !NAME.test(marker.generation_id) ||
            !COMMIT.test(marker.app_commit) ||
            !/^[0-9]{14}$/.test(marker.schema_version) ||
            !IMAGE.test(marker.image_id) ||
            ![
                marker.session_fingerprint,
                marker.tree_digest,
                marker.release_manifest_sha256,
                marker.image_archive_sha256,
                marker.hermes_archive_sha256,
                marker.hermes_tree_digest,
                marker.runtime_config_digest,
            ].every((value) => SHA.test(value))
        )
            throw new Error('GENERATION_MARKER');
        if (expectedImageId !== null && marker.image_id !== expectedImageId)
            throw new Error('GENERATION_IMAGE_ID');
        runtime = openChildDirectory(generationDirectory, 'runtime');
        const selection = jsonChild(runtime, 'selection.json', SELECTION_KEYS);
        if (
            selection.schema !== 'life-planner-runtime-selection-v1' ||
            selection.app_commit !== marker.app_commit ||
            selection.image_id !== marker.image_id ||
            selection.release_manifest_sha256 !==
                marker.release_manifest_sha256 ||
            selection.image_archive_sha256 !== marker.image_archive_sha256 ||
            selection.hermes_archive_sha256 !== marker.hermes_archive_sha256 ||
            selection.hermes_tree_digest !== marker.hermes_tree_digest
        )
            throw new Error('GENERATION_SELECTION');
        const artifacts = [
            ['release-manifest.json', marker.release_manifest_sha256],
            ['life-planner.tar', marker.image_archive_sha256],
            ['hermes-life-planner.tar', marker.hermes_archive_sha256],
        ];
        for (const [artifact, expected] of artifacts)
            if (sha(readChild(runtime, artifact).value) !== expected)
                throw new Error(`GENERATION_ARTIFACT_DIGEST:${artifact}`);
        const encryption = optionalChild(
                runtime,
                'encryption.key',
                1024 * 1024
            ),
            legacy = optionalChild(runtime, 'secret.key', 1024 * 1024);
        if (Boolean(encryption) === Boolean(legacy))
            throw new Error('GENERATION_CALDAV_SOURCE');
        const values = new Map(),
            secretNames = [
                'session.secret',
                'subscription.key',
                'vapid.private',
                'vapid.public',
                'vapid.subject',
            ];
        for (const secret of secretNames)
            values.set(secret, readChild(runtime, secret, 1024 * 1024).value);
        values.set(
            encryption ? 'encryption.key' : 'secret.key',
            (encryption || legacy).value
        );
        const rows = [];
        for (const [secret, value] of values) {
            if (!value.length)
                throw new Error(`GENERATION_SECRET_EMPTY:${secret}`);
            rows.push(`${secret}:${sha(value)}`);
        }
        rows.sort();
        printableSession(values.get('session.secret'));
        if (values.get('subscription.key').length !== 32)
            throw new Error('GENERATION_SUBSCRIPTION_KEY_BYTES');
        if (
            sha(Buffer.from(rows.join('\n') + '\n')) !==
                marker.runtime_config_digest ||
            sha(values.get('session.secret')) !== marker.session_fingerprint
        )
            throw new Error('GENERATION_RUNTIME_DIGEST');
        const current = fs.lstatSync(childPath(rootDirectory, child));
        if (
            current.dev !== generationDirectory.stat.dev ||
            current.ino !== generationDirectory.stat.ino
        )
            throw new Error('GENERATION_DIRECTORY_CHANGED');
        const runtimeBytes = Object.freeze(
            Object.fromEntries(
                [...values].map(([name, value]) => [
                    name,
                    value.toString('base64'),
                ])
            )
        );
        return {
            rootDirectory,
            generationDirectory,
            runtime,
            runtimeBytes,
            marker: Object.freeze({
                ...marker,
                child,
                caldav_source: encryption ? 'ENCRYPTION_KEY' : 'SECRET_KEY',
            }),
        };
    } catch (error) {
        if (runtime) fs.closeSync(runtime.fd);
        if (generationDirectory) fs.closeSync(generationDirectory.fd);
        fs.closeSync(rootDirectory.fd);
        throw error;
    }
}
function verifyLiveGeneration(options) {
    const opened = openVerifiedGeneration(options);
    try {
        return opened.marker;
    } finally {
        fs.closeSync(opened.runtime.fd);
        fs.closeSync(opened.generationDirectory.fd);
        fs.closeSync(opened.rootDirectory.fd);
    }
}
module.exports = {
    verifyLiveGeneration,
    openVerifiedGeneration,
    readChild,
    optionalChild,
    openDirectory,
    openChildDirectory,
    printableSession,
    MARKER_KEYS,
    SELECTION_KEYS,
};
