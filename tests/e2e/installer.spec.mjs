import { expect, test as base } from '@playwright/test';
import { fixture, input, origin, sample, token } from '../../scripts/installer/fixture.mjs';
import { serve } from '../../scripts/installer/server.mjs';

// Real loopback UI and installer, with all provider requests confined to the in-memory fixture.
const test = base.extend({
    installer: async ({ page }, use) => {
        const cleanup = [];
        const cloud = fixture({ after: (fn) => cleanup.push(fn) });
        const { server, url } = await serve(sample, { ...cloud.options, transport: cloud.transport });
        const session = new URL(url);
        const errors = [];
        page.on('pageerror', (error) => errors.push(error.message));
        try {
            await page.goto(url);
            await expect(page.locator('#connection')).toBeVisible();
            await expect(page).toHaveURL(session.origin + '/');
            await use(cloud);
            expect(errors).toEqual([]);
        } finally {
            server.close();
            server.closeAllConnections();
            for (const finish of cleanup) finish();
        }
    },
});

async function connect(page, install = true) {
    const values = install ? input : { account: input.account, worker: input.worker };
    if (!install) await page.locator('input[value="update"] + span').click();
    for (const [field, value] of Object.entries({ ...values, credential: token })) {
        await page.locator(`input[name="${field}"]`).fill(value);
    }
    await expect(page.locator('input[name="credential"]')).toHaveAttribute('type', 'password');
    await page.locator('#connection button[type="submit"]').click();
    await expect(page.locator('#preview')).toBeVisible();
}

test('reviews DNS and refuses a changed plan before provisioning from the local installer', async ({ page, installer }) => {
    await page.setViewportSize({ width: 375, height: 740 });
    await page.emulateMedia({ colorScheme: 'dark' });
    installer.mailIssues = [{ code: 'dkim.missing', missing: installer.records[2] }];
    await connect(page);
    const preview = page.locator('#preview');
    for (const value of [input.email, input.account, 'notify.example.com', 'DKIM']) await expect(preview).toContainText(value);
    await expect(page.locator('#confirm')).toHaveText('安装 Loginflare');
    await page.locator('#language').click();
    await expect(preview).toContainText('Missing DNS records');
    await expect(page.locator('#confirm')).toHaveText('Install Loginflare');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    installer.mailIssues = [];
    await page.locator('#confirm').click();
    await expect(page.getByRole('alert')).toContainText('STALE');
    expect(installer.writes).toEqual([]);
    await page.locator('#close').click();
    await expect(page.locator('h1')).toContainText('Session ended');
    await expect(page.locator('input[name="credential"]')).toHaveValue('');
});

test('installs once, clears the credential and verifies from another local session without writing', async ({ page, installer }) => {
    await connect(page);
    expect(installer.writes).toEqual([]);
    await page.locator('#confirm').click();
    await expect(page.locator('#visit')).toHaveAttribute('href', origin + '/setup');
    await expect(page.locator('input[name="credential"]')).toHaveValue('');
    expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]))).not.toContain(token);
    await page.locator('#close').click();
    await expect(page.locator('#close')).toBeDisabled();
    installer.writes.length = 0;
    const { server, url } = await serve(sample, { ...installer.options, transport: installer.transport });
    try {
        await page.goto(url);
        await connect(page, false);
        await expect(page.locator('#confirm')).toHaveText('开始验证');
        await page.locator('#confirm').click();
        await expect(page.locator('#visit')).toHaveAttribute('href', origin + '/setup');
        expect(installer.writes).toEqual([]);
    } finally {
        server.close();
        server.closeAllConnections();
    }
});
