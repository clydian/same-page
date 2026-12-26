import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium, webkit, expect } from '@playwright/test';
import { startConnectionFixture } from './connection-fixture.mjs';

for (const [name, engine, scenarios] of [
  ['chromium', chromium, ['recheck', 'both', 'manual']],
  ['webkit', webkit, ['headers', 'body', 'cancel']],
]) {
  test(`${name}: invitation entry survives a stalled direct response and bounds two failed routes`, { timeout: 120_000 }, async t => {
    const fixture = await startConnectionFixture({ invite: true }); t.after(() => fixture.stop());
    const browser = await engine.launch(name === "chromium" && process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}); t.after(() => browser.close());
    const { origins, network } = fixture;
    const admissions = route => network.traffic.filter(item => item.method === 'POST' && item.path.startsWith(`/api/_entry/${route}/guest/session`));
    const posts = route => admissions(route).length;
    for (const scenario of scenarios) {
      await t.test(scenario, async () => {
        const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 390, height: 844 }, serviceWorkers: 'block', ignoreHTTPSErrors: true });
        let releaseRecheck;
        try {
          network.admissionFaults.direct = scenario === 'body' ? 'body' : 'headers';
          network.admissionFaults.backup = scenario === 'both' ? 'headers' : null;
          network.traffic.length = 0;
          const page = await context.newPage();
          if (scenario === 'cancel') await page.clock.install();
          let sessionReads = 0;
          if (scenario === 'recheck') {
            const held = new Promise(resolve => { releaseRecheck = resolve; });
            await page.route(/\/auth\/get-session(?:\?|$)/, async route => {
              if (route.request().method() === 'GET' && ++sessionReads > 1) await held;
              await route.continue();
            });
          }
          if (scenario === 'body') {
            // This is the same invitation URL encoded by a QR card. Its secret
            // fragment is cleared before admission; never log or screenshot it.
            await page.goto(`${origins.direct}/?join=1#${new URLSearchParams({ invite: fixture.joinCode })}`);
            await expect(page.getByRole('button', { name: '正在验证…', exact: true })).toBeVisible();
          } else {
            if (scenario === 'manual') {
              await page.goto(origins.direct + '/mine');
              // Resolving the anonymous session inserts the login row above
              // this button. A press spanning that shift lands on Language.
              const settings = page.getByRole('region', { name: '应用设置', exact: true });
              await expect(settings.getByRole('link', { name: '登录', exact: true })).toBeVisible();
              await settings.getByRole('button', { name: '连接线路', exact: true }).click();
              await page.getByText('手动选择线路', { exact: true }).click();
              await page.getByRole('radio', { name: '直连', exact: true }).check();
              await page.getByRole('button', { name: '关闭连接面板' }).click();
            }
            await page.goto(origins.direct + '/drives');
            const input = page.getByRole('textbox', { name: '邀请码', exact: true });
            await input.fill(fixture.joinCode);
            if (scenario === 'recheck') {
              const entered = await input.inputValue();
              await page.evaluate(async () => {
                const { recoverSession } = await import('/src/client/auth/session-recovery.ts');
                void recoverSession();
              });
              await expect.poll(() => sessionReads).toBeGreaterThan(1);
              assert.equal(await input.inputValue() === entered, true, 'pending recheck must retain the invitation');
              await expect(page.getByRole('button', { name: '进入云盘', exact: true })).toBeDisabled();
              assert.equal(posts('direct') + posts('backup'), 0);
              releaseRecheck();
              await expect(page.getByRole('button', { name: '进入云盘', exact: true })).toBeEnabled();
              assert.equal(await input.inputValue() === entered, true, 'settled recheck must retain the invitation');
            }
            // A slow document navigation can outlive the direct route's deadline.
            // Keep admission in flight until the old document is discarded.
            if (scenario === 'cancel') await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
            await page.getByRole('button', { name: '进入云盘', exact: true }).click();
          }
          if (scenario === 'cancel') {
            await expect.poll(() => posts('direct')).toBe(1);
            await page.goto(origins.direct + '/app/about');
            await expect.poll(() => admissions('direct')[0].closed).toBe(true);
            assert.equal(posts('backup'), 0, 'navigation cancellation must not retry admission');
            assert.equal(new URL(page.url()).pathname, '/app/about');
          } else if (scenario === 'both' || scenario === 'manual') {
            await expect(page.getByRole('alert')).toContainText('连接超时', { timeout: 10_000 });
            assert.equal((await page.getByRole('textbox', { name: '邀请码', exact: true }).inputValue()).replace('-', '') === fixture.joinCode, true, 'failed admission must retain the invitation');
            await expect(page.getByRole('button', { name: '进入云盘', exact: true })).toBeEnabled();
            assert.equal(posts('direct'), 1);
            assert.equal(posts('backup'), scenario === 'manual' ? 0 : 1);
          } else {
            await expect(page.locator('.file-row__open').first()).toBeVisible({ timeout: 12_000 });
            assert.equal(new URL(page.url()).pathname, `/app/choirs/${fixture.choirId}`);
            assert.equal(new URL(page.url()).hash, '');
            assert.equal(posts('direct'), 1); assert.equal(posts('backup'), 1);
            assert.equal(await page.evaluate(async () => (await import('/src/client/connection/connection.ts')).connections.getSnapshot().active), 'backup');
          }
        } finally { releaseRecheck?.(); await context.close(); }
      });
    }
  });
}
