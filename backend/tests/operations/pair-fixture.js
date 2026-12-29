const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs/promises'),
    os = require('node:os'),
    path = require('node:path');
const exec = promisify(execFile),
    repo = path.resolve(__dirname, '../../..');
async function createVerifiedPair({
    seed = true,
    seedCaldav = true,
    parent = os.tmpdir(),
} = {}) {
    const home = await fs.mkdtemp(path.join(parent, 'lp-pair-')),
        backupRoot = path.join(home, 'backups'),
        scratchRoot = path.join(home, 'scratch'),
        uploads = path.join(home, 'uploads'),
        db = path.join(home, 'db.sqlite3'),
        key = path.join(home, 'subscription-key'),
        session = path.join(home, 'session-secret'),
        encryption = path.join(home, 'encryption-key'),
        secret = path.join(home, 'legacy-secret'),
        vapid = path.join(home, 'vapid-public'),
        currentVapid = path.join(home, 'current-vapid-public'),
        vapidPrivate = path.join(home, 'vapid-private'),
        vapidSubject = path.join(home, 'vapid-subject'),
        lease = path.join(home, 'writer.lease');
    await fs.writeFile(
        path.join(home, '.life-planner-operations-root'),
        'life-planner-operations-root-v1\n'
    );
    for (const d of [backupRoot, scratchRoot, uploads]) await fs.mkdir(d);
    await fs.writeFile(
        path.join(backupRoot, '.life-planner-backup-root'),
        'life-planner-backup-root-v3\n'
    );
    await fs.writeFile(
        path.join(scratchRoot, '.life-planner-restore-root'),
        'life-planner-restore-root-v3\n'
    );
    await fs.writeFile(key, Buffer.alloc(32, 7));
    await fs.writeFile(session, Buffer.alloc(48, 8));
    await fs.writeFile(encryption, '0123456789abcdef0123456789abcdef');
    await fs.writeFile(secret, 'legacy-secret-0123456789abcdef0123456789');
    await fs.writeFile(vapid, Buffer.alloc(65, 9));
    await fs.writeFile(currentVapid, Buffer.alloc(65, 10));
    await fs.writeFile(vapidPrivate, Buffer.alloc(64, 11));
    await fs.writeFile(vapidSubject, 'mailto:owner@example.test\n');
    await fs.writeFile(lease, '00000000-0000-4000-8000-0000000000e7\n');
    await fs.writeFile(path.join(uploads, 'x'), Buffer.from([0, 1, 255]));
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
    const sqliteVersion = (
        await exec('python3', [
            '-c',
            'import sqlite3;print(sqlite3.sqlite_version)',
        ])
    ).stdout.trim();
    await exec(
        path.join(repo, 'scripts/life-planner/backup.sh'),
        [
            '--operations-root',
            home,
            '--backup-root',
            backupRoot,
            '--destination-name',
            'pair',
            '--db',
            db,
            '--uploads',
            uploads,
            '--writer-lease',
            lease,
            '--subscription-key-file',
            key,
            '--session-secret-file',
            session,
            '--encryption-key-file',
            encryption,
            '--vapid-private-key-file',
            vapidPrivate,
            '--vapid-public-key-file',
            vapid,
            '--vapid-subject-file',
            vapidSubject,
            '--app-commit',
            '1'.repeat(40),
            '--schema-version',
            '20260901000004',
        ],
        { cwd: repo }
    );
    return {
        home,
        backupRoot,
        scratchRoot,
        db,
        uploads,
        key,
        session,
        encryption,
        secret,
        vapid,
        currentVapid,
        vapidPrivate,
        vapidSubject,
        lease,
        sqliteVersion,
    };
}
module.exports = { createVerifiedPair };
