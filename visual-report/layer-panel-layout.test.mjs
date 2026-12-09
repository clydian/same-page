import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium, webkit, expect } from '@playwright/test';
import { startVisualServer } from './setup.mjs';
import { createVisualFixtureSession } from './fixtures.mjs';

for (const [engineName, engine] of Object.entries({ chromium, webkit })) {
  test(`${engineName}: layer rename and deletion controls remain reachable on narrow screens`, async t => {
    const app = await startVisualServer({ script: 'dev' });
    const browser = await engine.launch();
    t.after(async () => { await browser.close(); await app.stop(); });
    const page = await browser.newPage({ locale: "zh-CN", hasTouch: true, viewport: { width: 390, height: 844 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
    const fixture = createVisualFixtureSession();
    let ownName = "我的笔记";
    let layerWrites = 0;
    await page.route('**/api/**', async route => {
      const request = route.request(), pathname = new URL(request.url()).pathname;
      if (request.method() === 'PUT' && pathname.endsWith('/personal-layers/00000000-0000-4000-8000-000000000006')) {
        layerWrites++;
        ownName = request.postDataJSON().name;
        return route.fulfill({ json: {} });
      }
      const result = fixture.resolve({ pathname, method: request.method(), identity: 'admin', cookie: '' });
      if ((pathname.endsWith('/layers') || pathname.endsWith('/sync')) && request.method() === 'GET') {
        const body = JSON.parse(result.body);
        const readerLayers = pathname.endsWith('/sync') ? body.layers : body;
        const own = readerLayers.layers.find(layer => layer.kind === 'personal');
        own.name = ownName;
        readerLayers.layers.push({ ...own, id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: '成员分享的演出笔记', canEdit: false, canShare: false, sharing: true });
        result.body = JSON.stringify(body);
      }
      await route.fulfill(result);
    });
    await page.addInitScript(() => localStorage.setItem("reader-gesture-hint-seen", "true"));
    await page.goto(`${app.origin}/choirs/visual-choir/scores/visual-score`);
    await page.locator('.pdf-page-canvas [data-pdf-canvas-active]').first().waitFor();
    const viewport = page.locator('.page-reader__viewport');
    const bounds = await viewport.boundingBox();
    await viewport.click({ position: { x: bounds.width / 2, y: bounds.height / 2 } });
    await page.getByRole('button', { name: '笔记图层', exact: true }).click();
    await expect(page.getByRole('tab', { name: '共享层', exact: true })).toHaveAttribute('aria-selected', 'true');
    await page.getByRole('tab', { name: '成员分享', exact: true }).click();
    await expect(page.getByRole('checkbox', { name: '显示 成员分享的演出笔记' })).toBeVisible();
    await page.getByRole('tab', { name: '个人层', exact: true }).click();
    for (const width of [320, 390, 834]) {
      await page.setViewportSize({ width, height: 844 });
      const panel = page.locator('.reader-layer-panel');
      assert.ok(await panel.evaluate(element => element.scrollWidth <= element.clientWidth), `panel overflow at ${width}`);
    }
    await page.setViewportSize({ width: 834, height: 1400 });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole('switch', { name: '分享 我的笔记' })).toBeVisible();
    await expect(page.getByRole('checkbox', { name: '显示 我的笔记', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '重命名 我的笔记', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '删除 我的笔记', exact: true })).toHaveCount(0);
    const card = page.locator('.personal-layer-card').first();
    const add = page.getByRole('button', { name: '新建个人层', exact: true });
    const cardBounds = await card.boundingBox();
    const addBounds = await add.boundingBox();
    assert.ok(addBounds.y >= cardBounds.y + cardBounds.height && addBounds.width >= cardBounds.width - 1 && addBounds.height >= 48);
    const tools = page.getByRole('button', { name: '我的笔记的操作', exact: true });
    const actions = page.getByRole('dialog', { name: '我的笔记', exact: true });
    if (engineName === 'chromium') {
      const identity = await card.locator('.personal-layer-identity').boundingBox();
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: identity.x + identity.width / 2, y: identity.y + identity.height / 2 }] });
      try {
        await expect(actions).toBeVisible();
      } finally {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await cdp.detach();
      }
      assert.equal(layerWrites, 0);
      await actions.getByRole('button', { name: '关闭', exact: true }).click();
      await expect(actions).toBeHidden();
    }
    await tools.press('Enter');
    await actions.getByRole('button', { name: '重命名 我的笔记', exact: true }).press('Enter');
    const input = page.getByRole('textbox', { name: '我的笔记的名称' });
    await expect(input).toBeFocused();
    const inputBounds = await input.boundingBox();
    assert.ok(inputBounds.y >= 0 && inputBounds.y + inputBounds.height <= 844);
    await input.fill('排练标记');
    await input.press('Enter');
    const renamedTools = page.getByRole('button', { name: '排练标记的操作', exact: true });
    await expect(renamedTools).toBeFocused();
    await renamedTools.press('Enter');
    const renamedActions = page.getByRole('dialog', { name: '排练标记', exact: true });
    await renamedActions.getByRole('button', { name: '删除 排练标记', exact: true }).press('Enter');
    await expect(page.getByRole('dialog', { name: '确认删除此层' })).toBeVisible();
    const confirmBounds = await page.getByRole('button', { name: '确认删除', exact: true }).boundingBox();
    assert.ok(confirmBounds.width >= 44 && confirmBounds.height >= 44);
    await page.getByRole('dialog', { name: '确认删除此层' }).getByRole('button', { name: '取消' }).press('Enter');
    await expect(renamedTools).toBeFocused();
    await expect(page.getByRole('checkbox', { name: '显示 排练标记', exact: true })).toBeVisible();

    await add.tap();
    const newName = page.getByRole('textbox', { name: '新个人层名称' });
    await expect(newName).toBeFocused();
    // A mobile keyboard can shrink the visual viewport while leaving the layout viewport unchanged.
    await page.evaluate(() => {
      Object.defineProperty(visualViewport, 'height', { configurable: true, value: 335 });
      Object.defineProperty(visualViewport, 'offsetTop', { configurable: true, value: 34 });
      visualViewport.dispatchEvent(new Event('resize'));
    });
    await expect.poll(() => newName.evaluate(element => {
      const input = element.getBoundingClientRect();
      const panel = element.closest('.reader-layer-panel').getBoundingClientRect();
      return input.top >= Math.max(panel.top, visualViewport.offsetTop)
        && input.bottom <= Math.min(panel.bottom, visualViewport.offsetTop + visualViewport.height);
    })).toBe(true);
    await page.keyboard.type('First tap');
    await expect(newName).toHaveValue('First tap');
    await page.getByRole('tabpanel', { name: '个人层', exact: true }).getByRole('button', { name: '取消', exact: true }).tap();
    await expect(newName).toHaveCount(0);
    await expect(add).toBeVisible();
  });
}
