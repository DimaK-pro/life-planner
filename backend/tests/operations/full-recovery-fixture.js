'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const exec = promisify(execFile);
const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');
async function write(file, value, mode = 0o600) {
    const handle = await fsp.open(file, 'wx', mode);
    try {
        await handle.writeFile(value);
        await handle.sync();
    } finally {
        await handle.close();
    }
    const parent = await fsp.open(
        path.dirname(file),
        fs.constants.O_RDONLY |
            fs.constants.O_DIRECTORY |
            fs.constants.O_NOFOLLOW
    );
    try {
        await parent.sync();
    } finally {
        await parent.close();
    }
}
async function copy(source, destination, mode = 0o600) {
    await fsp.copyFile(source, destination, fs.constants.COPYFILE_EXCL);
    await fsp.chmod(destination, mode);
}
async function json(file) {
    return JSON.parse(await fsp.readFile(file, 'utf8'));
}
function marker({
    id,
    commit,
    imageId,
    schemaVersion,
    session,
    tree,
    image,
    hermes,
    release,
    runtime,
}) {
    return {
        schema: 'life-planner-instance-generation-v1',
        generation_id: id,
        app_commit: commit,
        image_id: imageId,
        schema_version: schemaVersion,
        session_fingerprint: sha(session),
        tree_digest: tree,
        release_manifest_sha256: release,
        image_archive_sha256: image,
        hermes_archive_sha256: hermes.archive,
        hermes_tree_digest: hermes.tree,
        runtime_config_digest: runtime,
    };
}
async function installRuntime(
    directory,
    {
        session,
        encryption,
        subscription,
        vapidPrivate,
        vapidPublic,
        vapidSubject,
        releaseManifest,
        imageArchive,
        hermesArchive,
    }
) {
    const runtime = path.join(directory, 'runtime');
    await fsp.mkdir(runtime, { mode: 0o700 });
    const files = {
        'session.secret': session,
        'encryption.key': encryption,
        'subscription.key': subscription,
        'vapid.private': vapidPrivate,
        'vapid.public': vapidPublic,
        'vapid.subject': vapidSubject,
        'release-manifest.json': releaseManifest,
        'life-planner.tar': imageArchive,
        'hermes-life-planner.tar': hermesArchive,
    };
    for (const [name, source] of Object.entries(files))
        await copy(source, path.join(runtime, name));
    const rows = [];
    for (const name of [
        'encryption.key',
        'session.secret',
        'subscription.key',
        'vapid.private',
        'vapid.public',
        'vapid.subject',
    ])
        rows.push(
            `${name}:${sha(await fsp.readFile(path.join(runtime, name)))}`
        );
    return sha(Buffer.from(`${rows.sort().join('\n')}\n`));
}
async function create({ repo, dnsSwapAddress, rootParent }) {
    const f = await require('./pair-fixture').createVerifiedPair({
            parent: rootParent,
        }),
        root = f.home,
        sourceRoot = path.join(root, 'recovery-source'),
        runtimeSource = path.join(sourceRoot, 'runtime'),
        remote = path.join(root, 'remote-host'),
        downloadRoot = path.join(root, 'recovery-downloaded'),
        opened = path.join(root, 'recovery-opened'),
        retention = path.join(root, 'recovery-retention'),
        live = path.join(root, 'live-instance'),
        secrets = path.join(root, 'secrets');
    const scripts = {
            seal: path.join(repo, 'scripts/life-planner/seal-recovery-set.js'),
            transfer: path.join(repo, 'scripts/life-planner/offhost-sftp.sh'),
            verify: path.join(repo, 'scripts/life-planner/verify-backup.sh'),
            restore: path.join(
                repo,
                'scripts/life-planner/restore-instance.sh'
            ),
        },
        fakeSftp = path.join(repo, 'backend/tests/operations/fake-sftp.js');
    await fsp.chmod(fakeSftp, 0o755);
    await fsp.mkdir(sourceRoot, { mode: 0o700 });
    await write(
        path.join(sourceRoot, '.life-planner-recovery-source'),
        'life-planner-recovery-source-v1\n',
        0o600
    );
    await write(
        path.join(sourceRoot, '.life-planner-backup-root'),
        'life-planner-backup-root-v3\n',
        0o600
    );
    await fsp.cp(
        path.join(f.backupRoot, 'pair'),
        path.join(sourceRoot, 'backup-pair'),
        { recursive: true, errorOnExist: true, force: false }
    );
    await fsp.mkdir(runtimeSource, { mode: 0o700 });
    await fsp.mkdir(retention, { mode: 0o700 });
    await write(
        path.join(retention, '.life-planner-backup-root'),
        'life-planner-backup-root-v3\n',
        0o600
    );
    await fsp.mkdir(secrets, { mode: 0o700 });
    await fsp.mkdir(live, { mode: 0o700 });
    await copy(f.db, path.join(live, 'database.sqlite3'));
    await fsp.cp(f.uploads, path.join(live, 'uploads'), {
        recursive: true,
        errorOnExist: true,
        force: false,
    });
    await copy(f.lease, path.join(root, 'life-planner-writer.lease'));
    const backupManifest = await json(
            path.join(sourceRoot, 'backup-pair/manifest.json')
        ),
        image = Buffer.from('fixture-image-archive-v1'),
        hermes = Buffer.from('fixture-hermes-archive-v1'),
        imageArchive = path.join(runtimeSource, 'life-planner.tar'),
        hermesArchive = path.join(runtimeSource, 'hermes-life-planner.tar'),
        imageId = `sha256:${sha(image)}`,
        releaseManifest = path.join(runtimeSource, 'release-manifest.json'),
        release = {
            schema: 'life-planner-local-release-v2',
            app: {
                commit: backupManifest.app_commit,
                local_image_id: imageId,
                schema_version: backupManifest.schema_version,
                docker_archive_sha256: sha(image),
            },
            hermes: {
                bundle_archive_sha256: sha(hermes),
                bundle_tree_sha256: sha('fixture-hermes-tree'),
            },
            backup: { tree_digest: backupManifest.tree_digest },
        };
    await write(imageArchive, image);
    await write(hermesArchive, hermes);
    await write(releaseManifest, `${JSON.stringify(release)}\n`);
    const secretNames = [
        'session.secret',
        'encryption.key',
        'subscription.key',
        'vapid.private',
        'vapid.public',
        'vapid.subject',
    ];
    for (const [source, name] of [
        [f.session, 'session.secret'],
        [f.encryption, 'encryption.key'],
        [f.key, 'subscription.key'],
        [f.vapidPrivate, 'vapid.private'],
        [f.vapid, 'vapid.public'],
        [f.vapidSubject, 'vapid.subject'],
    ])
        await copy(source, path.join(sourceRoot, name));
    const liveRelease = path.join(secrets, 'live-release.json'),
        liveImage = path.join(secrets, 'live-image.tar'),
        liveHermes = path.join(secrets, 'live-hermes.tar'),
        liveSession = path.join(secrets, 'live-session');
    await write(liveImage, Buffer.from('live-image'));
    await write(liveHermes, Buffer.from('live-hermes'));
    await write(liveRelease, '{}\n');
    await write(liveSession, 'printable-live-session-secret-0000000000000001');
    const runtimeDigest = await installRuntime(live, {
        session: liveSession,
        encryption: f.encryption,
        subscription: f.key,
        vapidPrivate: f.vapidPrivate,
        vapidPublic: f.vapid,
        vapidSubject: f.vapidSubject,
        releaseManifest: liveRelease,
        imageArchive: liveImage,
        hermesArchive: liveHermes,
    });
    const old = marker({
            id: 'current-fixture',
            commit: '2'.repeat(40),
            imageId: `sha256:${sha('live-image-id')}`,
            schemaVersion: backupManifest.schema_version,
            session: await fsp.readFile(liveSession),
            tree: sha('live-tree'),
            image: sha(await fsp.readFile(liveImage)),
            hermes: {
                archive: sha(await fsp.readFile(liveHermes)),
                tree: sha('live-hermes-tree'),
            },
            release: sha(await fsp.readFile(liveRelease)),
            runtime: runtimeDigest,
        }),
        selection = {
            schema: 'life-planner-runtime-selection-v1',
            app_commit: old.app_commit,
            image_id: old.image_id,
            release_manifest_sha256: old.release_manifest_sha256,
            image_archive_sha256: old.image_archive_sha256,
            hermes_archive_sha256: old.hermes_archive_sha256,
            hermes_tree_digest: old.hermes_tree_digest,
        };
    await write(
        path.join(live, 'runtime/selection.json'),
        `${JSON.stringify(selection)}\n`
    );
    await write(
        path.join(live, '.life-planner-instance.json'),
        `${JSON.stringify(old)}\n`
    );
    const kek = path.join(secrets, 'recovery-kek'),
        knownHosts = path.join(secrets, 'known-hosts'),
        identity = path.join(secrets, 'identity'),
        addresses = path.join(secrets, 'expected-addresses'),
        hostAddresses = path.join(secrets, 'host-addresses');
    await write(kek, crypto.randomBytes(32));
    await write(identity, 'fixture-only\n');
    await write(
        knownHosts,
        'recovery-fixture.invalid ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEQ2IyY49m4QYGGDkrQouco8lJubMAoIx2eb5WE7Au7D\n'
    );
    await write(addresses, '127.0.0.1\n');
    await write(hostAddresses, '192.0.2.10\n');
    await fsp.mkdir(path.join(remote, 'sets', '.incoming'), {
        recursive: true,
    });
    const env = {
            ...process.env,
            NODE_ENV: 'test',
            LIFE_PLANNER_ALLOW_TEST_OFFHOST: '1',
            LIFE_PLANNER_TEST_OFFHOST_ADDRESSES: '127.0.0.1',
            LIFE_PLANNER_FAKE_SFTP_ROOT: remote,
            ...(dnsSwapAddress
                ? { LIFE_PLANNER_FAKE_SFTP_DNS_SWAP: dnsSwapAddress }
                : {}),
        },
        trust = [
            '--host',
            'recovery-fixture.invalid',
            '--port',
            '22',
            '--user',
            'backup',
            '--remote-root',
            '/sets',
            '--set-id',
            'fixture-set',
            '--known-hosts',
            knownHosts,
            '--identity-file',
            identity,
            '--expected-addresses-file',
            addresses,
            '--host-addresses-file',
            hostAddresses,
        ];
    let verified = false,
        newSession = null;
    async function publish() {
        const escrow = path.join(sourceRoot, 'secret-escrow.json'),
            receipt = path.join(sourceRoot, 'recovery-set.json');
        await exec(
            'node',
            [
                scripts.seal,
                'seal',
                '--pair-manifest',
                path.join(sourceRoot, 'backup-pair/manifest.json'),
                '--kek-file',
                kek,
                '--session-secret-file',
                path.join(sourceRoot, 'session.secret'),
                '--encryption-key-file',
                path.join(sourceRoot, 'encryption.key'),
                '--vapid-private-key-file',
                path.join(sourceRoot, 'vapid.private'),
                '--vapid-public-key-file',
                path.join(sourceRoot, 'vapid.public'),
                '--vapid-subject-file',
                path.join(sourceRoot, 'vapid.subject'),
                '--subscription-key-file',
                path.join(sourceRoot, 'subscription.key'),
                '--output',
                escrow,
                '--receipt-output',
                receipt,
            ],
            { cwd: repo }
        );
        return JSON.parse(
            (
                await exec(
                    scripts.transfer,
                    [
                        'publish',
                        '--pair',
                        path.join(sourceRoot, 'backup-pair'),
                        '--runtime',
                        runtimeSource,
                        '--escrow',
                        escrow,
                        '--receipt',
                        receipt,
                        ...trust,
                    ],
                    { cwd: repo, env }
                )
            ).stdout
        );
    }
    async function destroyLocalSourceSet() {
        const stat = await fsp.lstat(sourceRoot);
        if (
            !stat.isDirectory() ||
            stat.isSymbolicLink() ||
            (await fsp.readFile(
                path.join(sourceRoot, '.life-planner-recovery-source'),
                'utf8'
            )) !== 'life-planner-recovery-source-v1\n'
        )
            throw new Error('FIXTURE_SOURCE_DELETE_AUTHORITY');
        await fsp.rm(sourceRoot, { recursive: true });
    }
    async function fetch() {
        const receipt = JSON.parse(
            (
                await exec(
                    scripts.transfer,
                    ['fetch', '--destination', downloadRoot, ...trust],
                    { cwd: repo, env }
                )
            ).stdout
        );
        return {
            root: downloadRoot,
            pair: path.join(downloadRoot, 'backup-pair'),
            runtime: path.join(downloadRoot, 'runtime'),
            escrow: path.join(downloadRoot, 'secret-escrow.json'),
            receipt,
        };
    }
    async function verifyDownloaded(set) {
        if (
            await fsp.stat(sourceRoot).then(
                () => true,
                () => false
            )
        )
            throw new Error('FIXTURE_LOCAL_SOURCE_STILL_PRESENT');
        const recovery = await json(path.join(set.root, 'recovery-set.json'));
        if (sha(await fsp.readFile(set.escrow)) !== recovery.escrow_sha256)
            throw new Error('FIXTURE_ESCROW_DIGEST');
        await exec(
            'node',
            [
                scripts.seal,
                'open',
                '--pair-manifest',
                path.join(set.pair, 'manifest.json'),
                '--kek-file',
                kek,
                '--envelope',
                set.escrow,
                '--output-dir',
                opened,
            ],
            { cwd: repo }
        );
        await exec(
            scripts.verify,
            [
                '--operations-root',
                root,
                '--backup-root',
                set.root,
                '--backup-name',
                'backup-pair',
                '--session-secret-file',
                path.join(opened, 'escrow-session-secret'),
                '--encryption-key-file',
                path.join(opened, 'encryption-key'),
                '--subscription-key-file',
                path.join(opened, 'subscription-key'),
                '--vapid-private-key-file',
                path.join(opened, 'vapid-private'),
                '--vapid-public-key-file',
                path.join(opened, 'vapid-public'),
                '--vapid-subject-file',
                path.join(opened, 'vapid-subject'),
                '--expected-app-commit',
                backupManifest.app_commit,
                '--expected-schema-version',
                backupManifest.schema_version,
                '--expected-sqlite-version',
                backupManifest.sqlite_version,
            ],
            { cwd: repo }
        );
        verified = true;
    }
    async function prepare(id) {
        if (!verified) throw new Error('FIXTURE_DOWNLOADED_NOT_VERIFIED');
        newSession = path.join(secrets, `new-session-${id}`);
        await write(newSession, crypto.randomBytes(48).toString('base64url'));
        await exec(
            scripts.restore,
            [
                'prepare',
                '--operations-root',
                root,
                '--restore-id',
                id,
                '--target-backup-root',
                downloadRoot,
                '--target-backup-name',
                'backup-pair',
                '--target-session-secret-file',
                path.join(opened, 'escrow-session-secret'),
                '--target-encryption-key-file',
                path.join(opened, 'encryption-key'),
                '--target-subscription-key-file',
                path.join(opened, 'subscription-key'),
                '--target-vapid-private-key-file',
                path.join(opened, 'vapid-private'),
                '--target-vapid-public-key-file',
                path.join(opened, 'vapid-public'),
                '--target-vapid-subject-file',
                path.join(opened, 'vapid-subject'),
                '--target-app-commit',
                backupManifest.app_commit,
                '--target-release-manifest',
                path.join(downloadRoot, 'runtime/release-manifest.json'),
                '--target-image-archive',
                path.join(downloadRoot, 'runtime/life-planner.tar'),
                '--target-image-id',
                imageId,
                '--target-hermes-archive',
                path.join(downloadRoot, 'runtime/hermes-life-planner.tar'),
                '--target-schema-version',
                backupManifest.schema_version,
                '--target-sqlite-version',
                backupManifest.sqlite_version,
                '--new-session-secret-file',
                newSession,
                '--new-subscription-key-file',
                f.key,
                '--new-vapid-private-key-file',
                f.vapidPrivate,
                '--new-vapid-public-key-file',
                f.vapid,
                '--new-vapid-subject-file',
                f.vapidSubject,
            ],
            { cwd: repo }
        );
    }
    async function phase() {
        return (await json(path.join(root, 'restore-journal.json'))).phase;
    }
    async function archivedPhase(id) {
        const value = await json(path.join(retention, 'last-restore.json'));
        if (value.restore_id !== id) throw new Error('FIXTURE_RESTORE_ID');
        return value.phase;
    }
    async function abortStage(id, { killPoint } = {}) {
        await exec(
            scripts.restore,
            [
                'recover',
                '--operations-root',
                root,
                '--restore-id',
                id,
                '--decision',
                'abort-stage',
            ],
            {
                cwd: repo,
                env: {
                    ...process.env,
                    NODE_ENV: 'test',
                    LIFE_PLANNER_RECOVERY_KILL_POINT: killPoint || '',
                },
            }
        );
    }
    async function installJournalOnlyStageReceipt(id) {
        const journal = await json(path.join(root, 'restore-journal.json')),
            stage = path.join(root, `restore-staged-${id}`),
            value = {
                schema: 'life-planner-stage-acceptance-v1',
                restore_id: id,
                app_commit: journal.target_app_commit,
                image_id: journal.target_image_id,
                migrations: 'passed',
                readiness: 'passed',
                planner_get_preview_apply: 'passed',
                hermes_read: 'passed',
                finalization: 'passed',
            };
        await fsp.unlink(path.join(stage, 'finalize-restored-instance.json'));
        await write(
            path.join(stage, 'stage-acceptance.json'),
            `${JSON.stringify(value)}\n`
        );
    }
    async function activate(
        id,
        { killPoint, allowTestNonAtomicExchange = false } = {}
    ) {
        await exec(
            scripts.restore,
            ['activate', '--operations-root', root, '--restore-id', id],
            {
                cwd: repo,
                env: {
                    ...process.env,
                    NODE_ENV: 'test',
                    LIFE_PLANNER_RECOVERY_KILL_POINT: killPoint || '',
                    LIFE_PLANNER_ALLOW_TEST_NONATOMIC_EXCHANGE:
                        allowTestNonAtomicExchange ? '1' : '',
                },
            }
        );
    }
    async function recoverPromote(id) {
        await exec(
            scripts.restore,
            [
                'recover',
                '--operations-root',
                root,
                '--restore-id',
                id,
                '--decision',
                'promote',
            ],
            { cwd: repo }
        );
    }
    async function recoverRollback(
        id,
        { allowTestNonAtomicExchange = false } = {}
    ) {
        await exec(
            scripts.restore,
            [
                'recover',
                '--operations-root',
                root,
                '--restore-id',
                id,
                '--decision',
                'rollback',
            ],
            {
                cwd: repo,
                env: {
                    ...process.env,
                    NODE_ENV: 'test',
                    LIFE_PLANNER_ALLOW_TEST_NONATOMIC_EXCHANGE:
                        allowTestNonAtomicExchange ? '1' : '',
                },
            }
        );
    }
    async function installJournalOnlyPostReceipt(id) {
        const journal = await json(path.join(root, 'restore-journal.json')),
            value = {
                schema: 'life-planner-post-promote-v1',
                restore_id: id,
                app_commit: journal.target_app_commit,
                image_id: journal.target_image_id,
                old_session: 'denied-http',
                old_api_token: 'denied-http-mcp',
                hermes_token: 'issued-by-owner-and-three-tools-passed',
                planner_smoke: 'get-preview-apply-passed',
                push: journal.push_reenrollment_required
                    ? 'reenrollment-required'
                    : 'tested',
            };
        await write(
            path.join(root, `restore-post-promote-${id}.json`),
            `${JSON.stringify(value)}\n`
        );
    }
    async function installJournalOnlyRollbackReceipt(id) {
        const journal = await json(path.join(root, 'restore-journal.json')),
            value = {
                schema: 'life-planner-post-rollback-v1',
                restore_id: id,
                app_commit: journal.old_app_commit,
                image_id: journal.old_image_id,
                session: 'original-accepted',
                planner_smoke: 'get-preview-apply-passed',
                readiness: 'passed',
            };
        await write(
            path.join(root, `restore-post-rollback-${id}.json`),
            `${JSON.stringify(value)}\n`
        );
    }
    async function commit(id, { killPoint } = {}) {
        await exec(
            scripts.restore,
            ['commit', '--operations-root', root, '--restore-id', id],
            {
                cwd: repo,
                env: {
                    ...process.env,
                    NODE_ENV: 'test',
                    LIFE_PLANNER_RECOVERY_KILL_POINT: killPoint || '',
                },
            }
        );
    }
    async function closeRollback(id, { killPoint } = {}) {
        await exec(
            scripts.restore,
            ['close-rollback', '--operations-root', root, '--restore-id', id],
            {
                cwd: repo,
                env: {
                    ...process.env,
                    NODE_ENV: 'test',
                    LIFE_PLANNER_RECOVERY_KILL_POINT: killPoint || '',
                },
            }
        );
    }
    return {
        root,
        live,
        remoteSet: path.join(remote, 'sets', 'fixture-set'),
        downloadRoot,
        sourceRoot,
        secretNames,
        publish,
        destroyLocalSourceSet,
        fetch,
        verifyDownloaded,
        prepare,
        phase,
        archivedPhase,
        abortStage,
        installJournalOnlyStageReceipt,
        activate,
        recoverPromote,
        recoverRollback,
        installJournalOnlyPostReceipt,
        installJournalOnlyRollbackReceipt,
        commit,
        closeRollback,
    };
}
module.exports = { create };
