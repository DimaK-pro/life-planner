import { test, expect } from '@playwright/test';
import { login, seedVisualPlanner, setDarkMode } from '../helpers/testHelpers';
test('Life Planner exact light/dark desktop/mobile visual contract', async ({
    page,
    baseURL,
}) => {
    test.setTimeout(300_000);
    await login(page, baseURL);
    await seedVisualPlanner(page);
    for (const sample of [
        {
            path: '/calendar?view=week',
            width: 1440,
            height: 1100,
            dark: false,
            name: 'calendar-week-light-1440.png',
        },
        {
            path: '/strategy',
            width: 1440,
            height: 1100,
            dark: true,
            name: 'strategy-dark-1440.png',
        },
        {
            path: '/today',
            width: 390,
            height: 844,
            dark: false,
            name: 'today-light-390.png',
        },
        {
            path: '/calendar?view=day',
            width: 390,
            height: 844,
            dark: true,
            name: 'calendar-day-dark-390.png',
        },
    ]) {
        await page.setViewportSize({
            width: sample.width,
            height: sample.height,
        });
        await setDarkMode(page, sample.dark);
        await page.goto(sample.path);
        await page.waitForLoadState('networkidle');
        await expect(
            page.getByRole('status').filter({ hasText: /Loading/ })
        ).toHaveCount(0);
        await expect(page.getByRole('alert')).toHaveCount(0);
        if (sample.path.startsWith('/calendar')) {
            const real = page
                .locator('[data-testid^="calendar-event-"]')
                .filter({ hasText: 'Visual practice' })
                .first();
            await expect(real).toBeAttached();
            await expect(
                page.locator('[data-testid^="virtual-container-"]').first()
            ).toHaveAttribute('aria-disabled', 'true');
            await real.scrollIntoViewIfNeeded();
            await expect(
                real.getByText('Protected', { exact: true })
            ).toBeVisible();
            const contrast = await real.evaluate((node) => {
                const style = getComputedStyle(node);
                const luminance = (color: string) => {
                    const rgb = color
                        .match(/\d+/g)!
                        .slice(0, 3)
                        .map(Number)
                        .map((value) => {
                            const channel = value / 255;
                            return channel <= 0.04045
                                ? channel / 12.92
                                : ((channel + 0.055) / 1.055) ** 2.4;
                        });
                    return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
                };
                const background = luminance(style.backgroundColor),
                    foreground = luminance(style.color);
                return (
                    (Math.max(background, foreground) + 0.05) /
                    (Math.min(background, foreground) + 0.05)
                );
            });
            expect(contrast).toBeGreaterThanOrEqual(4.5);
        } else if (sample.path === '/today') {
            await expect(
                page.getByRole('region', { name: 'Today schedule' })
            ).toBeVisible();
            await expect(
                page.getByText(
                    'Visual practice → Visual Launch → Visual Work → Visual Publish',
                    { exact: true }
                )
            ).toBeVisible();
        } else {
            await expect(
                page.getByRole('heading', { name: 'Strategy', exact: true })
            ).toBeVisible();
            await expect(
                page.getByText(
                    /^Visual Publish → Visual Launch → Visual practice → Tue 09:30$/
                )
            ).toBeVisible();
        }
        await expect(page).toHaveScreenshot(sample.name, {
            fullPage: true,
            animations: 'disabled',
            maxDiffPixelRatio: 0.01,
        });
    }
});
