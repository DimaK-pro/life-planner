'use strict';

const fs = require('fs');
const path = require('path');

const RELATIVE_REQUIRE = /require\(\s*['"](\.[^'"]+)['"]\s*\)/g;
const DIRECT_TASK_READ =
    /\bTask\.(?:findAll|findOne|findByPk|findAndCountAll|count|sum|max|min)\s*\(|\bmodel\s*:\s*Task\b/;
const TASK_BACKED_REPOSITORY =
    /\b(?:super\s*\(\s*Task\s*\)|this\.model\s*=\s*Task\s*;?)/;
const MODEL_READ =
    /\bthis\.model\.(?:findAll|findOne|findByPk|findAndCountAll|count|sum|max|min)\s*\(/;
const RAW_TASKS_TAGS_AGGREGATE =
    /\bSELECT\s+COUNT\(\*\)\s+FROM\s+tasks_tags\b/i;
const RAW_TASKS_TAGS_ID_SELECTOR =
    /\bSELECT\s+DISTINCT\s+(?:tasks_tags\.)?task_id\s+FROM\s+tasks_tags\b/i;

function classifyTaskReaderSource(source) {
    const kinds = [];
    if (DIRECT_TASK_READ.test(source)) kinds.push('sequelize_task_read');
    if (TASK_BACKED_REPOSITORY.test(source) && MODEL_READ.test(source)) {
        kinds.push('task_backed_repository_read');
    }
    if (RAW_TASKS_TAGS_AGGREGATE.test(source)) {
        kinds.push('raw_tasks_tags_aggregate');
    }
    if (RAW_TASKS_TAGS_ID_SELECTOR.test(source)) {
        kinds.push('raw_tasks_tags_id_selector');
    }
    return Object.freeze(kinds);
}

function resolveRelative(fromFile, request) {
    const base = path.resolve(path.dirname(fromFile), request);
    for (const candidate of [base, `${base}.js`, path.join(base, 'index.js')]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            return candidate;
        }
    }
    throw new Error(
        `UNRESOLVED_STATIC_REQUIRE:${path.relative(process.cwd(), fromFile)}:${request}`
    );
}

function walkRelativeRequires({ backendRoot, entryPaths }) {
    const root = path.resolve(backendRoot);
    const pending = entryPaths.map((entry) => path.resolve(root, entry));
    const visited = new Set();
    while (pending.length > 0) {
        const file = pending.pop();
        if (visited.has(file)) continue;
        if (!(file === root || file.startsWith(`${root}${path.sep}`))) {
            throw new Error(`IMPORT_ESCAPES_BACKEND:${file}`);
        }
        visited.add(file);
        const source = fs.readFileSync(file, 'utf8');
        for (const match of source.matchAll(RELATIVE_REQUIRE)) {
            pending.push(resolveRelative(file, match[1]));
        }
    }
    return [...visited].sort();
}

function deriveTaskReaderGraph({ backendRoot, entryPaths, routeFiles }) {
    const files = walkRelativeRequires({ backendRoot, entryPaths });
    const classifiedReaders = files
        .map((file) => ({
            file: path.relative(backendRoot, file).split(path.sep).join('/'),
            kinds: classifyTaskReaderSource(fs.readFileSync(file, 'utf8')),
        }))
        .filter(({ kinds }) => kinds.length > 0)
        .sort((left, right) => left.file.localeCompare(right.file));
    const directTaskReaderFiles = classifiedReaders.map(({ file }) => file);
    const taskReaderKindsByFile = Object.freeze(
        Object.fromEntries(
            classifiedReaders.map(({ file, kinds }) => [file, kinds])
        )
    );
    const getRoutes = routeFiles
        .flatMap((routeFile) => {
            const source = fs.readFileSync(
                path.resolve(backendRoot, routeFile),
                'utf8'
            );
            return [
                ...source.matchAll(/router\.get\(\s*(['"])([^'"]+)\1/g),
            ].map((match) => `${routeFile}:${match[2]}`);
        })
        .sort();
    return Object.freeze({
        directTaskReaderFiles: Object.freeze(directTaskReaderFiles),
        taskReaderKindsByFile,
        getRoutes: Object.freeze(getRoutes),
    });
}

module.exports = { deriveTaskReaderGraph };
