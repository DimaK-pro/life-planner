'use strict';
const fs = require('node:fs'),
    fsp = require('node:fs/promises'),
    http = require('node:http'),
    os = require('node:os'),
    path = require('node:path'),
    crypto = require('node:crypto');
const bcrypt = require('bcrypt'),
    app = require('../../app'),
    { ApiToken, Task } = require('../../models'),
    {
        createPlannerOwner,
        createPlannerTask,
    } = require('../helpers/plannerTestUtils');
const { execFile } = require('node:child_process'),
    { promisify } = require('node:util'),
    exec = promisify(execFile),
    repo = path.resolve(__dirname, '../../..'),
    {
        openVerifiedGeneration,
        openDirectory,
        openChildDirectory,
        readChild,
    } = require('../../startup/verifyRuntimeGeneration'),
    {
        environmentFromSnapshot,
    } = require('../../cmd/start-from-runtime-generation'),
    {
        deniedOld,
        ownerSession,
        plannerSmoke,
        recoveryFlows,
        recoveryReceiptKeySets,
        revokeToken,
    } = require('../../../scripts/life-planner/recovery-smoke');
const {
    releaseSmokeApplyRequestId,
} = require('../../../scripts/life-planner/release-smoke');
const seal = path.join(repo, 'scripts/life-planner/seal-recovery-set.js'),
    transfer = path.join(repo, 'scripts/life-planner/offhost-sftp.sh'),
    attestOffhost = path.join(repo, 'scripts/life-planner/attest-offhost.js');
async function regularBytes(root) {
    const values = [];
    async function visit(directory) {
        for (const name of (await fsp.readdir(directory)).sort()) {
            const child = path.join(directory, name),
                stat = await fsp.lstat(child);
            if (stat.isDirectory()) await visit(child);
            else if (stat.isFile() && !stat.isSymbolicLink())
                values.push(await fsp.readFile(child));
            else throw new Error('TEST_RECOVERY_SET_TYPE');
        }
    }
    await visit(root);
    return values;
}
test('CalDAV encryption fixture supports the migrated production table and an existing owner', async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'lp-caldav-seed-')),
        database = path.join(root, 'database.sqlite3'),
        key = path.join(root, 'encryption-key');
    await fsp.writeFile(key, crypto.randomBytes(32), { mode: 0o600 });
    await exec('sqlite3', [
        database,
        `CREATE TABLE users(id INTEGER PRIMARY KEY); INSERT INTO users(id) VALUES(7);
         CREATE TABLE caldav_remote_calendars(
           id INTEGER PRIMARY KEY AUTOINCREMENT,
           user_id INTEGER NOT NULL,
           name TEXT NOT NULL,
           server_url TEXT NOT NULL,
           calendar_path TEXT NOT NULL,
           username TEXT NOT NULL,
           password_encrypted TEXT NOT NULL,
           auth_type TEXT NOT NULL DEFAULT 'basic',
           enabled INTEGER NOT NULL DEFAULT 1,
           sync_direction TEXT NOT NULL DEFAULT 'bidirectional',
           last_sync_at DATETIME,
           last_sync_status TEXT,
           last_sync_error TEXT,
           server_ctag TEXT,
           server_sync_token TEXT,
           created_at DATETIME NOT NULL,
           updated_at DATETIME NOT NULL
         );`,
    ]);
    await exec(
        'node',
        [
            path.join(
                repo,
                'backend/tests/operations/seed-encrypted-caldav.js'
            ),
            database,
            key,
        ],
        { cwd: repo }
    );
    const row = JSON.parse(
        (
            await exec('sqlite3', [
                '-json',
                database,
                'SELECT user_id,name,server_url,calendar_path,username,password_encrypted,created_at,updated_at FROM caldav_remote_calendars',
            ])
        ).stdout
    )[0];
    expect(row).toMatchObject({
        user_id: 7,
        name: 'Recovery fixture',
        server_url: 'https://caldav.example.invalid',
        calendar_path: '/recovery-fixture',
        username: 'recovery-fixture',
        created_at: '2026-09-01T00:00:00.000Z',
        updated_at: '2026-09-01T00:00:00.000Z',
    });
    expect(JSON.parse(row.password_encrypted)).toEqual({
        iv: expect.stringMatching(/^[0-9a-f]{32}$/),
        encrypted: expect.any(String),
        authTag: expect.stringMatching(/^[0-9a-f]{32}$/),
    });
});
test('CalDAV encryption fixture rejects an unknown mandatory migrated column before insertion', async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'lp-caldav-seed-')),
        database = path.join(root, 'database.sqlite3'),
        key = path.join(root, 'encryption-key');
    await fsp.writeFile(key, crypto.randomBytes(32), { mode: 0o600 });
    await exec('sqlite3', [
        database,
        `CREATE TABLE caldav_remote_calendars(
           password_encrypted TEXT NOT NULL,
           future_required TEXT NOT NULL
         );`,
    ]);
    await expect(
        exec(
            'node',
            [
                path.join(
                    repo,
                    'backend/tests/operations/seed-encrypted-caldav.js'
                ),
                database,
                key,
            ],
            { cwd: repo }
        )
    ).rejects.toMatchObject({
        stderr: expect.stringContaining(
            'CALDAV_FIXTURE_MANDATORY_COLUMN_UNSUPPORTED:future_required'
        ),
    });
    const count = Number(
        (
            await exec('sqlite3', [
                database,
                'SELECT COUNT(*) FROM caldav_remote_calendars',
            ])
        ).stdout.trim()
    );
    expect(count).toBe(0);
});
test('recovery token revocation sends the bodyless DELETE required by the public planner route', async () => {
    const requests = [];
    const server = http.createServer((request, response) => {
        const chunks = [];
        request.on('data', (chunk) => chunks.push(chunk));
        request.on('end', () => {
            requests.push({
                method: request.method,
                contentLength: request.headers['content-length'],
                body: Buffer.concat(chunks),
            });
            response.setHeader('content-type', 'application/json');
            if (request.method === 'GET') {
                response.setHeader('etag', 'a'.repeat(64));
                response.end('{}');
                return;
            }
            if (
                request.method === 'DELETE' &&
                request.headers['content-length'] === undefined &&
                Buffer.concat(chunks).length === 0
            ) {
                response.end('{}');
                return;
            }
            response.statusCode = 422;
            response.end('{"code":"INVALID_BODY"}');
        });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
        await revokeToken(
            `http://127.0.0.1:${server.address().port}/`,
            { cookie: 'fixture=1', csrf: 'fixture-csrf' },
            1,
            '00000000-0000-4000-8000-0000000002e9'
        );
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
    expect(requests).toEqual([
        { method: 'GET', contentLength: undefined, body: Buffer.alloc(0) },
        { method: 'DELETE', contentLength: undefined, body: Buffer.alloc(0) },
    ]);
});
test('recovery smoke routes every deterministic receipt through a collision-checked database lineage', () => {
    expect(recoveryReceiptKeySets).toEqual({
        restored: [
            recoveryFlows.seed.issue,
            recoveryFlows.seed.apply,
            recoveryFlows.seed.revoke,
            recoveryFlows.stage.issue,
            recoveryFlows.stage.apply,
            recoveryFlows.stage.revoke,
            recoveryFlows.postPromote.issue,
            recoveryFlows.postPromote.apply,
            recoveryFlows.postPromote.push,
        ],
        rollback: [
            releaseSmokeApplyRequestId,
            recoveryFlows.seed.issue,
            recoveryFlows.seed.apply,
            recoveryFlows.rollback.issue,
            recoveryFlows.rollback.apply,
            recoveryFlows.rollback.revoke,
        ],
    });
    expect(Object.keys(recoveryReceiptKeySets).sort()).toEqual([
        'restored',
        'rollback',
    ]);
    for (const keys of Object.values(recoveryReceiptKeySets)) {
        expect(keys.every((key) => /^[0-9a-f-]{36}$/.test(key))).toBe(true);
        expect(new Set(keys).size).toBe(keys.length);
    }
});
test('descriptor-bound copy progresses when every guard rehashes the retained source descriptor', async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'lp-copy-fd-')),
        source = path.join(root, 'source'),
        destination = path.join(root, 'destination'),
        value = crypto.randomBytes(2 * 1024 * 1024 + 17);
    await fsp.writeFile(source, value);
    const program = `import hashlib,importlib.util,os,sys\nspec=importlib.util.spec_from_file_location('safe_pair','scripts/life-planner/safe-pair.py')\nsafe=importlib.util.module_from_spec(spec);spec.loader.exec_module(safe)\nsrc=os.open(sys.argv[1],os.O_RDONLY|os.O_NOFOLLOW);dst=os.open(sys.argv[2],os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)\nexpected=safe.identity(src,True)\nsafe.copy_fd(src,dst,lambda: safe.identity(src,True))\nos.close(dst);os.close(src)\n`;
    await exec('python3', ['-B', '-c', program, source, destination], {
        cwd: repo,
    });
    expect(
        crypto
            .createHash('sha256')
            .update(await fsp.readFile(destination))
            .digest('hex')
    ).toBe(crypto.createHash('sha256').update(value).digest('hex'));
});
test('restore CLI imports its real helper without writing bytecode into its source directory', async () => {
    const root = await fsp.mkdtemp(
        path.join(os.tmpdir(), 'lp-restore-source-')
    );
    for (const name of ['restore-instance.py', 'safe-pair.py']) {
        await fsp.copyFile(
            path.join(repo, 'scripts/life-planner', name),
            path.join(root, name)
        );
    }
    const env = { ...process.env };
    delete env.PYTHONDONTWRITEBYTECODE;
    delete env.PYTHONPYCACHEPREFIX;
    const result = await exec(
        'python3',
        [path.join(root, 'restore-instance.py'), '--help'],
        { cwd: root, env }
    );
    expect(result.stdout).toContain('usage:');
    expect(fs.existsSync(path.join(root, '__pycache__'))).toBe(false);
});
test('escrow is closed, authenticated, exact-role, and rejects the wrong KEK or either CalDAV ambiguity', async () => {
    const f = await require('./pair-fixture').createVerifiedPair(),
        kek = path.join(f.home, 'recovery-kek'),
        escrow = path.join(f.home, 'escrow.json'),
        receipt = path.join(f.home, 'recovery-set.json');
    await fsp.writeFile(kek, crypto.randomBytes(32), { mode: 0o600 });
    const args = [
        'seal',
        '--pair-manifest',
        path.join(f.backupRoot, 'pair', 'manifest.json'),
        '--kek-file',
        kek,
        '--session-secret-file',
        f.session,
        '--encryption-key-file',
        f.encryption,
        '--vapid-private-key-file',
        f.vapidPrivate,
        '--vapid-public-key-file',
        f.vapid,
        '--vapid-subject-file',
        f.vapidSubject,
        '--subscription-key-file',
        f.key,
        '--output',
        escrow,
        '--receipt-output',
        receipt,
    ];
    await exec('node', [seal, ...args], { cwd: repo });
    const envelope = JSON.parse(await fsp.readFile(escrow, 'utf8'));
    expect(Object.keys(envelope).sort()).toEqual([
        'aad',
        'alg',
        'ciphertext',
        'iv',
        'schema',
        'tag',
    ]);
    expect(JSON.stringify(envelope)).not.toContain(
        (await fsp.readFile(f.session)).toString('base64')
    );
    const wrong = path.join(f.home, 'wrong');
    await fsp.writeFile(wrong, crypto.randomBytes(32));
    await expect(
        exec(
            'node',
            [
                seal,
                'open',
                '--pair-manifest',
                path.join(f.backupRoot, 'pair', 'manifest.json'),
                '--kek-file',
                wrong,
                '--envelope',
                escrow,
                '--output-dir',
                path.join(f.home, 'wrong-open'),
            ],
            { cwd: repo }
        )
    ).rejects.toBeTruthy();
    await expect(
        exec('node', [seal, ...args, '--legacy-secret-key-file', f.secret], {
            cwd: repo,
        })
    ).rejects.toBeTruthy();
});
test('published source bytes are gone before fetch and only downloaded bytes reach verification and prepare', async () => {
    const harness = await require('./full-recovery-fixture').create({ repo }),
        published = await harness.publish();
    expect(published.mode).toBe('publish');
    await harness.destroyLocalSourceSet();
    await expect(fsp.access(harness.sourceRoot)).rejects.toMatchObject({
        code: 'ENOENT',
    });
    const downloaded = await harness.fetch();
    expect(downloaded.receipt.set_sha256).toBe(published.set_sha256);
    await harness.verifyDownloaded(downloaded);
    await harness.prepare('restore-one');
    expect(await harness.phase()).toBe('prepared');
    await harness.abortStage('restore-one');
    expect(await harness.archivedPhase('restore-one')).toBe(
        'stage-failed-closed'
    );
});
test('fake SFTP keeps recursively copied private files owner-readable on the Docker artifact bind mount', async () => {
    const remote = await fsp.mkdtemp(
            path.join('/artifacts', 'lp-fake-sftp-mode-')
        ),
        source = await fsp.mkdtemp(path.join(os.tmpdir(), 'lp-sftp-source-')),
        fetched = await fsp.mkdtemp(path.join(os.tmpdir(), 'lp-sftp-fetch-')),
        batch = path.join(source, 'batch'),
        tree = path.join(source, 'tree'),
        fakeSftp = path.join(repo, 'backend/tests/operations/fake-sftp.js');
    await fsp.rm(fetched, { recursive: true });
    try {
        await fsp.mkdir(path.join(remote, 'sets'));
        await fsp.mkdir(tree, { mode: 0o700 });
        await fsp.writeFile(path.join(tree, 'private'), 'recovery-bytes\n', {
            mode: 0o600,
        });
        await fsp.writeFile(
            batch,
            `put -Rf ${tree} /sets/set\nget -r /sets/set ${fetched}\n`
        );
        await exec(
            'node',
            [
                fakeSftp,
                '-b',
                batch,
                '-oHostName=127.0.0.1',
                '-oHostKeyAlias=recovery-fixture.invalid',
                'backup@recovery-fixture.invalid',
            ],
            {
                cwd: repo,
                env: {
                    ...process.env,
                    NODE_ENV: 'test',
                    LIFE_PLANNER_FAKE_SFTP_ROOT: remote,
                },
            }
        );
        expect(
            (await fsp.stat(path.join(remote, 'sets/set/private'))).mode & 0o700
        ).toBe(0o600);
        await expect(
            fsp.readFile(path.join(fetched, 'private'), 'utf8')
        ).resolves.toBe('recovery-bytes\n');
    } finally {
        await Promise.all(
            [remote, source, fetched].map((directory) =>
                fsp.rm(directory, { recursive: true, force: true })
            )
        );
    }
});
test('off-host runtime is a closed public artifact set and no plaintext secret bytes reach remote or download', async () => {
    const harness = await require('./full-recovery-fixture').create({ repo }),
        secretValues = await Promise.all(
            harness.secretNames.map((name) =>
                fsp.readFile(path.join(harness.sourceRoot, name))
            )
        );
    await harness.publish();
    expect(await fsp.readdir(path.join(harness.remoteSet, 'runtime'))).toEqual([
        'hermes-life-planner.tar',
        'life-planner.tar',
        'release-manifest.json',
    ]);
    for (const value of await regularBytes(harness.remoteSet))
        for (const secret of secretValues)
            expect(value.includes(secret)).toBe(false);
    await harness.destroyLocalSourceSet();
    const downloaded = await harness.fetch();
    expect(await fsp.readdir(downloaded.runtime)).toEqual([
        'hermes-life-planner.tar',
        'life-planner.tar',
        'release-manifest.json',
    ]);
    for (const value of await regularBytes(downloaded.root))
        for (const secret of secretValues)
            expect(value.includes(secret)).toBe(false);
});
test('off-host publication rejects any extra runtime entry before transfer', async () => {
    const harness = await require('./full-recovery-fixture').create({ repo });
    await fsp.writeFile(
        path.join(harness.sourceRoot, 'runtime/session.secret'),
        'must-not-transfer'
    );
    await expect(harness.publish()).rejects.toThrow();
    await expect(fsp.access(harness.remoteSet)).rejects.toMatchObject({
        code: 'ENOENT',
    });
});
test('SFTP remains bound to the attested address when the hostname changes after attestation', async () => {
    const harness = await require('./full-recovery-fixture').create({
            repo,
            dnsSwapAddress: '203.0.113.77',
        }),
        published = await harness.publish();
    expect(published.addresses).toEqual(['127.0.0.1']);
    expect(published.connect_address).toBe('127.0.0.1');
});
test('off-host attestation rejects an address assigned to the actual host snapshot', async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'lp-host-address-')),
        expected = path.join(root, 'expected-addresses'),
        hostAddresses = path.join(root, 'host-addresses');
    await fsp.writeFile(expected, '8.8.8.8\n');
    await fsp.writeFile(hostAddresses, '8.8.8.8\n');
    await expect(
        exec(
            'node',
            [attestOffhost, 'offhost.example', expected, hostAddresses],
            {
                cwd: repo,
                env: {
                    ...process.env,
                    NODE_ENV: 'test',
                    LIFE_PLANNER_ALLOW_TEST_OFFHOST: '1',
                    LIFE_PLANNER_TEST_OFFHOST_ADDRESSES: '8.8.8.8',
                },
            }
        )
    ).rejects.toMatchObject({
        stderr: expect.stringContaining('OFFHOST_ADDRESS_IS_LOCAL_HOST'),
    });
});
test('host-interface rejection canonicalizes equivalent IPv6 spellings', async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'lp-host-ipv6-')),
        expected = path.join(root, 'expected-addresses'),
        hostAddresses = path.join(root, 'host-addresses'),
        expanded = '2001:4860:4860:0:0:0:0:8888';
    await fsp.writeFile(expected, `${expanded}\n`);
    await fsp.writeFile(hostAddresses, '2001:4860:4860::8888\n');
    await expect(
        exec(
            'node',
            [attestOffhost, 'offhost.example', expected, hostAddresses],
            {
                cwd: repo,
                env: {
                    ...process.env,
                    NODE_ENV: 'test',
                    LIFE_PLANNER_ALLOW_TEST_OFFHOST: '1',
                    LIFE_PLANNER_TEST_OFFHOST_ADDRESSES: expanded,
                },
            }
        )
    ).rejects.toMatchObject({
        stderr: expect.stringContaining('OFFHOST_ADDRESS_IS_LOCAL_HOST'),
    });
});
test.each(['before-exchange', 'after-exchange'])(
    'journal replay converges after %s and retains exactly one displaced safety generation',
    async (killPoint) => {
        const harness = await require('./full-recovery-fixture').create({
                repo,
            }),
            published = await harness.publish();
        await harness.destroyLocalSourceSet();
        const downloaded = await harness.fetch();
        await harness.verifyDownloaded(downloaded);
        await harness.prepare('restore-crash');
        await harness.installJournalOnlyStageReceipt('restore-crash');
        await expect(
            harness.activate('restore-crash', { killPoint })
        ).rejects.toBeTruthy();
        await harness.recoverPromote('restore-crash');
        await harness.installJournalOnlyPostReceipt('restore-crash');
        await harness.commit('restore-crash');
        expect(await harness.archivedPhase('restore-crash')).toBe('committed');
        await expect(harness.prepare('restore-two')).rejects.toThrow(
            /displaced safety generation/i
        );
    }
);
test('Docker Desktop bind mounts fail closed when atomic generation exchange is unsupported', async () => {
    const harness = await require('./full-recovery-fixture').create({
            repo,
            rootParent: '/artifacts',
        }),
        id = 'bind-fail-closed';
    try {
        await harness.publish();
        await harness.destroyLocalSourceSet();
        const downloaded = await harness.fetch();
        await harness.verifyDownloaded(downloaded);
        await harness.prepare(id);
        await harness.installJournalOnlyStageReceipt(id);
        const before = await fsp.readFile(
            path.join(harness.live, '.life-planner-instance.json'),
            'utf8'
        );
        await expect(harness.activate(id)).rejects.toMatchObject({
            stderr: expect.stringContaining(
                'atomic generation exchange unsupported'
            ),
        });
        expect(
            await fsp.readFile(
                path.join(harness.live, '.life-planner-instance.json'),
                'utf8'
            )
        ).toBe(before);
        expect(await harness.phase()).toBe('stage-accepted');
    } finally {
        await fsp.rm(harness.root, { recursive: true, force: true });
    }
});
test('disposable QA can explicitly exercise recovery on a Docker Desktop bind mount without weakening production', async () => {
    const harness = await require('./full-recovery-fixture').create({
            repo,
            rootParent: '/artifacts',
        }),
        id = 'bind-disposable-exchange';
    try {
        await harness.publish();
        await harness.destroyLocalSourceSet();
        const downloaded = await harness.fetch();
        await harness.verifyDownloaded(downloaded);
        await harness.prepare(id);
        await harness.installJournalOnlyStageReceipt(id);
        const before = JSON.parse(
                await fsp.readFile(
                    path.join(harness.live, '.life-planner-instance.json'),
                    'utf8'
                )
            ),
            journal = JSON.parse(
                await fsp.readFile(
                    path.join(harness.root, 'restore-journal.json'),
                    'utf8'
                )
            );
        await harness.activate(id, { allowTestNonAtomicExchange: true });
        expect(
            JSON.parse(
                await fsp.readFile(
                    path.join(harness.live, '.life-planner-instance.json'),
                    'utf8'
                )
            ).generation_id
        ).toBe(journal.target_generation_id);
        await harness.recoverRollback(id, {
            allowTestNonAtomicExchange: true,
        });
        expect(
            JSON.parse(
                await fsp.readFile(
                    path.join(harness.live, '.life-planner-instance.json'),
                    'utf8'
                )
            ).generation_id
        ).toBe(before.generation_id);
    } finally {
        await fsp.rm(harness.root, { recursive: true, force: true });
    }
});
async function preparedArchivalHarness(id) {
    const harness = await require('./full-recovery-fixture').create({ repo });
    await harness.publish();
    await harness.destroyLocalSourceSet();
    const downloaded = await harness.fetch();
    await harness.verifyDownloaded(downloaded);
    await harness.prepare(id);
    return harness;
}
test('stage-failed archiving resumes idempotently after a crash', async () => {
    const id = 'archive-stage-failed',
        harness = await preparedArchivalHarness(id);
    await expect(
        harness.abortStage(id, { killPoint: 'after-archiving-stage-failed' })
    ).rejects.toBeTruthy();
    await harness.abortStage(id);
    await harness.abortStage(id);
    expect(await harness.archivedPhase(id)).toBe('stage-failed-closed');
});
test('commit archiving resumes idempotently after a crash', async () => {
    const id = 'archive-commit',
        harness = await preparedArchivalHarness(id);
    await harness.installJournalOnlyStageReceipt(id);
    await harness.activate(id);
    await harness.installJournalOnlyPostReceipt(id);
    await expect(
        harness.commit(id, { killPoint: 'after-archiving-commit' })
    ).rejects.toBeTruthy();
    await harness.commit(id);
    await harness.commit(id);
    expect(await harness.archivedPhase(id)).toBe('committed');
});
test('rollback archiving resumes idempotently after a crash', async () => {
    const id = 'archive-rollback',
        harness = await preparedArchivalHarness(id);
    await harness.installJournalOnlyStageReceipt(id);
    await harness.activate(id);
    await harness.recoverRollback(id);
    await harness.installJournalOnlyRollbackReceipt(id);
    await expect(
        harness.closeRollback(id, { killPoint: 'after-archiving-rollback' })
    ).rejects.toBeTruthy();
    await harness.closeRollback(id);
    await harness.closeRollback(id);
    expect(await harness.archivedPhase(id)).toBe('rollback-closed');
});
test('the full recovery orchestrator resumes every terminal archiving phase', async () => {
    const source = await fsp.readFile(
        path.join(repo, 'scripts/life-planner/full-recovery-acceptance.sh'),
        'utf8'
    );
    for (const phase of [
        'archiving-stage-failed',
        'archiving-rollback',
        'archiving-commit',
    ])
        expect(source).toContain(phase);
    expect(source).toMatch(/archiving-commit\|committed[\s\S]+commit/);
    expect(source).toMatch(
        /rolled-back\|archiving-rollback[\s\S]+close-rollback/
    );
});
test('full recovery acceptance initializes derived paths under Bash nounset', async () => {
    const source = await fsp.readFile(
            path.join(repo, 'scripts/life-planner/build-local-release.sh'),
            'utf8'
        ),
        start = source.indexOf('run_full_recovery_acceptance() {'),
        body = source.slice(
            start,
            source.indexOf('  [[ "$target_container"', start)
        ),
        declaration = body.slice(body.indexOf('\n') + 1);
    const { stdout } = await exec(
        'bash',
        [
            '-u',
            '-c',
            `probe() {\n${declaration}  printf '%s\\n' "$source_host" "$source_container" "$rollback_proof"\n}\nprobe /tmp/release /operations/release ${'1'.repeat(40)} restore-one /artifacts/release-${'2'.repeat(40)}`,
        ],
        { cwd: repo, env: { ...process.env, BASH_ENV: '/dev/null' } }
    );
    expect(stdout.trim().split('\n')).toEqual([
        '/tmp/release/recovery-source-restore-one',
        '/operations/recovery-source-restore-one',
        '/tmp/release/recovery-retention/rollback-injection.json',
    ]);
});
test('a second successive update takes predecessor runtime from retained top-level release artifacts', async () => {
    const build = await fsp.readFile(
            path.join(repo, 'scripts/life-planner/build-local-release.sh'),
            'utf8'
        ),
        start = build.indexOf('// BUILD_RECOVERY_SOURCE_START'),
        end = build.indexOf('// BUILD_RECOVERY_SOURCE_END', start),
        program = build.slice(start, end),
        root = await fsp.mkdtemp(path.join(os.tmpdir(), 'lp-successive-')),
        operations = path.join(root, 'operations'),
        artifacts = path.join(root, 'artifacts'),
        predecessorCommit = 'a'.repeat(40),
        previousCommit = 'b'.repeat(40),
        target = path.join(artifacts, `release-${previousCommit}`),
        source = path.join(operations, 'recovery-source-next'),
        pair = path.join(target, 'backup-root/backup-pair'),
        mutableRuntime = path.join(target, 'live-instance/runtime'),
        previousManifest = `${JSON.stringify({
            schema: 'life-planner-local-release-v2',
            app: { commit: previousCommit },
        })}\n`,
        predecessorManifest = `${JSON.stringify({
            schema: 'life-planner-local-release-v2',
            app: { commit: predecessorCommit },
        })}\n`;
    await Promise.all([
        fsp.mkdir(operations, { recursive: true }),
        fsp.mkdir(pair, { recursive: true }),
        fsp.mkdir(mutableRuntime, { recursive: true }),
    ]);
    await Promise.all([
        fsp.writeFile(
            path.join(pair, 'manifest.json'),
            `${JSON.stringify({ app_commit: previousCommit })}\n`
        ),
        fsp.writeFile(path.join(pair, 'COMPLETE'), 'complete\n'),
        fsp.writeFile(path.join(target, 'life-planner.tar'), 'previous-app'),
        fsp.writeFile(
            path.join(target, 'hermes-life-planner.tar'),
            'previous-hermes'
        ),
        fsp.writeFile(
            path.join(target, `${previousCommit}.json`),
            previousManifest
        ),
        fsp.writeFile(
            path.join(mutableRuntime, 'life-planner.tar'),
            'predecessor-app'
        ),
        fsp.writeFile(
            path.join(mutableRuntime, 'hermes-life-planner.tar'),
            'predecessor-hermes'
        ),
        fsp.writeFile(
            path.join(mutableRuntime, 'release-manifest.json'),
            predecessorManifest
        ),
        ...[
            'session-secret',
            'subscription-key',
            'encryption-key',
            'vapid-private',
            'vapid-public',
            'vapid-subject',
        ].map((name) => fsp.writeFile(path.join(target, name), `${name}\n`)),
    ]);
    await exec(
        process.execPath,
        ['-e', program, 'task30-script', source, target, operations, artifacts],
        { cwd: repo }
    );
    await expect(
        fsp.readFile(path.join(source, 'runtime/life-planner.tar'), 'utf8')
    ).resolves.toBe('previous-app');
    await expect(
        fsp.readFile(
            path.join(source, 'runtime/hermes-life-planner.tar'),
            'utf8'
        )
    ).resolves.toBe('previous-hermes');
    await expect(
        fsp.readFile(path.join(source, 'runtime/release-manifest.json'), 'utf8')
    ).resolves.toBe(previousManifest);
});
test('application and host-side tools share the invoking uid across every compose start', async () => {
    const build = await fsp.readFile(
            path.join(repo, 'scripts/life-planner/build-local-release.sh'),
            'utf8'
        ),
        compose = await fsp.readFile(
            path.join(repo, 'deploy/docker-compose.local-release.yml'),
            'utf8'
        ),
        accept = await fsp.readFile(
            path.join(repo, 'scripts/life-planner/accept-restored-stage.sh'),
            'utf8'
        ),
        start = build.indexOf('set_compose_environment() {'),
        definition = build.slice(
            start,
            build.indexOf('\n}\n\nseal_generation_runtime()', start) + 2
        ),
        { stdout } = await exec(
            'bash',
            [
                '-u',
                '-c',
                `${definition}\nset_compose_environment /tmp/release sha256:${'1'.repeat(64)} 39002\nprintf '%s:%s\\n' "$LIFE_PLANNER_APP_UID" "$LIFE_PLANNER_APP_GID"`,
            ],
            { cwd: repo, env: { ...process.env, BASH_ENV: '/dev/null' } }
        );
    expect(stdout.trim()).toBe(`${process.getuid()}:${process.getgid()}`);
    expect(compose).toContain(
        'user: ${LIFE_PLANNER_APP_UID:?}:${LIFE_PLANNER_APP_GID:?}'
    );
    expect(accept).toContain('LIFE_PLANNER_APP_UID="$(id -u)"');
    expect(build).not.toContain('chown -R 1001:1001 /app/operations');
});
test('recovery fixture key generation is independent of a passwd entry for the invoking uid', async () => {
    const build = await fsp.readFile(
            path.join(repo, 'scripts/life-planner/build-local-release.sh'),
            'utf8'
        ),
        command = build.match(/^\s+.*ssh-keygen[^\n]+$/m)?.[0],
        launcher = path.join(repo, 'scripts/life-planner/with-host-user.sh'),
        launcherSource = await fsp.readFile(launcher, 'utf8'),
        offhost = await fsp.readFile(transfer, 'utf8'),
        root = await fsp.mkdtemp(path.join(os.tmpdir(), 'lp-ssh-keygen-')),
        identity = path.join(root, 'identity');
    expect(command).toContain(
        'scripts/life-planner/with-host-user.sh ssh-keygen'
    );
    expect(command).toContain('-C "life-planner-recovery-$restore_id"');
    for (const value of [
        '/sbin/ldconfig',
        'LD_PRELOAD',
        'NSS_WRAPPER_PASSWD',
        'NSS_WRAPPER_GROUP',
        'getent passwd "$uid"',
        'getent group "$gid"',
    ])
        expect(launcherSource).toContain(value);
    expect(offhost).toContain('with-host-user.sh');
    expect(offhost).not.toContain('ldconfig -p');
    expect(offhost).not.toContain('getent passwd');
    await exec(launcher, [
        'ssh-keygen',
        '-q',
        '-t',
        'ed25519',
        '-N',
        '',
        '-C',
        'life-planner-recovery-test',
        '-f',
        identity,
    ]);
    await expect(fsp.readFile(`${identity}.pub`, 'utf8')).resolves.toMatch(
        / life-planner-recovery-test\n$/
    );
});
test('generation-aware non-root Compose launcher overrides the legacy image entrypoint', async () => {
    const source = await fsp.readFile(
            path.join(repo, 'deploy/docker-compose.local-release.yml'),
            'utf8'
        ),
        service = require('js-yaml').load(source).services['life-planner'];
    expect(service.user).toBe(
        '${LIFE_PLANNER_APP_UID:?}:${LIFE_PLANNER_APP_GID:?}'
    );
    expect(service.entrypoint).toEqual(['dumb-init', '--']);
    expect(service.command).toEqual([
        'node',
        '/app/backend/cmd/start-from-runtime-generation.js',
    ]);
});
test('bootstrap uses the canonical generation-aware Compose launcher without altering predecessor source', async () => {
    const build = await fsp.readFile(
            path.join(repo, 'scripts/life-planner/build-local-release.sh'),
            'utf8'
        ),
        call = build.match(
            /^\s+materialize_pair "\$BOOTSTRAP_SOURCE_HOST"[^\n]+$/m
        )?.[0];
    expect(call).toBeTruthy();
    const { stdout } = await exec(
        'bash',
        ['-u', '-c', `materialize_pair(){ printf '%s\\n' "$6"; }\n${call}`],
        {
            cwd: repo,
            env: {
                ...process.env,
                BASH_ENV: '/dev/null',
                REPO_ROOT: repo,
                BOOTSTRAP_SOURCE_HOST: '/tmp/readonly-predecessor-source',
                PREVIOUS_APP_COMMIT: '1'.repeat(40),
                PREVIOUS_RELEASE_HOST: '/tmp/disposable-predecessor-release',
                PREVIOUS_RELEASE_CONTAINER: '/artifacts/disposable-release',
            },
        }
    );
    expect(stdout.trim()).toBe(
        path.join(repo, 'deploy/docker-compose.local-release.yml')
    );
});
test('post-promote output commit survives a crash after token durability but before its receipt', async () => {
    const accept = await fsp.readFile(
            path.join(repo, 'scripts/life-planner/accept-restored-stage.sh'),
            'utf8'
        ),
        marker = 'ops_script "$SHUTTLE/receipt.json"',
        start = accept.indexOf('\n', accept.indexOf(marker)) + 1,
        end = accept.indexOf('\nNODE', start),
        program = accept.slice(start, end),
        root = await fsp.mkdtemp(path.join(os.tmpdir(), 'lp-output-commit-')),
        receiptSource = path.join(root, 'receipt-source'),
        receiptTarget = path.join(root, 'receipt-target'),
        tokenSource = path.join(root, 'token-source'),
        tokenTarget = path.join(root, 'token-target'),
        token = `tt_${'1'.repeat(64)}\n`;
    await fsp.writeFile(receiptSource, '{"result":"passed"}\n', {
        mode: 0o600,
    });
    await fsp.writeFile(tokenSource, token, { mode: 0o600 });
    await expect(
        exec(
            'node',
            [
                '-e',
                program,
                'task30-script',
                receiptSource,
                receiptTarget,
                tokenSource,
                tokenTarget,
            ],
            {
                cwd: repo,
                env: {
                    ...process.env,
                    NODE_ENV: 'test',
                    LIFE_PLANNER_ACCEPT_FAIL_POINT: 'after-token',
                },
            }
        )
    ).rejects.toBeTruthy();
    expect(await fsp.readFile(tokenTarget, 'utf8')).toBe(token);
    await expect(fsp.access(receiptTarget)).rejects.toMatchObject({
        code: 'ENOENT',
    });
    await exec(
        'node',
        [
            '-e',
            program,
            'task30-script',
            receiptSource,
            receiptTarget,
            tokenSource,
            tokenTarget,
        ],
        { cwd: repo }
    );
    expect(await fsp.readFile(receiptTarget, 'utf8')).toBe(
        '{"result":"passed"}\n'
    );
    expect(await fsp.readFile(tokenTarget, 'utf8')).toBe(token);
});
test('post-promote planner smoke retries the real get-preview-apply flow after its first apply committed', async () => {
    const taskUid = '00000000-0000-4000-8000-0000000002e6',
        requestId = '00000000-0000-4000-8000-0000000002e7',
        token = `tt_${'1'.repeat(64)}`,
        owner = await createPlannerOwner({
            email: 'recovery-retry@example.invalid',
            uid: '00000000-0000-4000-8000-0000000002f0',
            timezone: 'Europe/Moscow',
        });
    await ApiToken.create({
        user_id: owner.id,
        name: 'Recovery retry',
        token_hash: await bcrypt.hash(token, 4),
        token_prefix: token.slice(0, 12),
        abilities: ['life-planner:mcp'],
        expires_at: null,
        revoked_at: null,
    });
    global.seedLifePlannerReadinessForOwner(owner);
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
        const address = server.address(),
            base = `http://127.0.0.1:${address.port}/`;
        await plannerSmoke(base, token, taskUid, requestId);
        await expect(
            Task.findOne({ where: { user_id: owner.id, uid: taskUid } })
        ).resolves.toMatchObject({
            name: 'Restored acceptance task',
            planner_revision: 1,
        });
        // The process can crash before the token/receipt barrier here.  A
        // restarted acceptance must execute the whole smoke again.
        await plannerSmoke(base, token, taskUid, requestId);
        await expect(
            Task.findOne({ where: { user_id: owner.id, uid: taskUid } })
        ).resolves.toMatchObject({
            name: 'Restored acceptance task (retry)',
            planner_revision: 2,
        });
        const conflictUid = '00000000-0000-4000-8000-0000000002f1';
        await createPlannerTask(owner, {
            uid: conflictUid,
            name: 'Existing owner task',
            planner_revision: 1,
        });
        await expect(
            plannerSmoke(
                base,
                token,
                conflictUid,
                '00000000-0000-4000-8000-0000000002f2'
            )
        ).rejects.toThrow('RECOVERY_TASK_CONFLICT');
        await expect(
            Task.findOne({ where: { user_id: owner.id, uid: conflictUid } })
        ).resolves.toMatchObject({
            name: 'Existing owner task',
            planner_revision: 1,
        });
    } finally {
        await new Promise((resolve, reject) =>
            server.close((error) => (error ? reject(error) : resolve()))
        );
    }
});
test('restored acceptance authenticates with target-owner credentials when current and predecessor owners differ', async () => {
    const root = await fsp.mkdtemp(
            path.join(os.tmpdir(), 'lp-owner-mismatch-')
        ),
        currentEmail = path.join(root, 'current.email'),
        currentPassword = path.join(root, 'current.password'),
        targetEmail = path.join(root, 'target.email'),
        targetPassword = path.join(root, 'target.password'),
        server = http.createServer((request, response) => {
            const chunks = [];
            request.on('data', (chunk) => chunks.push(chunk));
            request.on('end', () => {
                if (request.url === '/api/login') {
                    const body = JSON.parse(
                        Buffer.concat(chunks).toString('utf8')
                    );
                    if (
                        body.email !== 'target@example.invalid' ||
                        body.password !== 'target-password'
                    ) {
                        response.writeHead(401, {
                            'content-type': 'application/json',
                        });
                        response.end('{"error":"invalid"}');
                        return;
                    }
                    response.writeHead(200, {
                        'content-type': 'application/json',
                        'set-cookie': 'connect.sid=target-owner; HttpOnly',
                    });
                    response.end('{"ok":true}');
                    return;
                }
                expect(request.url).toBe('/api/csrf-token');
                expect(request.headers.cookie).toBe('connect.sid=target-owner');
                response.writeHead(200, {
                    'content-type': 'application/json',
                });
                response.end('{"csrfToken":"target-csrf"}');
            });
        });
    await Promise.all([
        fsp.writeFile(currentEmail, 'current@example.invalid\n', {
            mode: 0o600,
        }),
        fsp.writeFile(currentPassword, 'current-password\n', { mode: 0o600 }),
        fsp.writeFile(targetEmail, 'target@example.invalid\n', { mode: 0o600 }),
        fsp.writeFile(targetPassword, 'target-password\n', { mode: 0o600 }),
    ]);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
        const address = server.address(),
            base = `http://127.0.0.1:${address.port}/`;
        await expect(
            ownerSession(base, currentEmail, currentPassword)
        ).rejects.toThrow('RECOVERY_LOGIN_401');
        await expect(
            ownerSession(base, targetEmail, targetPassword)
        ).resolves.toEqual({
            cookie: 'connect.sid=target-owner',
            csrf: 'target-csrf',
        });
    } finally {
        await new Promise((resolve, reject) =>
            server.close((error) => (error ? reject(error) : resolve()))
        );
    }
    const orchestrator = await fsp.readFile(
        path.join(repo, 'scripts/life-planner/full-recovery-acceptance.sh'),
        'utf8'
    );
    expect(orchestrator).toMatch(
        /accept-restored-stage\.sh" stage[^\n]+--owner-email-file "\$TARGET_OWNER_EMAIL"[^\n]+--owner-password-file "\$TARGET_OWNER_PASSWORD"/
    );
    expect(orchestrator).toMatch(
        /accept-restored-stage\.sh" post-promote[^\n]+--owner-email-file "\$TARGET_OWNER_EMAIL"[^\n]+--owner-password-file "\$TARGET_OWNER_PASSWORD"/
    );
    expect(orchestrator).toMatch(
        /accept-restored-stage\.sh" rollback[^\n]+--owner-email-file "\$CURRENT_OWNER_EMAIL"[^\n]+--owner-password-file "\$CURRENT_OWNER_PASSWORD"/
    );
});
test('old-session denial rejects a current-user server error instead of accepting it as logout', async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'lp-old-auth-')),
        cookie = path.join(root, 'cookie'),
        token = path.join(root, 'token'),
        originalFetch = global.fetch;
    await fsp.writeFile(cookie, 'connect.sid=old-session\n', { mode: 0o600 });
    await fsp.writeFile(token, `tt_${'1'.repeat(64)}\n`, { mode: 0o600 });
    const responses = [
        new Response('{"error":"server"}', {
            status: 500,
            headers: { 'content-type': 'application/json' },
        }),
        new Response('{}', { status: 401 }),
        new Response('{}', { status: 401 }),
    ];
    global.fetch = jest.fn(async () => responses.shift());
    try {
        await expect(
            deniedOld(new URL('http://127.0.0.1:39002/'), cookie, token)
        ).rejects.toThrow('RECOVERY_OLD_CREDENTIAL_ACCEPTED');
    } finally {
        global.fetch = originalFetch;
    }
});
test('old credentials are denied by the canonical Life Planner authentication boundary', async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'lp-old-auth-')),
        cookie = path.join(root, 'cookie'),
        token = path.join(root, 'token'),
        originalFetch = global.fetch;
    await fsp.writeFile(cookie, 'connect.sid=old-session\n', { mode: 0o600 });
    await fsp.writeFile(token, `tt_${'1'.repeat(64)}\n`, { mode: 0o600 });
    const responses = [
        new Response('{"code":"AUTHENTICATION_REQUIRED"}', {
            status: 401,
            headers: { 'content-type': 'application/json' },
        }),
        new Response('{"error":"Invalid or expired API token"}', {
            status: 401,
            headers: { 'content-type': 'application/json' },
        }),
        new Response('{"error":"Invalid or expired API token"}', {
            status: 401,
            headers: { 'content-type': 'application/json' },
        }),
    ];
    global.fetch = jest.fn(async () => responses.shift());
    try {
        await expect(
            deniedOld(new URL('http://127.0.0.1:39002/'), cookie, token)
        ).resolves.toBeUndefined();
    } finally {
        global.fetch = originalFetch;
    }
});
test('old-session denial rejects a non-canonical unauthorized response', async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'lp-old-auth-')),
        cookie = path.join(root, 'cookie'),
        token = path.join(root, 'token'),
        originalFetch = global.fetch;
    await fsp.writeFile(cookie, 'connect.sid=old-session\n', { mode: 0o600 });
    await fsp.writeFile(token, `tt_${'1'.repeat(64)}\n`, { mode: 0o600 });
    const responses = [
        new Response('{"error":"unauthorized"}', {
            status: 401,
            headers: { 'content-type': 'application/json' },
        }),
        new Response('{}', { status: 401 }),
        new Response('{}', { status: 401 }),
    ];
    global.fetch = jest.fn(async () => responses.shift());
    try {
        await expect(
            deniedOld(new URL('http://127.0.0.1:39002/'), cookie, token)
        ).rejects.toThrow('RECOVERY_OLD_CREDENTIAL_ACCEPTED');
    } finally {
        global.fetch = originalFetch;
    }
});
test('host acceptance source calls every production boundary and contains no substitute SQL/token assertions', async () => {
    const source = await fsp.readFile(
        path.join(repo, 'scripts/life-planner/full-recovery-acceptance.sh'),
        'utf8'
    );
    for (const name of [
        'seal-recovery-set.js',
        'offhost-sftp.sh',
        'verify-backup.sh',
        'restore-instance.sh',
        'accept-restored-stage.sh',
    ])
        expect(source).toContain(name);
    expect(source).toMatch(
        /publish[\s\S]+rmSync\(source[\s\S]+fetch[\s\S]+verify-backup/
    );
    expect(source).not.toMatch(
        /INSERT INTO api_tokens|self-test-restored-db|docker\.sock/
    );
});
test('host orchestration keeps Node inside pinned wrappers with canonical mounts and explicit transport environment', async () => {
    const release = await fsp.readFile(
            path.join(repo, 'scripts/life-planner/build-local-release.sh'),
            'utf8'
        ),
        recovery = await fsp.readFile(
            path.join(repo, 'scripts/life-planner/full-recovery-acceptance.sh'),
            'utf8'
        ),
        accept = await fsp.readFile(
            path.join(repo, 'scripts/life-planner/accept-restored-stage.sh'),
            'utf8'
        ),
        offhost = await fsp.readFile(transfer, 'utf8'),
        rollback = await fsp.readFile(
            path.join(repo, 'docs/runbooks/release-rollback.md'),
            'utf8'
        );
    expect(release).not.toMatch(
        /run-node22\.sh"? (?:exec|ops-exec)[^\n]* node - [^\n]*<<'NODE'/
    );
    expect(recovery).not.toMatch(/"\$\{OPS\[@\]\}" node - [^\n]*<<'NODE'/);
    expect(accept).not.toMatch(/^(?:IMAGE_ID|APP_COMMIT)=\$\(node |^node /m);
    expect(release).toContain(
        'source_container="/operations/recovery-source-$restore_id"'
    );
    expect(recovery).toMatch(/OFFHOST_ENV=\(env NODE_ENV=/);
    expect(recovery).not.toContain('LIFE_PLANNER_TEST_SFTP_BIN');
    expect(offhost).not.toContain('LIFE_PLANNER_TEST_SFTP_BIN');
    expect(accept).toContain('run-node22.sh" ops-exec');
    expect(accept).toContain('run-node22.sh" loopback-exec');
    expect(accept).toContain('RECOVERY_SMOKE_SHUTTLE');
    expect(accept).not.toContain(
        'operations root must be a pinned artifact child'
    );
    expect(rollback).not.toMatch(/\$\(node -e/);
});
test('release acceptance injects a real post-promotion failure and hash-binds production-image rollback smoke', async () => {
    const recovery = await fsp.readFile(
            path.join(repo, 'scripts/life-planner/full-recovery-acceptance.sh'),
            'utf8'
        ),
        release = await fsp.readFile(
            path.join(repo, 'scripts/life-planner/build-local-release.sh'),
            'utf8'
        );
    expect(recovery).toMatch(
        /recover\(\)[\s\S]+accept-restored-stage\.sh" rollback[\s\S]+close-rollback[\s\S]+trap recover[\s\S]+LIFE_PLANNER_RECOVERY_FAIL_POINT[\s\S]+post-promote-smoke/
    );
    for (const value of [
        'recovery-failure-$APP_COMMIT',
        'LIFE_PLANNER_RECOVERY_FAIL_POINT=post-promote-smoke',
        'rollback-injection.json',
        'release-rollback-acceptance.json',
    ])
        expect(release).toContain(value);
    expect(release).toMatch(
        /materialize_pair[\s\S]+run_full_recovery_acceptance[\s\S]+ rollback/
    );
});
test('the predecessor state is seeded before its backup and recovery acceptance queries the restored state', async () => {
    const build = await fsp.readFile(
            path.join(repo, 'scripts/life-planner/build-local-release.sh'),
            'utf8'
        ),
        smoke = await fsp.readFile(
            path.join(repo, 'scripts/life-planner/recovery-smoke.js'),
            'utf8'
        ),
        materialize = build.slice(
            build.indexOf('materialize_pair()'),
            build.indexOf('run_full_recovery_acceptance()')
        );
    expect(materialize).toContain('--mode seed-predecessor');
    expect(materialize.indexOf('--mode seed-predecessor')).toBeLessThan(
        materialize.indexOf('backup.sh')
    );
    expect(smoke).toMatch(
        /mode\s*===\s*'seed-predecessor'[\s\S]+seedRecoveryState/
    );
    expect(smoke).toMatch(
        /mode\s*!==\s*['"]rollback['"][\s\S]+assertRecoveredSeed/
    );
});
test('production off-host mode rejects loopback even with syntactically complete identity and address pins', async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'lp-offhost-')),
        known = path.join(root, 'known_hosts'),
        identity = path.join(root, 'identity'),
        addresses = path.join(root, 'addresses'),
        hostAddresses = path.join(root, 'host-addresses');
    await fsp.writeFile(
        known,
        'example.invalid ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEQ2IyY49m4QYGGDkrQouco8lJubMAoIx2eb5WE7Au7D\n',
        { mode: 0o600 }
    );
    await fsp.writeFile(identity, 'fixture-only\n', { mode: 0o600 });
    await fsp.writeFile(addresses, '127.0.0.1\n', { mode: 0o600 });
    await fsp.writeFile(hostAddresses, '192.0.2.10\n', { mode: 0o600 });
    await expect(
        exec(
            transfer,
            [
                'fetch',
                '--destination',
                path.join(root, 'fetch'),
                '--host',
                'example.invalid',
                '--user',
                'backup',
                '--remote-root',
                '/sets',
                '--set-id',
                'set-1',
                '--known-hosts',
                known,
                '--identity-file',
                identity,
                '--expected-addresses-file',
                addresses,
                '--host-addresses-file',
                hostAddresses,
            ],
            {
                cwd: repo,
                env: {
                    ...process.env,
                    LIFE_PLANNER_TEST_OFFHOST_ADDRESSES: '127.0.0.1',
                },
            }
        )
    ).rejects.toBeTruthy();
});
test('runtime generation child reads remain descriptor-bound and a swap-back/symlink replacement is rejected', async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'lp-generation-fd-')),
        live = path.join(root, 'live-instance'),
        held = path.join(root, 'held-generation'),
        outside = await fsp.mkdtemp(
            path.join(os.tmpdir(), 'lp-generation-outside-')
        );
    await fsp.mkdir(path.join(live, 'runtime'), { recursive: true });
    await fsp.writeFile(
        path.join(live, 'runtime/session.secret'),
        'original-session\n'
    );
    await fsp.mkdir(path.join(outside, 'runtime'));
    await fsp.writeFile(
        path.join(outside, 'runtime/session.secret'),
        'replacement-session\n'
    );
    const rootFd = openDirectory(root),
        generationFd = openChildDirectory(rootFd, 'live-instance'),
        runtimeFd = openChildDirectory(generationFd, 'runtime');
    try {
        await fsp.rename(live, held);
        await fsp.symlink(outside, live);
        expect(
            readChild(runtimeFd, 'session.secret', 1024).value.toString()
        ).toBe('original-session\n');
        expect(() => openChildDirectory(rootFd, 'live-instance')).toThrow();
    } finally {
        fs.closeSync(runtimeFd.fd);
        fs.closeSync(generationFd.fd);
        fs.closeSync(rootFd.fd);
    }
});
test('adapter uses one frozen verified byte snapshot for exact printable session text and canonical raw subscription base64', async () => {
    const harness = await require('./full-recovery-fixture').create({ repo }),
        opened = openVerifiedGeneration({ operationsRoot: harness.root }),
        sessionFile = path.join(harness.live, 'runtime/session.secret'),
        subscriptionFile = path.join(harness.live, 'runtime/subscription.key'),
        expectedSession = await fsp.readFile(sessionFile, 'utf8'),
        expectedSubscription = (await fsp.readFile(subscriptionFile)).toString(
            'base64'
        );
    try {
        expect(Object.isFrozen(opened.runtimeBytes)).toBe(true);
        await fsp.writeFile(
            sessionFile,
            'replacement-printable-session-0000000000000001'
        );
        await fsp.writeFile(subscriptionFile, crypto.randomBytes(32));
        const env = environmentFromSnapshot(opened, { PATH: '/usr/bin' });
        expect(env.TUDUDI_SESSION_SECRET).toBe(expectedSession);
        expect(env.WEB_PUSH_SUBSCRIPTION_KEY).toBe(expectedSubscription);
        expect(
            crypto
                .createHash('sha256')
                .update(
                    Buffer.from(opened.runtimeBytes['session.secret'], 'base64')
                )
                .digest('hex')
        ).toBe(opened.marker.session_fingerprint);
    } finally {
        fs.closeSync(opened.runtime.fd);
        fs.closeSync(opened.generationDirectory.fd);
        fs.closeSync(opened.rootDirectory.fd);
    }
});
test('production images exclude fake transport and journal-only crash helpers', async () => {
    const production = await Promise.all(
            [
                path.join(repo, 'Dockerfile'),
                path.join(repo, 'deploy/node22-operations.Dockerfile'),
            ].map((file) => fsp.readFile(file, 'utf8'))
        ),
        source = production.join('\n');
    for (const forbidden of [
        'backend/tests/operations/fake-sftp.js',
        'full-recovery-fixture.js',
        'installJournalOnlyStageReceipt',
        'installJournalOnlyPostReceipt',
    ])
        expect(source).not.toContain(forbidden);
});
