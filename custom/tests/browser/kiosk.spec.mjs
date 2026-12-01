import { test, expect } from 'playwright/test';
import { login, cleanup, review, unlockKiosk, startPhoto, setup } from './helpers.mjs';

test.afterEach(cleanup);

async function activeSession(page)
{
    return (await (await page.request.get('/custom/api/sessions/active')).json()).active_session;
}

test('run opens without a photo session; creation failure stays in Welcome and reload resumes', async ({ page }) => {
    await login(page);
    await expect(page).toHaveURL(/\/admin$/);
    await page.locator('#btn-new-session').click();
    await expect(page.locator('#welcome-view')).toBeVisible();
    expect(await activeSession(page)).toBeNull();
    await expect(page.locator('#auth-user-bar')).toBeHidden();
    await expect(page.locator('#liveview-panel')).toBeHidden();
    await page.reload();
    await expect(page.locator('#welcome-view')).toBeVisible();
    expect(await activeSession(page)).toBeNull();

    await page.route('**/custom/api/sessions', async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { message: 'Mock create failure' } }) });
    });
    await page.locator('#btn-start-photo-session').click();
    await expect(page.locator('#welcome-error')).toContainText('Mock create failure');
    await expect(page.locator('#welcome-view')).toBeVisible();
    expect(await activeSession(page)).toBeNull();
    await page.unroute('**/custom/api/sessions');
    let creates = 0;
    page.on('request', request => {
        if (request.method() === 'POST' && request.url().endsWith('/custom/api/sessions')) creates++;
    });
    // Dispatch rapid clicks before the first request can return.
    await page.locator('#btn-start-photo-session').evaluate(button => { button.click(); button.click(); });
    await expect(page.locator('[data-step="1"]')).toHaveAttribute('aria-current', 'step');
    expect(creates).toBe(1);
    const id = (await activeSession(page)).id;
    await page.reload();
    await expect(page.locator('[data-step="1"]')).toHaveAttribute('aria-current', 'step');
    await page.goto('/admin/history');
    await expect(page).toHaveURL(/\/booth$/);
    await expect(page.locator('#history-view')).toBeHidden();
    expect((await activeSession(page)).id).toBe(id);
    await page.locator('#btn-kiosk-operator').click();
    await page.locator('#kiosk-unlock-password').fill('OperatorPass123!');
    await page.locator('#btn-kiosk-unlock-submit').click();
    await expect(page.locator('#kiosk-unlock-error')).toBeVisible();
    expect((await activeSession(page)).id).toBe(id);
    await page.locator('[data-close="modal-kiosk-unlock"]').click();
    await unlockKiosk(page, false, true);
    expect(await activeSession(page)).toBeNull();
});

test('three independent photo sessions run continuously; only authenticated End Run exits kiosk', async ({ page, request }) => {
    test.setTimeout(180000);
    await login(page);
    await page.locator('#btn-new-session').click();
    await expect(page.locator('#welcome-view')).toBeVisible();
    let authPosts = 0;
    page.on('request', request => {
        if (request.method() === 'POST' && request.url().endsWith('/auth/login')) authPosts++;
    });
    const records = [];
    const guest = 'http://127.0.0.1:' + (Number(process.env.PB_BROWSER_PORT || 18080) + 1);
    for (let round = 0; round < 3; round++) {
        await review(page, 'single');
        const before = await activeSession(page);
        expect(before.slots[0].photo.version).toBe(1);
        expect(before.print_summary.requests).toHaveLength(0);
        expect(records.some(record => record.id === before.id)).toBe(false);
        await expect(page.locator('[data-step="5"]')).toHaveAttribute('aria-current', 'step');
        await expect(page.locator('#post-finalize-actions')).toBeHidden();
        await page.locator('#btn-finalize-session').click();
        await expect(page.locator('[data-step="6"]')).toHaveAttribute('aria-current', 'step');
        await expect(page.locator('#modal-qr-img')).toBeVisible();
        const final = await activeSession(page);
        const qr = await page.locator('#modal-qr-url').textContent();
        expect(records.some(record => record.qr === qr)).toBe(false);
        const bytes = await (await page.request.get(final.current_final.url)).body();
        records.push({ id: final.id, qr, bytes });
        if (round === 0) {
            await page.locator('#btn-open-print-modal').click();
            await page.locator('#btn-confirm-print-submit').click();
            await expect(page.locator('#session-prints-list')).toContainText('COMPLETED');
            await page.reload();
            await expect(page.locator('[data-step="6"]')).toHaveAttribute('aria-current', 'step');
            expect((await activeSession(page)).print_summary.requests).toHaveLength(1);
        }
        await page.locator('#btn-close-session').click();
        await expect(page.locator('#complete-view')).toBeVisible();
        await expect(page.locator('#welcome-view')).toBeVisible({ timeout: 10000 });
        expect(await activeSession(page)).toBeNull();
        await expect(page.locator('#auth-user-bar')).toBeHidden();
        await expect(page.locator('#liveview-panel')).toBeHidden();
        await expect(page.locator('#modal-qr-url')).toHaveText('');
        await expect(page.locator('#modal-qr-img')).not.toHaveAttribute('src');
        await expect(page.locator('#slots-container img')).toHaveCount(0);
        await expect(page.locator('#collage-preview-img')).not.toHaveAttribute('src');
        expect(authPosts).toBe(0);
    }
    for (const record of records) {
        const response = await request.get(guest + new URL(record.qr).pathname + '/download');
        expect(response.status()).toBe(200);
        expect(await response.body()).toEqual(record.bytes);
    }
    expect((await request.get(guest + '/custom/api/event/branding')).status()).toBe(403);
    await page.reload();
    await expect(page.locator('#welcome-view')).toBeVisible();
    await page.locator('#btn-kiosk-operator').click();
    await page.locator('#kiosk-unlock-password').fill('wrong-password');
    await page.locator('#btn-kiosk-unlock-submit').click();
    await expect(page.locator('#kiosk-unlock-error')).toBeVisible();
    await expect(page.locator('#auth-user-bar')).toBeHidden();
    await page.locator('#kiosk-unlock-password').fill('OperatorPass123!');
    await page.locator('#btn-kiosk-unlock-submit').click();
    await expect(page.locator('#admin-dashboard')).toBeVisible();
    await expect(page).toHaveURL(/\/admin$/);
    expect(await activeSession(page)).toBeNull();
});

test('capture reserves at least 85 percent of the stage width for live view with read-only thumbnails', async ({ page }) => {
    await login(page);
    await setup(page, 'grid-four');
    for (const size of [{ width: 1366, height: 768 }, { width: 1920, height: 1080 }]) {
        await page.setViewportSize(size);
        const metrics = await page.evaluate(() => {
            const stage = document.getElementById('workspace-stage').getBoundingClientRect();
            const preview = document.querySelector('.live-preview-box').getBoundingClientRect();
            const footer = document.getElementById('wizard-footer').getBoundingClientRect();
            return { ratio: preview.width / stage.width, height: preview.height / stage.height, footer: footer.bottom, overflow: document.documentElement.scrollHeight > innerHeight + 1 };
        });
        expect(metrics.ratio).toBeGreaterThanOrEqual(0.85);
        expect(metrics.height).toBeGreaterThanOrEqual(0.9);
        expect(metrics.footer).toBeLessThanOrEqual(size.height);
        expect(metrics.overflow).toBe(false);
        await expect(page.locator('#slots-container button')).toHaveCount(0);
        await expect(page.locator('#btn-auto-capture-all')).toBeVisible();
        await expect(page.locator('#btn-next')).toBeHidden();
    }
});
