import { test, expect } from '@playwright/test';
import {
    login,
    completeFirstDaySetup,
    createPlannerTask,
    seedTaskLinkFixtures,
    archiveCurrentTask,
    applyOpenPreview,
    assertSemanticA11yAndMotion,
} from '../helpers/testHelpers';
test.use({ actionTimeout: 10_000 });
test.describe.serial('Life Planner owner journey', () => {
    test.describe.configure({ timeout: 300_000 });
    test('Task create uses planner preview apply with no legacy POST', async ({
        page,
        baseURL,
    }) => {
        await login(page, baseURL);
        await completeFirstDaySetup(page, {
            timezone: 'Europe/Moscow',
            monday: ['09:00', '18:00'],
            maxLoad: 360,
            agreements: 'Protect family dinner.',
        });
        const legacyWrites: string[] = [];
        page.on('request', (request) => {
            if (
                request.method() === 'POST' &&
                /\/api\/task\/?$/.test(request.url())
            )
                legacyWrites.push(request.url());
        });
        await createPlannerTask(page, {
            name: 'Planner-created task',
            estimate: 30,
            state: 'open',
        });
        expect(legacyWrites).toEqual([]);
    });
    test('first day creates estimates in all four task states, stops a series, archives, and reactivates without Start/Delete', async ({
        page,
        baseURL,
    }) => {
        await login(page, baseURL);
        await completeFirstDaySetup(page, {
            timezone: 'Europe/Moscow',
            monday: ['09:00', '18:00'],
            maxLoad: 360,
            agreements: 'Family dinner stays protected.',
        });
        let openTaskUrl = '';
        const createdTasks: Array<{
            name: string;
            state: 'open' | 'waiting' | 'done' | 'cancelled';
            url: string;
            uid: string;
        }> = [];
        for (const [name, state] of [
            ['Open practice', 'open'],
            ['Waiting practice', 'waiting'],
            ['Done practice', 'done'],
            ['Cancelled practice', 'cancelled'],
        ] as const) {
            await createPlannerTask(page, {
                name,
                estimate: 45,
                state,
                recurrence: name === 'Open practice' ? 'weekly' : 'none',
            });
            const url = page.url(),
                pathname = new URL(url).pathname;
            expect(pathname).toMatch(/^\/task\/[^/]+$/);
            createdTasks.push({
                name,
                state,
                url,
                uid: decodeURIComponent(pathname.slice('/task/'.length)),
            });
            if (name === 'Open practice') openTaskUrl = page.url();
        }
        expect(new Set(createdTasks.map(({ uid }) => uid)).size).toBe(4);
        for (const { name, state, url, uid } of createdTasks) {
            await page.goto(url);
            await page.reload();
            await expect(page).toHaveURL(url);
            await expect(
                page.getByRole('heading', { name, exact: true })
            ).toBeVisible();
            await expect(page.getByLabel('Estimated minutes')).toHaveValue(
                '45'
            );
            await expect(
                page.getByRole('button', { name: 'Change task state' }).first()
            ).toHaveText(state[0].toUpperCase() + state.slice(1));
            const response = await page
                .context()
                .request.get(
                    `${new URL(url).origin}/api/planner/context?from=2026-09-01&to=2026-09-08&include_archived=false&query=${encodeURIComponent(name)}`
                );
            expect(response.status(), await response.text()).toBe(200);
            const context = await response.json();
            expect(Array.isArray(context.tasks)).toBe(true);
            const persisted = context.tasks.filter(
                (task: { uid: string }) => task.uid === uid
            );
            expect(persisted).toHaveLength(1);
            expect(persisted[0]).toEqual(
                expect.objectContaining({
                    uid,
                    name,
                    state,
                    estimated_minutes: 45,
                })
            );
        }
        expect(openTaskUrl).toMatch(/\/task\//);
        await page.goto(openTaskUrl);
        await page.getByRole('button', { name: 'More actions' }).click();
        await expect(
            page.getByRole('button', { name: 'Stop series' })
        ).toBeVisible();
        await page.getByRole('button', { name: 'Stop series' }).click();
        await applyOpenPreview(page);
        await expect(
            page.getByRole('button', { name: /start|delete/i })
        ).toHaveCount(0);
        await archiveCurrentTask(page);
        await page.goto('/trash');
        await page
            .getByRole('button', { name: 'Reactivate Open practice' })
            .click();
        await applyOpenPreview(page);
        await expect(
            page.getByRole('button', { name: 'Reactivate Open practice' })
        ).toHaveCount(0);
        await expect(page.getByText(/delete permanently/i)).toHaveCount(0);
    });
    test('Task details edit fields links tags and parent atomically', async ({
        page,
        baseURL,
    }) => {
        await login(page, baseURL);
        const scopes = await seedTaskLinkFixtures(page);
        await createPlannerTask(page, { name: 'Parent fixture', estimate: 30 });
        const name = await createPlannerTask(page, {
            name: 'Field edit task',
            estimate: 45,
        });
        const legacyWrites: string[] = [];
        page.on('request', (request) => {
            if (
                /^(PUT|PATCH)$/.test(request.method()) &&
                /\/api\/task\//.test(request.url())
            )
                legacyWrites.push(request.url());
        });
        const batches: any[][] = [];
        page.on('request', (request) => {
            if (
                request.method() === 'POST' &&
                new URL(request.url()).pathname === '/api/planner/changes/apply'
            )
                batches.push(request.postDataJSON().operations);
        });
        await page.getByTitle('Click to edit title').click();
        const title = page.getByPlaceholder('Enter task title');
        await title.fill('Field edit task revised');
        await title.press('Enter');
        await page.getByText('Add tags', { exact: true }).click();
        const tag = page.getByPlaceholder('Type to add a tag');
        for (const value of ['client', 'next', 'client']) {
            await tag.fill(value);
            await tag.press('Enter');
        }
        await page.getByRole('button', { name: 'Save', exact: true }).click();
        await page
            .getByLabel('Parent task')
            .selectOption({ label: 'Parent fixture' });
        await page.getByText('Assign to an area', { exact: true }).click();
        await page.getByPlaceholder('Search areas…').fill('Work');
        await page.getByRole('button', { name: 'Work', exact: true }).click();
        await page.getByText('Assign to a goal', { exact: true }).click();
        await page.getByPlaceholder('Search goals…').fill('Publish');
        await page
            .getByRole('button', { name: 'Publish', exact: true })
            .click();
        await page.getByText('Assign to a project', { exact: true }).click();
        await page
            .getByPlaceholder('Search or create a project...')
            .fill('Launch');
        await page.getByRole('button', { name: 'Launch', exact: true }).click();
        expect(batches).toEqual([]);
        await page
            .getByRole('button', { name: 'Preview task changes' })
            .click();
        await applyOpenPreview(page);
        expect(batches).toHaveLength(1);
        expect(batches[0]).toEqual([
            expect.objectContaining({
                type: 'task_update',
                name: 'Field edit task revised',
                tag_names: ['client', 'next'],
                parent_task_uid: expect.any(String),
                project_uid: scopes.projectUid,
                goal_uid: scopes.goalUid,
                area_uid: scopes.areaUid,
            }),
        ]);
        await page.reload();
        await expect(
            page.getByRole('heading', {
                name: 'Field edit task revised',
                exact: true,
            })
        ).toBeVisible();
        await expect(
            page.getByRole('button', { name: 'client', exact: true })
        ).toHaveCount(1);
        expect(legacyWrites).toEqual([]);
        expect(name).toBe('Field edit task');
    });
    test('Task recurrence set and edit stay calendar based', async ({
        page,
        baseURL,
    }) => {
        await login(page, baseURL);
        const name = await createPlannerTask(page, {
            name: 'Calendar recurrence task',
            estimate: 30,
            recurrence: 'weekly',
        });
        await expect(
            page.getByLabel('Recurrence', { exact: true })
        ).toHaveValue('weekly');
        await expect(page.getByText(/after completion/i)).toHaveCount(0);
        await page
            .getByLabel('Recurrence', { exact: true })
            .selectOption('monthly');
        await page.getByRole('button', { name: 'Preview recurrence' }).click();
        await applyOpenPreview(page);
        await page.reload();
        await expect(
            page.getByLabel('Recurrence', { exact: true })
        ).toHaveValue('monthly');
        expect(name).toBe('Calendar recurrence task');
    });
    test('Project create and update preserve Area Goal and target date fields', async ({
        page,
        baseURL,
    }) => {
        await login(page, baseURL);
        const scopes = await seedTaskLinkFixtures(page, 'Project ');
        const batches: any[][] = [];
        page.on('request', (request) => {
            if (
                request.method() === 'POST' &&
                new URL(request.url()).pathname === '/api/planner/changes/apply'
            )
                batches.push(request.postDataJSON().operations);
        });
        await page.goto('/projects');
        await page.getByRole('button', { name: 'Add Project' }).click();
        await page.getByLabel('Project name').fill('Studio launch');
        await page.getByTitle('Area', { exact: true }).click();
        await page
            .getByLabel('Area', { exact: true })
            .selectOption(scopes.areaUid);
        await page.getByTitle('Goal', { exact: true }).click();
        await page
            .getByLabel('Goal', { exact: true })
            .selectOption(scopes.goalUid);
        await page.getByTitle('Due Date').click();
        await page.getByLabel('Target date').fill('2026-12-01');
        await page
            .getByRole('button', { name: 'Preview project changes' })
            .click();
        await applyOpenPreview(page);
        await expect(
            page.getByRole('link', { name: 'Studio launch', exact: true })
        ).toBeVisible();
        expect(batches).toHaveLength(1);
        expect(batches[0]).toEqual([
            expect.objectContaining({
                type: 'scope_create',
                scope_type: 'project',
                name: 'Studio launch',
                area_uid: scopes.areaUid,
                goal_uid: scopes.goalUid,
                due_date_at: '2026-11-30T21:00:00.000Z',
            }),
        ]);
        await page
            .getByRole('link', { name: 'Studio launch', exact: true })
            .click();
        await page.getByTitle('More options', { exact: true }).click();
        await page.getByRole('button', { name: 'Edit', exact: true }).click();
        await page
            .getByLabel('Project name', { exact: true })
            .fill('Studio launch revised');
        await page
            .getByRole('button', { name: 'Preview project changes' })
            .click();
        await applyOpenPreview(page);
        expect(batches).toHaveLength(2);
        expect(batches[1]).toEqual([
            expect.objectContaining({
                type: 'scope_update',
                scope_type: 'project',
                name: 'Studio launch revised',
                area_uid: scopes.areaUid,
                goal_uid: scopes.goalUid,
                due_date_at: '2026-11-30T21:00:00.000Z',
            }),
        ]);
        await page.reload();
        await expect(
            page.getByRole('heading', {
                name: 'Studio launch revised',
                exact: true,
            })
        ).toBeVisible();
    });
    test('Goal 1 3 5 year strategy horizon keeps native year', async ({
        page,
        baseURL,
    }) => {
        await login(page, baseURL);
        await page.goto('/goal/new');
        await page.getByLabel('Goal title').fill('Durable studio');
        await page.getByLabel('Strategy horizon').selectOption('3');
        await page.getByRole('button', { name: 'Create Goal' }).click();
        await applyOpenPreview(page);
        await expect(page.getByText('3 years')).toBeVisible();
        await expect(page.getByText('Year', { exact: true })).toBeVisible();
    });
    test('Area create update and Goal relink use one planner batch', async ({
        page,
        baseURL,
    }) => {
        await login(page, baseURL);
        const fixture = await seedTaskLinkFixtures(page, 'Area ');
        const batches: Array<
            Array<{
                type: string;
                scope_type?: string;
                uid?: string;
                area_uid?: string | null;
            }>
        > = [];
        page.on('request', (request) => {
            if (
                request.method() === 'POST' &&
                new URL(request.url()).pathname === '/api/planner/changes/apply'
            ) {
                const body = request.postDataJSON() as {
                    operations?: Array<{
                        type: string;
                        scope_type?: string;
                        uid?: string;
                        area_uid?: string | null;
                    }>;
                };
                if (body.operations?.some((row) => row.scope_type === 'area'))
                    batches.push(body.operations);
            }
        });
        await page.goto('/areas');
        await page.getByRole('button', { name: 'Create area' }).click();
        await page.getByTestId('area-name-input').fill('Craft');
        await page.getByRole('button', { name: 'Save area' }).click();
        await applyOpenPreview(page);
        await expect(page.getByText('Craft', { exact: true })).toBeVisible();
        await page.getByText('Craft', { exact: true }).click();
        await page.getByTitle('Edit area').click();
        await page.getByTestId('area-name-input').fill('Craft studio');
        await page.getByRole('button', { name: 'Select goals' }).click();
        await page
            .getByRole('button', { name: 'Area Publish', exact: true })
            .click();
        await page.getByRole('button', { name: 'Save area' }).click();
        await applyOpenPreview(page);
        await expect(
            page.getByRole('heading', { name: 'CRAFT STUDIO' })
        ).toBeVisible();
        expect(batches).toHaveLength(2);
        expect(batches[0]).toEqual([
            expect.objectContaining({
                type: 'scope_create',
                scope_type: 'area',
            }),
        ]);
        expect(batches[1]).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    type: 'scope_update',
                    scope_type: 'area',
                }),
                expect.objectContaining({
                    type: 'scope_update',
                    scope_type: 'goal',
                    uid: fixture.goalUid,
                    area_uid: expect.any(String),
                }),
            ])
        );
        expect(batches[1]).toHaveLength(2);
    });
    test('Agreements remain editable after onboarding', async ({
        page,
        baseURL,
    }) => {
        await login(page, baseURL);
        await page.goto('/profile');
        await page
            .getByRole('button', { name: 'Life Planner', exact: true })
            .click();
        await page
            .getByLabel('Life Planner agreements')
            .fill('Protect recovery after travel.');
        await page.getByRole('button', { name: 'Preview agreement' }).click();
        await applyOpenPreview(page);
        await page.reload();
        await expect(page.getByLabel('Life Planner agreements')).toHaveValue(
            'Protect recovery after travel.'
        );
    });
    test('Area archive explains its dependent Goal and offers no cascade', async ({
        page,
        baseURL,
    }) => {
        await login(page, baseURL);
        await page.goto('/areas');
        await page.getByRole('button', { name: 'Create area' }).click();
        await page.getByTestId('area-name-input').fill('Health');
        await page.getByRole('button', { name: 'Save area' }).click();
        await applyOpenPreview(page);
        await page.goto('/goal/new');
        await page.getByLabel('Goal title').fill('Strong year');
        await page
            .getByLabel('Area', { exact: true })
            .selectOption({ label: 'Health' });
        await page.getByRole('button', { name: 'Create Goal' }).click();
        await applyOpenPreview(page);
        await page.goto('/areas');
        await page.getByText('Health', { exact: true }).click();
        await page.getByRole('button', { name: 'Archive area' }).click();
        await expect(page.getByText('Strong year')).toBeVisible();
        await expect(
            page.getByRole('button', { name: 'Apply changes' })
        ).toHaveCount(0);
        await expect(
            page.getByRole('button', { name: /archive everything/i })
        ).toHaveCount(0);
    });
    test('all desktop mobile Inbox Project and Today ordinary task ingress use planner network only', async ({
        page,
        baseURL,
    }) => {
        await login(page, baseURL);
        await completeFirstDaySetup(page, {
            timezone: 'Europe/Moscow',
            monday: ['09:00', '18:00'],
            maxLoad: 360,
            agreements: 'Use one auditable write path.',
        });
        const legacy: string[] = [],
            planner: string[] = [];
        page.on('request', (request) => {
            const path = new URL(request.url()).pathname,
                method = request.method();
            if (
                /^(POST|PUT|PATCH|DELETE)$/.test(method) &&
                (/^\/api\/task(?:\/|$)/.test(path) ||
                    /^\/api\/tasks(?:\/|$)/.test(path))
            )
                legacy.push(`${method} ${path}`);
            if (
                method === 'POST' &&
                /^\/api\/planner\/changes\/(preview|apply)$/.test(path)
            ) {
                const body = request.postDataJSON() as {
                    operations?: Array<{ type?: unknown }>;
                };
                if (
                    body.operations?.some(
                        (operation) => operation.type === 'task_create'
                    )
                )
                    planner.push(`${method} ${path}`);
            }
        });
        const createAt = async (path: string, testId: string, name: string) => {
            await page.goto(path);
            if (path === '/tasks')
                await page
                    .getByRole('button', { name: 'New task', exact: true })
                    .click();
            const input = page
                .getByTestId(testId)
                .filter({ visible: true })
                .first();
            await expect(input).toBeEnabled();
            await input.fill(name);
            // Enter captures an unclassified Inbox thought; the explicit Task
            // footer is its ordinary task-create ingress, without NLP guessing.
            if (path === '/inbox')
                await page
                    .getByRole('button', { name: 'Task', exact: true })
                    .click();
            else await input.press('Enter');
            await expect(
                page.getByRole('dialog', { name: 'Confirm Task create' })
            ).toBeVisible();
            await applyOpenPreview(page);
            await expect(
                page.getByRole('link', { name, exact: true })
            ).toBeVisible();
        };
        await page.setViewportSize({ width: 1440, height: 900 });
        await createAt('/tasks', 'new-task-input', 'Desktop list ingress');
        await page.setViewportSize({ width: 390, height: 844 });
        await createAt('/tasks', 'new-task-input', 'Mobile list ingress');
        await page.setViewportSize({ width: 1440, height: 900 });
        await createAt(
            '/inbox',
            'quick-capture-input',
            'Inbox capture ingress'
        );
        const scopes = await seedTaskLinkFixtures(page, 'Ingress ');
        await createAt(
            `/project/${scopes.projectUid}-launch`,
            'new-task-input',
            'Project list ingress'
        );
        // The global form asks for a real name before the single preview.
        await page.goto('/today');
        await page.locator('.lp-create .lp-add').click();
        await page
            .locator('.lp-create-menu button')
            .filter({ hasText: /Task/ })
            .click();
        const quick = page.locator('.lp-quick-create[open]');
        await quick.getByTestId('new-task-input').fill('Today list ingress');
        await quick
            .getByRole('button', { name: 'Review before saving' })
            .click();
        await expect(
            page.getByRole('dialog', { name: 'Confirm Task create' })
        ).toBeVisible();
        await applyOpenPreview(page);
        await expect(
            page.getByRole('heading', {
                name: 'Today list ingress',
                exact: true,
            })
        ).toBeVisible();
        expect(legacy).toEqual([]);
        expect(
            planner.filter((value) => value.endsWith('/preview'))
        ).toHaveLength(5);
        expect(
            planner.filter((value) => value.endsWith('/apply'))
        ).toHaveLength(5);
        await assertSemanticA11yAndMotion(page);
    });
    test('global task draft survives Back and child search opens the saved card', async ({
        page,
        baseURL,
    }) => {
        await login(page, baseURL);
        const quick = page.locator('.lp-quick-create[open]');
        const start = async (name: string) => {
            await page.locator('.lp-create .lp-add').click();
            await page
                .locator('.lp-create-menu button')
                .filter({ hasText: /Task/ })
                .click();
            await quick.getByTestId('new-task-input').fill(name);
        };
        const review = quick.getByRole('button', {
            name: 'Review before saving',
        });
        await start('Quarterly bill');
        await quick.getByLabel('Create due date').fill('2026-12-28');
        await quick.getByLabel('Create recurrence').selectOption('monthly');
        const interval = quick.getByLabel('Recurrence interval');
        await interval.fill('3');
        await review.click();
        await page.getByRole('button', { name: 'Back', exact: true }).click();
        await expect(interval).toHaveValue('3');
        await review.click();
        await applyOpenPreview(page);
        await page.waitForURL(/\/task\//);
        const parent = new URL(page.url()).pathname.split('/').pop()!;
        await page.reload();
        await start('Check invoice');
        await quick
            .locator('.lp-create-links select')
            .first()
            .selectOption(parent);
        await review.click();
        await applyOpenPreview(page);
        await expect(page.locator('#parent-task')).toHaveValue(parent);
        await page.goto('/tasks?plan=due');
        await page.getByRole('button', { name: 'Show search input' }).click();
        await page
            .getByRole('textbox', { name: 'Search tasks...', exact: true })
            .fill('Check invoice');
        await page
            .getByRole('link', { name: /Check invoice.*Quarterly bill/ })
            .click();
        await expect(page.locator('#parent-task')).toHaveValue(parent);
    });
    test('purpose credential issue, exact probe, replacement, and old-token revoke stay in owner UI', async ({
        page,
        baseURL,
    }) => {
        await login(page, baseURL);
        await page.goto('/profile?section=life-planner-access');
        await page.getByRole('button', { name: 'Issue replacement' }).click();
        await expect(page.getByLabel('New Hermes token')).toBeVisible();
        await page
            .getByRole('button', { name: 'Test connection', exact: true })
            .click();
        await expect(
            page.getByText('Connected · 3 planner tools')
        ).toBeVisible();
        await page.getByRole('button', { name: 'Finish handoff' }).click();
        await page.getByRole('button', { name: 'Issue replacement' }).click();
        await page
            .getByRole('button', { name: 'Test connection', exact: true })
            .click();
        await expect(
            page.getByRole('button', {
                name: /^Revoke Hermes replacement · \d+$/,
            })
        ).toBeEnabled();
        await page
            .getByRole('button', { name: /^Revoke Hermes replacement · \d+$/ })
            .click();
        await expect(page.getByText('Revoked', { exact: true })).toHaveCount(1);
    });
});
