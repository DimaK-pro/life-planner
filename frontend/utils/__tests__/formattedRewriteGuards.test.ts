import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const repo = path.resolve(__dirname, '../../..');
const scripts = [
    'disable-native-write-services.js',
    'rewrite-task-service-arities.js',
    'strengthen-today-optimistic-boundary.js',
    'mount-today-schedule.js',
];
const targets = [
    'frontend/utils/habitsService.ts',
    'frontend/utils/tagsService.ts',
    'frontend/utils/templatesService.ts',
    'frontend/components/Inbox/QuickCaptureInput.tsx',
    'frontend/components/Sidebar/SidebarBookmarks.tsx',
    'frontend/Layout.tsx',
    'frontend/components/Sidebar.tsx',
    'frontend/components/Sidebar/SidebarFooter.tsx',
    'frontend/components/Sidebar/SidebarAdmin.tsx',
    'frontend/store/useStore.ts',
    'frontend/components/Calendar.tsx',
    'frontend/components/Task/TaskForm/TaskSubtasksSection.tsx',
    'frontend/components/Task/TaskItem.tsx',
    'frontend/components/Task/TaskDetails.tsx',
    'frontend/components/Kanban/KanbanBoard.tsx',
    'frontend/components/Task/TasksToday.tsx',
];
let temporary: string;
const read = (name: string) =>
    fs.readFileSync(path.join(temporary, name), 'utf8');
const snapshot = () => targets.map((name) => [name, read(name)]);
const run = (script: string, check: boolean) =>
    execFileSync(
        process.execPath,
        [
            path.join(temporary, 'scripts/life-planner', script),
            ...(check ? ['--check'] : []),
        ],
        { stdio: 'pipe' }
    );
const stageLegacyArity = () => {
    const name = 'frontend/store/useStore.ts',
        original = read(name);
    const changed = original.replace(
        /const updatedTask = await updateTask\(\s*taskUid,\s*taskData,\s*displayedTask,?\s*\);/,
        'const updatedTask = await updateTask(taskUid, taskData);'
    );
    expect(changed).not.toBe(original);
    fs.writeFileSync(path.join(temporary, name), changed);
};

beforeEach(() => {
    temporary = fs.mkdtempSync(
        path.join(os.tmpdir(), 'formatted-rewrite-guards-')
    );
    fs.symlinkSync(
        path.join(repo, 'node_modules'),
        path.join(temporary, 'node_modules')
    );
    for (const name of [
        ...targets,
        ...scripts.map((script) => 'scripts/life-planner/' + script),
    ]) {
        const destination = path.join(temporary, name);
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        const original = fs.readFileSync(path.join(repo, name), 'utf8');
        fs.writeFileSync(destination, original);
    }
    execFileSync(
        process.execPath,
        [
            path.join(repo, 'node_modules/prettier/bin/prettier.cjs'),
            '--write',
            ...targets.map((name) => path.join(temporary, name)),
        ],
        { stdio: 'pipe' }
    );
});
afterEach(() => fs.rmSync(temporary, { recursive: true, force: true }));

it.each([
    [
        'missing rollover owner guard',
        /getCurrentUser\(\)\?\.uid\s*===\s*plannerContextOwnerUid\.current/,
        'true',
    ],
    [
        'wrong schedule date',
        /localDate=\{visiblePlannerContext\.from\}/,
        'localDate={visiblePlannerContext.to}',
    ],
    [
        'missing schedule reload',
        /onReload=\{async\s*\(\)\s*=>\s*\{\s*await reloadPlannerContext\(\);\s*\}\}/,
        'onReload={async () => undefined}',
    ],
    [
        'wrong mutation boundary',
        /needsReload\s*\|\|\s*plannerContextNeedsReload\s*\|\|\s*mutationActive/,
        'needsReload || plannerContextNeedsReload',
    ],
    ['missing schedule', /<TodaySchedule\b[\s\S]*?\/>/, '<></>'],
    [
        'detached context lifecycle',
        /plannerContextMounted\.current\s*=\s*false;/,
        'plannerContextMounted.current = true;',
    ],
])(
    'mount-today-schedule rejects %s before writes in both modes',
    (_label, match, replacement) => {
        const name = 'frontend/components/Task/TasksToday.tsx',
            original = read(name);
        const changed = original.replace(
            match as RegExp,
            replacement as string
        );
        expect(changed).not.toBe(original);
        fs.writeFileSync(path.join(temporary, name), changed);
        const before = snapshot();
        for (const check of [true, false]) {
            expect(() => run('mount-today-schedule.js', check)).toThrow();
            expect(snapshot()).toEqual(before);
        }
    }
);

it('mount-today-schedule preserves its recognized legacy migration', () => {
    const name = 'frontend/components/Task/TasksToday.tsx';
    const legacy =
        "import React,{useEffect} from 'react';import TodayPlan from './TodayPlan';const TasksToday=()=>{useEffect(()=>{plannerContextMounted.current=true;return()=>{plannerContextMounted.current=false;plannerContextGeneration.current++;plannerContextFlight.current=null;};},[]);return <fieldset disabled={needsReload||plannerContextNeedsReload||mutationActive}><legend className=\"sr-only\">Today task actions</legend><TodayPlan/></fieldset>;};export default TasksToday;";
    fs.writeFileSync(path.join(temporary, name), legacy);
    const before = snapshot();
    expect(() => run('mount-today-schedule.js', true)).toThrow();
    expect(snapshot()).toEqual(before);
    run('mount-today-schedule.js', false);
    const migrated = snapshot();
    run('mount-today-schedule.js', true);
    run('mount-today-schedule.js', false);
    expect(snapshot()).toEqual(migrated);
});

it.each(scripts)(
    '%s preserves complete formatted source in check and normal modes',
    (script) => {
        const before = snapshot();
        run(script, true);
        run(script, false);
        expect(snapshot()).toEqual(before);
    }
);

it('rejects stale-read reconciliation corruption before any write in both modes', () => {
    const name = 'frontend/components/Task/TasksToday.tsx';
    const original = read(name);
    const changed = original.replace(
        /revision\s*>\s*readRevision/,
        'revision < readRevision'
    );
    expect(changed).not.toBe(original);
    fs.writeFileSync(path.join(temporary, name), changed);
    const before = snapshot();
    for (const check of [true, false]) {
        expect(() =>
            run('strengthen-today-optimistic-boundary.js', check)
        ).toThrow();
        expect(snapshot()).toEqual(before);
    }
});

it.each([
    [
        'missing mutation admission',
        /if\s*\(mutationClaim\.current\)\s*throw new Error\(['"]TODAY_MUTATION_ACTIVE['"]\);/,
        '',
    ],
    [
        'missing owner publication guard',
        /if\s*\(!sameOwner\(\)\)\s*return;/,
        '',
    ],
    [
        'missing recovery latch',
        /setNeedsReload:\s*setAttemptNeedsReload/,
        'setNeedsReload: () => undefined',
    ],
    [
        'wrong action lock',
        /needsReload\s*\|\|\s*plannerContextNeedsReload\s*\|\|\s*mutationActive/,
        'needsReload && plannerContextNeedsReload && mutationActive',
    ],
    [
        'wrong unary owner guard',
        /if\s*\(!sameOwner\(\)\)\s*return;/,
        'if (~sameOwner()) return;',
    ],
    [
        'wrong generation operator',
        /generation\.current\+\+;/,
        'generation.current--;',
    ],
])(
    'rejects Today %s before writes in both modes',
    (_label, match, replacement) => {
        const name = 'frontend/components/Task/TasksToday.tsx';
        const original = read(name),
            changed = original.replace(match as RegExp, replacement as string);
        expect(changed).not.toBe(original);
        fs.writeFileSync(path.join(temporary, name), changed);
        const before = snapshot();
        for (const check of [true, false]) {
            expect(() =>
                run('strengthen-today-optimistic-boundary.js', check)
            ).toThrow();
            expect(snapshot()).toEqual(before);
        }
    }
);

it('rejects a partially restored native writer even when the disabled error remains', () => {
    const name = 'frontend/utils/tagsService.ts';
    const original = read(name),
        changed = original.replace(
            /throw new Error\(['"]LIFE_PLANNER_NATIVE_WRITE_DISABLED['"]\);/,
            "await fetch('/api/tags', { method: 'POST' }); throw new Error('LIFE_PLANNER_NATIVE_WRITE_DISABLED');"
        );
    expect(changed).not.toBe(original);
    fs.writeFileSync(path.join(temporary, name), changed);
    const before = snapshot();
    for (const check of [true, false]) {
        expect(() => run('disable-native-write-services.js', check)).toThrow();
        expect(snapshot()).toEqual(before);
    }
});

it.each([
    "import {updateTask as change} from '../utils/tasksService'; change('uid', {});",
    "import * as tasks from '../utils/tasksService'; tasks.toggleTaskCompletion('uid');",
    "async function corrupt(){const {updateTask: change}=await import('../utils/tasksService'); return change('uid', {});}",
])(
    'rejects recursively discovered undersized service calls before writes: %s',
    (content) => {
        stageLegacyArity();
        fs.mkdirSync(path.join(temporary, 'frontend/nested'), {
            recursive: true,
        });
        const name = path.join(temporary, 'frontend/nested/corrupt.ts');
        fs.writeFileSync(name, content);
        const before = snapshot();
        for (const check of [true, false]) {
            expect(() =>
                run('rewrite-task-service-arities.js', check)
            ).toThrow();
            expect(snapshot()).toEqual(before);
            expect(fs.readFileSync(name, 'utf8')).toBe(content);
        }
    }
);

it('still migrates a recognized legacy arity anchor only after all recursive guards pass', () => {
    stageLegacyArity();
    const before = snapshot();
    expect(() => run('rewrite-task-service-arities.js', true)).toThrow();
    expect(snapshot()).toEqual(before);
    run('rewrite-task-service-arities.js', false);
    expect(read('frontend/store/useStore.ts')).toContain(
        'const updatedTask = await updateTask(taskUid, taskData, displayedTask);'
    );
    const migrated = snapshot();
    run('rewrite-task-service-arities.js', true);
    run('rewrite-task-service-arities.js', false);
    expect(snapshot()).toEqual(migrated);
});

it.each([
    'frontend/components/Calendar.tsx',
    'frontend/components/Task/TaskDetails.tsx',
])(
    'does not mistake a deleted retired caller for complete state: %s',
    (name) => {
        fs.writeFileSync(path.join(temporary, name), 'export {};\n');
        const before = snapshot();
        for (const check of [true, false]) {
            expect(() =>
                run('rewrite-task-service-arities.js', check)
            ).toThrow();
            expect(snapshot()).toEqual(before);
        }
    }
);
