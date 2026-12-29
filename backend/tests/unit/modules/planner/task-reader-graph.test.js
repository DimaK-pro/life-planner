const path = require('path');
const fs = require('fs');
const { deriveTaskReaderGraph } = require('../../../helpers/taskReaderGraph');

const backendRoot = path.resolve(__dirname, '../../../..');
const routeFiles = [
    'modules/tasks/routes.js',
    'modules/tasks/events.js',
    'modules/tasks/attachments.js',
    'modules/projects/routes.js',
    'modules/goals/routes.js',
    'modules/areas/routes.js',
    'modules/tags/routes.js',
    'modules/search/routes.js',
    'modules/reports/routes.js',
    'modules/people/routes.js',
    'modules/templates/routes.js',
    'modules/habits/routes.js',
];
const entryPaths = [
    ...routeFiles,
    'middleware/uploadsAccess.js',
    'modules/tasks/taskSummaryService.js',
];

const expectedDirectReaders = [
    'middleware/uploadsAccess.js',
    'modules/areas/repository.js',
    'modules/caldav/sync/push-phase.js',
    'modules/goals/repository.js',
    'modules/habits/repository.js',
    'modules/people/repository.js',
    'modules/projects/repository.js',
    'modules/reports/service.js',
    'modules/search/repository.js',
    'modules/search/service.js',
    'modules/tags/repository.js',
    'modules/tasks/attachments.js',
    'modules/tasks/core/serializers.js',
    'modules/tasks/events.js',
    'modules/tasks/middleware/access.js',
    'modules/tasks/operations/list.js',
    'modules/tasks/queries/metrics-computation.js',
    'modules/tasks/queries/metrics-queries.js',
    'modules/tasks/queries/query-builders.js',
    'modules/tasks/repository.js',
    'modules/tasks/taskEventService.js',
    'modules/tasks/taskSummaryService.js',
    'modules/tasks/utils/constants.js',
    'modules/tasks/utils/validation.js',
    'modules/templates/repository.js',
    'services/permissionsService.js',
].sort();
const admittedHabitSpecificReaders = ['modules/habits/repository.js'].sort();
const cutoverReaders = expectedDirectReaders.filter(
    (file) =>
        ![
            'modules/caldav/sync/push-phase.js',
            ...admittedHabitSpecificReaders,
            'modules/tasks/utils/validation.js',
            'services/permissionsService.js',
        ].includes(file)
);
const deniedOrBaselineOnlyReaders = [
    'modules/caldav/sync/push-phase.js',
    'modules/tasks/utils/validation.js',
    'services/permissionsService.js',
].sort();

test('exact admitted import graph has no unclassified direct Task reader', () => {
    const graph = deriveTaskReaderGraph({
        backendRoot,
        entryPaths,
        routeFiles,
    });
    expect(graph.directTaskReaderFiles).toEqual(expectedDirectReaders);
    expect(
        [
            ...cutoverReaders,
            ...deniedOrBaselineOnlyReaders,
            ...admittedHabitSpecificReaders,
        ].sort()
    ).toEqual(expectedDirectReaders);
    expect(admittedHabitSpecificReaders).toEqual([
        'modules/habits/repository.js',
    ]);
});

test('every indirect reader seam calls the ordinary owner predicate', () => {
    const indirect = [
        'modules/tasks/operations/subtasks.js',
        'modules/projects/service.js',
        'modules/templates/service.js',
    ];
    const predicateReaders = cutoverReaders.filter(
        (file) => file !== 'modules/tags/repository.js'
    );
    for (const file of [...predicateReaders, ...indirect]) {
        const source = fs.readFileSync(path.join(backendRoot, file), 'utf8');
        expect(source).toMatch(/buildOrdinaryTaskWhere|ordinaryTaskWhere/);
    }
});

test('classifies and freezes the admitted raw Tag aggregate policy', () => {
    const graph = deriveTaskReaderGraph({
        backendRoot,
        entryPaths,
        routeFiles,
    });
    expect(graph.taskReaderKindsByFile['modules/tags/repository.js']).toEqual([
        'raw_tasks_tags_aggregate',
    ]);
    const source = fs.readFileSync(
        path.join(backendRoot, 'modules/tags/repository.js'),
        'utf8'
    );
    for (const fragment of [
        'INNER JOIN tasks AS counted_tasks',
        '"Tag"."user_id" = ${escapedOwnerUserId}',
        'counted_tasks.user_id = ${escapedOwnerUserId}',
        'counted_tasks.user_id = "Tag"."user_id"',
        'counted_tasks.habit_mode = 0',
        'counted_tasks.archived_at IS NULL',
    ]) {
        expect(source).toContain(fragment);
    }
});

test('classifies and freezes admitted raw Task tag ID selector policies', () => {
    const graph = deriveTaskReaderGraph({
        backendRoot,
        entryPaths,
        routeFiles,
    });
    for (const file of [
        'modules/tasks/queries/metrics-queries.js',
        'modules/tasks/queries/query-builders.js',
    ]) {
        expect(graph.taskReaderKindsByFile[file]).toEqual([
            'sequelize_task_read',
            'raw_tasks_tags_id_selector',
        ]);
    }

    const metricsSource = fs.readFileSync(
        path.join(backendRoot, 'modules/tasks/queries/metrics-queries.js'),
        'utf8'
    );
    for (const fragment of [
        'tags.user_id = ?',
        '[Op.notIn]',
        'visibleTasksWhere',
    ]) {
        expect(metricsSource).toContain(fragment);
    }

    const queryBuildersSource = fs.readFileSync(
        path.join(backendRoot, 'modules/tasks/queries/query-builders.js'),
        'utf8'
    );
    for (const fragment of [
        'tags.user_id = :tagOwnerUserId',
        'whereClause.id',
        '[Op.in]',
        'ordinaryTaskWhere',
    ]) {
        expect(queryBuildersSource).toContain(fragment);
    }
});

test('the exact reachable GET route snapshot cannot grow silently', () => {
    const graph = deriveTaskReaderGraph({
        backendRoot,
        entryPaths,
        routeFiles,
    });
    expect(graph.getRoutes).toEqual([
        'modules/areas/routes.js:/areas',
        'modules/areas/routes.js:/areas/:uid',
        'modules/goals/routes.js:/goals',
        'modules/goals/routes.js:/goals/:uid',
        'modules/habits/routes.js:/habits',
        'modules/habits/routes.js:/habits/:uid/completions',
        'modules/habits/routes.js:/habits/:uid/stats',
        'modules/people/routes.js:/people',
        'modules/people/routes.js:/people/:uid',
        'modules/projects/routes.js:/project/:uidSlug',
        'modules/projects/routes.js:/projects',
        'modules/reports/routes.js:/reports/gtd',
        'modules/search/routes.js:/search',
        'modules/tags/routes.js:/tag',
        'modules/tags/routes.js:/tags',
        'modules/tasks/attachments.js:/attachments/:attachmentUid/download',
        'modules/tasks/attachments.js:/tasks/:taskUid/attachments',
        'modules/tasks/events.js:/task/:uid/completion-time',
        'modules/tasks/events.js:/task/:uid/timeline',
        'modules/tasks/events.js:/tasks/completion-analytics',
        'modules/tasks/events.js:/user/activity-summary',
        'modules/tasks/events.js:/user/productivity-metrics',
        'modules/tasks/routes.js:/task/:uid',
        'modules/tasks/routes.js:/task/:uid/next-iterations',
        'modules/tasks/routes.js:/task/:uid/subtasks',
        'modules/tasks/routes.js:/tasks',
        'modules/tasks/routes.js:/tasks/metrics',
        'modules/templates/routes.js:/marketplace/templates',
        'modules/templates/routes.js:/marketplace/templates/:uid',
        'modules/templates/routes.js:/template/:uid',
        'modules/templates/routes.js:/templates',
    ]);
});
