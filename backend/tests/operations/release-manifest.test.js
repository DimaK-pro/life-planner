const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const {
    generateRelease,
    inspectDockerArchive,
    inspectBackupPair,
} = require('../../../scripts/life-planner/generate-release');
const {
    validateRelease,
    verifyLocalBindings,
    verifyArtifactBindings,
} = require('../../../scripts/life-planner/verify-release');
const {
    parseMcpHttpResponse,
    decodeToolResult,
} = require('../../../scripts/life-planner/release-smoke');
const {
    parseMcpHttpResponse: parseRecoveryMcpHttpResponse,
} = require('../../../scripts/life-planner/recovery-smoke');
const {
    validateLoopbackHttp,
} = require('../../../scripts/life-planner/validate-loopback-url');

const commit = (digit) => digit.repeat(40);
const sha = (digit) => digit.repeat(64);
const digest = (value) =>
    crypto.createHash('sha256').update(value).digest('hex');
function tar(root, name, entries) {
    for (const [file, data] of Object.entries(entries)) {
        const target = path.join(root, file);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, data);
    }
    const output = path.join(root, name);
    execFileSync('tar', ['-cf', output, '-C', root, ...Object.keys(entries)]);
    return output;
}
function fixture(digit = '1') {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-release-'));
    fs.mkdirSync(path.join(root, 'integrations/hermes'), { recursive: true });
    fs.writeFileSync(
        path.join(root, 'integrations/hermes/bundle.yaml'),
        'tools: 3\n'
    );
    const config = Buffer.from(
        '{"architecture":"amd64","os":"linux","rootfs":{"type":"layers","diff_ids":[]}}\n'
    );
    const configName = `${digest(config)}.json`;
    const image = tar(root, 'image.tar', {
        'manifest.json': JSON.stringify([
            {
                Config: configName,
                RepoTags: [`life-planner-local:${commit(digit)}`],
                Layers: [],
            },
        ]),
        [configName]: config,
    });
    const hermes = tar(root, 'hermes.tar', {
        'life-planner-hermes/bundle.yaml': 'tools: 3\n',
    });
    const backup = path.join(root, 'backup');
    fs.mkdirSync(path.join(backup, 'uploads'), { recursive: true });
    const database = path.join(backup, 'database.sqlite3');
    execFileSync('sqlite3', [database, 'PRAGMA journal_mode=DELETE; VACUUM;']);
    fs.writeFileSync(path.join(backup, 'uploads/x'), 'x');
    const rows = [
        ['database.sqlite3', digest(fs.readFileSync(database))],
        ['uploads/x', digest('x')],
    ];
    const tree = digest(
        Buffer.concat(
            rows.flatMap(([name, hash]) => [
                Buffer.from(name),
                Buffer.from([0]),
                Buffer.from(hash),
                Buffer.from([0]),
            ])
        )
    );
    fs.writeFileSync(
        path.join(backup, 'SHA256SUMS'),
        rows.map(([name, hash]) => `${hash}  ${name}\n`).join('')
    );
    fs.writeFileSync(
        path.join(backup, 'manifest.json'),
        JSON.stringify({
            schema: 'life-planner-backup-v3',
            app_commit: commit(digit),
            schema_version: '20260901000004',
            sqlite_version: '3.46.1',
            algorithms: {
                files: 'sha256',
                tree: 'sha256-path-nul-digest-nul-v1',
                subscription: 'aes-256-gcm-v1',
                caldav: 'aes-256-gcm-v1',
            },
            tree_digest: tree,
            payload_paths: rows.map(([name]) => name),
            session_fingerprint: sha('2'),
            caldav_key_source: 'ENCRYPTION_KEY',
            caldav_effective_key_fingerprint: sha('3'),
            vapid_private_key_fingerprint: sha('5'),
            vapid_public_key_fingerprint: sha('6'),
            vapid_subject_fingerprint: sha('7'),
            subscription_key_fingerprint: sha('8'),
            source_identity: { database: [1, 2], uploads: [1, 3] },
            writer_stop: {
                lease_id: '00000000-0000-4000-8000-0000000000e7',
                boot_id: '00000000-0000-4000-8000-0000000000e8',
                lease_dev: 1,
                lease_ino: 4,
            },
            wal_checkpoint: { busy: 0, log_frames: 0, checkpointed_frames: 0 },
            subscription_decrypt_probe: 'decrypted-active-subscription',
            caldav_decrypt_probe: 'decrypted-caldav-credential',
        }) + '\n'
    );
    fs.writeFileSync(
        path.join(backup, 'COMPLETE'),
        'life-planner-backup-complete-v3\n'
    );
    return {
        root,
        image,
        imageId: `sha256:${digest(config)}`,
        configName,
        hermes,
        backup,
    };
}
function bootstrap() {
    const f = fixture('6'),
        outputDir = fs.mkdtempSync(
            path.join(os.tmpdir(), 'lp-bootstrap-manifest-')
        );
    const manifest = generateRelease({
        releaseKind: 'bootstrap',
        root: f.root,
        output: path.join(outputDir, `${commit('6')}.json`),
        imageArchive: f.image,
        imageId: f.imageId,
        hermesArchive: f.hermes,
        backupPair: f.backup,
        schemaVersion: '20260901000004',
        generatedAt: '2026-08-31T12:00:00.000Z',
        gitHead: () => commit('6'),
        gitStatus: () => '',
    });
    return {
        ...f,
        manifest,
        value: JSON.parse(fs.readFileSync(manifest, 'utf8')),
    };
}
function update() {
    const f = fixture('1'),
        previous = bootstrap();
    const manifest = generateRelease({
        releaseKind: 'update',
        root: f.root,
        imageArchive: f.image,
        imageId: f.imageId,
        hermesArchive: f.hermes,
        backupPair: f.backup,
        schemaVersion: '20260901000004',
        previousManifest: previous.manifest,
        previousImageArchive: previous.image,
        previousHermesArchive: previous.hermes,
        previousBackupPair: previous.backup,
        generatedAt: '2026-09-01T12:00:00.000Z',
        gitHead: () => commit('1'),
        gitStatus: () => '',
    });
    return {
        ...f,
        manifest,
        previous,
        value: JSON.parse(fs.readFileSync(manifest, 'utf8')),
    };
}

test('Docker archive Config is its content digest filename', () => {
    const f = fixture();
    expect(inspectDockerArchive(f.image, commit('1'))).toEqual({
        imageId: f.imageId,
        configFile: f.configName,
    });
    const bad = tar(f.root, 'bad.tar', {
        'manifest.json': JSON.stringify([
            { Config: 'wrong.json', RepoTags: [], Layers: [] },
        ]),
        'wrong.json': '{}',
    });
    expect(() => inspectDockerArchive(bad)).toThrow(
        'DOCKER_CONFIG_DIGEST_FILENAME_MISMATCH'
    );
    expect(() => inspectDockerArchive(f.image, commit('2'))).toThrow(
        'DOCKER_ARCHIVE_COMMIT_TAG_MISMATCH'
    );
});
test('Docker archive accepts digest-bound OCI blob config paths only', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-release-oci-')),
        config = Buffer.from(
            '{"architecture":"arm64","os":"linux","rootfs":{"type":"layers","diff_ids":[]}}\n'
        ),
        configDigest = digest(config),
        tag = `life-planner-local:${commit('4')}`,
        manifest = (Config) =>
            JSON.stringify([{ Config, RepoTags: [tag], Layers: [] }]),
        imageManifest = Buffer.from(
            JSON.stringify({
                schemaVersion: 2,
                mediaType: 'application/vnd.oci.image.manifest.v1+json',
                config: {
                    mediaType: 'application/vnd.oci.image.config.v1+json',
                    digest: `sha256:${configDigest}`,
                    size: config.length,
                },
                layers: [],
            })
        ),
        imageManifestDigest = digest(imageManifest),
        nestedIndex = Buffer.from(
            JSON.stringify({
                schemaVersion: 2,
                mediaType: 'application/vnd.oci.image.index.v1+json',
                manifests: [
                    {
                        mediaType: 'application/vnd.oci.image.manifest.v1+json',
                        digest: `sha256:${imageManifestDigest}`,
                        size: imageManifest.length,
                    },
                ],
            })
        ),
        nestedIndexDigest = digest(nestedIndex),
        index = JSON.stringify({
            schemaVersion: 2,
            mediaType: 'application/vnd.oci.image.index.v1+json',
            manifests: [
                {
                    mediaType: 'application/vnd.oci.image.index.v1+json',
                    digest: `sha256:${nestedIndexDigest}`,
                    size: nestedIndex.length,
                },
            ],
        });
    const valid = tar(root, 'oci-image.tar', {
        'manifest.json': manifest(`blobs/sha256/${configDigest}`),
        'oci-layout': JSON.stringify({ imageLayoutVersion: '1.0.0' }),
        'index.json': index,
        [`blobs/sha256/${configDigest}`]: config,
        [`blobs/sha256/${imageManifestDigest}`]: imageManifest,
        [`blobs/sha256/${nestedIndexDigest}`]: nestedIndex,
    });
    expect(inspectDockerArchive(valid, commit('4'))).toEqual({
        imageId: `sha256:${nestedIndexDigest}`,
        configFile: `${configDigest}.json`,
    });
    const modernAppManifest = bootstrap().value;
    modernAppManifest.app.local_image_id = `sha256:${nestedIndexDigest}`;
    modernAppManifest.app.docker_config_filename = `${configDigest}.json`;
    expect(validateRelease(modernAppManifest)).toEqual({
        valid: true,
        errors: [],
    });

    const wrongDigest = '0'.repeat(64),
        mismatched = tar(root, 'oci-mismatched.tar', {
            'manifest.json': manifest(`blobs/sha256/${wrongDigest}`),
            [`blobs/sha256/${wrongDigest}`]: config,
        }),
        traversal = tar(root, 'oci-traversal.tar', {
            'manifest.json': manifest('blobs/sha256/../config'),
            'blobs/sha256/config': config,
        });
    expect(() => inspectDockerArchive(mismatched)).toThrow(
        'DOCKER_CONFIG_DIGEST_FILENAME_MISMATCH'
    );
    expect(() => inspectDockerArchive(traversal)).toThrow(
        'INVALID_DOCKER_ARCHIVE'
    );

    const corruptIndex = JSON.parse(index);
    corruptIndex.manifests[0].size += 1;
    const corrupt = tar(root, 'oci-corrupt-index.tar', {
        'manifest.json': manifest(`blobs/sha256/${configDigest}`),
        'oci-layout': JSON.stringify({ imageLayoutVersion: '1.0.0' }),
        'index.json': JSON.stringify(corruptIndex),
        [`blobs/sha256/${configDigest}`]: config,
        [`blobs/sha256/${imageManifestDigest}`]: imageManifest,
        [`blobs/sha256/${nestedIndexDigest}`]: nestedIndex,
    });
    expect(() => inspectDockerArchive(corrupt)).toThrow(
        'DOCKER_DESCRIPTOR_DIGEST_MISMATCH'
    );
});
test('Docker archive accepts a single Docker v2 manifest in an OCI layout', () => {
    const root = fs.mkdtempSync(
            path.join(os.tmpdir(), 'lp-release-docker-v2-')
        ),
        config = Buffer.from(
            '{"architecture":"arm64","os":"linux","rootfs":{"type":"layers","diff_ids":[]}}\n'
        ),
        configDigest = digest(config),
        tag = `life-planner-local:${commit('7')}`,
        imageManifest = Buffer.from(
            JSON.stringify({
                schemaVersion: 2,
                mediaType:
                    'application/vnd.docker.distribution.manifest.v2+json',
                config: {
                    mediaType: 'application/vnd.docker.container.image.v1+json',
                    digest: `sha256:${configDigest}`,
                    size: config.length,
                },
                layers: [],
            })
        ),
        imageManifestDigest = digest(imageManifest),
        archive = tar(root, 'docker-v2-oci-layout.tar', {
            'manifest.json': JSON.stringify([
                {
                    Config: `blobs/sha256/${configDigest}`,
                    RepoTags: [tag],
                    Layers: [],
                },
            ]),
            'oci-layout': JSON.stringify({ imageLayoutVersion: '1.0.0' }),
            'index.json': JSON.stringify({
                schemaVersion: 2,
                mediaType: 'application/vnd.oci.image.index.v1+json',
                manifests: [
                    {
                        mediaType:
                            'application/vnd.docker.distribution.manifest.v2+json',
                        digest: `sha256:${imageManifestDigest}`,
                        size: imageManifest.length,
                    },
                ],
            }),
            [`blobs/sha256/${configDigest}`]: config,
            [`blobs/sha256/${imageManifestDigest}`]: imageManifest,
        });
    expect(inspectDockerArchive(archive, commit('7'))).toEqual({
        imageId: `sha256:${imageManifestDigest}`,
        configFile: `${configDigest}.json`,
    });
});
test('Docker archive rejects partial, repeated, deep, and ambiguous OCI graphs', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-release-oci-bad-')),
        config = Buffer.from(
            '{"architecture":"arm64","os":"linux","rootfs":{"type":"layers","diff_ids":[]}}\n'
        ),
        configDigest = digest(config),
        configPath = `blobs/sha256/${configDigest}`,
        manifest = JSON.stringify([
            {
                Config: configPath,
                RepoTags: [`life-planner-local:${commit('5')}`],
                Layers: [],
            },
        ]),
        descriptor = (mediaType, bytes) => ({
            mediaType,
            digest: `sha256:${digest(bytes)}`,
            size: bytes.length,
        }),
        image = (linkedDigest, marker = '') =>
            Buffer.from(
                JSON.stringify({
                    schemaVersion: 2,
                    mediaType: 'application/vnd.oci.image.manifest.v1+json',
                    config: {
                        mediaType: 'application/vnd.oci.image.config.v1+json',
                        digest: `sha256:${linkedDigest}`,
                        size:
                            linkedDigest === configDigest
                                ? config.length
                                : Buffer.byteLength('other-config'),
                    },
                    layers: [],
                    annotations: { marker },
                })
            ),
        indexBytes = (manifests) =>
            Buffer.from(
                JSON.stringify({
                    schemaVersion: 2,
                    mediaType: 'application/vnd.oci.image.index.v1+json',
                    manifests,
                })
            ),
        archive = (name, top, blobs) =>
            tar(root, name, {
                'manifest.json': manifest,
                'oci-layout': JSON.stringify({ imageLayoutVersion: '1.0.0' }),
                'index.json': JSON.stringify({
                    schemaVersion: 2,
                    mediaType: 'application/vnd.oci.image.index.v1+json',
                    manifests: [top],
                }),
                [configPath]: config,
                ...blobs,
            });

    const partial = tar(root, 'oci-partial.tar', {
        'manifest.json': manifest,
        [configPath]: config,
    });
    expect(() => inspectDockerArchive(partial)).toThrow(
        'INVALID_DOCKER_ARCHIVE'
    );

    const singleImage = image(configDigest, 'single'),
        singleDescriptor = descriptor(
            'application/vnd.oci.image.manifest.v1+json',
            singleImage
        ),
        repeatedIndex = indexBytes([singleDescriptor, singleDescriptor]),
        repeated = archive(
            'oci-repeated.tar',
            descriptor(
                'application/vnd.oci.image.index.v1+json',
                repeatedIndex
            ),
            {
                [`blobs/sha256/${digest(repeatedIndex)}`]: repeatedIndex,
                [`blobs/sha256/${digest(singleImage)}`]: singleImage,
            }
        );
    expect(() => inspectDockerArchive(repeated)).toThrow(
        'INVALID_DOCKER_ARCHIVE'
    );

    const imageA = image(configDigest, 'a'),
        imageB = image(configDigest, 'b'),
        ambiguousIndex = indexBytes([
            descriptor('application/vnd.oci.image.manifest.v1+json', imageA),
            descriptor('application/vnd.oci.image.manifest.v1+json', imageB),
        ]),
        ambiguous = archive(
            'oci-ambiguous.tar',
            descriptor(
                'application/vnd.oci.image.index.v1+json',
                ambiguousIndex
            ),
            {
                [`blobs/sha256/${digest(ambiguousIndex)}`]: ambiguousIndex,
                [`blobs/sha256/${digest(imageA)}`]: imageA,
                [`blobs/sha256/${digest(imageB)}`]: imageB,
            }
        );
    expect(() => inspectDockerArchive(ambiguous)).toThrow(
        'DOCKER_CONFIG_NOT_UNIQUELY_LINKED'
    );

    const otherConfig = Buffer.from('other-config'),
        otherDigest = digest(otherConfig),
        unlinkedImage = image(otherDigest, 'unlinked'),
        unlinked = archive(
            'oci-unlinked.tar',
            descriptor(
                'application/vnd.oci.image.manifest.v1+json',
                unlinkedImage
            ),
            {
                [`blobs/sha256/${digest(unlinkedImage)}`]: unlinkedImage,
                [`blobs/sha256/${otherDigest}`]: otherConfig,
            }
        );
    expect(() => inspectDockerArchive(unlinked)).toThrow(
        'DOCKER_CONFIG_NOT_UNIQUELY_LINKED'
    );

    const deepBlobs = {},
        leaf = image(configDigest, 'deep');
    deepBlobs[`blobs/sha256/${digest(leaf)}`] = leaf;
    let deepDescriptor = descriptor(
        'application/vnd.oci.image.manifest.v1+json',
        leaf
    );
    for (let depth = 0; depth < 10; depth += 1) {
        const wrapper = indexBytes([deepDescriptor]);
        deepBlobs[`blobs/sha256/${digest(wrapper)}`] = wrapper;
        deepDescriptor = descriptor(
            'application/vnd.oci.image.index.v1+json',
            wrapper
        );
    }
    const deep = archive('oci-deep.tar', deepDescriptor, deepBlobs);
    expect(() => inspectDockerArchive(deep)).toThrow('INVALID_DOCKER_ARCHIVE');
});
test.each(['COMPLETE', 'SHA256SUMS', 'manifest.json', 'database.sqlite3'])(
    'backup inspector rejects a symlink or FIFO in %s without blocking',
    (role) => {
        const symlinkFixture = fixture(),
            target = path.join(symlinkFixture.backup, role),
            outside = path.join(symlinkFixture.root, 'outside');
        fs.writeFileSync(outside, 'outside');
        fs.unlinkSync(target);
        fs.symlinkSync(outside, target);
        expect(() => inspectBackupPair(symlinkFixture.backup)).toThrow();
        const fifoFixture = fixture(),
            fifo = path.join(fifoFixture.backup, role);
        fs.unlinkSync(fifo);
        execFileSync('mkfifo', [fifo]);
        expect(() => inspectBackupPair(fifoFixture.backup)).toThrow();
    }
);
test('backup inspector rejects pair and uploads symlinks before walking them', () => {
    const f = fixture(),
        outside = path.join(f.root, 'outside-pair');
    fs.mkdirSync(outside);
    expect(() => inspectBackupPair(path.join(f.root, 'missing'))).toThrow();
    const realUploads = path.join(f.backup, 'uploads-real');
    fs.renameSync(path.join(f.backup, 'uploads'), realUploads);
    fs.symlinkSync(realUploads, path.join(f.backup, 'uploads'));
    expect(() => inspectBackupPair(f.backup)).toThrow();
});
test('clean-install bootstrap is closed and all four artifacts recompute', () => {
    const b = bootstrap();
    expect(validateRelease(b.value)).toEqual({ valid: true, errors: [] });
    expect(b.value).toMatchObject({
        release_kind: 'bootstrap',
        previous_release: null,
        rollback: null,
    });
    expect(() =>
        verifyArtifactBindings({
            file: b.manifest,
            root: b.root,
            imageArchive: b.image,
            hermesArchive: b.hermes,
            backupPair: b.backup,
        })
    ).not.toThrow();
    const tamperedDir = fs.mkdtempSync(
            path.join(os.tmpdir(), 'lp-bootstrap-image-id-')
        ),
        tampered = path.join(tamperedDir, `${b.value.app.commit}.json`),
        tamperedValue = {
            ...b.value,
            app: {
                ...b.value.app,
                local_image_id: `sha256:${'f'.repeat(64)}`,
            },
        };
    expect(validateRelease(tamperedValue)).toEqual({
        valid: true,
        errors: [],
    });
    fs.writeFileSync(tampered, `${JSON.stringify(tamperedValue)}\n`);
    expect(() =>
        verifyArtifactBindings({
            file: tampered,
            root: b.root,
            imageArchive: b.image,
            hermesArchive: b.hermes,
            backupPair: b.backup,
        })
    ).toThrow('CURRENT_IMAGE_MISMATCH');
});
test('update binds the bootstrap manifest plus previous image, Hermes, backup, and rollback', () => {
    const u = update();
    expect(validateRelease(u.value)).toEqual({ valid: true, errors: [] });
    expect(u.value.previous_release.app.commit).toBe(commit('6'));
    expect(u.value.previous_release.manifest_sha256).toBe(
        digest(fs.readFileSync(u.previous.manifest))
    );
    expect(u.value.rollback).toEqual({
        target_app_commit: commit('6'),
        target_schema_version: '20260901000004',
        target_backup_tree_digest: u.previous.value.backup.tree_digest,
        whole_pair_restore_required: true,
    });
    expect(() =>
        verifyArtifactBindings({
            file: u.manifest,
            root: u.root,
            imageArchive: u.image,
            hermesArchive: u.hermes,
            backupPair: u.backup,
            previousManifest: u.previous.manifest,
            previousImageArchive: u.previous.image,
            previousHermesArchive: u.previous.hermes,
            previousBackupPair: u.previous.backup,
        })
    ).not.toThrow();
});
test('verify-release CLI exports its contract before following previous artifacts', () => {
    const u = update(),
        result = spawnSync(
            process.execPath,
            [
                path.resolve(
                    __dirname,
                    '../../../scripts/life-planner/verify-release.js'
                ),
                '--artifacts-only',
                '--repo-root',
                u.root,
                '--manifest',
                u.manifest,
                '--image-archive',
                u.image,
                '--hermes-archive',
                u.hermes,
                '--backup-pair',
                u.backup,
                '--previous-manifest',
                u.previous.manifest,
                '--previous-image-archive',
                u.previous.image,
                '--previous-hermes-archive',
                u.previous.hermes,
                '--previous-backup-pair',
                u.previous.backup,
            ],
            { encoding: 'utf8' }
        );
    expect(result).toMatchObject({ status: 0, stderr: '' });
    expect(result.stdout.trim()).toBe(digest(fs.readFileSync(u.manifest)));
});
test('schema logic rejects mixed bootstrap/update branches', () => {
    const b = bootstrap();
    expect(
        validateRelease({ ...b.value, previous_release: {} }).errors
    ).toContain('release_branch');
    const u = update();
    expect(
        validateRelease({ ...u.value, previous_release: null, rollback: null })
            .errors
    ).toContain('release_branch');
});
test('generation and carrier verification reject dirty state, drift, wrong HEAD/parent, and extra file', () => {
    const f = fixture('1'),
        p = bootstrap(),
        base = {
            releaseKind: 'update',
            root: f.root,
            imageArchive: f.image,
            imageId: f.imageId,
            hermesArchive: f.hermes,
            backupPair: f.backup,
            schemaVersion: '20260901000004',
            previousManifest: p.manifest,
            previousImageArchive: p.image,
            previousHermesArchive: p.hermes,
            previousBackupPair: p.backup,
            gitHead: () => commit('1'),
        };
    expect(() =>
        generateRelease({ ...base, gitStatus: () => ' M backend/app.js' })
    ).toThrow('RELEASE_REQUIRES_CLEAN_HEAD');
    const manifest = generateRelease({ ...base, gitStatus: () => '' }),
        relative = path.relative(f.root, manifest);
    const verify = {
        file: manifest,
        root: f.root,
        imageArchive: f.image,
        hermesArchive: f.hermes,
        backupPair: f.backup,
        previousManifest: p.manifest,
        previousImageArchive: p.image,
        previousHermesArchive: p.hermes,
        previousBackupPair: p.backup,
        gitStatus: () => '',
        gitHead: () => commit('8'),
        carrierCommit: () => commit('8'),
        carrierParent: () => commit('1'),
        carrierFiles: () => [relative],
    };
    expect(() => verifyLocalBindings(verify)).not.toThrow();
    expect(() =>
        verifyLocalBindings({ ...verify, gitHead: () => commit('9') })
    ).toThrow('CARRIER_NOT_HEAD');
    expect(() =>
        verifyLocalBindings({ ...verify, carrierParent: () => commit('9') })
    ).toThrow('CARRIER_PARENT_MISMATCH');
    expect(() =>
        verifyLocalBindings({
            ...verify,
            carrierFiles: () => [relative, 'README.md'],
        })
    ).toThrow('CARRIER_CONTENT_MISMATCH');
    fs.appendFileSync(p.hermes, 'x');
    expect(() => verifyLocalBindings(verify)).toThrow(
        'PREVIOUS_ARTIFACT_MISMATCH'
    );
});
test('bounded MCP decoder accepts one matching SSE JSON-RPC event', async () => {
    const response = new Response(
        'event: message\r\ndata: {"jsonrpc":"2.0","id":7,"result":{"tools":[]}}\r\n\r\n',
        {
            status: 200,
            headers: { 'content-type': 'text/event-stream; charset=utf-8' },
        }
    );
    await expect(parseMcpHttpResponse(response, 7)).resolves.toEqual({
        tools: [],
    });
    expect(
        decodeToolResult({
            content: [{ type: 'text', text: '{"context_etag":"e"}' }],
        })
    ).toEqual({ context_etag: 'e' });
});
test('MCP decoder compares structured content as JSON data, not key order', () => {
    const decoded = decodeToolResult({
        content: [
            {
                type: 'text',
                text: '{"nested":{"alpha":1,"beta":2},"state":"ready"}',
            },
        ],
        structuredContent: {
            state: 'ready',
            nested: { beta: 2, alpha: 1 },
        },
    });

    expect(decoded).toEqual({
        nested: { alpha: 1, beta: 2 },
        state: 'ready',
    });
    expect(() =>
        decodeToolResult({
            content: [{ type: 'text', text: '{"state":"ready"}' }],
            structuredContent: { state: 'not-ready' },
        })
    ).toThrow('MCP_TOOL_CONTENT_MISMATCH');
});
test('MCP decoder rejects status, media type, ID, duplicate event, oversize, and malformed tool content', async () => {
    await expect(
        parseMcpHttpResponse(
            new Response('no', {
                status: 502,
                headers: { 'content-type': 'text/plain' },
            }),
            1
        )
    ).rejects.toThrow('MCP_HTTP_502');
    await expect(
        parseMcpHttpResponse(
            new Response('{}', { headers: { 'content-type': 'text/plain' } }),
            1
        )
    ).rejects.toThrow('MCP_CONTENT_TYPE');
    await expect(
        parseMcpHttpResponse(
            new Response('data: {"jsonrpc":"2.0","id":2,"result":{}}\n\n', {
                headers: { 'content-type': 'text/event-stream' },
            }),
            1
        )
    ).rejects.toThrow('MCP_RESPONSE_ID');
    await expect(
        parseMcpHttpResponse(
            new Response(
                'data: {"jsonrpc":"2.0","id":1,"result":{}}\n\ndata: {"jsonrpc":"2.0","id":1,"result":{}}\n\n',
                { headers: { 'content-type': 'text/event-stream' } }
            ),
            1
        )
    ).rejects.toThrow('MCP_RESPONSE_COUNT');
    await expect(
        parseMcpHttpResponse(
            new Response('x'.repeat(262145), {
                headers: { 'content-type': 'application/json' },
            }),
            1
        )
    ).rejects.toThrow('MCP_RESPONSE_TOO_LARGE');
    expect(() =>
        decodeToolResult({
            content: [
                { type: 'text', text: '{}' },
                { type: 'text', text: '{}' },
            ],
        })
    ).toThrow('MCP_TOOL_CONTENT');
});
test('recovery smoke exports and uses the same bounded JSON and SSE MCP decoder', async () => {
    await expect(
        parseRecoveryMcpHttpResponse(
            new Response('{"jsonrpc":"2.0","id":31,"result":{"ok":true}}', {
                headers: { 'content-type': 'application/json' },
            }),
            31
        )
    ).resolves.toEqual({ ok: true });
    await expect(
        parseRecoveryMcpHttpResponse(
            new Response(
                'data: {"jsonrpc":"2.0","id":32,"result":{"ok":"sse"}}\n\n',
                { headers: { 'content-type': 'text/event-stream' } }
            ),
            32
        )
    ).resolves.toEqual({ ok: 'sse' });
    await expect(
        parseRecoveryMcpHttpResponse(
            new Response('x'.repeat(262145), {
                headers: { 'content-type': 'application/json' },
            }),
            33
        )
    ).rejects.toThrow('MCP_RESPONSE_TOO_LARGE');
});
test.each(['http://127.0.0.1:39002', 'http://localhost:65535/'])(
    'accepts structural loopback %s',
    (value) =>
        expect(validateLoopbackHttp(value)).toBe(
            value.endsWith('/') ? value : `${value}/`
        )
);
test.each([
    'https://127.0.0.1:39002/',
    'http://user@127.0.0.1:39002/',
    'http://127.0.0.1:39002/path',
    'http://127.0.0.1:39002/?x=1',
    'http://[::1]:39002/',
    'http://localhost/',
])('rejects non-structural loopback %s', (value) =>
    expect(() => validateLoopbackHttp(value)).toThrow('LOOPBACK_URL_REQUIRED')
);
