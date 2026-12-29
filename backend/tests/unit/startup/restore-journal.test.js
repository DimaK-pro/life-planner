'use strict';
const crypto = require('node:crypto'),
    fs = require('node:fs'),
    fsp = require('node:fs/promises'),
    os = require('node:os'),
    path = require('node:path');
const { execFile } = require('node:child_process'),
    { promisify } = require('node:util'),
    exec = promisify(execFile);
const {
    assertRestoreJournalReady,
} = require('../../../startup/assertRestoreJournal');
const repo = path.resolve(__dirname, '../../../..'),
    backend = path.join(repo, 'backend'),
    helper = path.join(repo, 'scripts/life-planner/writer-lease.py'),
    start = path.join(backend, 'cmd/start.sh'),
    assertCli = path.join(backend, 'cmd/assert-restore-journal.js');
const HEX = 'a'.repeat(64),
    APP = 'a'.repeat(40),
    IMAGE = 'sha256:' + HEX,
    OLD = 'generation-old',
    TARGET = 'generation-target',
    RESTORE = 'restore-one';
const digest = (value) =>
    crypto.createHash('sha256').update(value).digest('hex');
function generation(id) {
    return {
        schema: 'life-planner-instance-generation-v1',
        generation_id: id,
        app_commit: APP,
        image_id: IMAGE,
        schema_version: '20260901000000',
        session_fingerprint: HEX,
        tree_digest: HEX,
        release_manifest_sha256: HEX,
        image_archive_sha256: HEX,
        hermes_archive_sha256: HEX,
        hermes_tree_digest: HEX,
        runtime_config_digest: HEX,
    };
}
function journal(id, phase) {
    return {
        schema: 'life-planner-restore-journal-v1',
        restore_id: id,
        phase,
        live_child: 'live-instance',
        staged_child: 'restore-staged-' + id,
        safety_child: 'recovery-retention/displaced-safety',
        old_generation_id: OLD,
        target_generation_id: TARGET,
        old_app_commit: APP,
        target_app_commit: APP,
        old_image_id: IMAGE,
        target_image_id: IMAGE,
        old_schema_version: '20260901000000',
        target_schema_version: '20260901000000',
        old_sqlite_version: '3.46.0',
        target_sqlite_version: '3.46.0',
        old_session_fingerprint: HEX,
        target_session_fingerprint: HEX,
        target_tree_digest: HEX,
        push_reenrollment_required: false,
    };
}
async function writeJson(file, value) {
    await fsp.writeFile(file, JSON.stringify(value) + '\n', { mode: 0o600 });
}
async function fixture({ phase = 'prepared', withJournal = true } = {}) {
    const root = await fsp.mkdtemp(
            path.join(os.tmpdir(), 'lp-restore-journal-')
        ),
        live = path.join(root, 'live-instance'),
        stage = path.join(root, 'restore-staged-' + RESTORE),
        retention = path.join(root, 'recovery-retention'),
        lease = path.join(root, 'life-planner-writer.lease');
    await fsp.writeFile(
        path.join(root, '.life-planner-operations-root'),
        'life-planner-operations-root-v1\n'
    );
    await Promise.all([
        fsp.mkdir(live),
        fsp.mkdir(stage),
        fsp.mkdir(retention),
    ]);
    const promoted = phase === 'promoted';
    await Promise.all([
        writeJson(
            path.join(live, '.life-planner-instance.json'),
            generation(promoted ? TARGET : OLD)
        ),
        writeJson(
            path.join(stage, '.life-planner-instance.json'),
            generation(promoted ? OLD : TARGET)
        ),
        fsp.writeFile(path.join(live, 'database.sqlite3'), 'live'),
        fsp.writeFile(path.join(stage, 'database.sqlite3'), 'stage'),
        fsp.writeFile(lease, '00000000-0000-4000-8000-0000000000e7\n', {
            mode: 0o600,
        }),
    ]);
    if (withJournal)
        await writeJson(
            path.join(root, 'restore-journal.json'),
            journal(RESTORE, phase)
        );
    return {
        root,
        live,
        stage,
        lease,
        journal: path.join(root, 'restore-journal.json'),
    };
}
test('normal startup accepts only a journal-free canonical live generation', async () => {
    const f = await fixture({ withJournal: false });
    expect(
        assertRestoreJournalReady({
            operationsRoot: f.root,
            dbPath: path.join(f.live, 'database.sqlite3'),
            mode: 'normal',
            nodeEnv: 'production',
        })
    ).toBe(true);
});
test.each([
    ['stage', 'prepared', 'stage'],
    ['post-promote', 'promoted', 'live'],
    ['rollback', 'rolled-back', 'live'],
])(
    '%s accepts only its exact authorized restore and generation',
    async (mode, phase, child) => {
        const f = await fixture({ phase });
        expect(
            assertRestoreJournalReady({
                operationsRoot: f.root,
                dbPath: path.join(f[child], 'database.sqlite3'),
                mode,
                restoreId: RESTORE,
                nodeEnv: 'production',
            })
        ).toBe(true);
    }
);
test('disabled mode is test-only and cannot carry restore authority', () => {
    expect(
        assertRestoreJournalReady({
            operationsRoot: null,
            dbPath: '/tmp/source-test.sqlite3',
            mode: 'disabled',
            restoreId: null,
            nodeEnv: 'test',
        })
    ).toBe(true);
    expect(() =>
        assertRestoreJournalReady({
            operationsRoot: null,
            dbPath: '/tmp/source-test.sqlite3',
            mode: 'disabled',
            restoreId: null,
            nodeEnv: 'production',
        })
    ).toThrow('RESTORE_JOURNAL_DISABLE_FORBIDDEN');
    expect(() =>
        assertRestoreJournalReady({
            operationsRoot: null,
            dbPath: '/tmp/source-test.sqlite3',
            mode: 'disabled',
            restoreId: RESTORE,
            nodeEnv: 'test',
        })
    ).toThrow('RESTORE_JOURNAL_DISABLE_FORBIDDEN');
});
test.each([
    ['stage', 'promoted', 'stage'],
    ['stage', 'rolled-back', 'stage'],
    ['post-promote', 'prepared', 'live'],
    ['post-promote', 'rolled-back', 'live'],
    ['rollback', 'prepared', 'live'],
    ['rollback', 'promoted', 'live'],
])('%s rejects wrong journal phase %s', async (mode, phase, child) => {
    const f = await fixture({ phase });
    expect(() =>
        assertRestoreJournalReady({
            operationsRoot: f.root,
            dbPath: path.join(f[child], 'database.sqlite3'),
            mode,
            restoreId: RESTORE,
            nodeEnv: 'production',
        })
    ).toThrow('RESTORE_JOURNAL_MODE_MISMATCH');
});
test('normal, missing/wrong ID, staged-child mutation, generation mismatch, and temporary journal fail closed', async () => {
    const active = await fixture();
    expect(() =>
        assertRestoreJournalReady({
            operationsRoot: active.root,
            dbPath: path.join(active.live, 'database.sqlite3'),
            mode: 'normal',
            nodeEnv: 'production',
        })
    ).toThrow('RESTORE_ACTIVE_JOURNAL');
    expect(() =>
        assertRestoreJournalReady({
            operationsRoot: active.root,
            dbPath: path.join(active.stage, 'database.sqlite3'),
            mode: 'stage',
            restoreId: null,
            nodeEnv: 'production',
        })
    ).toThrow();
    expect(() =>
        assertRestoreJournalReady({
            operationsRoot: active.root,
            dbPath: path.join(active.stage, 'database.sqlite3'),
            mode: 'stage',
            restoreId: 'wrong',
            nodeEnv: 'production',
        })
    ).toThrow('RESTORE_JOURNAL_AUTHORITY');
    const changed = journal(RESTORE, 'prepared');
    changed.staged_child = 'restore-staged-other';
    await writeJson(active.journal, changed);
    expect(() =>
        assertRestoreJournalReady({
            operationsRoot: active.root,
            dbPath: path.join(active.stage, 'database.sqlite3'),
            mode: 'stage',
            restoreId: RESTORE,
            nodeEnv: 'production',
        })
    ).toThrow('RESTORE_JOURNAL_AUTHORITY');
    await writeJson(active.journal, journal(RESTORE, 'prepared'));
    await writeJson(
        path.join(active.stage, '.life-planner-instance.json'),
        generation('generation-wrong')
    );
    expect(() =>
        assertRestoreJournalReady({
            operationsRoot: active.root,
            dbPath: path.join(active.stage, 'database.sqlite3'),
            mode: 'stage',
            restoreId: RESTORE,
            nodeEnv: 'production',
        })
    ).toThrow('RESTORE_JOURNAL_MODE_MISMATCH');
    const temporary = await fixture({ withJournal: false });
    await fsp.writeFile(
        path.join(temporary.root, '.restore-journal.1.tmp'),
        'partial'
    );
    expect(() =>
        assertRestoreJournalReady({
            operationsRoot: temporary.root,
            dbPath: path.join(temporary.live, 'database.sqlite3'),
            mode: 'normal',
            nodeEnv: 'production',
        })
    ).toThrow('RESTORE_JOURNAL_TEMPORARY_PRESENT');
});
test('symlink and FIFO journal replacements reject synchronously without opening the special file', async () => {
    for (const kind of ['symlink', 'fifo']) {
        const f = await fixture({ withJournal: false }),
            outside = path.join(f.root, 'outside.json');
        await writeJson(outside, journal(RESTORE, 'prepared'));
        if (kind === 'symlink') await fsp.symlink(outside, f.journal);
        else await exec('mkfifo', [f.journal]);
        expect(() =>
            assertRestoreJournalReady({
                operationsRoot: f.root,
                dbPath: path.join(f.stage, 'database.sqlite3'),
                mode: 'stage',
                restoreId: RESTORE,
                nodeEnv: 'production',
            })
        ).toThrow('RESTORE_JOURNAL_NOT_REGULAR');
    }
});
async function startup({ mode, withJournal }) {
    const f = await fixture({ withJournal }),
        bin = path.join(f.root, 'bin'),
        log = path.join(f.root, 'writer-calls');
    await fsp.mkdir(bin);
    const nodeWrapper =
            '#!/bin/sh\nif [ "$1" = "$LIFE_PLANNER_REAL_ASSERT" ]; then exec "$LIFE_PLANNER_REAL_NODE" "$@"; fi\nprintf "%s\\n" "$*" >> "$LIFE_PLANNER_STARTUP_TEST_LOG"\nexit 99\n',
        ordinary =
            '#!/bin/sh\nprintf "%s\\n" "$*" >> "$LIFE_PLANNER_STARTUP_TEST_LOG"\nexit 99\n';
    await Promise.all([
        fsp.writeFile(path.join(bin, 'node'), nodeWrapper, { mode: 0o755 }),
        fsp.writeFile(path.join(bin, 'npx'), ordinary, { mode: 0o755 }),
    ]);
    const env = {
        ...process.env,
        PATH: bin + path.delimiter + process.env.PATH,
        NODE_ENV: 'test',
        LIFE_PLANNER_ENABLED: 'true',
        LIFE_PLANNER_RECOVERY_MODE: mode,
        LIFE_PLANNER_RECOVERY_RESTORE_ID: '',
        LIFE_PLANNER_OPERATIONS_ROOT: f.root,
        LIFE_PLANNER_WRITER_LEASE_PATH: f.lease,
        LIFE_PLANNER_WRITER_LEASE_HELPER: helper,
        LIFE_PLANNER_REAL_ASSERT: assertCli,
        LIFE_PLANNER_REAL_NODE: process.execPath,
        LIFE_PLANNER_STARTUP_TEST_LOG: log,
        DB_FILE: path.join(f.live, 'database.sqlite3'),
    };
    let error = null;
    try {
        await exec(
            'python3',
            [
                helper,
                'exec',
                '--lease',
                f.lease,
                '--db',
                env.DB_FILE,
                '--',
                '/bin/sh',
                start,
            ],
            { cwd: backend, env }
        );
    } catch (value) {
        error = value;
    }
    return { ...f, log, error };
}
test('real start.sh rejects an unresolved journal before db-init, status, migration, user, or app commands', async () => {
    const f = await startup({ mode: 'normal', withJournal: true });
    expect(f.error).toBeTruthy();
    await expect(fsp.access(f.log)).rejects.toMatchObject({ code: 'ENOENT' });
});
test('real enabled source start has one explicit test-only disabled seam and proceeds past the pre-write guard', async () => {
    const f = await startup({ mode: 'disabled', withJournal: false });
    expect(f.error).toBeTruthy();
    expect(await fsp.readFile(f.log, 'utf8')).not.toBe('');
});
test('real finalizer CLI consumes its fixed marker using config.secret against an actual disposable model database', async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'lp-finalizer-cli-')),
        db = path.join(root, 'database.sqlite3'),
        marker = path.join(root, 'finalize-restored-instance.json'),
        session = 's'.repeat(64),
        env = {
            ...process.env,
            NODE_ENV: 'test',
            LIFE_PLANNER_ENABLED: 'true',
            DB_FILE: db,
            TUDUDI_SESSION_SECRET: session,
            SEQUELIZE_LOGGING: 'false',
        };
    await exec(
        process.execPath,
        [
            '-e',
            "const models=require('./models');models.sequelize.sync({force:true}).then(()=>models.sequelize.close())",
        ],
        { cwd: backend, env }
    );
    await writeJson(marker, {
        schema: 'life-planner-restore-finalization-v1',
        restore_id: RESTORE,
        new_session_fingerprint: digest(Buffer.from(session)),
        revoke_all_api_tokens: true,
        revoke_push: false,
    });
    await exec(process.execPath, ['cmd/finalize-restored-instance.js'], {
        cwd: backend,
        env,
    });
    await expect(fsp.access(marker)).rejects.toMatchObject({ code: 'ENOENT' });
});
