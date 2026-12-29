const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs/promises'),
    path = require('node:path');
const exec = promisify(execFile),
    repo = path.resolve(__dirname, '../../..'),
    verify = path.join(repo, 'scripts/life-planner/verify-backup.sh'),
    restore = path.join(repo, 'scripts/life-planner/restore-drill.sh');
let f;
beforeEach(async () => {
    f = await require('./pair-fixture').createVerifiedPair();
});
const material = (vapid = f.vapid) => [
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
    vapid,
    '--vapid-subject-file',
    f.vapidSubject,
];
function common() {
    return [
        '--operations-root',
        f.home,
        '--backup-root',
        f.backupRoot,
        '--backup-name',
        'pair',
        ...material(),
        '--expected-app-commit',
        '1'.repeat(40),
        '--expected-schema-version',
        '20260901000004',
        '--expected-sqlite-version',
        f.sqliteVersion,
    ];
}
function args(name = 'drill', vapid = f.currentVapid) {
    return [
        '--operations-root',
        f.home,
        '--backup-root',
        f.backupRoot,
        '--backup-name',
        'pair',
        '--scratch-root',
        f.scratchRoot,
        '--staging-name',
        name,
        ...material(vapid),
        '--expected-app-commit',
        '1'.repeat(40),
        '--expected-schema-version',
        '20260901000004',
        '--expected-sqlite-version',
        f.sqliteVersion,
    ];
}
test('verifies the exact closed tree against every actual credential-material fingerprint', async () => {
    await expect(exec(verify, common(), { cwd: repo })).resolves.toMatchObject({
        stdout: 'verified\n',
    });
    await fs.writeFile(
        path.join(f.backupRoot, 'pair', 'uploads', 'x'),
        'changed'
    );
    await expect(exec(verify, common(), { cwd: repo })).rejects.toBeTruthy();
});
test('restores closed pair, decrypts push and CalDAV rows, and marks only a changed VAPID identity for pre-readiness revoke', async () => {
    await exec(restore, args(), { cwd: repo });
    const restored = path.join(f.scratchRoot, 'drill', 'database.sqlite3');
    await expect(
        fs.readFile(path.join(f.scratchRoot, 'drill', 'COMPLETE'), 'utf8')
    ).resolves.toBe('life-planner-backup-complete-v3\n');
    await expect(
        fs.readFile(
            path.join(f.scratchRoot, 'drill', 'RESTORE-COMPLETE'),
            'utf8'
        )
    ).resolves.toBe('life-planner-restore-complete-v3\n');
    await expect(
        exec(
            'node',
            [
                path.join(repo, 'scripts/life-planner/probe-subscription.js'),
                restored,
                f.key,
            ],
            { cwd: repo }
        )
    ).resolves.toMatchObject({ stdout: 'decrypted-active-subscription\n' });
    await expect(
        exec(
            'node',
            [
                path.join(repo, 'scripts/life-planner/probe-caldav.js'),
                restored,
                f.encryption,
            ],
            { cwd: repo }
        )
    ).resolves.toMatchObject({ stdout: 'decrypted-caldav-credential\n' });
    await expect(
        fs.readFile(
            path.join(
                f.scratchRoot,
                'drill',
                'revoke-push-subscriptions-on-start'
            ),
            'utf8'
        )
    ).resolves.toBe('required\n');
});
test('a valid zero-active-subscription backup verifies and restores without inventing a decrypt row', async () => {
    f = await require('./pair-fixture').createVerifiedPair({ seed: false });
    await expect(exec(verify, common(), { cwd: repo })).resolves.toMatchObject({
        stdout: 'verified\n',
    });
    await exec(restore, args('empty', f.vapid), { cwd: repo });
    await expect(
        exec(
            'node',
            [
                path.join(repo, 'scripts/life-planner/probe-subscription.js'),
                path.join(f.scratchRoot, 'empty', 'database.sqlite3'),
                f.key,
            ],
            { cwd: repo }
        )
    ).resolves.toMatchObject({ stdout: 'zero-active-subscriptions\n' });
});
test('matching VAPID identity writes no revoke marker', async () => {
    await exec(restore, args('same-vapid', f.vapid), { cwd: repo });
    await expect(
        fs.access(
            path.join(
                f.scratchRoot,
                'same-vapid',
                'revoke-push-subscriptions-on-start'
            )
        )
    ).rejects.toBeTruthy();
});
test('missing restored subscription/VAPID material restores only with a pre-readiness revoke marker', async () => {
    const a = args('missing-push', f.vapid);
    for (const flag of [
        '--subscription-key-file',
        '--vapid-private-key-file',
        '--vapid-public-key-file',
        '--vapid-subject-file',
    ]) {
        const index = a.indexOf(flag);
        a.splice(index, 2);
    }
    await exec(restore, a, { cwd: repo });
    await expect(
        fs.readFile(
            path.join(
                f.scratchRoot,
                'missing-push',
                'revoke-push-subscriptions-on-start'
            ),
            'utf8'
        )
    ).resolves.toBe('required\n');
});
test('a changed subscription key restores without decrypting push and requires pre-readiness revocation', async () => {
    const changed = path.join(f.home, 'changed-subscription-key');
    await fs.writeFile(changed, Buffer.alloc(32, 99));
    const a = args('changed-subscription', f.vapid),
        index = a.indexOf('--subscription-key-file');
    a[index + 1] = changed;
    await exec(restore, a, { cwd: repo });
    await expect(
        fs.readFile(
            path.join(
                f.scratchRoot,
                'changed-subscription',
                'revoke-push-subscriptions-on-start'
            ),
            'utf8'
        )
    ).resolves.toBe('required\n');
    await expect(
        fs.readFile(
            path.join(
                f.scratchRoot,
                'changed-subscription',
                'RESTORE-COMPLETE'
            ),
            'utf8'
        )
    ).resolves.toBe('life-planner-restore-complete-v3\n');
});
test.each([
    ['session', () => f.session],
    ['encryption', () => f.encryption],
    ['vapid-private', () => f.vapidPrivate],
    ['vapid-subject', () => f.vapidSubject],
    ['subscription', () => f.key],
])('strict verification rejects changed %s material', async (_name, pick) => {
    await fs.appendFile(pick(), 'changed');
    await expect(exec(verify, common(), { cwd: repo })).rejects.toBeTruthy();
});
test.each([
    'manifest.json',
    'SHA256SUMS',
    'COMPLETE',
    'database.sqlite3',
    'uploads',
])('rejects FIFO top-level %s without blocking', async (name) => {
    const item = path.join(f.backupRoot, 'pair', name),
        held = path.join(f.home, `held-${name.replace(/\W/g, '')}`);
    await fs.rename(item, held);
    await exec('mkfifo', [item]);
    await expect(
        exec(verify, common(), { cwd: repo, timeout: 1000 })
    ).rejects.toBeTruthy();
});
test.each([
    ['expected-app-commit', '9'.repeat(40)],
    ['expected-schema-version', '20250901000000'],
    ['expected-sqlite-version', '0.0.0'],
])('rejects %s mismatch', async (flag, value) => {
    const a = args('mismatch');
    a[a.indexOf(`--${flag}`) + 1] = value;
    await expect(exec(restore, a, { cwd: repo })).rejects.toBeTruthy();
});
test.each([
    'pre-root',
    'pre-root-swap-back',
    'pre-pair',
    'pre-pair-swap-back',
    'pre-file',
    'pre-file-swap-back',
    'pre-uploads',
    'pre-nested-upload',
    'pre-marker',
    'pre-marker-swap-back',
    'pre-marker-same-content',
    'pre-staging',
    'pre-staging-swap-back',
    'post-root',
    'post-root-swap-back',
    'post-pair',
    'post-pair-swap-back',
    'post-file',
    'post-file-swap-back',
    'post-uploads',
    'post-nested-upload',
    'post-marker',
    'post-marker-swap-back',
    'post-marker-same-content',
    'post-staging',
    'post-staging-swap-back',
    'publish-destination-file-mutate',
    'publish-destination-file-swap-back',
    'publish-destination-upload-mutate',
    'publish-destination-upload-swap-back',
    'publish-revoke-marker-mutate',
])(
    'race %s fails closed, preserves evidence, and never publishes restore completion',
    async (stage) => {
        const name = `race-${stage.replace(/[^a-z]/g, '')}`;
        await expect(
            exec(restore, args(name), {
                cwd: repo,
                env: {
                    ...process.env,
                    NODE_ENV: 'test',
                    LIFE_PLANNER_TEST_RACE: stage,
                },
            })
        ).rejects.toBeTruthy();
        await expect(
            fs.access(path.join(f.scratchRoot, name))
        ).resolves.toBeUndefined();
        await expect(
            fs.access(path.join(f.scratchRoot, name, 'RESTORE-COMPLETE'))
        ).rejects.toBeTruthy();
    }
);
test('rejects existing target, component/nested symlinks, and bidirectional root overlap', async () => {
    await fs.mkdir(path.join(f.scratchRoot, 'existing'));
    await expect(
        exec(restore, args('existing'), { cwd: repo })
    ).rejects.toBeTruthy();
    const link = path.join(f.home, 'scratch-link');
    await fs.symlink(f.scratchRoot, link);
    const a = args('link');
    a[a.indexOf('--scratch-root') + 1] = link;
    await expect(exec(restore, a, { cwd: repo })).rejects.toBeTruthy();
    await fs.symlink(
        '/tmp/attacker',
        path.join(f.backupRoot, 'pair', 'uploads', 'nested')
    );
    await expect(
        exec(restore, args('nested'), { cwd: repo })
    ).rejects.toBeTruthy();
    const nested = path.join(f.backupRoot, 'scratch');
    await fs.mkdir(nested);
    await fs.writeFile(
        path.join(nested, '.life-planner-restore-root'),
        'life-planner-restore-root-v3\n'
    );
    const b = args('overlap');
    b[b.indexOf('--scratch-root') + 1] = nested;
    await expect(exec(restore, b, { cwd: repo })).rejects.toBeTruthy();
});
test('rejects same-content marker replacement by marker identity, not bytes alone', async () => {
    const marker = path.join(f.scratchRoot, '.life-planner-restore-root');
    const original = await fs.readFile(marker);
    await fs.rename(marker, marker + '.old');
    await fs.writeFile(marker, original);
    const child = require('node:child_process').spawn(
        restore,
        args('same-content-marker'),
        {
            cwd: repo,
            env: {
                ...process.env,
                NODE_ENV: 'test',
                LIFE_PLANNER_TEST_RACE: 'pre-marker-same-content',
            },
        }
    );
    await expect(
        new Promise((resolve, reject) =>
            child.once('exit', (code) =>
                code === 0 ? resolve() : reject(new Error(String(code)))
            )
        )
    ).rejects.toBeTruthy();
});
