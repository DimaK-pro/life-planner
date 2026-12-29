'use strict';
const fs = require('node:fs'),
    os = require('node:os'),
    path = require('node:path');
const {
    declare,
    load,
    transition,
    PHASES,
} = require('../../../scripts/life-planner/release-state');
const APP = '1'.repeat(40),
    IMAGE = `sha256:${'2'.repeat(64)}`,
    MANIFEST = '3'.repeat(64),
    CARRIER = '4'.repeat(40),
    ACCEPTANCE = '5'.repeat(64),
    patches = [
        { image_id: IMAGE },
        { prospective_sha256: MANIFEST },
        { carrier_commit: CARRIER },
        { acceptance_sha256: ACCEPTANCE },
        {},
    ];
function finish(file, cut) {
    for (let index = cut; index < PHASES.length - 1; index += 1)
        transition(file, APP, PHASES[index], PHASES[index + 1], patches[index]);
    return load(file, APP);
}
test.each(PHASES.map((phase, index) => [phase, index]))(
    'a kill after durable %s converges to the same staged carrier state',
    (_phase, cut) => {
        const root = fs.mkdtempSync(
                path.join(os.tmpdir(), 'lp-release-resume-')
            ),
            file = path.join(root, 'state.json');
        declare(file, APP);
        for (let index = 0; index < cut; index += 1)
            transition(
                file,
                APP,
                PHASES[index],
                PHASES[index + 1],
                patches[index]
            );
        const reopened = load(file, APP);
        expect(reopened.phase).toBe(PHASES[cut]);
        expect(finish(file, cut)).toEqual({
            schema: 'life-planner-release-state-v1',
            app_commit: APP,
            phase: 'staged',
            image_id: IMAGE,
            prospective_sha256: MANIFEST,
            carrier_commit: CARRIER,
            acceptance_sha256: ACCEPTANCE,
        });
    }
);
test('state rejects skips, mutation, symlink, and a different app commit', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-release-state-')),
        file = path.join(root, 'state.json');
    declare(file, APP);
    expect(() =>
        transition(file, APP, 'declared', 'prospective-complete', {
            image_id: IMAGE,
            prospective_sha256: MANIFEST,
        })
    ).toThrow('RELEASE_STATE_TRANSITION');
    expect(() => load(file, '9'.repeat(40))).toThrow('RELEASE_STATE_INVALID');
    const target = path.join(root, 'target');
    fs.renameSync(file, target);
    fs.symlinkSync(target, file);
    expect(() => load(file, APP)).toThrow('RELEASE_STATE_TYPE');
});
test('host orchestrator exposes every fixed kill boundary and exact carrier-head adoption', () => {
    const source = fs.readFileSync(
        path.join(
            __dirname,
            '../../../scripts/life-planner/build-local-release.sh'
        ),
        'utf8'
    );
    for (const point of [
        'after-pair',
        'after-prospective',
        'after-carrier-object',
        'after-acceptance',
        'after-staging',
        'after-update-ref',
    ])
        expect(source).toContain(`release_killpoint ${point}`);
    expect(source).toMatch(
        /HEAD_FILES[\s\S]+CARRIER_ACCEPTANCE_NOT_CLOSED[\s\S]+exit 0/
    );
    expect(source).not.toMatch(/APP_COMMIT="\$\(git rev-parse HEAD\)"/);
});

test('release image build disables OCI provenance attestations before archiving', () => {
    const source = fs.readFileSync(
            path.join(
                __dirname,
                '../../../scripts/life-planner/build-local-release.sh'
            ),
            'utf8'
        ),
        releaseBuilds = source
            .split('\n')
            .filter(
                (line) =>
                    line.includes('"$DOCKER_BIN" build') &&
                    line.includes('"$image_tag"')
            );
    expect(releaseBuilds).toEqual([
        '  "$DOCKER_BIN" build --pull=false --provenance=false --tag "$image_tag" "$source_host"',
    ]);
    expect(source).not.toMatch(/"\$DOCKER_BIN" build .*--attest/);
});

test('every materialized source rejects unpinned Node or an npm override before building', () => {
    const { spawnSync } = require('node:child_process');
    const source = fs.readFileSync(
        path.join(
            __dirname,
            '../../../scripts/life-planner/build-local-release.sh'
        ),
        'utf8'
    );
    const match = source.match(
        /\/\/ RELEASE_NODE_BOUNDARY_BEGIN\n([\s\S]*?)\/\/ RELEASE_NODE_BOUNDARY_END/
    );
    expect(match).not.toBeNull();
    const root = fs.mkdtempSync(
        path.join(os.tmpdir(), 'lp-release-node-boundary-')
    );
    const dockerfile = path.join(root, 'Dockerfile');
    const valid =
        'FROM node:22.23.2-alpine AS builder\nFROM node:22.23.2-alpine AS production\n';
    for (const [text, status] of [
        [valid, 0],
        [
            fs.readFileSync(
                path.join(__dirname, '../../../Dockerfile'),
                'utf8'
            ),
            0,
        ],
        [valid.replace(/^FROM/gm, '  FROM\t'), 0],
        [valid.replace(/alpine/g, `alpine@sha256:${'a'.repeat(64)}`), 0],
        [valid + '# RUN npm install -g npm@11.6.4\n', 0],
        [
            valid +
                'RUN npm install --no-audit --no-fund && \\\n npm cache clean --force\n',
            0,
        ],
        [valid.replace('22.23.2', '22'), 1],
        [valid.replace('22.23.2', '22.23.3'), 1],
        [valid + 'RUN npm install -g npm@11.6.4\n', 1],
        [valid + 'RUN npm install npm@11.6.4 -g\n', 1],
        [valid + ' FROM node:24-alpine AS extra\n', 1],
        [valid + 'RUN npm install npm@11.6.4 -g; echo ready\n', 1],
        [valid + 'RUN npm --global install npm@11.6.4\n', 1],
        [valid + 'RUN npm i npm@11.6.4 --global\n', 1],
        [valid + 'RUN npm install npm@11.6.4 --global=true\n', 1],
        [valid + 'RUN npm -fg install npm@11.6.4\n', 1],
        [valid + 'RUN npm "--global" install npm@11.6.4\n', 1],
        [valid + 'RUN ["npm", "install", "npm@11.6.4", "-g"]\n', 1],
        [valid + '  RUN npm \\\n --global install npm@11.6.4\n', 1],
        [
            valid +
                'RUN npm install \\\n # a Docker continuation comment\n npm@11.6.4 \\\n -g\n',
            1,
        ],
        [valid + '\tfrom node:24-alpine AS extra\n', 1],
        [valid + 'FROM \\\n node:24-alpine AS extra\n', 1],
        [valid.replace('AS production', 'AS builder'), 1],
        [valid.replace('AS builder', 'AS production'), 1],
        ['# escape=`\n' + valid, 1],
        [valid + 'RUN npm install \\', 1],
    ]) {
        fs.writeFileSync(dockerfile, text);
        const result = spawnSync(
            process.execPath,
            ['-e', match[1], 'boundary-test', dockerfile],
            { encoding: 'utf8' }
        );
        expect({ dockerfile: text, status: result.status }).toEqual({
            dockerfile: text,
            status,
        });
        expect(result.stderr.includes('RELEASE_NODE_BOUNDARY_INVALID')).toBe(
            Boolean(status)
        );
    }
    expect(source.indexOf('RELEASE_NODE_BOUNDARY_BEGIN')).toBeLessThan(
        source.indexOf(
            '"$DOCKER_BIN" build --pull=false --provenance=false --tag "$image_tag"'
        )
    );
});
