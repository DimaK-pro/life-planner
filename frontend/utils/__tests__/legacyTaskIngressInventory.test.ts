import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { inventorySource, namedInventorySource } from './inventorySource';
const root = path.resolve(__dirname, '../..');
const read = (file: string) => {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    return inventorySource(text, file);
};
const createIngress = [
    'Layout.tsx',
    'store/useStore.ts',
    'components/Tasks.tsx',
    'components/Project/ProjectDetails.tsx',
    'components/Project/ProjectTasksSection.tsx',
    'components/Inbox/InboxItems.tsx',
    'components/Inbox/QuickCaptureInput.tsx',
    'components/Task/NewTask.tsx',
    'components/Task/TaskList.tsx',
    'components/Task/GroupedTaskList.tsx',
    'components/Task/TasksToday.tsx',
    'components/Task/TodayPlan.tsx',
];
test('Task-create publication uses direct throwing reads before one revision-aware final publish', () => {
    const service = read('utils/tasksService.ts'),
        host = read('components/Planner/TaskCreateAttemptHost.tsx');
    expect(host).toMatch(
        /await reloadPlannerContext\(\)[\s\S]*await fetchTasks\('',ownerUid\)[\s\S]*mergeTaskCreatePublication/
    );
    expect(host).not.toMatch(/\.loadTasks\(/);
    expect(service).toMatch(
        /mergeTaskCreatePublication[\s\S]*planner_revision/
    );
    expect(service).toMatch(/completion:Promise<Task>[\s\S]*settleTaskCreate/);
    expect(service).toMatch(/plannerAdapterDepsForOwner\(entry\.ownerUid\)/);
    expect(service).toMatch(
        /onAuthoritativeReload:\(created:Task\|null\)=>Promise<Task\|null>/
    );
    expect(host).toMatch(/return created\?\(?next\.find/);
    expect(service).toMatch(
        /prepareTaskCreateEntry[\s\S]*entry\.prepared=prepared[\s\S]*emitTaskCreate\(entry\.ownerUid\)[\s\S]*assertTaskCreateOwner\(entry\.ownerUid\)/
    );
    expect(service).toMatch(
        /createTaskAttempt[\s\S]*void prepareTaskCreateEntry\(entry\)[\s\S]*return entry\.completion/
    );
    expect(host).toMatch(
        /PlannerPreviewDialog[\s\S]*applyTaskCreateAttempt\(ownerUid\)[\s\S]*cancelTaskCreateAttempt\(ownerUid\)/
    );
});
test('Inbox filing separates raw transport success from same-owner publication', () => {
    const registry = read('utils/inboxCommittedConversion.ts'),
        transport = read('utils/inboxService.ts');
    expect(registry).toMatch(/processInboxItem\(entry\.inboxUid,ownerUid\)/);
    expect(registry).not.toMatch(/processInboxItemWithStore/);
    expect(registry).toMatch(
        /entry\.phase='publication'[\s\S]*assertInboxOwner\(ownerUid\)[\s\S]*publishCommittedInboxConversion/
    );
    expect(registry).toMatch(/completedByOwner=new Map/);
    expect(transport).toMatch(
        /const csrf=await getCsrfToken\(\);assertInboxProcessOwner\(expectedOwnerUid\)[\s\S]*fetch/
    );
});
test('every v1.4.1 create ingress is inventoried and one route-independent owner seals post-dispatch identity', () => {
    for (const file of createIngress) {
        const source = read(file);
        expect(source).not.toMatch(
            /fetch\s*\([^)]*(?:api\/task|getApiPath\(['"]task['"])/s
        );
    }
    const service = read('utils/tasksService.ts'),
        host = read('components/Planner/TaskCreateAttemptHost.tsx'),
        layout = read('Layout.tsx'),
        newTask = read('components/Task/NewTask.tsx'),
        quick = read('components/Inbox/QuickCaptureInput.tsx'),
        inbox = read('components/Inbox/InboxItems.tsx');
    expect(service).toMatch(
        /export const createTask=\(taskData:Task\):Promise<Task>/
    );
    expect(service).toMatch(/plannerAdapterDepsForOwner/);
    expect(service).toMatch(/completion:Promise<Task>/);
    expect(service).toMatch(
        /taskCreateEntries=new Map<string,TaskCreateEntry>/
    );
    expect(service).toMatch(/selectTaskCreateAttemptOwner/);
    expect(service).toMatch(/phase='ambiguous'/);
    expect(service).toMatch(/recoverTaskCreateAttempt=async\(ownerUid:string/);
    expect(service).not.toMatch(
        /taskCreateConflictProvesCommit|method:\s*['"]POST['"][\s\S]{0,300}getApiPath\(['"]task['"]\)/
    );
    expect(host).toMatch(
        /getCurrentUser[\s\S]*selectTaskCreateAttemptOwner[\s\S]*recoverTaskCreateAttempt\(ownerUid[\s\S]*fetchTasks\('',ownerUid\)/
    );
    expect(host).toContain("title={plannerText('Confirm Task create')}");
    expect(layout).toMatch(
        /<TaskCreateAttemptHost\/>[\s\S]*<QuickTask[\s\S]*create=\{createAndOpenTaskDetails\}/
    );
    // The global quick entry now reopens its native dialog and propagates
    // cancellation to NewTask, where the draft stays mounted.
    expect(read('components/Planner/QuickTask.tsx')).toMatch(
        /await create\(name,schedule\)[\s\S]*el\.showModal\(\)[\s\S]*throw error/
    );
    expect(newTask).toMatch(/instanceof TaskCreatePreviewCancelled/);
    expect(newTask).toMatch(
        /submitActivation\.current[\s\S]*finally[\s\S]*submitActivation\.current=false/
    );
    expect(quick).toMatch(
        /TaskCreatePreviewCancelled[\s\S]*onTaskCreate\(newTask\)[\s\S]*instanceof TaskCreatePreviewCancelled/
    );
    expect(quick).toMatch(
        /await openTaskModal\(newTask\)[\s\S]*created!==false[\s\S]*clearText/
    );
    expect(inbox).toMatch(
        /TaskCreatePreviewCancelled[\s\S]*reportTaskConversionError[\s\S]*handleOpenTaskModal[\s\S]*return true[\s\S]*return false/
    );
    for (const file of [
        'store/useStore.ts',
        'components/Tasks.tsx',
        'components/Project/ProjectDetails.tsx',
    ])
        expect(read(file)).toMatch(/mergeTaskCreatePublication/);
});
test('Inbox Task conversions retain exact committed identity and retry only the remaining phase', () => {
    const service = read('utils/tasksService.ts'),
        registry = read('utils/inboxCommittedConversion.ts'),
        host = read('components/Planner/InboxCommittedConversionHost.tsx'),
        inbox = read('components/Inbox/InboxItems.tsx'),
        layout = read('Layout.tsx');
    expect(service).toMatch(
        /createTaskFromInbox[\s\S]*createTaskAttempt\(taskData,inboxUid\)/
    );
    expect(service).toMatch(/registerTaskInbox\(entry,created\)/);
    expect(registry).toMatch(
        /existing\.kind!==kind\|\|existing\.targetUid!==null&&existing\.targetUid!==targetUid/
    );
    expect(host).toMatch(
        /selectInboxCommittedConversionOwner[\s\S]*Publish processed Inbox row/
    );
    expect(inbox.match(/createTaskFromInbox\(/g) ?? []).toHaveLength(4);
    expect(
        namedInventorySource(inbox, 'createTaskAndHandleConversion')
    ).not.toMatch(/handleProcessItem|processInboxItemWithStore/);
    expect(layout).toMatch(/<InboxCommittedConversionHost\/>/);
});

import { execFileSync } from 'node:child_process';
const updateIngress = [
    'Layout.tsx',
    'store/useStore.ts',
    'components/Calendar.tsx',
    'components/Tasks.tsx',
    'components/Task/TaskItem.tsx',
    'components/Task/TaskStatusControl.tsx',
    'components/Task/TaskDetails.tsx',
    'components/Task/TaskDetails/TaskDetailsHeader.tsx',
    'components/Task/TaskDetails/TaskSubtasksCard.tsx',
    'components/Task/TaskForm/TaskSubtasksSection.tsx',
    'components/Task/TaskList.tsx',
    'components/Task/GroupedTaskList.tsx',
    'components/Task/TasksToday.tsx',
    'components/Task/TodayPlan.tsx',
    'components/Project/ProjectDetails.tsx',
    'components/Project/ProjectTasksSection.tsx',
    'components/Goal/GoalDetails.tsx',
    'components/Area/AreaDetails.tsx',
    'components/Tag/TagDetails.tsx',
    'components/Kanban/KanbanBoard.tsx',
    'components/Eisenhower/EisenhowerMatrix.tsx',
    'components/ViewDetail.tsx',
    'components/Inbox/InboxItems.tsx',
    'components/Inbox/QuickCaptureInput.tsx',
];
const migratedDirectPatchIngress = [
    'components/Tasks.tsx',
    'components/Project/ProjectDetails.tsx',
    'components/Tag/TagDetails.tsx',
    'components/Eisenhower/EisenhowerMatrix.tsx',
    'components/ViewDetail.tsx',
];
const legacyTaskMutations = (file: string) => {
    const source = read(file),
        tree = ts.createSourceFile(
            file,
            source,
            ts.ScriptTarget.Latest,
            true,
            file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
        ),
        hits: string[] = [];
    const visit = (node: ts.Node) => {
        if (
            ts.isCallExpression(node) &&
            ts.isIdentifier(node.expression) &&
            node.expression.text === 'fetch' &&
            node.arguments.length > 1 &&
            ts.isCallExpression(node.arguments[0]) &&
            ts.isIdentifier(node.arguments[0].expression) &&
            node.arguments[0].expression.text === 'getApiPath'
        ) {
            const target = node.arguments[0].arguments[0]?.getText(tree) ?? '',
                init = node.arguments[1];
            if (/^`task\//.test(target) && ts.isObjectLiteralExpression(init)) {
                const method = init.properties.find(
                    (property) =>
                        ts.isPropertyAssignment(property) &&
                        property.name.getText(tree) === 'method'
                );
                if (
                    method &&
                    ts.isPropertyAssignment(method) &&
                    ts.isStringLiteral(method.initializer) &&
                    ['PATCH', 'PUT', 'POST', 'DELETE'].includes(
                        method.initializer.text
                    )
                )
                    hits.push(`${target}:${method.initializer.text}`);
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(tree);
    return hits;
};
test('all ordinary update/status/toggle/subtask ingress has zero legacy Task writer or CAS-upgrading preflight', () => {
    for (const file of updateIngress)
        expect(legacyTaskMutations(file)).toEqual([]);
    for (const file of migratedDirectPatchIngress) {
        const source = read(file);
        expect(
            (source.match(/commitTaskIngress/g) ?? []).length
        ).toBeGreaterThanOrEqual(2);
        expect(source).toMatch(
            /await commitTaskIngress\([^)]+\);\s*if\(!saved\)return;/
        );
    }
    const service = read('utils/tasksService.ts');
    expect(service).toMatch(/DISPLAYED_TASK_REVISION_REQUIRED/);
    expect(service).toMatch(/submitLegacyTaskUpdate/);
    expect(service).toMatch(/submitTaskState/);
    expect(service).toMatch(/commitTaskIngress/);
    expect(service).not.toMatch(/method:\s*['"]PATCH['"]/);
    expect(service).not.toMatch(
        /updateTask[\s\S]{0,600}fetchTaskByUid|toggleTaskCompletion[\s\S]{0,400}fetchTaskByUid/
    );
    for (const script of [
        'rewrite-task-service-arities.js',
        'strengthen-today-optimistic-boundary.js',
    ])
        execFileSync(
            process.execPath,
            [path.join(root, '../scripts/life-planner', script), '--check'],
            { stdio: 'pipe' }
        );
});
test('keeps Task graph identity recovery terminal acknowledgement and mutual exclusion outside route components', () => {
    const registry = read('utils/taskGraphAttemptRegistry.ts'),
        host = read('components/Planner/TaskGraphAttemptHost.tsx'),
        stateHost = read('components/Planner/PreparedTaskStateHost.tsx'),
        panel = read('components/Task/TaskDetails/TaskEditDraftPanel.tsx'),
        details = read('components/Task/TaskDetails.tsx'),
        adapter = read('utils/taskPlannerAdapter.ts'),
        layout = read('Layout.tsx'),
        graphMount = details.match(/<TaskEditDraftPanel[\s\S]*?\/>/)?.[0] ?? '';
    expect(registry).toMatch(
        /entriesByOwner=new Map<string,Map<string,TaskGraphEntry>>/
    );
    expect(registry).toMatch(
        /terminalsByOwner=new Map<string,Map<string,TaskGraphTerminalAck>>/
    );
    for (const phase of [
        'preparing',
        'ready',
        'applying',
        'ambiguous',
        'committed-reconcile',
        'publication',
        'definitive-reload',
    ])
        expect(registry).toContain(`'${phase}'`);
    expect(registry).toMatch(
        /entry\.prepared=prepared[\s\S]*applyPreparedTaskGraphUpdate\(frozen,sealed,plannerAdapterDepsForOwner\(ownerUid\)\)/
    );
    expect(registry).toMatch(
        /if\(!entry\.result\)[\s\S]*postCommit!\.reconcile\(\)[\s\S]*owners\.publish\(exact\)[\s\S]*complete\(entry,'published'\)/
    );
    expect(registry).toMatch(
        /destroyPrepared\(entry\);entry\.phase='definitive-reload'/
    );
    expect(registry).toMatch(
        /isDefinitiveApplyFailure[\s\S]*status!==408[\s\S]*complete\(entry,'rejected',caught\)/
    );
    expect(registry).toMatch(
        /reloadDefinitive\(parentUid\)[\s\S]*complete\(entry,'reloaded'\)/
    );
    expect(host).toMatch(
        /fetchTaskByUid\(parentUid,ownerUid!\)[\s\S]*reloadPlannerContext\(\)[\s\S]*fetchTasks\('',ownerUid!\)[\s\S]*setTasks/
    );
    expect(host).toMatch(/before>=after\?row:replacement/);
    expect(host).not.toMatch(/\.loadTasks\(/);
    expect(panel).toMatch(/acknowledgeTaskGraphTerminal/);
    expect(panel).toMatch(/terminal\.outcome==='rejected'/);
    expect(panel).toMatch(/isPreparedTaskStateActive\(\)/);
    expect(panel).not.toMatch(
        /applyPreparedTaskGraphUpdate|TaskGraphPostCommitError|PlannerPreviewDialog/
    );
    expect(stateHost).toMatch(/entries=new Map<string,Entry>/);
    expect(stateHost).toMatch(
        /requestPreparedTaskState[\s\S]*getTaskGraphAttemptSnapshot[\s\S]*TASK_GRAPH_OR_STATE_WORK_ACTIVE/
    );
    expect(stateHost).toMatch(
        /entry\.factory\(\)[\s\S]*assertOwner\(entry\.ownerUid\)/
    );
    expect(stateHost).toMatch(/isDefinitive[\s\S]*status!==408/);
    expect(stateHost).toMatch(
        /fetchTasks\('',ownerUid!\)[\s\S]*const next=upsert\(reconcileTaskIngressRows\(baseline,useStore.getState\(\).tasksStore.tasks,authoritative\),saved\)[\s\S]*setTasks\(next\)[\s\S]*return next\.find/
    );
    expect(stateHost).toMatch(
        /planner_revision\?\?-1\)>=\(saved\.planner_revision\?\?-1\)/
    );
    expect(stateHost).not.toMatch(/\.loadTasks\(/);
    expect(details).toMatch(/\[clearTaskGraphDrafts,task\?\.uid\]/);
    expect(details).not.toMatch(/\[task\?\.uid,task\?\.planner_revision\]/);
    expect(details).toMatch(/subtasks:visibleSubtasks/);
    expect(details).toMatch(
        /getTaskGraphAttemptSnapshot\(ownerUid\)[\s\S]*TASK_GRAPH_OR_STATE_WORK_ACTIVE/
    );
    expect(details).toMatch(
        /stateDisabled=\{taskStateNeedsReload\|\|graphWorkActive\|\|taskStateActive\}/
    );
    expect(graphMount).toMatch(
        /disabled=\{taskStateNeedsReload\|\|taskStateActive\|\|scopeRequestLocked\}/
    );
    expect(graphMount).not.toMatch(/onCommitted=|onStale=/);
    expect(adapter).toMatch(/mergePlannerSubtaskView/);
    expect(adapter).toMatch(/reconcilePlannerSubtaskDrafts/);
    expect(details).not.toMatch(/child\.uid\s*=/);
    expect(layout.match(/<TaskGraphAttemptHost\/>/g) ?? []).toHaveLength(1);
    expect(layout.match(/<PreparedTaskStateHost\/>/g) ?? []).toHaveLength(1);
    expect(layout).toMatch(
        /<PreparedTaskStateHost\/>[\s\S]*<TaskGraphAttemptHost\/>[\s\S]*<TaskCreateAttemptHost\/>[\s\S]*<InboxCommittedConversionHost\/>/
    );
});
test('retains exact terminal-state prepare and known late Apply success before the post-await owner assertion', () => {
    const stateHost = read('components/Planner/PreparedTaskStateHost.tsx');
    expect(stateHost).toMatch(
        /const prepared=await entry\.factory\(\)[\s\S]*entry\.prepared=prepared[\s\S]*entry\.phase='ready'[\s\S]*assertOwner\(entry\.ownerUid\)/
    );
    expect(stateHost).toMatch(
        /const saved=await entry\.apply\(frozen,sealed\)[\s\S]*entry\.result=saved[\s\S]*entry\.phase='publication'[\s\S]*assertOwner\(ownerUid\)[\s\S]*entry\.phase==='publication'&&entry\.result/
    );
});
const taskIngressPageMatrix = [
    ['Tasks', 'components/Tasks.tsx', 3, 'reloadVisibleTaskList'],
    [
        'ProjectDetails',
        'components/Project/ProjectDetails.tsx',
        1,
        'reloadProjectTaskList',
    ],
    ['TagDetails', 'components/Tag/TagDetails.tsx', 2, 'reloadTagTaskList'],
    [
        'EisenhowerMatrix',
        'components/Eisenhower/EisenhowerMatrix.tsx',
        1,
        'reloadEisenhowerTaskList',
    ],
    [
        'ViewDetail',
        'components/ViewDetail.tsx',
        2,
        'fetchViewAndResults(true,{throwOnFailure:true,expectedOwnerUid})',
    ],
] as const;
it.each(taskIngressPageMatrix)(
    '%s owns exact stale/postcommit recovery and locked Task surfaces',
    (_owner, file, surfaces, reloadMarker) => {
        const source = read(file);
        expect(source).toMatch(/usePlannerMutationContext/);
        expect(source).toMatch(/useTaskIngressOwnerRecovery/);
        expect(source).toMatch(/fetchTask:fetchTaskByUid,reloadPlannerContext/);
        expect(source).toContain(reloadMarker);
        expect(source).toMatch(
            /taskIngress\.disabled[\s\S]*TASK_INGRESS_RELOAD_REQUIRED/
        );
        expect(source).toMatch(
            /await taskIngress\.recover\(caught,incoming\.uid!\)/
        );
        expect(source).toMatch(/outcome===['"]committed['"]/);
        expect(source).toMatch(/outcome===['"]conflict['"]/);
        expect(
            source.match(/stateDisabled=\{taskIngress\.disabled\}/g) ?? []
        ).toHaveLength(surfaces);
        expect(
            source.match(/stateReloadUid=\{taskIngress\.reloadUid\}/g) ?? []
        ).toHaveLength(surfaces);
        expect(
            source.match(/onStateReload=\{taskIngress\.reload\}/g) ?? []
        ).toHaveLength(surfaces);
    }
);
test('threads one page latch through every list and both TaskHeader status controls', () => {
    const list = read('components/Task/TaskList.tsx'),
        grouped = read('components/Task/GroupedTaskList.tsx'),
        section = read('components/Project/ProjectTasksSection.tsx'),
        item = read('components/Task/TaskItem.tsx'),
        header = read('components/Task/TaskHeader.tsx'),
        hook = read('hooks/useTaskIngressOwnerRecovery.ts');
    for (const source of [list, grouped, section, item])
        for (const prop of ['stateDisabled', 'stateReloadUid', 'onStateReload'])
            expect(source).toContain(prop);
    expect(
        grouped.match(/stateDisabled=\{stateDisabled\}/g) ?? []
    ).toHaveLength(5);
    expect(list).toMatch(
        /stateDisabled=\{stateDisabled\}[\s\S]*stateReloadUid=\{stateReloadUid\}[\s\S]*onStateReload=\{onStateReload\}/
    );
    expect(section).toMatch(
        /stateDisabled=\{stateDisabled\}[\s\S]*stateReloadUid=\{stateReloadUid\}[\s\S]*onStateReload=\{onStateReload\}/
    );
    expect(item).toMatch(/task\.uid===stateReloadUid\?onStateReload:undefined/);
    expect(header.match(/disabled=\{stateDisabled\}/g) ?? []).toHaveLength(2);
    expect(header.match(/onReload=\{onStateReload\}/g) ?? []).toHaveLength(2);
    expect(hook).toMatch(/reconcileTaskIngressOwnerFailure/);
    expect(hook).toMatch(/reloadTaskIngressOwners/);
    expect(hook).toMatch(/reloadInFlight/);
    expect(hook).toMatch(/setLatch\(\{ownerUid:owner,taskUid\}\)/);
});
test('preserves ordinary error ownership while preventing an unhandled Eisenhower drag rejection', () => {
    const tasks = read('components/Tasks.tsx'),
        project = read('components/Project/ProjectDetails.tsx'),
        tag = read('components/Tag/TagDetails.tsx'),
        view = read('components/ViewDetail.tsx'),
        matrix = read('components/Eisenhower/EisenhowerMatrix.tsx');
    expect(tasks).toMatch(
        /setError\(caught instanceof Error\?caught\.message:'TASK_UPDATE_FAILED'\);throw caught/
    );
    expect(project).toMatch(/outcome===['"]conflict['"][\s\S]*throw caught/);
    expect(tag).toMatch(
        /console\.error\('Error updating task:',caught\);throw caught/
    );
    expect(view).toMatch(
        /console\.error\('Error updating task:',caught\);throw caught/
    );
    expect(matrix).toMatch(
        /handleTaskUpdate=async\(incoming:Task,propagate=true\)/
    );
    expect(matrix).toMatch(/await handleTaskUpdate\(updatedTask,false\)/);
    expect(matrix).toMatch(/taskIngressError[\s\S]*role=['"]alert['"]/);
});
test('treats typed Task preview Back as a zero-error no-op at every direct owner', () => {
    const store = read('store/useStore.ts'),
        item = read('components/Task/TaskItem.tsx'),
        subtasks = read('components/Task/TaskForm/TaskSubtasksSection.tsx'),
        details = read('components/Task/TaskDetails.tsx');
    expect(
        store.match(/error instanceof TaskPreviewCancelled/g) ?? []
    ).toHaveLength(2);
    expect(
        (store.match(/return displayedTask/g) ?? []).length
    ).toBeGreaterThanOrEqual(2);
    expect(item).toMatch(/caught instanceof TaskPreviewCancelled\)\s*return/);
    expect(item).toMatch(
        /error instanceof TaskPreviewCancelled\)\{setIsAnimatingOut\(false\);return;\}/
    );
    expect(subtasks).toMatch(
        /error instanceof TaskPreviewCancelled\)\s*return/
    );
    expect(details).toMatch(/caught instanceof TaskPreviewCancelled\)return/);
});
test('keeps terminal-state conflict recovery and publication in the module owner', () => {
    const details = read('components/Task/TaskDetails.tsx'),
        header = read('components/Task/TaskDetails/TaskDetailsHeader.tsx'),
        control = read('components/Task/TaskStatusControl.tsx'),
        handler = namedInventorySource(details, 'handleStateUpdate');
    expect(handler).toMatch(
        /plannerAdapterDepsForOwner\(ownerUid\)[\s\S]*requestPreparedTaskState\(task\.uid/
    );
    expect(handler).toMatch(/TaskStateAttemptReloaded/);
    expect(handler).not.toMatch(
        /fetchTaskByUid|reloadPlannerContext|publishTaskState/
    );
    expect(details).toMatch(
        /stateDisabled=\{taskStateNeedsReload\|\|graphWorkActive\|\|taskStateActive\}/
    );
    expect(header).toMatch(/disabled=\{stateDisabled\}/);
    expect(header).toMatch(/onReload=\{onStateReload\}/);
    expect(control).toMatch(/disabled\s*&&\s*onReload/);
});

test('Task linking exposes no independent Project creation or assignee write', () => {
    expect(read('components/Task/TaskDetails.tsx')).not.toMatch(
        /handleProjectCreateInlineWrapper|handleAssignPerson|TaskAssignedToCard|onProjectCreate/
    );
    expect(read('components/Task/TaskDetails/TaskProjectCard.tsx')).toContain(
        'allowCreate={false}'
    );
    expect(read('components/Shared/ProjectDropdown.tsx')).toMatch(
        /allowCreate&&onCreateProject/
    );
});

test('Task parent choices include canonical planner rows when the native route cache is partial', () => {
    expect(read('components/Task/TaskDetails.tsx')).toContain(
        'candidates={plannerTaskParentCandidates(plannerContext?.tasks??[],tasksStore.tasks)}'
    );
});
