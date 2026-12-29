const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const exec = promisify(execFile);
const repo = path.resolve(__dirname, '../../..'),
    backup = path.join(repo, 'scripts/life-planner/backup.sh');
async function fixture({ seed = true, seedCaldav = true } = {}) {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'lp-safe-'));
    const root = path.join(home, 'backup'),
        uploads = path.join(home, 'uploads'),
        db = path.join(home, 'db.sqlite3'),
        lease = path.join(home, 'writer.lease'),
        key = path.join(home, 'key'),
        session = path.join(home, 'session-secret'),
        encryption = path.join(home, 'encryption-key'),
        secret = path.join(home, 'legacy-secret'),
        vapid = path.join(home, 'vapid-public'),
        vapidPrivate = path.join(home, 'vapid-private'),
        vapidSubject = path.join(home, 'vapid-subject');
    await fs.writeFile(
        path.join(home, '.life-planner-operations-root'),
        'life-planner-operations-root-v1\n'
    );
    await fs.mkdir(root);
    await fs.mkdir(uploads);
    await fs.writeFile(
        path.join(root, '.life-planner-backup-root'),
        'life-planner-backup-root-v3\n'
    );
    await fs.writeFile(path.join(uploads, 'x'), Buffer.from([0, 1, 255]));
    await fs.writeFile(lease, '00000000-0000-4000-8000-0000000000e7\n');
    await fs.writeFile(key, Buffer.alloc(32, 7));
    await fs.writeFile(session, Buffer.alloc(48, 8));
    await fs.writeFile(encryption, '0123456789abcdef0123456789abcdef');
    await fs.writeFile(secret, 'legacy-secret-0123456789abcdef0123456789');
    await fs.writeFile(
        vapid,
        'BNfJz0McQ5w8mNqH4x6C9wRZ9l1sX4XGJw3Wq8sY2w_nH1cP5rK7vD9mF2qT6aB4cE8gJ0kL3nP5rS7tV9xZ1bA\n'
    );
    await fs.writeFile(vapidPrivate, 'private-vapid-fixture-material-x\n');
    await fs.writeFile(vapidSubject, 'mailto:owner@example.test\n');
    await exec('sqlite3', [
        db,
        'PRAGMA journal_mode=WAL; CREATE TABLE web_push_subscriptions(subscription_ciphertext TEXT,subscription_iv TEXT,subscription_auth_tag TEXT,revoked_at DATETIME); CREATE TABLE caldav_remote_calendars(password_encrypted TEXT);',
    ]);
    if (seed)
        await exec('node', [
            path.join(
                repo,
                'backend/tests/operations/seed-encrypted-subscription.js'
            ),
            db,
            key,
        ]);
    if (seedCaldav)
        await exec('node', [
            path.join(
                repo,
                'backend/tests/operations/seed-encrypted-caldav.js'
            ),
            db,
            encryption,
        ]);
    return {
        home,
        root,
        uploads,
        db,
        lease,
        key,
        session,
        encryption,
        secret,
        vapid,
        vapidPrivate,
        vapidSubject,
    };
}
const args = (f, name = 'pair') => [
    '--operations-root',
    f.home,
    '--backup-root',
    f.root,
    '--destination-name',
    name,
    '--db',
    f.db,
    '--uploads',
    f.uploads,
    '--writer-lease',
    f.lease,
    '--subscription-key-file',
    f.key,
    '--session-secret-file',
    f.session,
    ...(f.encryption
        ? ['--encryption-key-file', f.encryption]
        : ['--legacy-secret-key-file', f.secret]),
    '--vapid-private-key-file',
    f.vapidPrivate,
    '--vapid-public-key-file',
    f.vapid,
    '--vapid-subject-file',
    f.vapidSubject,
    '--app-commit',
    '1'.repeat(40),
    '--schema-version',
    '20260901000004',
];
test.each([
    [true, 'decrypted-active-subscription'],
    [false, 'zero-active-subscriptions'],
])(
    'publishes a real SQLite backup with %s subscription state and only the effective CalDAV key',
    async (seed, probe) => {
        const f = await fixture({ seed });
        await exec(backup, args(f), { cwd: repo });
        const pair = path.join(f.root, 'pair'),
            manifest = JSON.parse(
                await fs.readFile(path.join(pair, 'manifest.json'), 'utf8')
            );
        expect(manifest).toMatchObject({
            schema: 'life-planner-backup-v3',
            app_commit: '1'.repeat(40),
            schema_version: '20260901000004',
            algorithms: {
                files: 'sha256',
                tree: 'sha256-path-nul-digest-nul-v1',
                subscription: 'aes-256-gcm-v1',
                caldav: 'aes-256-gcm-v1',
            },
            caldav_key_source: 'ENCRYPTION_KEY',
            wal_checkpoint: { busy: 0 },
            writer_stop: { lease_id: '00000000-0000-4000-8000-0000000000e7' },
            subscription_decrypt_probe: probe,
            caldav_decrypt_probe: 'decrypted-caldav-credential',
        });
        for (const key of [
            'session_fingerprint',
            'caldav_effective_key_fingerprint',
            'vapid_private_key_fingerprint',
            'vapid_public_key_fingerprint',
            'vapid_subject_fingerprint',
            'subscription_key_fingerprint',
            'tree_digest',
        ])
            expect(manifest[key]).toMatch(/^[0-9a-f]{64}$/);
        expect(manifest).not.toHaveProperty('legacy_secret_key_fingerprint');
        expect(manifest).not.toHaveProperty('encryption_key_fingerprint');
        expect(manifest.payload_paths).toEqual([
            'database.sqlite3',
            'uploads/x',
        ]);
        expect(
            manifest.payload_paths.every(
                (value) => !value.endsWith('-wal') && !value.endsWith('-shm')
            )
        ).toBe(true);
        expect(await fs.readFile(path.join(pair, 'COMPLETE'), 'utf8')).toBe(
            'life-planner-backup-complete-v3\n'
        );
        const sums = (await fs.readFile(path.join(pair, 'SHA256SUMS'), 'utf8'))
            .trim()
            .split('\n')
            .map((line) => line.slice(66));
        expect(sums).toEqual(manifest.payload_paths);
        for (const relative of sums)
            await expect(
                fs.access(path.join(pair, relative))
            ).resolves.toBeUndefined();
        await expect(
            exec('sqlite3', [
                path.join(pair, 'database.sqlite3'),
                'PRAGMA integrity_check;',
            ])
        ).resolves.toMatchObject({ stdout: 'ok\n' });
    }
);
test('records explicit zero-row CalDAV decrypt evidence', async () => {
    const f = await fixture({ seedCaldav: false });
    await exec(backup, args(f), { cwd: repo });
    expect(
        JSON.parse(
            await fs.readFile(
                path.join(f.root, 'pair', 'manifest.json'),
                'utf8'
            )
        ).caldav_decrypt_probe
    ).toBe('zero-caldav-credentials');
});
test('uses legacy SECRET_KEY only when ENCRYPTION_KEY is absent and rejects two effective inputs', async () => {
    const f = await fixture({ seedCaldav: false }),
        encryption = f.encryption;
    await exec('node', [
        path.join(repo, 'backend/tests/operations/seed-encrypted-caldav.js'),
        f.db,
        f.secret,
    ]);
    f.encryption = null;
    await exec(backup, args(f), { cwd: repo });
    const manifest = JSON.parse(
        await fs.readFile(path.join(f.root, 'pair', 'manifest.json'), 'utf8')
    );
    expect(manifest.caldav_key_source).toBe('SECRET_KEY');
    expect(manifest.caldav_effective_key_fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(manifest.caldav_decrypt_probe).toBe('decrypted-caldav-credential');
    await expect(
        exec(
            backup,
            [
                ...args({ ...f, encryption }, 'two'),
                '--legacy-secret-key-file',
                f.secret,
            ],
            { cwd: repo }
        )
    ).rejects.toMatchObject({ code: 64 });
});
test('active canonical writer lease rejects backup; release then permits it', async () => {
    const f = await fixture(),
        child = require('node:child_process').spawn(
            'python3',
            [
                path.join(repo, 'scripts/life-planner/writer-lease.py'),
                'hold',
                '--lease',
                f.lease,
                '--db',
                f.db,
            ],
            { stdio: ['pipe', 'pipe', 'inherit'] }
        );
    await new Promise((resolve, reject) => {
        child.stdout.once('data', resolve);
        child.once('error', reject);
    });
    await expect(exec(backup, args(f), { cwd: repo })).rejects.toBeTruthy();
    child.stdin.end();
    await new Promise((resolve) => child.once('exit', resolve));
    await expect(
        exec(backup, args(f, 'after-stop'), { cwd: repo })
    ).resolves.toBeTruthy();
});
test('backs up a stopped WAL database that retains valid sidecars', async () => {
    const f = await fixture(),
        child = require('node:child_process').spawn(
            'python3',
            [
                '-c',
                'import sqlite3,sys,time;c=sqlite3.connect(sys.argv[1]);c.execute("PRAGMA journal_mode=WAL");c.execute("CREATE TABLE stopped_wal_probe(value INTEGER)");c.commit();print("ready",flush=True);time.sleep(30)',
                f.db,
            ],
            { stdio: ['ignore', 'pipe', 'inherit'] }
        );
    await new Promise((resolve, reject) => {
        child.stdout.once('data', resolve);
        child.once('error', reject);
    });
    child.kill('SIGKILL');
    await new Promise((resolve) => child.once('exit', resolve));
    expect((await fs.stat(`${f.db}-shm`)).size).toBeGreaterThan(0);
    await expect(
        exec(backup, args(f, 'stopped-wal'), { cwd: repo })
    ).resolves.toBeTruthy();
    expect(
        await fs.readFile(path.join(f.root, 'stopped-wal', 'COMPLETE'), 'utf8')
    ).toBe('life-planner-backup-complete-v3\n');
});
test.each([
    'root',
    'root-swap-back',
    'marker',
    'marker-swap-back',
    'marker-same-content',
    'db',
    'db-swap-back',
    'checkpoint-db-swap-back',
    'uploads',
    'nested-upload',
    'target',
    'target-swap-back',
    'file',
    'file-swap-back',
    'copy',
    'wal-race',
])(
    'fails closed on %s substitution and preserves the replacement/incomplete child',
    async (stage) => {
        const f = await fixture(),
            name = `race-${stage}`;
        await expect(
            exec(backup, args(f, name), {
                cwd: repo,
                env: {
                    ...process.env,
                    NODE_ENV: 'test',
                    LIFE_PLANNER_TEST_RACE: stage,
                },
            })
        ).rejects.toBeTruthy();
        await expect(
            fs.access(path.join(f.root, name, 'COMPLETE'))
        ).rejects.toBeTruthy();
    }
);
test.each(['/', '/tmp', '/private/tmp', repo, path.dirname(repo)])(
    'rejects broad/workspace root %s',
    async (root) => {
        const f = await fixture();
        await expect(exec(backup, args({ ...f, root }))).rejects.toBeTruthy();
    }
);
test('rejects a root outside the marked direct-child operations boundary', async () => {
    const f = await fixture(),
        outside = path.join(
            await fs.mkdtemp(path.join(os.tmpdir(), 'outside-')),
            'backup'
        );
    await fs.mkdir(outside);
    await fs.writeFile(
        path.join(outside, '.life-planner-backup-root'),
        'life-planner-backup-root-v3\n'
    );
    await expect(
        exec(backup, args({ ...f, root: outside }))
    ).rejects.toBeTruthy();
});
test('rejects original and nested symlinks plus both source/root containment directions', async () => {
    const f = await fixture();
    const link = path.join(f.home, 'root-link');
    await fs.symlink(f.root, link);
    await expect(exec(backup, args({ ...f, root: link }))).rejects.toBeTruthy();
    await fs.symlink(
        path.join(f.home, 'outside'),
        path.join(f.uploads, 'nested')
    );
    await expect(exec(backup, args(f, 'nested-link'))).rejects.toBeTruthy();
    const insideUploads = path.join(f.uploads, 'backups');
    await fs.mkdir(insideUploads);
    await fs.writeFile(
        path.join(insideUploads, '.life-planner-backup-root'),
        'life-planner-backup-root-v3\n'
    );
    await expect(
        exec(backup, args({ ...f, root: insideUploads }, 'inverse-overlap'))
    ).rejects.toBeTruthy();
    const dbInside = path.join(f.root, 'db.sqlite3');
    await fs.copyFile(f.db, dbInside);
    await expect(
        exec(backup, args({ ...f, db: dbInside }, 'source-inside'))
    ).rejects.toBeTruthy();
});
test.each([
    'db',
    'lease',
    'key',
    'session',
    'encryption',
    'secret',
    'vapid',
    'vapidPrivate',
    'vapidSubject',
])('rejects a FIFO in %s without blocking', async (field) => {
    const f = await fixture();
    if (field === 'secret') f.encryption = null;
    const held = `${f[field]}.held`;
    await fs.rename(f[field], held);
    await exec('mkfifo', [f[field]]);
    await expect(
        exec(backup, args(f, `fifo-${field}`), { cwd: repo, timeout: 1000 })
    ).rejects.toBeTruthy();
});
test('copies multi-chunk uploads in linear passes and fsyncs every destination directory bottom-up', async () => {
    const f = await fixture(),
        nested = path.join(f.uploads, 'one', 'two'),
        metrics = path.join(f.home, 'metrics.json'),
        large = Buffer.alloc(5 * 1024 * 1024 + 17, 9);
    await fs.mkdir(nested, { recursive: true });
    await fs.writeFile(path.join(nested, 'large.bin'), large);
    await exec(backup, args(f, 'linear'), {
        cwd: repo,
        env: {
            ...process.env,
            NODE_ENV: 'test',
            LIFE_PLANNER_TEST_METRICS: metrics,
        },
    });
    const value = JSON.parse(await fs.readFile(metrics, 'utf8')),
        sourceBytes = large.length + 3;
    expect(value).toMatchObject({
        tree_snapshot_calls: 3,
        upload_source_bytes: sourceBytes,
    });
    expect(value.snapshot_source_bytes).toBe(sourceBytes * 3);
    expect(value.guard_calls).toBeGreaterThan(5);
    expect(value.directory_fsyncs).toBeGreaterThanOrEqual(3);
    expect(
        await fs.readFile(
            path.join(f.root, 'linear', 'uploads', 'one', 'two', 'large.bin')
        )
    ).toEqual(large);
});
