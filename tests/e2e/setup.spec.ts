import { expect, test } from '@playwright/test';
import { testOrigin } from './runtime';

test('the installed service only requests the administrator link on its own domain', async ({ page }) => {
    await page.route('**/api/setup/**', async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path.endsWith('/status')) {
            await route.fulfill({ json: { canonical: true, publicUrl: testOrigin, completed: false,
                branding: { name: 'Example Accounts', logoUrl: '/favicon.svg' } } });
        } else if (path.endsWith('/invite')) {
            expect(route.request().postDataJSON()).toEqual({ locale: 'en-US' });
            await route.fulfill({ status: 202, json: {} });
        } else throw new Error(`Unexpected path: ${path}`);
    });
    await page.goto('/en-us/setup');
    await expect(page.locator('.setup-brand')).toHaveText('Example Accounts');
    await expect(page).toHaveTitle('Example Accounts');
    await page.getByRole('button', { name: 'Send setup link' }).click();
    await expect(page.getByText('Check that mailbox for the link.')).toBeVisible();
    await expect(page.locator('input')).toHaveCount(0);
});

test('an email link opens username and password setup without persisting the proof', async ({ page }) => {
    const token = 'a'.repeat(64);
    await page.route('**/api/setup/**', async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path.endsWith('/status')) await route.fulfill({ json: {
            canonical: true, publicUrl: testOrigin, completed: false, branding: { name: 'Example Accounts', logoUrl: '/favicon.svg' },
        } });
        else if (path.endsWith('/claim')) {
            expect(route.request().postDataJSON()).toEqual({ token, username: 'first_admin', password: 'Example test password only', locale: 'en-US' });
            await route.fulfill({ json: {} });
        } else throw new Error(`Unexpected path: ${path}`);
    });
    await page.goto(`/en-us/setup#${token}`);
    await page.getByLabel('Username').fill('first_admin');
    await page.getByLabel('Password').fill('Example test password only');
    await expect(page).toHaveURL(/\/en-us\/setup$/);
    await page.getByRole('button', { name: 'Create administrator' }).click();
    await expect(page.getByText('Installation is complete.')).toBeVisible();
    expect(await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }))).not.toContain(token);
});

for (const language of ['en-us', 'zh-cn'] as const) {
    test(`invitation errors can be retried in ${language} without exposing installation credentials`, async ({ page }) => {
        const chinese = language === 'zh-cn';
        let attempts = 0;
        await page.route('**/api/setup/**', async (route) => {
            const path = new URL(route.request().url()).pathname;
            if (path.endsWith('/status')) return route.fulfill({ json: { canonical: true, completed: false,
                publicUrl: testOrigin, branding: { name: 'Accounts', logoUrl: '/favicon.svg' } } });
            expect(path).toBe('/api/setup/invite');
            await route.fulfill(++attempts === 1 ? { status: 503, json: { code: 'EMAIL_DELIVERY_FAILED' } } : { status: 202, json: {} });
        });
        await page.goto(`/${language}/setup`);
        const invite = page.getByRole('button', { name: chinese ? '发送安装链接' : 'Send setup link' });
        await invite.click();
        await expect(page.getByRole('alert')).toContainText('EMAIL_DELIVERY_FAILED');
        await invite.click();
        await expect(page.getByRole('status')).toContainText(chinese ? '查收安装链接' : 'Check that mailbox');
        await expect(page.getByRole('alert')).toHaveCount(0);
        await expect(page.locator('input')).toHaveCount(0);
    });
}
