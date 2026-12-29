import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import fs from 'node:fs';
import path from 'node:path';
import * as ts from 'typescript';
import AreaModal from '../AreaModal';
import type { Area } from '../../../entities/Area';
import type { Goal } from '../../../entities/Goal';
import { ScopePreviewCancelled } from '../../../utils/scopePlannerAdapter';
import {
    inventorySource,
    namedInventorySource,
} from '../../../utils/__tests__/inventorySource';

const readInventory = (file: string) =>
    inventorySource(fs.readFileSync(file, 'utf8'), file);

jest.mock('../../Shared/ToastContext', () => ({
    useToast: () => ({
        showSuccessToast: jest.fn(),
        showErrorToast: jest.fn(),
    }),
}));

const AREA_UID = '00000000-0000-4000-8000-000000001401';
const GOAL_B = '00000000-0000-4000-8000-000000001403';
const OTHER_AREA_UID = '00000000-0000-4000-8000-000000001404';
const area: Area = {
    id: 14,
    uid: AREA_UID,
    name: 'Craft',
    scope_etag: 'a'.repeat(64),
    archived_at: null,
};
const goal: Goal = {
    uid: GOAL_B,
    title: 'Goal B',
    horizon: 'year',
    status: 'active',
    scope_etag: 'c'.repeat(64),
    archived_at: null,
    area_uid: OTHER_AREA_UID,
};

it('relinks a Goal from another Area through one canonical onSave batch', async () => {
    const user = userEvent.setup();
    const onSave = jest.fn().mockResolvedValue(undefined);
    render(
        <AreaModal
            isOpen
            area={area}
            goals={[goal]}
            onClose={jest.fn()}
            onSave={onSave}
        />
    );
    await user.click(screen.getByRole('button', { name: 'Select goals' }));
    await user.click(screen.getByRole('button', { name: 'Goal B' }));
    await user.click(screen.getByRole('button', { name: 'Save area' }));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith({
        name: 'Craft',
        description: '',
        color: '',
        selectedGoalUids: [GOAL_B],
    });
});

it('shows the Goal picker for a canonical Area without a legacy numeric id', () => {
    render(
        <AreaModal
            isOpen
            area={{ ...area, id: undefined }}
            goals={[goal]}
            onClose={jest.fn()}
            onSave={jest.fn()}
        />
    );

    expect(screen.getByRole('button', { name: 'Select goals' })).toBeVisible();
});

it('keeps the Area draft open when the prepared host returns Back', async () => {
    const user = userEvent.setup();
    const close = jest.fn();
    const onSave = jest.fn().mockRejectedValue(new ScopePreviewCancelled());
    render(
        <AreaModal
            isOpen
            area={null}
            goals={[]}
            onClose={close}
            onSave={onSave}
        />
    );
    await user.type(screen.getByTestId('area-name-input'), 'Keep area draft');
    await user.click(screen.getByRole('button', { name: 'Save area' }));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
    expect(screen.getByTestId('area-name-input')).toHaveValue(
        'Keep area draft'
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('supplies canonical goals at all three AreaModal owners and routes every Area apply through committed owner recovery', () => {
    const root = path.resolve(__dirname, '../../..');
    const files = [
        'Layout.tsx',
        'components/Areas.tsx',
        'components/Area/AreaDetails.tsx',
    ];
    const service = readInventory(path.join(root, 'utils/areasService.ts'));
    const create = namedInventorySource(service, 'createArea');
    const update = namedInventorySource(service, 'updateArea');
    expect(service).toMatch(
        /reconcileExact=async\(\)=>\{const area=await readAreaByUid\(target\.uid\)[\s\S]*afterScopeCommit\(\[target\.uid\],[\s\S]*reconcileExact\)/
    );
    for (const [entry, prepare] of [
        [create, 'prepareCreateArea'],
        [update, 'prepareUpdateArea'],
    ] as const) {
        expect(entry).toMatch(
            /requestRouteOwnedPreparedScope\(\{mounted,factory:/
        );
        expect(entry.indexOf(prepare)).toBeGreaterThan(-1);
        expect(entry.indexOf('requestRouteOwnedPreparedScope')).toBeLessThan(
            entry.indexOf(prepare)
        );
        expect(entry).toMatch(/targetUids:prepared=>\[prepared\.target\.uid\]/);
    }
    expect(service).not.toContain('requestPreparedScope(');
    for (const file of files) {
        const source = readInventory(path.join(root, file));
        expect(source).toMatch(/<AreaModal[\s\S]*?goals=/);
        expect(source).not.toMatch(
            /updateArea\s*\(\s*(?:areaData\.uid|area\.uid)/
        );
        expect(source).not.toMatch(/createArea\s*\(\s*areaData\s*\)/);
    }
});

it('keeps rendered Area drafts frozen while only owner CAS refs advance on stale recovery', () => {
    const root = path.resolve(__dirname, '../../..');
    const areas = readInventory(path.join(root, 'components/Areas.tsx'));
    const details = readInventory(
        path.join(root, 'components/Area/AreaDetails.tsx')
    );
    const layout = readInventory(path.join(root, 'Layout.tsx'));
    expect(areas).toMatch(/areaModalWasOpen\.current\|\|!plannerContext/);
    expect(areas).toMatch(/\{isAreaModalOpen&&mutationSnapshot&&<AreaModal/);
    expect(areas).toMatch(
        /const attempt=mutationCasRef\.current[\s\S]*current=attempt\.area,goals=attempt\.goals[\s\S]*updateArea\(current,data,goals/
    );
    expect(areas).toMatch(
        /reconcileAreaMutation[\s\S]*mutationCasRef\.current=\{area:canonical/
    );
    expect(details).toMatch(/editModalWasOpen\.current\|\|!mutationArea/);
    expect(details).toMatch(
        /\{isEditModalOpen&&editMutationSnapshot&&<AreaModal/
    );
    expect(details).toMatch(
        /const attempt=editMutationCasRef\.current[\s\S]*updateArea\(attempt\.area,areaData,attempt\.goals/
    );
    expect(details).toMatch(
        /reconcileEditArea[\s\S]*editMutationCasRef\.current=\{area:structuredClone\(canonical\)/
    );
    expect(layout).toMatch(
        /areaMutationCasRef\.current=snapshot;setAreaMutationSnapshot\(snapshot\)/
    );
    expect(layout).toMatch(
        /const attempt=areaMutationCasRef\.current[\s\S]*displayed=attempt\.area,displayedGoals=attempt\.goals[\s\S]*updateArea\(displayed,areaData,displayedGoals/
    );
    expect(layout).toMatch(
        /reconcileAreaMutation[\s\S]*areaMutationCasRef\.current=\{area:canonical/
    );
    for (const [source, name] of [
        [areas, 'reconcileAreaMutation'],
        [details, 'reconcileEditArea'],
        [layout, 'reconcileAreaMutation'],
    ] as const) {
        const reconciler = namedInventorySource(source, name);
        expect(reconciler).toContain('withMountedScopeOwner');
        expect(reconciler).not.toMatch(
            /setMutationSnapshot|setEditMutationSnapshot|setAreaMutationSnapshot|setFormData/
        );
    }
});

it('keeps the open Area draft disabled for every retained owner request', () => {
    const modal = readInventory(path.resolve(__dirname, '../AreaModal.tsx'));
    expect(modal).toContain('usePreparedScopeRequestLocked');
    expect(modal).toMatch(
        /fieldset disabled=\{scopeRequestLocked\}[^>]*aria-label=\{plannerText\(['"]Area mutation['"]\)\}/
    );
    expect(namedInventorySource(modal, 'handleKeyDown')).toMatch(
        /const handleKeyDown=\(event:KeyboardEvent\)=>\{if\(scopeRequestLocked\)return;/
    );
    expect(namedInventorySource(modal, 'handleClose')).toMatch(
        /const handleClose=\(\)=>\{if\(scopeRequestLocked\)return;/
    );
    expect(namedInventorySource(modal, 'handleSubmit')).toMatch(
        /const handleSubmit=async\(e\?:React\.FormEvent\)=>\{[\s\S]*?if\(scopeRequestLocked\)return;/
    );
    expect(modal).not.toContain('handleDeleteArea');
    expect(modal).toMatch(/disabled=\{isSubmitting\|\|scopeRequestLocked\}/);
});

it('requires mounted, stale, and committed owners at all six final Area service calls', () => {
    const root = path.resolve(__dirname, '../../..');
    const inventory = {
        'Layout.tsx': 2,
        'components/Areas.tsx': 2,
        'components/Area/AreaDetails.tsx': 2,
    };
    for (const [file, count] of Object.entries(inventory)) {
        const source = readInventory(path.join(root, file));
        const tree = ts.createSourceFile(
            file,
            source,
            ts.ScriptTarget.Latest,
            true,
            ts.ScriptKind.TSX
        );
        const calls: ts.CallExpression[] = [];
        const visit = (node: ts.Node) => {
            if (
                ts.isCallExpression(node) &&
                ts.isIdentifier(node.expression) &&
                ['createArea', 'updateArea'].includes(node.expression.text)
            )
                calls.push(node);
            ts.forEachChild(node, visit);
        };
        visit(tree);
        expect(calls).toHaveLength(count);
        for (const call of calls) {
            const mountedIndex =
                call.expression.getText(tree) === 'updateArea' ? 3 : 2;
            expect(call.arguments).toHaveLength(
                call.expression.getText(tree) === 'updateArea' ? 6 : 5
            );
            expect(call.arguments[mountedIndex].getText(tree)).toBe(
                'areaRouteMounted'
            );
            const stale = call.arguments[mountedIndex + 1];
            if (ts.isIdentifier(stale))
                expect([
                    'reconcileAreaMutation',
                    'reconcileEditArea',
                ]).toContain(stale.text);
            else {
                expect(ts.isArrowFunction(stale)).toBe(true);
                expect(stale.getText(tree)).toContain('withMountedScopeOwner');
                expect(stale.getText(tree)).toContain('reloadPlannerContext');
            }
            const committed = call.arguments[mountedIndex + 2];
            if (ts.isIdentifier(committed))
                expect(committed.text).toBe('publishArea');
            else {
                expect(ts.isArrowFunction(committed)).toBe(true);
                expect(committed.getText(tree)).toContain('upsertAreasByUid');
                expect(committed.getText(tree)).toContain(
                    'await reloadPlannerContext()'
                );
            }
        }
        expect(source).toMatch(
            /areaRouteMounted=useRef\(true\)[\s\S]*areaRouteMounted\.current=false/
        );
        expect(source).toMatch(/upsertAreasByUid/);
    }
});

it('propagates typed Back through all three Area owners, keeps fallible publication inside the latch, and surfaces real errors', () => {
    const root = path.resolve(__dirname, '../../..');
    const modal = readInventory(
        path.join(root, 'components/Area/AreaModal.tsx')
    );
    const areas = readInventory(path.join(root, 'components/Areas.tsx'));
    const details = readInventory(
        path.join(root, 'components/Area/AreaDetails.tsx')
    );
    const layout = readInventory(path.join(root, 'Layout.tsx'));
    const detailsHandler = namedInventorySource(details, 'handleAreaSave');
    const unlinkHandler = namedInventorySource(
        details,
        'handleRemoveGoalFromArea'
    );
    const layoutHandler = namedInventorySource(layout, 'handleSaveArea');
    const areasHandler = namedInventorySource(areas, 'handleSaveArea');
    expect(modal).toMatch(
        /catch\(err\)\{if\(err instanceof ScopePreviewCancelled\)return;/
    );
    expect(areasHandler).toMatch(
        /handleSaveArea[\s\S]*?catch\(error\)\{if\(error instanceof ScopePreviewCancelled\)throw error;/
    );
    expect(detailsHandler).toMatch(
        /updateArea\([\s\S]*async saved=>[\s\S]*reloadPlannerContext/
    );
    expect(unlinkHandler).toMatch(
        /caught instanceof ScopePreviewCancelled\)return/
    );
    expect(unlinkHandler).toMatch(/setAreaMutationError/);
    expect(details).toMatch(/role=['"]alert['"][\s\S]*areaMutationError/);
    expect(
        fs.readFileSync(
            path.join(root, 'components/Area/AreaDetails.tsx'),
            'utf8'
        )
    ).not.toMatch(/silently ignore/);
    expect(layoutHandler).toMatch(
        /catch\(error:any\)\{if\(error instanceof ScopePreviewCancelled\)throw error;[\s\S]*?throw error;/
    );
    expect(layoutHandler).not.toMatch(/catch[\s\S]*closeAreaModal/);
    const callbacks: Array<{ body: string; finalStatement: string }> = [];
    for (const handler of [
        areasHandler,
        layoutHandler,
        detailsHandler,
        unlinkHandler,
    ]) {
        const tree = ts.createSourceFile(
            'handler.tsx',
            handler,
            ts.ScriptTarget.Latest,
            true,
            ts.ScriptKind.TSX
        );
        const visit = (node: ts.Node) => {
            if (
                ts.isArrowFunction(node) &&
                node.parameters.length === 1 &&
                ts.isIdentifier(node.parameters[0].name) &&
                node.parameters[0].name.text === 'saved' &&
                ts.isBlock(node.body)
            ) {
                callbacks.push({
                    body: inventorySource(node.body.getText(tree)),
                    finalStatement: inventorySource(
                        node.body.statements[
                            node.body.statements.length - 1
                        ].getText(tree)
                    ),
                });
            }
            ts.forEachChild(node, visit);
        };
        visit(tree);
    }
    expect(callbacks).toHaveLength(4);
    for (const callback of callbacks) {
        expect(callback.body).toMatch(/upsertAreasByUid/);
        expect(callback.body).not.toMatch(/loadAreas\(|loadGoals\(/);
        expect(callback.finalStatement).toBe('await reloadPlannerContext();');
    }
    // Walk the entire handler body, excluding nested callbacks, so a reload
    // moved outside the committed publication latch cannot disappear in a
    // truncated source match.
    const tree = ts.createSourceFile(
        'handler.tsx',
        detailsHandler,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TSX
    );
    const declaration = tree.statements[0] as ts.VariableStatement;
    const handler = declaration.declarationList.declarations[0]
        .initializer as ts.ArrowFunction;
    const outsideReloads: ts.CallExpression[] = [];
    const visitOutsidePublication = (node: ts.Node) => {
        if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return;
        if (
            ts.isCallExpression(node) &&
            ts.isIdentifier(node.expression) &&
            node.expression.text === 'reloadPlannerContext'
        )
            outsideReloads.push(node);
        ts.forEachChild(node, visitOutsidePublication);
    };
    visitOutsidePublication(handler.body);
    expect(outsideReloads).toHaveLength(0);
    expect(detailsHandler.indexOf('await updateArea(')).toBeGreaterThan(-1);
    expect(detailsHandler.indexOf('setIsEditModalOpen(false)')).toBeGreaterThan(
        detailsHandler.indexOf('await updateArea(')
    );
});
