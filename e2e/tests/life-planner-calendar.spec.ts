import { test, expect, type Locator, type Page } from '@playwright/test';
import {
    applyOpenPreview,
    assertSemanticA11yAndMotion,
    completeFirstDaySetup,
    createCalendarBlock,
    createPlannerTask,
    login,
    seedExactPlannerBlock,
} from '../helpers/testHelpers';

const names = {
    flexible: 'Calendar flexible practice',
    protected: 'Calendar protected practice',
    locked: 'Calendar locked practice',
} as const;
const eventFor = (page: Page, name: string): Locator =>
    page
        .locator('[data-testid^="calendar-event-"]')
        .filter({ hasText: name })
        .first();
const closeEditor = async (page: Page): Promise<void> => {
    const close = page.getByRole('button', { name: 'Close block editor' });
    if (await close.isVisible().catch(() => false)) await close.click();
};
// Viewport bounds can change when focus restoration scrolls the page. Assert
// canonical instants and exact geometry in the calendar's coordinate system.
const calendarCoordinates = (event: Locator) =>
    event.evaluate((element) => {
        const node = element as HTMLElement;
        return {
            start: node.dataset.start,
            end: node.dataset.end,
            top: node.offsetTop,
            left: node.offsetLeft,
            height: node.offsetHeight,
            width: node.offsetWidth,
        };
    });

test.describe.serial('Life Planner Calendar', () => {
    test.describe.configure({
        timeout: 300_000,
    });
    test.beforeEach(async ({ page, baseURL }) => {
        await login(page, baseURL);
    });

    test('adds, moves, resizes, mutes, cancels, restores, records an outcome, and preserves minute geometry', async ({
        page,
    }) => {
        await completeFirstDaySetup(page, {
            timezone: 'Europe/Moscow',
            monday: ['09:00', '18:00'],
            maxLoad: 360,
            agreements: 'Protect commitments before moving them.',
        });
        for (const name of Object.values(names))
            await createPlannerTask(page, {
                name,
                estimate: 45,
                state: 'open',
            });
        await page.goto('/calendar?view=week');
        await createCalendarBlock(page, {
            task: names.flexible,
            start: '2026-09-01T10:00',
            end: '2026-09-01T10:45',
            lock: 'flexible',
        });
        await createCalendarBlock(page, {
            task: names.protected,
            start: '2026-09-01T12:00',
            end: '2026-09-01T12:45',
            lock: 'protected',
        });
        await createCalendarBlock(page, {
            task: names.locked,
            start: '2026-09-01T14:00',
            end: '2026-09-01T14:45',
            lock: 'protected',
        });
        const lockedSeed = eventFor(page, names.locked);
        await lockedSeed.click();
        await page.getByRole('button', { name: 'Lock block' }).click();
        await applyOpenPreview(page);
        await closeEditor(page);

        let flexible = eventFor(page, names.flexible);
        await expect(flexible).toHaveCSS('height', '54px');
        await flexible.click();
        await page.getByRole('button', { name: 'Move block' }).click();
        await page
            .getByLabel('Start', { exact: true })
            .fill('2026-09-01T10:15');
        await page.getByLabel('End', { exact: true }).fill('2026-09-01T11:00');
        await page.getByRole('button', { name: 'Preview changes' }).click();
        await applyOpenPreview(page);
        await closeEditor(page);

        flexible = eventFor(page, names.flexible);
        await expect(flexible).toHaveCSS('top', '738px');
        await expect(flexible).toHaveCSS('height', '54px');
        await flexible.click();
        await page.getByRole('button', { name: 'Resize block' }).click();
        await page
            .getByLabel('Start', { exact: true })
            .fill('2026-09-01T10:15');
        await page.getByLabel('End', { exact: true }).fill('2026-09-01T11:15');
        await page.getByRole('button', { name: 'Preview changes' }).click();
        await applyOpenPreview(page);
        await closeEditor(page);
        flexible = eventFor(page, names.flexible);
        await expect(flexible).toHaveCSS('height', '72px');
        await flexible.click();
        await page.getByRole('button', { name: 'Mute reminder' }).click();
        await applyOpenPreview(page);
        await closeEditor(page);
        await flexible.click();
        await expect(
            page.getByRole('button', { name: 'Unmute reminder' })
        ).toBeVisible();
        await closeEditor(page);
        await flexible.click();
        await page.getByRole('button', { name: 'Cancel block' }).click();
        await applyOpenPreview(page);
        await expect(eventFor(page, names.flexible)).toHaveCount(0);
        await closeEditor(page);
        await page.getByLabel('Show cancelled').check();
        flexible = eventFor(page, names.flexible);
        await expect(flexible).toBeVisible();
        await flexible.click();
        await page.getByRole('button', { name: 'Restore block' }).click();
        await applyOpenPreview(page);
        await closeEditor(page);
        await page.getByLabel('Show cancelled').uncheck();
        await page.clock.setFixedTime(new Date('2026-09-01T08:00:00.000Z'));
        await page.goto('/today');
        await page
            .getByRole('button', {
                name: `Done: ${names.flexible}`,
                exact: true,
            })
            .click();
        await applyOpenPreview(page);
        await expect(
            page.getByText('task · done', { exact: true })
        ).toBeVisible();
    });

    test('requires a protected choice, denies locked scheduling, and rolls stale geometry back', async ({
        page,
    }) => {
        await page.goto('/calendar?view=week');
        const protectedEvent = eventFor(page, names.protected);
        await protectedEvent.click();
        await page.getByRole('button', { name: 'Move block' }).click();
        await page
            .getByLabel('Start', { exact: true })
            .fill('2026-09-01T12:15');
        await page.getByLabel('End', { exact: true }).fill('2026-09-01T13:00');
        await page.getByRole('button', { name: 'Preview changes' }).click();
        await applyOpenPreview(page);
        await closeEditor(page);
        const consentTaskUid = crypto.randomUUID(),
            consentBlockUid = crypto.randomUUID();
        await seedExactPlannerBlock(page, {
            taskUid: consentTaskUid,
            blockUid: consentBlockUid,
            name: 'Future protected consent practice',
            startAt: '2026-09-07T12:15:00+03:00',
            endAt: '2026-09-07T13:00:00+03:00',
            lock: 'protected',
        });
        await page.goto(`/task/${consentTaskUid}`);
        const consentRequests: any[] = [];
        page.on('request', (request) => {
            if (
                request.method() === 'POST' &&
                new URL(request.url()).pathname === '/api/planner/changes/apply'
            )
                consentRequests.push(request.postDataJSON());
        });
        await page
            .getByRole('button', { name: 'Change task state' })
            .first()
            .click();
        await page.getByRole('menuitem', { name: 'Done', exact: true }).click();
        await expect(
            page.getByRole('group', { name: 'Protected block choices' })
        ).toBeVisible();
        await expect(
            page.getByRole('button', { name: 'Apply changes' })
        ).toBeDisabled();
        expect(consentRequests).toEqual([]);
        await page.getByLabel(/^Keep /).check();
        await expect(
            page.getByRole('button', { name: 'Apply changes' })
        ).toBeEnabled();
        await applyOpenPreview(page);
        expect(consentRequests).toHaveLength(1);
        expect(consentRequests[0].protected_choices).toEqual({
            [consentBlockUid]: 'keep',
        });
        await page.goto('/calendar?view=week&date=2026-09-07');
        await expect(
            page.getByTestId(`calendar-event-${consentBlockUid}`)
        ).toBeVisible();
        await page.getByTestId(`calendar-event-${consentBlockUid}`).click();
        await expect(
            page
                .getByRole('dialog', { name: 'Edit schedule block' })
                .locator('time')
        ).toHaveText('2026-09-07T12:15–2026-09-07T13:00');
        await closeEditor(page);
        await page.goto('/calendar?view=week&date=2026-09-01');

        await eventFor(page, names.locked).click();
        await expect(
            page.getByRole('button', { name: 'Unlock block' })
        ).toBeVisible();
        await expect(
            page.getByRole('button', {
                name: /^(Move block|Resize block|Cancel block)$/,
            })
        ).toHaveCount(0);
        await expect(
            page.getByRole('button', { name: 'Apply changes' })
        ).toHaveCount(0);
        await closeEditor(page);

        let flexible = eventFor(page, names.flexible),
            before = await calendarCoordinates(flexible);
        expect(before).toMatchObject({
            start: '2026-09-01T07:15:00.000Z',
            end: '2026-09-01T08:15:00.000Z',
            top: 738,
            height: 72,
        });
        await flexible.click();
        await page.getByRole('button', { name: 'Move block' }).click();
        await page
            .getByLabel('Start', { exact: true })
            .fill('2026-09-01T11:00');
        await page.getByLabel('End', { exact: true }).fill('2026-09-01T12:00');
        await page.getByRole('button', { name: 'Preview changes' }).click();
        // Mutate the real version from a second client. A page route cannot
        // intercept a request issued by the production service worker.
        const origin = new URL(page.url()).origin,
            request = page.context().request,
            csrf = (
                await (await request.get(`${origin}/api/csrf-token`)).json()
            ).csrfToken,
            context = await (
                await request.get(
                    `${origin}/api/planner/context?from=2026-09-01&to=2026-09-01&include_archived=false`
                )
            ).json(),
            flexibleUid = (await flexible.getAttribute('data-testid'))!.slice(
                'calendar-event-'.length
            ),
            current = context.blocks.find(
                (row: any) => row.uid === flexibleUid
            ),
            envelope = {
                contract_version: 1,
                context_from: context.from,
                context_to: context.to,
                context_etag: context.context_etag,
                operations: [
                    {
                        type: 'block_notification',
                        uid: flexibleUid,
                        expected_version: current.version,
                        notification_mode: 'default',
                    },
                ],
            };
        const concurrentPreview = await request.post(
            `${origin}/api/planner/changes/preview`,
            { headers: { 'x-csrf-token': csrf }, data: envelope }
        );
        expect(concurrentPreview.ok()).toBeTruthy();
        const concurrent = await concurrentPreview.json();
        const concurrentApply = await request.post(
            `${origin}/api/planner/changes/apply`,
            {
                headers: {
                    'x-csrf-token': csrf,
                    'Idempotency-Key': crypto.randomUUID(),
                },
                data: {
                    ...envelope,
                    preview_hash: concurrent.preview_hash,
                    impact_hash: concurrent.impact_hash,
                    protected_choices: {},
                },
            }
        );
        expect(concurrentApply.ok()).toBeTruthy();
        const staleResponse = page.waitForResponse(
            (response) =>
                response.request().method() === 'POST' &&
                new URL(response.url()).pathname ===
                    '/api/planner/changes/apply'
        );
        await applyOpenPreview(page, { expectedStatus: 412 });
        expect((await staleResponse).status()).toBe(412);
        await expect(page.getByRole('alert')).toHaveText(
            'Calendar changed. Fresh values loaded.'
        );
        await closeEditor(page);
        flexible = eventFor(page, names.flexible);
        expect(await calendarCoordinates(flexible)).toEqual(before);
    });

    test('keyboard Escape restores event focus and semantic accessibility motion contract', async ({
        page,
    }) => {
        await page.goto('/calendar?view=week');
        const trigger = eventFor(page, names.flexible);
        await expect(trigger).toBeVisible();
        await trigger.focus();
        await trigger.press('Enter');
        const dialog = page.getByRole('dialog', {
            name: 'Edit schedule block',
        });
        await expect(dialog).toBeVisible();
        await expect(
            page.getByRole('button', { name: 'Close block editor' })
        ).toBeFocused();
        await assertSemanticA11yAndMotion(page);
        await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);
        await expect(trigger).toBeFocused();
    });
});
