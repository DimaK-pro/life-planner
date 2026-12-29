import { readFileSync as rawReadFileSync } from 'node:fs';
import path, { resolve } from 'node:path';
import * as ts from 'typescript';
import { inventorySource, namedInventorySource } from './inventorySource';
const readFileSync = (file: string, encoding: 'utf8') =>
    inventorySource(rawReadFileSync(file, encoding), file);

const source = readFileSync(
    resolve(process.cwd(), 'frontend/components/Area/AreaModal.tsx'),
    'utf8'
);

it('never opens concurrent prepared Scope requests at the Area modal boundary and treats only typed Back as a quiet draft-preserving stop', () => {
    const mutation =
        source.match(
            /const updates: Array<\{goal: Goal\}>[\s\S]*?if \(updates\.length > 0\)/
        )?.[0] ?? '';
    const sequential =
        mutation.includes(
            'for (const uid of [...added].sort()) updates.push(await updateGoal'
        ) &&
        mutation.includes(
            'for (const uid of [...removed].sort()) updates.push(await updateGoal'
        ) &&
        !mutation.includes('Promise.all');
    const atomic =
        /await onSave\(\{[\s\S]*?selectedGoalUids:\[\.\.\.selectedGoalUids\]\.sort/.test(
            source
        ) && !source.includes('updateGoal(');
    expect([sequential, atomic].filter(Boolean)).toHaveLength(1);
    const failure =
        source.match(/\}catch\(err\)\{[\s\S]*?\}finally/)?.[0] ?? '';
    expect(failure).toContain(
        'if(err instanceof ScopePreviewCancelled)return;'
    );
    expect(failure).toContain('setError((err as Error).message)');
    expect(failure).toContain("showErrorToast(t('errors.failedToSaveArea'))");
    expect(failure).not.toContain('handleClose()');
});

it('gives every surviving Goal request mandatory mounted, stale, and committed owners without mutating the open Goal draft during reconciliation', () => {
    const inventory = {
        'frontend/components/Goal/GoalDetails.tsx': [2, 2],
        'frontend/components/Area/AreaModal.tsx': [0, 2],
        'frontend/components/Area/AreaDetails.tsx': [0, 1],
    } as const;
    let total = 0;
    for (const [file, [finalCount, transitionalCount]] of Object.entries(
        inventory
    )) {
        const text = readFileSync(resolve(process.cwd(), file), 'utf8');
        const tree = ts.createSourceFile(
            file,
            text,
            ts.ScriptTarget.Latest,
            true,
            ts.ScriptKind.TSX
        );
        const calls: ts.CallExpression[] = [];
        const visit = (node: ts.Node) => {
            if (
                ts.isCallExpression(node) &&
                ts.isIdentifier(node.expression) &&
                ['createGoal', 'updateGoal'].includes(node.expression.text)
            )
                calls.push(node);
            ts.forEachChild(node, visit);
        };
        visit(tree);
        expect([finalCount, transitionalCount]).toContain(calls.length);
        for (const call of calls)
            expect(call.arguments).toHaveLength(
                call.expression.getText(tree) === 'updateGoal' ? 5 : 4
            );
        total += calls.length;
    }
    expect([2, 5]).toContain(total);
    const details = readFileSync(
        resolve(process.cwd(), 'frontend/components/Goal/GoalDetails.tsx'),
        'utf8'
    );
    const goalService = readFileSync(
        resolve(process.cwd(), 'frontend/utils/goalsService.ts'),
        'utf8'
    );
    const tree = ts.createSourceFile(
        'GoalDetails.tsx',
        details,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TSX
    );
    let reconcile = '';
    const visit = (node: ts.Node) => {
        if (
            ts.isVariableDeclaration(node) &&
            ts.isIdentifier(node.name) &&
            node.name.text === 'reconcileGoalOwner'
        )
            reconcile = node.getText(tree);
        ts.forEachChild(node, visit);
    };
    visit(tree);
    expect(details).toMatch(
        /goalMutationRef\.current=structuredClone\(fresh\)/
    );
    expect(details).toMatch(
        /createGoal\(payload as any,goalRouteMounted,reconcileGoalOwner,async result=>/
    );
    expect(details).toMatch(
        /updateGoal\(current,payload,goalRouteMounted,reconcileGoalOwner,async result=>/
    );
    expect(reconcile).toMatch(
        /reloadPlannerContext\(\)[\s\S]*goalMutationRef\.current=structuredClone\(fresh\)/
    );
    expect(reconcile).toContain('withMountedScopeOwner');
    expect(reconcile).not.toMatch(/setFormData|setGoal/);
    expect(goalService).toMatch(
        /reconcileExact=async\(\)=>\{const goal=await fetchPlannerGoalByUid\(target\.uid\)[\s\S]*afterScopeCommit\(\[target\.uid\],[\s\S]*reconcileExact\)/
    );
    expect(goalService).toMatch(
        /requestRouteOwnedPreparedScope\(\{mounted[\s\S]*targetUids:prepared=>\[prepared\.target\.uid\]/
    );
    if (total === 5) {
        expect(source.match(/fetchPlannerGoalByUid\(uid\)/g)).toHaveLength(2);
        expect(
            readFileSync(
                resolve(
                    process.cwd(),
                    'frontend/components/Area/AreaDetails.tsx'
                ),
                'utf8'
            )
        ).toMatch(
            /fetchPlannerGoalByUid\(goal\.uid!\)[\s\S]*reloadPlannerContext/
        );
    }
});

it('claims the Goal registry before any async canonical read and guards every surviving route callback', () => {
    const root = path.resolve(process.cwd(), 'frontend');
    const service = readFileSync(
        path.join(root, 'utils/goalsService.ts'),
        'utf8'
    );
    const details = readFileSync(
        path.join(root, 'components/Goal/GoalDetails.tsx'),
        'utf8'
    );
    const modal = readFileSync(
        path.join(root, 'components/Goal/GoalModal.tsx'),
        'utf8'
    );
    const update = namedInventorySource(service, 'updateGoal');
    const submit = namedInventorySource(details, 'handleSubmit');
    expect(service).toContain('requestRouteOwnedPreparedScope');
    expect(update).toMatch(
        /requestRouteOwnedPreparedScope\(\{mounted,factory:async\(\)=>prepareUpdateGoal\(typeof input==='string'\?await fetchPlannerGoalByUid/
    );
    expect(update.indexOf('requestRouteOwnedPreparedScope')).toBeLessThan(
        update.indexOf('fetchPlannerGoalByUid')
    );
    expect(details).toMatch(
        /goalRouteMounted=useRef\(true\)[\s\S]*goalRouteMounted\.current=false/
    );
    expect(details).toMatch(
        /createGoal\(payload as any,goalRouteMounted,reconcileGoalOwner/
    );
    expect(details).toMatch(
        /updateGoal\(current,payload,goalRouteMounted,reconcileGoalOwner/
    );
    expect(submit).toMatch(
        /await updateGoal\([\s\S]*async result=>\{[\s\S]*setGoal\(result\.goal\);await reloadPlannerContext\(\);\}\);\s*setIsEditing\(false\)/
    );
    expect(submit).toMatch(
        /await createGoal\([\s\S]*async result=>\{assertScopeSession\(\);[\s\S]*SCOPE_CLIENT_CAS_FAILED[\s\S]*setGoals\([\s\S]*await reloadPlannerContext\(\);assertScopeSession\(\);\}\);assertScopeSession\(\);showSuccessToast[\s\S]*navigate\(/
    );
    for (const callback of submit.match(/async result=>\{[^}]*\}/g) ?? []) {
        expect(
            callback.indexOf('setGoals(') <
                callback.indexOf('await reloadPlannerContext()') ||
                callback.indexOf('setGoal(') <
                    callback.indexOf('await reloadPlannerContext()')
        ).toBe(true);
        expect(callback).toMatch(
            /await reloadPlannerContext\(\);(?:assertScopeSession\(\);)?\}$/
        );
    }
    expect(modal).toMatch(
        /const handleDelete=async\(\)=>\{if\(scopeRequestLocked\)return;/
    );
    expect(modal).toMatch(
        /const handleKeyDown=\(e:KeyboardEvent\)=>\{if\(scopeRequestLocked\)return;/
    );
    expect(details).toMatch(
        /const handleCancelEdit=\(\)=>\{if\(scopeRequestLocked\)return;/
    );
    expect(details).not.toContain('handleDeleteGoal');
    for (const candidate of [details, modal]) {
        expect(candidate).toContain('usePreparedScopeRequestLocked');
        expect(candidate).toMatch(
            /fieldset disabled=\{scopeRequestLocked\}[^>]*aria-label=\{plannerText\(['"]Goal mutation['"]\)\}/
        );
    }
});

it('guards the transitional Area-owned Goal relinks until Task 14 removes them', () => {
    const modal = readFileSync(
        resolve(process.cwd(), 'frontend/components/Area/AreaModal.tsx'),
        'utf8'
    );
    const details = readFileSync(
        resolve(process.cwd(), 'frontend/components/Area/AreaDetails.tsx'),
        'utf8'
    );
    if (!modal.includes('updateGoal(')) {
        expect(details).not.toContain('updateGoal(');
        return;
    }
    expect(modal).toMatch(
        /scopeRouteMounted=useRef\(true\)[\s\S]*scopeRouteMounted\.current=isOpen[\s\S]*scopeRouteMounted\.current=false/
    );
    expect(modal).toMatch(/updateGoal\([^\n]*scopeRouteMounted/);
    expect(modal.match(/await withMountedScopeOwner/g)).toHaveLength(2);
    expect(modal).toMatch(
        /fieldset disabled=\{scopeRequestLocked\}[^>]*aria-label=['"]Area mutation['"]/
    );
    expect(details).toMatch(
        /areaRouteMounted=useRef\(true\)[\s\S]*areaRouteMounted\.current=false/
    );
    expect(details).toMatch(/updateGoal\([^\n]*areaRouteMounted/);
    expect(details).toContain('withMountedScopeOwner');
});
