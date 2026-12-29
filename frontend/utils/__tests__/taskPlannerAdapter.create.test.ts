import { serialize, deserialize } from 'node:v8';
Object.defineProperty(globalThis, 'structuredClone', {
    configurable: true,
    value: (value: unknown) => deserialize(serialize(value)),
});
import {
    TaskCreatePostCommitError,
    normalizeFormInstant,
    plannerPriority,
    prepareTaskCreate,
    submitTaskCreate,
    taskCreateOperation,
    toPlannerTaskCreateDraft,
} from '../taskPlannerAdapter';
import type { PlannerAdapterDeps } from '../taskPlannerAdapter';
import type { Task } from '../../entities/Task';
const previewMock = jest.fn<
    ReturnType<PlannerAdapterDeps['preview']>,
    Parameters<PlannerAdapterDeps['preview']>
>();
const applyMock = jest.fn<
    ReturnType<PlannerAdapterDeps['apply']>,
    Parameters<PlannerAdapterDeps['apply']>
>();
const TASK_UID = '00000000-0000-4000-8000-000000000901';
const PARENT_UID = '00000000-0000-4000-8000-000000000902';
const PROJECT_UID = '00000000-0000-4000-8000-000000000903';
const GOAL_UID = '00000000-0000-4000-8000-000000000904';
const AREA_UID = '00000000-0000-4000-8000-000000000905';
beforeEach(() => jest.clearAllMocks());

it('rejects a numeric-only Project relation before planner preview or Apply', () => {
    const submit = () =>
        void submitTaskCreate(
            toPlannerTaskCreateDraft(
                {
                    uid: TASK_UID,
                    name: 'Keep project',
                    status: 'open',
                    completed_at: null,
                    project_id: 7,
                },
                'UTC'
            ),
            {
                preview: previewMock,
                apply: applyMock,
                newRequestId: () => '00000000-0000-4000-8000-000000000909',
            }
        ).catch(() => undefined);
    expect(submit).toThrow('PROJECT_UID_REQUIRED');
    expect(previewMock).not.toHaveBeenCalled();
    expect(applyMock).not.toHaveBeenCalled();
});

it.each([
    ['Goal', { goal_id: 7 }, 'GOAL_UID_REQUIRED'],
    ['Area', { area_id: 7 }, 'AREA_UID_REQUIRED'],
    ['parent', { parent_task_id: 7 }, 'PARENT_TASK_UID_REQUIRED'],
    [
        'nested Project',
        { Project: { id: 7, name: 'Related project' } },
        'PROJECT_UID_REQUIRED',
    ],
    [
        'nested Area',
        { Area: { id: 7, name: 'Related area' } },
        'AREA_UID_REQUIRED',
    ],
    [
        'nested parent',
        { parent_task: { id: 7, name: 'Related parent' } },
        'PARENT_TASK_UID_REQUIRED',
    ],
] as const)(
    'rejects a numeric-only %s relation before planner preview or Apply',
    (_name, relation, error) => {
        const submit = () =>
            void submitTaskCreate(
                toPlannerTaskCreateDraft(
                    {
                        uid: TASK_UID,
                        name: 'Keep relationship',
                        status: 'open',
                        completed_at: null,
                        ...relation,
                    } as Task,
                    'UTC'
                ),
                {
                    preview: previewMock,
                    apply: applyMock,
                    newRequestId: () => '00000000-0000-4000-8000-000000000909',
                }
            ).catch(() => undefined);
        expect(submit).toThrow(error);
        expect(previewMock).not.toHaveBeenCalled();
        expect(applyMock).not.toHaveBeenCalled();
    }
);

it('keeps valid UIDs when legacy numeric relation IDs are also present', () => {
    const draft = toPlannerTaskCreateDraft(
        {
            uid: TASK_UID,
            name: 'Linked task',
            status: 'open',
            completed_at: null,
            project_id: 7,
            project_uid: PROJECT_UID,
            Project: { id: 7, name: 'Project' },
            goal_id: 8,
            goal_uid: GOAL_UID,
            area_id: 9,
            area_uid: AREA_UID,
            Area: { id: 9, name: 'Area' },
            parent_task_id: 10,
            parent_task: { id: 10, uid: PARENT_UID, name: 'Parent' },
        },
        'UTC'
    );
    expect(taskCreateOperation(draft)).toMatchObject({
        project_uid: PROJECT_UID,
        goal_uid: GOAL_UID,
        area_uid: AREA_UID,
        parent_task_uid: PARENT_UID,
    });
});

it('preserves opaque native UID fallbacks from Project, Area and parent objects', () => {
    const draft = toPlannerTaskCreateDraft(
        {
            uid: TASK_UID,
            name: 'Nested links',
            status: 'open',
            completed_at: null,
            project_id: 7,
            Project: { id: 7, uid: 'native-project-uid', name: 'Project' },
            area_id: 9,
            Area: { id: 9, uid: 'native-area-uid', name: 'Area' },
            parent_task_id: 10,
            parent_task: { id: 10, uid: 'native-parent-uid', name: 'Parent' },
        },
        'UTC'
    );
    expect(taskCreateOperation(draft)).toMatchObject({
        project_uid: 'native-project-uid',
        area_uid: 'native-area-uid',
        parent_task_uid: 'native-parent-uid',
        goal_uid: null,
    });
});

it('keeps absent and explicitly null relationships empty', () => {
    const draft = toPlannerTaskCreateDraft(
        {
            uid: TASK_UID,
            name: 'Unlinked',
            status: 'open',
            completed_at: null,
            goal_id: null,
            goal_uid: null,
            parent_task: null,
        },
        'UTC'
    );
    expect(taskCreateOperation(draft)).toMatchObject({
        project_uid: null,
        goal_uid: null,
        area_uid: null,
        parent_task_uid: null,
    });
});

it('creates all canonical fields and tags in one planner batch', async () => {
    previewMock.mockResolvedValue({
        summary: { operation_count: 1, effect_count: 1 },
        preview_hash: 'a'.repeat(64),
        impact_hash: null,
        protected_options: {},
        normalized_effects: [],
    });
    applyMock.mockResolvedValue({
        contract_version: 1,
        request_id: '00000000-0000-4000-8000-000000000909',
        context_etag: null,
        effects: [
            {
                type: 'task_create',
                target_type: 'task',
                uid: TASK_UID,
                before: null,
                after: { status: 0 },
            },
        ],
    });
    await submitTaskCreate(
        {
            uid: TASK_UID,
            owner_timezone: 'Europe/Moscow',
            name: ' Draft launch ',
            note: 'Outline',
            priority: 2,
            due_date: '2026-09-10',
            defer_until: null,
            estimated_minutes: 45,
            parent_task_uid: PARENT_UID,
            project_uid: PROJECT_UID,
            goal_uid: GOAL_UID,
            area_uid: AREA_UID,
            tag_names: [' deep ', 'deep', 'studio'],
        },
        {
            preview: previewMock,
            apply: applyMock,
            newRequestId: () => '00000000-0000-4000-8000-000000000909',
            materializeTask: async (input) => ({
                uid: input.uid,
                name: 'Draft launch',
                status: 'open',
                completed_at: null,
                planner_revision: 1,
                etag: '9'.repeat(64),
            }),
        }
    );
    const changes = previewMock.mock.calls[0][0].changes;
    expect(changes).toEqual([
        {
            type: 'task_create',
            uid: TASK_UID,
            expected_absent: true,
            name: 'Draft launch',
            note: 'Outline',
            priority: 2,
            due_date: '2026-09-09T21:00:00.000Z',
            defer_until: null,
            estimated_minutes: 45,
            parent_task_uid: PARENT_UID,
            project_uid: PROJECT_UID,
            goal_uid: GOAL_UID,
            area_uid: AREA_UID,
            tag_names: ['deep', 'studio'],
        },
    ]);
    expect(applyMock).toHaveBeenCalledWith(
        expect.objectContaining({
            changes,
            previewHash: 'a'.repeat(64),
            impactHash: null,
            protectedChoices: {},
            idempotencyKey: '00000000-0000-4000-8000-000000000909',
        })
    );
});
it('normalizes owner-local dates to UTC whole-minute RFC3339', () => {
    expect(normalizeFormInstant('2026-09-10', 'Europe/Moscow')).toBe(
        '2026-09-09T21:00:00.000Z'
    );
    expect(normalizeFormInstant('2026-09-06', 'America/Santiago')).toBe(
        '2026-09-06T04:00:00.000Z'
    );
    expect(normalizeFormInstant('2026-09-10T08:15:00Z', 'Europe/Moscow')).toBe(
        '2026-09-10T08:15:00.000Z'
    );
    expect(() =>
        normalizeFormInstant('2026-09-10T08:15:01Z', 'Europe/Moscow')
    ).toThrow('TASK_DATE_WHOLE_MINUTE_REQUIRED');
});
it('maps the only contract priorities exactly and rejects legacy out-of-range values', () => {
    expect([
        plannerPriority('low'),
        plannerPriority('medium'),
        plannerPriority('high'),
    ]).toEqual([0, 1, 2]);
    expect(plannerPriority(null)).toBeUndefined();
    expect(
        taskCreateOperation({
            uid: TASK_UID,
            owner_timezone: 'UTC',
            name: 'No priority',
            priority: plannerPriority(null),
        })
    ).not.toHaveProperty('priority');
    expect(() => plannerPriority(3)).toThrow('INVALID_TASK_PRIORITY');
});
it('retains the exact create UID when Apply committed but effect materialization is permanently broken', async () => {
    previewMock.mockResolvedValue({
        summary: { operation_count: 1, effect_count: 1 },
        preview_hash: 'a'.repeat(64),
        impact_hash: null,
        protected_options: {},
        normalized_effects: [],
    });
    applyMock.mockResolvedValue({
        contract_version: 1,
        request_id: '00000000-0000-4000-8000-000000000910',
        context_etag: null,
        effects: [],
    } as any);
    const canonical = {
            uid: TASK_UID,
            name: 'Exact',
            planner_revision: 1,
        } as Task,
        materializeTask = jest
            .fn()
            .mockRejectedValue(new Error('effect mismatch')),
        fetchTask = jest.fn().mockResolvedValue(canonical),
        prepared = await prepareTaskCreate(
            { uid: TASK_UID, owner_timezone: 'UTC', name: 'Exact' },
            {
                preview: previewMock,
                apply: applyMock,
                newRequestId: () => '00000000-0000-4000-8000-000000000910',
                materializeTask,
                fetchTask,
            } as any
        );
    let failure: TaskCreatePostCommitError | null = null;
    try {
        await submitTaskCreate(
            prepared.draft as any,
            {
                preview: previewMock,
                apply: applyMock,
                newRequestId: () => prepared.idempotencyKey,
                materializeTask,
                fetchTask,
            } as any
        );
    } catch (caught) {
        failure = caught as TaskCreatePostCommitError;
    }
    expect(failure).not.toBeNull();
    expect(failure!.uid).toBe(TASK_UID);
    await expect(failure!.reconcile()).resolves.toBe(canonical);
    expect(materializeTask).toHaveBeenCalledTimes(1);
    expect(fetchTask).toHaveBeenCalledWith(TASK_UID);
});

import { plannerAdapterDepsForOwner } from '../taskPlannerAdapter';
import { fetchTasks } from '../tasksService';
describe('captured owner native reconciliation', () => {
    beforeEach(() => {
        localStorage.setItem(
            'currentUser',
            JSON.stringify({ uid: 'owner-read', timezone: 'UTC' })
        );
        jest.useFakeTimers();
    });
    afterEach(() => {
        jest.clearAllTimers();
        jest.useRealTimers();
        localStorage.removeItem('currentUser');
        delete (globalThis as any).fetch;
    });
    it('keeps an owner-captured list authentication failure in recovery without a full-page redirect', async () => {
        const fetchMock = jest.fn().mockResolvedValue({
            ok: false,
            status: 401,
            json: async () => ({ error: 'Authentication required' }),
        });
        Object.defineProperty(globalThis, 'fetch', {
            configurable: true,
            writable: true,
            value: fetchMock,
        });
        await expect(
            (fetchTasks as any)('', 'owner-read')
        ).rejects.toBeInstanceOf(Error);
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(jest.getTimerCount()).toBe(0);
    });
    it('keeps an authentication failure in recovery without scheduling a full-page redirect', async () => {
        const fetchMock = jest.fn().mockResolvedValue({
            ok: false,
            status: 401,
            json: async () => ({ error: 'Authentication required' }),
        });
        Object.defineProperty(globalThis, 'fetch', {
            configurable: true,
            writable: true,
            value: fetchMock,
        });
        await expect(
            plannerAdapterDepsForOwner('owner-read').fetchTask!(TASK_UID)
        ).rejects.toBeInstanceOf(Error);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(jest.getTimerCount()).toBe(0);
    });
});
