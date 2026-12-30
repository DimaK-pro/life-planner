const fs = require('node:fs'),
    os = require('node:os'),
    path = require('node:path'),
    vm = require('node:vm'),
    { execFileSync } = require('node:child_process'),
    {
        findings,
        collectWorktree,
        collectIndex,
    } = require('../../../scripts/life-planner/scan-secrets'),
    {
        validatePassingCritic,
    } = require('../../../scripts/life-planner/validate-critic-report');
const repo = path.resolve(__dirname, '../../..'),
    runner = path.join(repo, 'e2e/bin/run-single-test.sh');
const { verifyReport } = require('../../../e2e/bin/verify-semantic-evidence');

function semanticA11yHelper() {
    const source = fs.readFileSync(
            path.join(repo, 'e2e/helpers/testHelpers.ts'),
            'utf8'
        ),
        compiled = require('typescript').transpileModule(source, {
            compilerOptions: {
                module: require('typescript').ModuleKind.CommonJS,
                target: require('typescript').ScriptTarget.ES2022,
            },
        }).outputText,
        module = { exports: {} },
        context = {
            module,
            exports: module.exports,
            require: (name) => {
                if (name === '@playwright/test')
                    return {
                        expect: (value) =>
                            Object.assign(expect(value), {
                                toBeVisible: async () =>
                                    expect(value.visible).toBe(true),
                                toHaveCount: async (count) =>
                                    expect(value.count).toBe(count),
                            }),
                    };
                throw new Error(`unexpected helper dependency:${name}`);
            },
            console,
            URL,
        };
    vm.runInNewContext(compiled, context);
    return {
        assertSemanticA11yAndMotion: module.exports.assertSemanticA11yAndMotion,
        applyOpenPreview: module.exports.applyOpenPreview,
        context,
    };
}

function applyPreviewPage(status) {
    const button = {
        visible: true,
        count: 1,
        click: async () => {
            if (status === 200) button.count = 0;
        },
    };
    const response = {
        request: () => ({ method: () => 'POST' }),
        url: () => 'http://127.0.0.1/api/planner/changes/apply',
        status: () => status,
        ok: () => status >= 200 && status < 300,
    };
    return {
        button,
        page: {
            getByLabel: () => ({
                first: () => ({ isVisible: async () => false }),
            }),
            getByRole: (role) => {
                expect(role).toBe('dialog');
                return {
                    getByRole: (child, options) => {
                        expect(child).toBe('button');
                        expect(options.name.test('Apply changes')).toBe(true);
                        return button;
                    },
                };
            },
            waitForResponse: async (predicate) => {
                expect(predicate(response)).toBe(true);
                return response;
            },
        },
    };
}

test('positive Apply fails instead of silently accepting a server rejection', async () => {
    const { applyOpenPreview } = semanticA11yHelper();
    await expect(
        applyOpenPreview(applyPreviewPage(500).page)
    ).rejects.toThrow();
});
test('explicit stale Apply accepts only the expected 412 and leaves the preview visible', async () => {
    const { applyOpenPreview } = semanticA11yHelper(),
        { page, button } = applyPreviewPage(412);
    await expect(
        applyOpenPreview(page, { expectedStatus: 412 })
    ).resolves.toBeUndefined();
    expect(button.count).toBe(1);
});
test('positive Apply accepts 200 and removes its preview', async () => {
    const { applyOpenPreview } = semanticA11yHelper(),
        { page, button } = applyPreviewPage(200);
    await expect(applyOpenPreview(page)).resolves.toBeUndefined();
    expect(button.count).toBe(0);
});
test.each([400, 401, 403, 409, 412, 503])(
    'positive Apply rejects HTTP %s',
    async (status) => {
        const { applyOpenPreview } = semanticA11yHelper();
        await expect(
            applyOpenPreview(applyPreviewPage(status).page)
        ).rejects.toThrow();
    }
);
test.each([200, 409, 500])(
    'explicit stale Apply rejects unexpected HTTP %s',
    async (status) => {
        const { applyOpenPreview } = semanticA11yHelper();
        await expect(
            applyOpenPreview(applyPreviewPage(status).page, {
                expectedStatus: 412,
            })
        ).rejects.toThrow();
    }
);

function semanticMotionPage(duration, context) {
    const motionNode = {
        tagName: 'DIV',
        getClientRects: () => [{}],
    };
    return {
        evaluate: async (evaluate) => {
            const document = context.document,
                getComputedStyle = context.getComputedStyle;
            context.document = {
                querySelectorAll: (selector) =>
                    selector === 'main *,[role="dialog"] *' ? [motionNode] : [],
            };
            context.getComputedStyle = () => ({
                transitionDuration: `${duration}ms`,
            });
            try {
                return evaluate();
            } finally {
                context.document = document;
                context.getComputedStyle = getComputedStyle;
            }
        },
    };
}
test('runner is valid shell and exposes exact production whole-suite evidence with fixed browser and reminder clocks plus source lease helper', () => {
    execFileSync('bash', ['-n', runner]);
    const files = JSON.parse(
        execFileSync(runner, ['--print-plan'], { cwd: repo, encoding: 'utf8' })
    );
    expect(files).toEqual([
        'e2e/tests/life-planner-owner-flow.spec.ts',
        'e2e/tests/life-planner-calendar.spec.ts',
        'e2e/tests/life-planner-push.spec.ts',
        'e2e/tests/life-planner-visual.spec.ts',
    ]);
    const source = fs.readFileSync(runner, 'utf8'),
        server = fs.readFileSync(
            path.join(repo, 'e2e/bin/static-server.js'),
            'utf8'
        );
    expect(source).toMatch(/--trace on --reporter json/);
    expect(source).toMatch(/PLAYWRIGHT_JSON_OUTPUT_FILE/);
    expect(source).toMatch(/ARGS\+=\(--update-snapshots=all\)/);
    expect(source).toMatch(/NODE_ENV=production npm run frontend:build/);
    expect(source).toMatch(/E2E_FIXED_NOW='2026-09-01T07:00:00\.000Z'/);
    expect(source).toMatch(/REMINDER_FIXED_NOW='2026-09-07T07:00:00\.000Z'/);
    expect(source).toMatch(/LIFE_PLANNER_TEST_NOW="\$REMINDER_FIXED_NOW"/);
    expect(source).toMatch(
        /LIFE_PLANNER_WRITER_LEASE_HELPER="\$ROOT_DIR\/scripts\/life-planner\/writer-lease\.py"/
    );
    expect(source).not.toMatch(/--grep|grep /);
    expect(server).toMatch(/Service-Worker-Allowed['"]?:['"]\/['"]/);
});
test('secret scanner accepts safe prefixes and catches exact raw credentials', () => {
    expect(
        findings(
            'backend/tests/fixture.js',
            'tt_000000002 tt_forbidden_on_ordinary_http tt_disallowed'
        )
    ).toEqual([]);
    expect(
        findings('backend/app.js', `const leaked='tt_${'a'.repeat(64)}'`)
    ).toContain('backend/app.js:raw-purpose-token');
    expect(
        findings(
            'backend/config.js',
            `WEB_PUSH_VAPID_PRIVATE_KEY=${'B'.repeat(64)}`
        )
    ).toContain('backend/config.js:literal-secret:WEB_PUSH_VAPID_PRIVATE_KEY');
});
test('runner passes the absolute database path required by the inherited writer-lease preflight', () => {
    const source = fs.readFileSync(runner, 'utf8');
    expect(source).toMatch(/DB_FILE="\$DB_FILE"/);
    expect(source).not.toMatch(/DB_FILE='db\/test\.sqlite3'/);
});
function writeSemanticReport(artifacts, change = () => {}) {
    const root = path.join(artifacts, 'playwright-update-results');
    fs.mkdirSync(root, { recursive: true });
    const trace = path.join(root, 'trace.zip');
    fs.writeFileSync(trace, 'trace');
    const files = [
        'life-planner-owner-flow.spec.ts',
        'life-planner-calendar.spec.ts',
        'life-planner-push.spec.ts',
        'life-planner-visual.spec.ts',
    ];
    const titles = [
        'all desktop mobile Inbox Project and Today ordinary task ingress use planner network only',
        'requires a protected choice, denies locked scheduling, and rolls stale geometry back',
        'keyboard Escape restores event focus and semantic accessibility motion contract',
        'gesture enrollment real production notificationclick selects exact block with zero outcome writes',
        'Life Planner exact light/dark desktop/mobile visual contract',
    ];
    const report = {
        config: { rootDir: '/workspace/e2e/tests' },
        suites: [
            {
                specs: titles.map((title, index) => ({
                    file: files[[0, 1, 1, 2, 3][index]],
                    title,
                    ok: true,
                    tests: [
                        {
                            results: [
                                {
                                    status: 'passed',
                                    attachments: [
                                        { name: 'trace', path: trace },
                                    ],
                                },
                            ],
                        },
                    ],
                })),
            },
        ],
    };
    change(report);
    fs.writeFileSync(
        path.join(artifacts, 'playwright-update.json'),
        JSON.stringify(report)
    );
}
test('semantic evidence resolver accepts configured relative Playwright paths and rejects foreign forms', () => {
    const artifacts = fs.mkdtempSync(
        path.join(os.tmpdir(), 'semantic-rootdir-')
    );
    try {
        writeSemanticReport(artifacts);
        expect(() => verifyReport('update', artifacts)).not.toThrow();
        const cases = [
            [
                'foreign root',
                (report) => {
                    report.config.rootDir = '/foreign/e2e/tests';
                },
                'PLAYWRIGHT_ROOTDIR_INVALID',
            ],
            [
                'malformed root',
                (report) => {
                    report.config.rootDir = null;
                },
                'PLAYWRIGHT_ROOTDIR_INVALID',
            ],
            [
                'absolute file',
                (report) => {
                    report.suites[0].specs[0].file =
                        '/workspace/e2e/tests/life-planner-owner-flow.spec.ts';
                },
                'PLAYWRIGHT_SPEC_FILE_INVALID',
            ],
            [
                'escaping traversal',
                (report) => {
                    report.suites[0].specs[0].file = '../../outside.spec.ts';
                },
                'PLAYWRIGHT_SPEC_FILE_INVALID',
            ],
            [
                'lookalike foreign path',
                (report) => {
                    report.config.rootDir = '/workspace/e2e/tests-lookalike';
                },
                'PLAYWRIGHT_ROOTDIR_INVALID',
            ],
            [
                'foreign file with expected basename',
                (report) => {
                    report.suites[0].specs
                        .filter(
                            (spec) =>
                                spec.file === 'life-planner-owner-flow.spec.ts'
                        )
                        .forEach((spec) => {
                            spec.file =
                                'foreign/life-planner-owner-flow.spec.ts';
                        });
                },
                'PLAYWRIGHT_FILE_MISSING:e2e/tests/life-planner-owner-flow.spec.ts',
            ],
            [
                'foreign file with expected repository suffix',
                (report) => {
                    report.suites[0].specs
                        .filter(
                            (spec) =>
                                spec.file === 'life-planner-owner-flow.spec.ts'
                        )
                        .forEach((spec) => {
                            spec.file =
                                'foreign/e2e/tests/life-planner-owner-flow.spec.ts';
                        });
                },
                'PLAYWRIGHT_FILE_MISSING:e2e/tests/life-planner-owner-flow.spec.ts',
            ],
            [
                'missing expected file',
                (report) => {
                    report.suites[0].specs
                        .filter(
                            (spec) =>
                                spec.file === 'life-planner-owner-flow.spec.ts'
                        )
                        .forEach((spec) => {
                            spec.file = 'other.spec.ts';
                        });
                },
                'PLAYWRIGHT_FILE_MISSING:e2e/tests/life-planner-owner-flow.spec.ts',
            ],
        ];
        for (const [, change, failure] of cases) {
            writeSemanticReport(artifacts, change);
            expect(() => verifyReport('update', artifacts)).toThrow(failure);
        }
    } finally {
        fs.rmSync(artifacts, { recursive: true, force: true });
    }
});
test('semantic accessibility helper accepts 299ms motion and rejects the strict 300ms boundary', async () => {
    const { assertSemanticA11yAndMotion, context } = semanticA11yHelper();
    await expect(
        assertSemanticA11yAndMotion(semanticMotionPage(299, context))
    ).resolves.toBeUndefined();
    await expect(
        assertSemanticA11yAndMotion(semanticMotionPage(300, context))
    ).rejects.toThrow('motion-over-300ms:DIV');
});
test('secret scanner rejects every exact credential class', () => {
    for (const name of [
        'TUDUDI_SESSION_SECRET',
        'ENCRYPTION_KEY',
        'SECRET_KEY',
        'WEB_PUSH_SUBSCRIPTION_KEY',
        'WEB_PUSH_VAPID_PRIVATE_KEY',
        'WEB_PUSH_VAPID_PUBLIC_KEY',
        'WEB_PUSH_VAPID_SUBJECT',
        'TUDUDI_USER_PASSWORD',
    ])
        expect(
            findings('deploy/runtime.env', `${name}="${'B'.repeat(64)}"`)
        ).toContain(`deploy/runtime.env:literal-secret:${name}`);
    expect(
        findings(
            'deploy/runtime.env',
            'TUDUDI_USER_EMAIL=owner@private-company.com'
        )
    ).toContain('deploy/runtime.env:literal-secret:TUDUDI_USER_EMAIL');
    expect(
        findings(
            'deploy/runtime.env',
            'TUDUDI_SESSION_SECRET=${TUDUDI_SESSION_SECRET}\nENCRYPTION_KEY=change-me\nWEB_PUSH_VAPID_SUBJECT=mailto:e2e@example.invalid'
        )
    ).toEqual([]);
});
test('scanner covers untracked worktree bytes and staged index bytes', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-secret-scan-'));
    execFileSync('git', ['init', '-q'], { cwd: root });
    fs.writeFileSync(
        path.join(root, 'untracked.env'),
        `SECRET_KEY=${'a'.repeat(64)}\n`
    );
    expect(collectWorktree(root).map((row) => row.file)).toContain(
        'untracked.env'
    );
    execFileSync('git', ['add', 'untracked.env'], { cwd: root });
    fs.writeFileSync(
        path.join(root, 'untracked.env'),
        'SECRET_KEY=${SECRET_KEY}\n'
    );
    const staged = collectIndex(root).find(
        (row) => row.file === 'untracked.env'
    );
    expect(staged && findings(staged.file, staged.text)).toContain(
        'untracked.env:literal-secret:SECRET_KEY'
    );
});
test('critic validator rejects malformed rows and accepts only the exact passing audit contract', () => {
    const pass = {
        verdict: 'pass',
        score: 90,
        confidence: 'high',
        summary: 'Fresh independent audit passed.',
        blockers: [],
        findings: [],
        acceptance_check: [
            { criterion: 'owner flow', status: 'met', notes: 'executed trace' },
        ],
        verification_gaps: [],
        verification_checks: [
            { check: 'full suite', status: 'pass', evidence: 'report hash' },
        ],
        exit_check: {
            goal_met: true,
            required_criteria_met: true,
            required_verification_passed: true,
            unresolved_severity: 'none',
            stop_reason: 'passed',
        },
        next_audit_focus: [],
    };
    expect(() => validatePassingCritic(pass)).not.toThrow();
    expect(() =>
        validatePassingCritic({ ...pass, findings: [{ severity: 'minor' }] })
    ).toThrow();
    expect(() =>
        validatePassingCritic({
            ...pass,
            acceptance_check: [
                {
                    criterion: 'owner flow',
                    status: 'partial',
                    notes: 'missing',
                },
            ],
        })
    ).toThrow();
});
