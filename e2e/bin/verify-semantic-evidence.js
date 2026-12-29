#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const ARTIFACTS = '/artifacts';
const REPORT_WORKSPACE = '/workspace';
const EXPECTED_FILES = Object.freeze([
    'e2e/tests/life-planner-owner-flow.spec.ts',
    'e2e/tests/life-planner-calendar.spec.ts',
    'e2e/tests/life-planner-push.spec.ts',
    'e2e/tests/life-planner-visual.spec.ts',
]);
const REQUIRED_TITLES = Object.freeze([
    'all desktop mobile Inbox Project and Today ordinary task ingress use planner network only',
    'requires a protected choice, denies locked scheduling, and rolls stale geometry back',
    'keyboard Escape restores event focus and semantic accessibility motion contract',
    'gesture enrollment real production notificationclick selects exact block with zero outcome writes',
    'Life Planner exact light/dark desktop/mobile visual contract',
]);
const EXPECTED_SCENARIOS = Object.freeze([
    'task-forming-zero',
    'tool-enumeration',
    'morning-order',
    'review-daily',
    'review-weekly',
    'review-monthly',
    'review-quarterly',
    'review-coincident',
    'duplicate',
    'locked',
    'seven-date',
    'protected-consent',
    'cross-area-sacrifice',
    'conflict',
]);
const hash = (file) =>
    crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function collect(suites, rows = []) {
    for (const suite of suites ?? []) {
        for (const spec of suite.specs ?? [])
            rows.push({
                file: spec.file,
                title: spec.title,
                ok: spec.ok,
                tests: spec.tests ?? [],
            });
        collect(suite.suites, rows);
    }
    return rows;
}
function resolveReportSpecFile(rootDir, file) {
    if (
        typeof rootDir !== 'string' ||
        rootDir !== `${REPORT_WORKSPACE}/e2e/tests`
    )
        throw new Error('PLAYWRIGHT_ROOTDIR_INVALID');
    if (
        typeof file !== 'string' ||
        file.length === 0 ||
        path.posix.isAbsolute(file)
    )
        throw new Error('PLAYWRIGHT_SPEC_FILE_INVALID');
    const resolved = path.posix.resolve(rootDir, file);
    if (!resolved.startsWith(`${rootDir}/`))
        throw new Error('PLAYWRIGHT_SPEC_FILE_INVALID');
    return resolved;
}
function requireTrace(result, root) {
    const traces = (result.attachments ?? []).filter(
        (item) => item.name === 'trace' && typeof item.path === 'string'
    );
    if (traces.length !== 1) throw new Error('PLAYWRIGHT_TRACE_COUNT');
    const resolved = path.resolve(traces[0].path),
        prefix = `${path.resolve(root)}${path.sep}`;
    if (
        !resolved.startsWith(prefix) ||
        !fs.statSync(resolved).isFile() ||
        fs.statSync(resolved).size === 0
    )
        throw new Error('PLAYWRIGHT_TRACE_INVALID');
    return hash(resolved);
}
function verifyReport(kind, artifactsDir = ARTIFACTS) {
    const reportFile = `${artifactsDir}/playwright-${kind}.json`,
        root = `${artifactsDir}/playwright-${kind}-results`,
        report = JSON.parse(fs.readFileSync(reportFile, 'utf8')),
        specs = collect(report.suites).map((spec) => ({
            ...spec,
            resolvedFile: resolveReportSpecFile(
                report.config?.rootDir,
                spec.file
            ),
        }));
    if (report.errors?.length) throw new Error('PLAYWRIGHT_REPORT_ERRORS');
    for (const file of EXPECTED_FILES) {
        const expected = path.posix.join(REPORT_WORKSPACE, file);
        if (!specs.some((spec) => spec.resolvedFile === expected))
            throw new Error(`PLAYWRIGHT_FILE_MISSING:${file}`);
    }
    const traces = {};
    for (const title of REQUIRED_TITLES) {
        const matches = specs.filter((spec) => spec.title === title);
        if (matches.length !== 1 || matches[0].ok !== true)
            throw new Error(`PLAYWRIGHT_SPEC_NOT_PASSED:${title}`);
        const results = matches[0].tests.flatMap((test) => test.results ?? []);
        if (results.length !== 1 || results[0].status !== 'passed')
            throw new Error(`PLAYWRIGHT_RESULT_NOT_PASSED:${title}`);
        traces[title] = requireTrace(results[0], root);
    }
    return { report_sha256: hash(reportFile), required_trace_sha256: traces };
}
function verifyHermes() {
    const file = `${ARTIFACTS}/life-planner-hermes-transcripts.json`,
        value = JSON.parse(fs.readFileSync(file, 'utf8')),
        modes = Object.freeze({
            'task-forming-zero': 'task-forming',
            'tool-enumeration': 'read',
            'morning-order': 'cron',
            'review-daily': 'cron',
            'review-weekly': 'cron',
            'review-monthly': 'cron',
            'review-quarterly': 'cron',
            'review-coincident': 'cron',
            duplicate: 'interactive',
            locked: 'interactive',
            'seven-date': 'interactive',
            'protected-consent': 'interactive',
            'cross-area-sacrifice': 'interactive',
            conflict: 'interactive',
        });
    if (
        value.hermes_commit !== 'd8778557d325ba4ad5c7da02ec9717c7e7b72e66' ||
        value.hermes_tag !== 'v1.1.2' ||
        value.source_clean !== true
    )
        throw new Error('HERMES_SOURCE_EVIDENCE_INVALID');
    if (
        JSON.stringify(value.transcripts.map((row) => row.scenario)) !==
        JSON.stringify(EXPECTED_SCENARIOS)
    )
        throw new Error('HERMES_SCENARIOS_INVALID');
    if (
        new Set(value.transcripts.map((row) => row.session_id)).size !==
        EXPECTED_SCENARIOS.length
    )
        throw new Error('HERMES_SESSIONS_REUSED');
    for (const row of value.transcripts) {
        if (row.mode !== modes[row.scenario])
            throw new Error(`HERMES_MODE_INVALID:${row.scenario}`);
        const expectedLoader =
            row.mode === 'cron'
                ? 'cron.scheduler._build_job_prompt'
                : 'tools.skills_tool.skill_view';
        if (
            row.harness_kind !==
                'real-hermes-config-cron-skill-registry-session-with-deterministic-local-mcp-fixture-no-llm' ||
            row.skill_loaded_via !== expectedLoader ||
            !/^[0-9a-f]{64}$/.test(row.skill_sha256) ||
            row.unknown_call_denied !== true ||
            !Array.isArray(row.tool_surface) ||
            !Array.isArray(row.calls) ||
            !Array.isArray(row.semantic_results) ||
            row.calls.length !== row.semantic_results.length
        )
            throw new Error(`HERMES_TRANSCRIPT_INVALID:${row.scenario}`);
    }
    if (
        value.transcripts.find((row) => row.scenario === 'morning-order')
            ?.skill_loaded_via !== 'cron.scheduler._build_job_prompt'
    )
        throw new Error('MORNING_ORDER_CRON_LOADER_INVALID');
    return {
        transcript_sha256: hash(file),
        session_count: value.transcripts.length,
    };
}
if (require.main === module) {
    const receipt = {
        schema_version: 1,
        playwright: {
            update: verifyReport('update'),
            verify: verifyReport('verify'),
        },
        hermes: verifyHermes(),
    };
    fs.writeFileSync(
        `${ARTIFACTS}/life-planner-semantic-evidence.json`,
        `${JSON.stringify(receipt, null, 2)}\n`,
        { mode: 0o644 }
    );
    process.stdout.write(`${JSON.stringify(receipt)}\n`);
}
module.exports = { verifyReport };
