import { Page, expect, Locator } from '@playwright/test';
export async function login(
    page: Page,
    baseURL: string | undefined
): Promise<string> {
    const app = baseURL ?? process.env.APP_URL ?? 'http://127.0.0.1:4180',
        fixed = process.env.E2E_FIXED_NOW;
    if (!fixed) throw new Error('E2E_FIXED_NOW_REQUIRED');
    await page.clock.install({ time: new Date(fixed) });
    await page.goto(`${app}/login`);
    await page
        .getByLabel('Email')
        .fill(process.env.E2E_EMAIL ?? 'test@tududi.com');
    await page
        .getByLabel('Password')
        .fill(process.env.E2E_PASSWORD ?? 'password123');
    await page.getByRole('button', { name: /login/i }).click();
    await expect(page).toHaveURL(/\/today$/);
    return app;
}
export async function waitForElement(
    locator: Locator,
    options: {
        timeout?: number;
        state?: 'visible' | 'hidden' | 'attached' | 'detached';
    } = {}
): Promise<void> {
    await locator.waitFor({
        state: options.state ?? 'visible',
        timeout: options.timeout ?? 10000,
    });
}
export async function waitForApiResponse(
    page: Page,
    pattern: string | RegExp,
    options: { timeout?: number } = {}
): Promise<void> {
    await page.waitForResponse(
        (response) =>
            typeof pattern === 'string'
                ? response.url().includes(pattern)
                : pattern.test(response.url()),
        { timeout: options.timeout ?? 10000 }
    );
}
export async function waitForNetworkIdle(
    page: Page,
    options: { timeout?: number } = {}
): Promise<void> {
    await page.waitForLoadState('networkidle', {
        timeout: options.timeout ?? 10000,
    });
}
export function createUniqueEntity(base: string): string {
    return `${base} ${Date.now()}`;
}
export async function hoverAndWaitForVisible(
    container: Locator,
    target: Locator,
    options: { timeout?: number } = {}
): Promise<void> {
    await container.hover();
    await target.waitFor({
        state: 'visible',
        timeout: options.timeout ?? 10000,
    });
}
export async function clickAndWaitForModal(
    button: Locator,
    modal: Locator,
    options: { timeout?: number } = {}
): Promise<void> {
    await button.click();
    await modal.waitFor({
        state: 'visible',
        timeout: options.timeout ?? 10000,
    });
}
export async function fillInputReliably(
    input: Locator,
    value: string,
    options: { maxRetries?: number; clearFirst?: boolean } = {}
): Promise<void> {
    for (let attempt = 0; attempt < (options.maxRetries ?? 3); attempt += 1) {
        try {
            if (options.clearFirst ?? true) await input.clear();
            await input.fill(value);
            await expect(input).toHaveValue(value, { timeout: 2000 });
            return;
        } catch (error) {
            if (attempt === (options.maxRetries ?? 3) - 1) throw error;
            await input.click();
            await input.selectText();
            await input.press('Delete');
        }
    }
}
export async function confirmDialog(
    page: Page,
    title: string | RegExp,
    options: { timeout?: number } = {}
): Promise<void> {
    const dialog = page.getByText(title);
    await dialog.waitFor({
        state: 'visible',
        timeout: options.timeout ?? 10000,
    });
    await page.getByTestId('confirm-dialog-confirm').click();
    await dialog.waitFor({
        state: 'hidden',
        timeout: options.timeout ?? 10000,
    });
}
export async function navigateAndWait(
    page: Page,
    url: string,
    options: { waitForSelector?: string; timeout?: number } = {}
): Promise<void> {
    await page.goto(url);
    if (options.waitForSelector)
        await page
            .locator(options.waitForSelector)
            .waitFor({ state: 'visible', timeout: options.timeout ?? 10000 });
    await waitForNetworkIdle(page, { timeout: options.timeout });
}
export async function applyOpenPreview(
    page: Page,
    options: { expectedStatus?: 200 | 412 } = {}
): Promise<void> {
    const expectedStatus = options.expectedStatus ?? 200;
    const keep = page.getByLabel(/^Keep /).first();
    if (await keep.isVisible().catch(() => false)) await keep.check();
    const apply = page.getByRole('dialog').getByRole('button', {
        name: /^(Apply changes|Save task|Save subtask)$/,
    });
    await expect(apply).toBeVisible();
    const applied = page.waitForResponse(
        (response) =>
            response.request().method() === 'POST' &&
            new URL(response.url()).pathname === '/api/planner/changes/apply',
        { timeout: 10_000 }
    );
    await apply.click();
    const response = await applied;
    expect(response.status()).toBe(expectedStatus);
    if (expectedStatus === 200) await expect(apply).toHaveCount(0);
}
export async function previewAndApply(
    page: Page,
    previewName: string | RegExp = /^Preview changes$/
): Promise<void> {
    await page.getByRole('button', { name: previewName }).click();
    await applyOpenPreview(page);
}
export async function completeFirstDaySetup(
    page: Page,
    input: {
        timezone: string;
        monday: [string, string];
        maxLoad: number;
        agreements: string;
    }
): Promise<void> {
    await page.goto('/today');
    const preview = page.getByRole('button', { name: 'Preview first day' }),
        ready = page.getByRole('heading', { name: 'Today', exact: true });
    await expect(ready).toBeVisible();
    if (!(await preview.isVisible().catch(() => false))) return;
    await page.getByLabel('Timezone').selectOption(input.timezone);
    await page.getByLabel('Monday start').fill(input.monday[0]);
    await page.getByLabel('Monday end').fill(input.monday[1]);
    await page.getByLabel('Tuesday start').fill(input.monday[0]);
    await page.getByLabel('Tuesday end').fill(input.monday[1]);
    await page
        .getByLabel('Maximum planned minutes per day')
        .fill(String(input.maxLoad));
    await page.getByLabel('Use normal hours today').check();
    await page.getByLabel('Life Planner agreements').fill(input.agreements);
    await expect(preview).toBeEnabled();
    await preview.click();
    await applyOpenPreview(page);
    await expect(preview).toHaveCount(0);
    await expect(ready).toBeVisible();
}
export async function createPlannerTask(
    page: Page,
    input: {
        name: string;
        estimate: number;
        state?: 'open' | 'waiting' | 'done' | 'cancelled';
        recurrence?: 'none' | 'weekly';
    }
): Promise<string> {
    await page.goto('/tasks');
    await page.getByRole('button', { name: 'New task', exact: true }).click();
    const entry = page.getByTestId('new-task-input');
    if (input.recurrence === 'weekly') {
        await page.getByLabel('Create due date').fill('2026-09-07');
        await page.getByLabel('Create recurrence').selectOption('weekly');
    }
    await entry.fill(input.name);
    await entry.press('Enter');
    await expect(
        page.getByRole('dialog', { name: 'Confirm Task create' })
    ).toBeVisible();
    await applyOpenPreview(page);
    const taskLink = page.getByRole('link', {
        name: input.name,
        exact: true,
    });
    await expect(taskLink).toBeVisible();
    const href = await taskLink.getAttribute('href');
    expect(href).toBeTruthy();
    const taskUrl = new URL(href!, page.url()),
        taskPath = taskUrl.pathname;
    expect(taskPath).toMatch(/^\/task\/[^/]+$/);
    const taskUid = decodeURIComponent(taskPath.slice('/task/'.length)),
        state = input.state ?? 'open';
    await taskLink.click();
    await expect(page).toHaveURL(taskUrl.href);
    const estimate = page.getByLabel('Estimated minutes');
    await estimate.fill(String(input.estimate));
    await page.getByRole('button', { name: 'Save estimate' }).click();
    await expect(
        page.getByRole('dialog', { name: 'Confirm planner changes' })
    ).toBeVisible();
    await applyOpenPreview(page);
    await expect(estimate).toHaveValue(String(input.estimate));
    if (state !== 'open') {
        await page
            .getByRole('button', { name: 'Change task state' })
            .first()
            .click();
        await page
            .getByRole('menuitem', {
                name: state[0].toUpperCase() + state.slice(1),
            })
            .click();
        await applyOpenPreview(page);
    }
    await page.reload();
    await expect(page).toHaveURL(taskUrl.href);
    await expect(
        page.getByRole('heading', { name: input.name, exact: true })
    ).toBeVisible();
    await expect(estimate).toHaveValue(String(input.estimate));
    await expect(
        page.getByRole('button', { name: 'Change task state' }).first()
    ).toHaveText(state[0].toUpperCase() + state.slice(1));
    const contextResponse = await page
        .context()
        .request.get(
            `${taskUrl.origin}/api/planner/context?from=2026-09-01&to=2026-09-08&include_archived=false&query=${encodeURIComponent(input.name)}`
        );
    expect(contextResponse.status(), await contextResponse.text()).toBe(200);
    const context = await contextResponse.json();
    expect(Array.isArray(context.tasks)).toBe(true);
    const persisted = context.tasks.filter(
        (task: { uid: string }) => task.uid === taskUid
    );
    expect(persisted).toHaveLength(1);
    expect(persisted[0]).toEqual(
        expect.objectContaining({
            uid: taskUid,
            name: input.name,
            state,
            estimated_minutes: input.estimate,
        })
    );
    return input.name;
}
export async function seedTaskLinkFixtures(
    page: Page,
    prefix = ''
): Promise<{ areaUid: string; goalUid: string; projectUid: string }> {
    const origin = new URL(page.url()).origin,
        request = page.context().request,
        csrf = (await (await request.get(`${origin}/api/csrf-token`)).json())
            .csrfToken;
    const areaUid = crypto.randomUUID(),
        goalUid = crypto.randomUUID(),
        projectUid = crypto.randomUUID(),
        operations = [
            {
                type: 'scope_create',
                scope_type: 'area',
                uid: areaUid,
                expected_absent: true,
                name: `${prefix}Work`,
            },
            {
                type: 'scope_create',
                scope_type: 'goal',
                uid: goalUid,
                expected_absent: true,
                title: `${prefix}Publish`,
                horizon: 'year',
                area_uid: areaUid,
            },
            {
                type: 'scope_create',
                scope_type: 'project',
                uid: projectUid,
                expected_absent: true,
                name: `${prefix}Launch`,
                area_uid: areaUid,
                goal_uid: goalUid,
            },
        ],
        contextResponse = await request.get(
            `${origin}/api/planner/context?from=2026-09-01&to=2026-09-01&include_archived=false`
        ),
        context = await contextResponse.json(),
        envelope = {
            contract_version: 1,
            context_from: context.from,
            context_to: context.to,
            context_etag: context.context_etag,
            operations,
        };
    if (!contextResponse.ok())
        throw new Error(
            `SEED_BLOCK_CONTEXT_FAILED:${contextResponse.status()}:${JSON.stringify(context)}`
        );
    const previewResponse = await request.post(
        `${origin}/api/planner/changes/preview`,
        { headers: { 'x-csrf-token': csrf }, data: envelope }
    );
    if (!previewResponse.ok())
        throw new Error(
            `SEED_BLOCK_PREVIEW_FAILED:${previewResponse.status()}:${await previewResponse.text()}`
        );
    const preview = await previewResponse.json(),
        applyResponse = await request.post(
            `${origin}/api/planner/changes/apply`,
            {
                headers: {
                    'x-csrf-token': csrf,
                    'Idempotency-Key': crypto.randomUUID(),
                },
                data: {
                    ...envelope,
                    preview_hash: preview.preview_hash,
                    impact_hash: preview.impact_hash,
                    protected_choices: {},
                },
            }
        );
    expect(applyResponse.ok()).toBeTruthy();
    return { areaUid, goalUid, projectUid };
}
export async function seedExactPlannerBlock(
    page: Page,
    input: {
        taskUid: string;
        blockUid: string;
        name: string;
        startAt: string;
        endAt: string;
        lock?: 'flexible' | 'protected';
    }
): Promise<void> {
    const origin = new URL(page.url()).origin,
        request = page.context().request,
        csrf = (await (await request.get(`${origin}/api/csrf-token`)).json())
            .csrfToken,
        operations = [
            {
                type: 'task_create',
                uid: input.taskUid,
                expected_absent: true,
                name: input.name,
                estimated_minutes: 45,
            },
            {
                type: 'block_create',
                uid: input.blockUid,
                task_uid: input.taskUid,
                kind: 'task',
                start_at: new Date(input.startAt).toISOString(),
                end_at: new Date(input.endAt).toISOString(),
                lock_policy: input.lock ?? 'flexible',
                notification_mode: 'default',
                expected_absent: true,
            },
        ],
        range = input.startAt.slice(0, 10),
        contextResponse = await request.get(
            `${origin}/api/planner/context?from=${range}&to=${range}&include_archived=false`
        ),
        context = await contextResponse.json(),
        envelope = {
            contract_version: 1,
            context_from: context.from,
            context_to: context.to,
            context_etag: context.context_etag,
            operations,
        };
    if (!contextResponse.ok())
        throw new Error(
            `SEED_BLOCK_CONTEXT_FAILED:${contextResponse.status()}:${JSON.stringify(context)}`
        );
    const previewResponse = await request.post(
        `${origin}/api/planner/changes/preview`,
        { headers: { 'x-csrf-token': csrf }, data: envelope }
    );
    if (!previewResponse.ok())
        throw new Error(
            `SEED_BLOCK_PREVIEW_FAILED:${previewResponse.status()}:${await previewResponse.text()}`
        );
    const preview = await previewResponse.json(),
        applyResponse = await request.post(
            `${origin}/api/planner/changes/apply`,
            {
                headers: {
                    'x-csrf-token': csrf,
                    'Idempotency-Key': crypto.randomUUID(),
                },
                data: {
                    ...envelope,
                    preview_hash: preview.preview_hash,
                    impact_hash: preview.impact_hash,
                    protected_choices: {},
                },
            }
        );
    expect(applyResponse.ok()).toBeTruthy();
}
export async function assertSemanticA11yAndMotion(page: Page): Promise<void> {
    const failures = await page.evaluate(() => {
        const shown = (node: Element) => node.getClientRects().length > 0,
            name = (node: Element) =>
                node.getAttribute('aria-label') ||
                node.getAttribute('title') ||
                node.textContent?.trim() ||
                '',
            failures: string[] = [];
        const ids = new Map<string, number>();
        document
            .querySelectorAll('[id]')
            .forEach((node) => ids.set(node.id, (ids.get(node.id) ?? 0) + 1));
        for (const [id, count] of ids)
            if (count !== 1) failures.push(`duplicate-id:${id}`);
        document.querySelectorAll('button,[role="button"]').forEach((node) => {
            if (shown(node) && !name(node))
                failures.push(`unnamed-button:${node.outerHTML.slice(0, 80)}`);
        });
        document.querySelectorAll('input,select,textarea').forEach((node) => {
            const control = node as HTMLInputElement;
            if (
                shown(node) &&
                control.type !== 'hidden' &&
                !control.labels?.length &&
                !node.getAttribute('aria-label') &&
                !node.getAttribute('aria-labelledby') &&
                !node.getAttribute('title')
            )
                failures.push(
                    `unlabelled-control:${node.outerHTML.slice(0, 80)}`
                );
        });
        document.querySelectorAll('[role="dialog"]').forEach((node) => {
            if (
                shown(node) &&
                !node.getAttribute('aria-label') &&
                !node.getAttribute('aria-labelledby')
            )
                failures.push('unnamed-dialog');
        });
        document
            .querySelectorAll('main *,[role="dialog"] *')
            .forEach((node) => {
                if (!shown(node)) return;
                const durations = getComputedStyle(node)
                    .transitionDuration.split(',')
                    .map((value) =>
                        value.trim().endsWith('ms')
                            ? Number.parseFloat(value)
                            : Number.parseFloat(value) * 1000
                    );
                if (
                    durations.some(
                        (value) => Number.isFinite(value) && value >= 300
                    )
                )
                    failures.push(`motion-over-300ms:${node.tagName}`);
            });
        return failures;
    });
    expect(failures).toEqual([]);
}
export async function archiveCurrentTask(page: Page): Promise<void> {
    if (!(await page.getByRole('button', { name: 'Archive task' }).isVisible()))
        await page.getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('button', { name: 'Archive task' }).click();
    await applyOpenPreview(page);
}
export async function createCalendarBlock(
    page: Page,
    input: {
        task: string;
        start: string;
        end: string;
        lock: 'flexible' | 'protected' | 'locked';
    }
): Promise<void> {
    await page.waitForLoadState('networkidle');
    await page.getByRole('button', { name: 'Add block' }).click();
    await page
        .getByLabel('Task', { exact: true })
        .selectOption({ label: input.task });
    await page.getByLabel('Start', { exact: true }).fill(input.start);
    await page.getByLabel('End', { exact: true }).fill(input.end);
    if (input.lock === 'locked')
        throw new Error('LOCKED_BLOCK_REQUIRES_SEPARATE_LOCK_ACTION');
    await page
        .getByRole('dialog', { name: 'Add schedule block' })
        .evaluate((dialog, value) => {
            const select = [...dialog.querySelectorAll('select')].find(
                (candidate) =>
                    candidate.parentElement?.textContent
                        ?.trim()
                        .startsWith('Lock policy')
            );
            if (!select) throw new Error('LOCK_POLICY_SELECT_NOT_FOUND');
            select.value = value;
            select.dispatchEvent(new Event('change', { bubbles: true }));
        }, input.lock);
    await previewAndApply(page, 'Preview new block');
    await expect(
        page.getByRole('dialog', { name: 'Add schedule block' })
    ).toHaveCount(0);
}
export async function setDarkMode(page: Page, enabled: boolean): Promise<void> {
    await page.evaluate((value) => {
        localStorage.setItem('isDarkMode', JSON.stringify(value));
        document.documentElement.classList.toggle('dark', value);
    }, enabled);
}
export async function seedVisualPlanner(page: Page): Promise<void> {
    await completeFirstDaySetup(page, {
        timezone: 'Europe/Moscow',
        monday: ['09:00', '18:00'],
        maxLoad: 360,
        agreements: 'Protect family dinner.',
    });
    const scopes = await seedTaskLinkFixtures(page, 'Visual ');
    const task = await createPlannerTask(page, {
        name: 'Visual practice',
        estimate: 45,
        state: 'open',
    });
    const taskUid = new URL(page.url()).pathname.match(
        /\/task\/([0-9a-f-]{36})/
    )?.[1];
    expect(taskUid).toBeTruthy();
    const origin = new URL(page.url()).origin,
        request = page.context().request;
    const csrf = (await (await request.get(`${origin}/api/csrf-token`)).json())
        .csrfToken;
    const contextResponse = await request.get(
        `${origin}/api/planner/context?from=2026-09-01&to=2026-09-01&include_archived=false`
    );
    expect(contextResponse.ok()).toBeTruthy();
    const context = await contextResponse.json(),
        canonical = context.tasks.find((row: any) => row.uid === taskUid);
    expect(canonical).toBeTruthy();
    const envelope = {
        contract_version: 1,
        context_from: context.from,
        context_to: context.to,
        context_etag: context.context_etag,
        operations: [
            {
                type: 'task_update',
                uid: taskUid,
                expected_revision: canonical.planner_revision,
                area_uid: scopes.areaUid,
                goal_uid: scopes.goalUid,
                project_uid: scopes.projectUid,
            },
            {
                type: 'planning_settings',
                expected_settings_etag: context.settings.etag,
                weekly_rhythm: [
                    {
                        weekday: 'tue',
                        start_local: '09:00',
                        end_local: '10:15',
                        primary_area_uid: scopes.areaUid,
                    },
                ],
            },
        ],
    };
    const previewResponse = await request.post(
        `${origin}/api/planner/changes/preview`,
        { headers: { 'x-csrf-token': csrf }, data: envelope }
    );
    expect(previewResponse.ok()).toBeTruthy();
    const preview = await previewResponse.json();
    const applyResponse = await request.post(
        `${origin}/api/planner/changes/apply`,
        {
            headers: {
                'x-csrf-token': csrf,
                'Idempotency-Key': crypto.randomUUID(),
            },
            data: {
                ...envelope,
                preview_hash: preview.preview_hash,
                impact_hash: preview.impact_hash,
                protected_choices: {},
            },
        }
    );
    expect(applyResponse.ok()).toBeTruthy();
    await page.goto('/calendar?view=week');
    await createCalendarBlock(page, {
        task,
        start: '2026-09-01T09:30',
        end: '2026-09-01T10:15',
        lock: 'protected',
    });
}
