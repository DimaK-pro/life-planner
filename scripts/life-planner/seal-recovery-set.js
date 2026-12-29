#!/usr/bin/env node
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const RO =
    fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW;
const ROLES = Object.freeze([
    'session_secret',
    'caldav_effective_key',
    'vapid_private',
    'vapid_public',
    'vapid_subject',
    'subscription_key',
]);
const SHA = /^[0-9a-f]{64}$/,
    COMMIT = /^[0-9a-f]{40}$/,
    SCHEMA = /^[0-9]{14}$/;
const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');
function regular(file, limit = 1024 * 1024) {
    const before = fs.lstatSync(file);
    if (!before.isFile() || before.isSymbolicLink())
        throw new Error('RECOVERY_REGULAR_FILE_REQUIRED');
    const fd = fs.openSync(file, RO);
    try {
        const opened = fs.fstatSync(fd);
        if (
            !opened.isFile() ||
            opened.dev !== before.dev ||
            opened.ino !== before.ino
        )
            throw new Error('RECOVERY_FILE_IDENTITY_CHANGED');
        const value = fs.readFileSync(fd);
        if (value.length === 0 || value.length > limit)
            throw new Error('RECOVERY_FILE_SIZE');
        const after = fs.lstatSync(file),
            closed = fs.fstatSync(fd);
        if (
            after.dev !== opened.dev ||
            after.ino !== opened.ino ||
            closed.size !== value.length
        )
            throw new Error('RECOVERY_FILE_IDENTITY_CHANGED');
        return value;
    } finally {
        fs.closeSync(fd);
    }
}
function writeNew(file, value, mode = 0o600) {
    const fd = fs.openSync(
        file,
        fs.constants.O_WRONLY |
            fs.constants.O_CREAT |
            fs.constants.O_EXCL |
            fs.constants.O_NOFOLLOW,
        mode
    );
    try {
        fs.writeFileSync(fd, value);
        fs.fsyncSync(fd);
    } finally {
        fs.closeSync(fd);
    }
    const parent = fs.openSync(
        path.dirname(path.resolve(file)),
        fs.constants.O_RDONLY |
            fs.constants.O_DIRECTORY |
            fs.constants.O_NOFOLLOW
    );
    try {
        fs.fsyncSync(parent);
    } finally {
        fs.closeSync(parent);
    }
}
function manifest(file) {
    const raw = regular(file),
        value = JSON.parse(raw);
    if (
        value.schema !== 'life-planner-backup-v3' ||
        !SHA.test(value.tree_digest) ||
        !COMMIT.test(value.app_commit) ||
        !SCHEMA.test(value.schema_version) ||
        !['ENCRYPTION_KEY', 'SECRET_KEY'].includes(value.caldav_key_source)
    )
        throw new Error('RECOVERY_BACKUP_MANIFEST_INVALID');
    for (const key of [
        'session_fingerprint',
        'caldav_effective_key_fingerprint',
        'vapid_private_key_fingerprint',
        'vapid_public_key_fingerprint',
        'vapid_subject_fingerprint',
        'subscription_key_fingerprint',
    ])
        if (!SHA.test(value[key]))
            throw new Error(`RECOVERY_BACKUP_FINGERPRINT_INVALID:${key}`);
    return { raw, value };
}
const sameDigest = (actual, expected) =>
    crypto.timingSafeEqual(
        Buffer.from(sha(actual), 'hex'),
        Buffer.from(expected, 'hex')
    );
function plaintextFrom(options, backup) {
    const encryption = options.encryptionKeyFile
            ? regular(options.encryptionKeyFile)
            : null,
        legacy = options.legacySecretKeyFile
            ? regular(options.legacySecretKeyFile)
            : null;
    if (Boolean(encryption) === Boolean(legacy))
        throw new Error('RECOVERY_EXACTLY_ONE_CALDAV_KEY');
    const source = encryption ? 'ENCRYPTION_KEY' : 'SECRET_KEY',
        effective = encryption ?? legacy;
    if (source !== backup.caldav_key_source)
        throw new Error('RECOVERY_CALDAV_SOURCE_MISMATCH');
    const values = {
        session_secret: regular(options.sessionSecretFile),
        caldav_effective_key: effective,
        vapid_private: regular(options.vapidPrivateKeyFile),
        vapid_public: regular(options.vapidPublicKeyFile),
        vapid_subject: regular(options.vapidSubjectFile),
        subscription_key: regular(options.subscriptionKeyFile),
    };
    if (
        values.session_secret.length < 32 ||
        effective.length < 32 ||
        values.subscription_key.length !== 32
    )
        throw new Error('RECOVERY_SECRET_LENGTH');
    return {
        document: {
            session_secret: values.session_secret.toString('base64'),
            caldav: { source, value: effective.toString('base64') },
            vapid: {
                private: values.vapid_private.toString('base64'),
                public: values.vapid_public.toString('base64'),
                subject: values.vapid_subject.toString('base64'),
            },
            subscription_key: values.subscription_key.toString('base64'),
        },
        values,
    };
}
function assertFingerprints(document, backup) {
    const values = {
            session_secret: Buffer.from(document.session_secret, 'base64'),
            caldav_effective_key: Buffer.from(document.caldav.value, 'base64'),
            vapid_private: Buffer.from(document.vapid.private, 'base64'),
            vapid_public: Buffer.from(document.vapid.public, 'base64'),
            vapid_subject: Buffer.from(document.vapid.subject, 'base64'),
            subscription_key: Buffer.from(document.subscription_key, 'base64'),
        },
        expected = {
            session_secret: backup.session_fingerprint,
            caldav_effective_key: backup.caldav_effective_key_fingerprint,
            vapid_private: backup.vapid_private_key_fingerprint,
            vapid_public: backup.vapid_public_key_fingerprint,
            vapid_subject: backup.vapid_subject_fingerprint,
            subscription_key: backup.subscription_key_fingerprint,
        };
    if (document.caldav.source !== backup.caldav_key_source)
        throw new Error('RECOVERY_CALDAV_SOURCE_MISMATCH');
    for (const role of ROLES)
        if (!sameDigest(values[role], expected[role]))
            throw new Error(`RECOVERY_FINGERPRINT_MISMATCH:${role}`);
    return values;
}
function decryptEnvelope({ envelope, kek, backup }) {
    if (
        !envelope ||
        JSON.stringify(Object.keys(envelope).sort()) !==
            JSON.stringify([
                'aad',
                'alg',
                'ciphertext',
                'iv',
                'schema',
                'tag',
            ]) ||
        envelope.schema !== 'life-planner-secret-escrow-v1' ||
        envelope.alg !== 'aes-256-gcm'
    )
        throw new Error('RECOVERY_ESCROW_SCHEMA');
    const expectedAad = {
        backup_manifest_sha256: sha(backup.raw),
        tree_digest: backup.value.tree_digest,
        app_commit: backup.value.app_commit,
        schema_version: backup.value.schema_version,
        roles: ROLES,
    };
    if (JSON.stringify(envelope.aad) !== JSON.stringify(expectedAad))
        throw new Error('RECOVERY_ESCROW_AAD');
    const decipher = crypto.createDecipheriv(
        'aes-256-gcm',
        kek,
        Buffer.from(envelope.iv, 'base64')
    );
    decipher.setAAD(Buffer.from(JSON.stringify(expectedAad)));
    decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
    const clear = Buffer.concat([
        decipher.update(Buffer.from(envelope.ciphertext, 'base64')),
        decipher.final(),
    ]);
    const document = JSON.parse(clear.toString('utf8'));
    if (
        JSON.stringify(Object.keys(document).sort()) !==
        JSON.stringify([
            'caldav',
            'session_secret',
            'subscription_key',
            'vapid',
        ])
    )
        throw new Error('RECOVERY_SECRET_SET_SCHEMA');
    assertFingerprints(document, backup.value);
    return document;
}
function seal(options) {
    const backup = manifest(options.pairManifest),
        kek = regular(options.kekFile, 64);
    if (kek.length !== 32) throw new Error('RECOVERY_KEK_LENGTH');
    const { document } = plaintextFrom(options, backup.value),
        aad = {
            backup_manifest_sha256: sha(backup.raw),
            tree_digest: backup.value.tree_digest,
            app_commit: backup.value.app_commit,
            schema_version: backup.value.schema_version,
            roles: ROLES,
        },
        iv = crypto.randomBytes(12),
        cipher = crypto.createCipheriv('aes-256-gcm', kek, iv);
    cipher.setAAD(Buffer.from(JSON.stringify(aad)));
    const ciphertext = Buffer.concat([
            cipher.update(Buffer.from(JSON.stringify(document))),
            cipher.final(),
        ]),
        envelope = {
            schema: 'life-planner-secret-escrow-v1',
            alg: 'aes-256-gcm',
            aad,
            iv: iv.toString('base64'),
            tag: cipher.getAuthTag().toString('base64'),
            ciphertext: ciphertext.toString('base64'),
        };
    writeNew(options.output, Buffer.from(`${JSON.stringify(envelope)}\n`));
    decryptEnvelope({
        envelope: JSON.parse(regular(options.output).toString('utf8')),
        kek,
        backup,
    });
    const receipt = {
        schema: 'life-planner-recovery-set-v1',
        backup_manifest_sha256: aad.backup_manifest_sha256,
        tree_digest: aad.tree_digest,
        app_commit: aad.app_commit,
        schema_version: aad.schema_version,
        escrow_sha256: sha(regular(options.output)),
        roles: ROLES,
    };
    writeNew(
        options.receiptOutput,
        Buffer.from(`${JSON.stringify(receipt, null, 2)}\n`),
        0o644
    );
    return receipt;
}
function open(options) {
    const backup = manifest(options.pairManifest),
        kek = regular(options.kekFile, 64);
    if (kek.length !== 32) throw new Error('RECOVERY_KEK_LENGTH');
    const envelope = JSON.parse(regular(options.envelope).toString('utf8')),
        document = decryptEnvelope({ envelope, kek, backup });
    if (fs.existsSync(options.outputDir))
        throw new Error('RECOVERY_SECRET_OUTPUT_EXISTS');
    fs.mkdirSync(options.outputDir, { mode: 0o700 });
    const values = assertFingerprints(document, backup.value),
        names = {
            session_secret: 'escrow-session-secret',
            caldav_effective_key:
                document.caldav.source === 'ENCRYPTION_KEY'
                    ? 'encryption-key'
                    : 'legacy-secret-key',
            vapid_private: 'vapid-private',
            vapid_public: 'vapid-public',
            vapid_subject: 'vapid-subject',
            subscription_key: 'subscription-key',
        };
    for (const role of ROLES)
        writeNew(path.join(options.outputDir, names[role]), values[role]);
    writeNew(
        path.join(options.outputDir, 'caldav-source'),
        Buffer.from(`${document.caldav.source}\n`)
    );
    return {
        schema: 'life-planner-opened-secret-set-v1',
        caldav_source: document.caldav.source,
        roles: ROLES,
    };
}
function argv() {
    const mode = process.argv[2],
        take = (name) => {
            const index = process.argv.indexOf(name);
            if (index < 0 || !process.argv[index + 1])
                throw new Error(`missing ${name}`);
            return process.argv[index + 1];
        },
        optional = (name) => {
            const index = process.argv.indexOf(name);
            return index < 0 ? undefined : process.argv[index + 1];
        };
    const common = {
        pairManifest: path.resolve(take('--pair-manifest')),
        kekFile: path.resolve(take('--kek-file')),
    };
    if (mode === 'seal')
        return {
            mode,
            options: {
                ...common,
                sessionSecretFile: path.resolve(take('--session-secret-file')),
                encryptionKeyFile:
                    optional('--encryption-key-file') &&
                    path.resolve(optional('--encryption-key-file')),
                legacySecretKeyFile:
                    optional('--legacy-secret-key-file') &&
                    path.resolve(optional('--legacy-secret-key-file')),
                vapidPrivateKeyFile: path.resolve(
                    take('--vapid-private-key-file')
                ),
                vapidPublicKeyFile: path.resolve(
                    take('--vapid-public-key-file')
                ),
                vapidSubjectFile: path.resolve(take('--vapid-subject-file')),
                subscriptionKeyFile: path.resolve(
                    take('--subscription-key-file')
                ),
                output: path.resolve(take('--output')),
                receiptOutput: path.resolve(take('--receipt-output')),
            },
        };
    if (mode === 'open')
        return {
            mode,
            options: {
                ...common,
                envelope: path.resolve(take('--envelope')),
                outputDir: path.resolve(take('--output-dir')),
            },
        };
    throw new Error('RECOVERY_MODE');
}
function main() {
    const { mode, options } = argv(),
        result = mode === 'seal' ? seal(options) : open(options);
    process.stdout.write(`${JSON.stringify(result)}\n`);
}
if (require.main === module) {
    try {
        main();
    } catch (error) {
        console.error(error.message);
        process.exit(64);
    }
}
module.exports = {
    seal,
    open,
    decryptEnvelope,
    assertFingerprints,
    regular,
    ROLES,
};
