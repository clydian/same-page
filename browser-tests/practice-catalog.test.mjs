import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';
import { seedPracticeMusicXml, signInPracticeFixture } from './musicxml-fixture.mjs';
import { startStorageFixture } from './storage-fixture.mjs';

test('both tools publish a range, reuse the source group and rename it without touching rankings', { timeout: 120_000 }, async t => {
  const fixture = await startStorageFixture({ authenticated: true, previewEntry: false });
  t.after(() => fixture.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: 'block' });
  const { choirId, scoreId, origin, accounts } = fixture;
  const { request } = context;
  await signInPracticeFixture(fixture, request);
  const { id: attachmentId } = await seedPracticeMusicXml(fixture, request, 'export-001.xml');
  const page = await context.newPage();
  const button = name => page.getByRole('button', { name, exact: true });
  const next = () => button('下一步').click();
  const back = () => page.locator('form').getByRole('button', { name: '上一步' }).click();
  const headers = { 'x-same-page-owner-user-id': accounts[0].id };
  for (const [kind, tool] of [['sight-singing', '视唱练习'], ['rhythm', '节奏练习']]) {
    const base = `${origin}/api/choirs/${choirId}/${kind}`;
    const checkStep = async step => {
      if (step < 4) {
        const row = page.locator('.challenge-actions');
        const buttons = row.getByRole('button');
        await expect(buttons).toHaveCount(step === 1 ? 1 : 2);
        // Read one layout snapshot. While notation settles, separate protocol
        // calls can see different positions even for the single step-one button.
        const [left, right, bounds] = await row.evaluate(element => {
          const actions = element.querySelectorAll('button');
          return [actions[0], actions[actions.length - 1], element].map(node => node.getBoundingClientRect().toJSON());
        });
        assert.ok(left.width > 0 && left.height > 0 && right.height > 0);
        assert.equal(left.x, bounds.x);
        assert.equal(right.x + right.width, bounds.x + bounds.width);
        assert.equal(left.y, right.y);
        assert.equal(left.width, right.width);
      }
      if (process.env.PRACTICE_EVIDENCE) await page.screenshot({
        path: `${process.env.PRACTICE_EVIDENCE}/${kind}-${step}.png`, animations: 'disabled',
      });
    };
    const open = async () => {
      await page.goto(`${origin}/choirs/${choirId}`);
      await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '工具', exact: true }).click();
      await page.getByRole('link', { name: tool, exact: true }).click();
    };
    await open();
    const add = button('新建题目');
    await expect(add).toBeVisible();
    const bounds = await add.boundingBox();
    const { width, height } = page.viewportSize();
    assert.ok(bounds.x > width / 2 && bounds.y > height / 2);
    await add.click();
    await expect(button('下一步')).toBeDisabled();
    await page.locator('select[name="score"]').selectOption(scoreId);
    await expect(page.locator('.challenge-range-notation svg').first()).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 0));
    await checkStep(1);
    await next();
    const title = page.getByLabel('题目名称', { exact: true });
    await expect(title).toHaveValue('全曲');
    await expect(page.getByLabel('曲目名称', { exact: true })).toHaveValue('本地链路测试');
    await back();
    await page.getByRole('slider', { name: /^起始小节/ }).press('ArrowRight');
    await next();
    await expect(title).toHaveValue('第 2–8 小节');
    await checkStep(2);
    await title.fill('第二段');
    await back();
    await next();
    await expect(title).toHaveValue('第二段');
    await next();
    await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(2);
    await page.getByRole('checkbox', { name: 'Alto' }).uncheck();
    await checkStep(3);
    const written = page.waitForResponse(r => r.request().method() === 'PUT' && r.url().includes(base + '/questions/'));
    await button('发布到云盘').click();
    const response = await written;
    assert.equal(response.status(), 200, await response.text());
    const { question } = await response.json();
    assert.deepEqual(question.singing.parts.map(part => part.track), [0]);
    const result = await request.post(`${base}/questions/${question.id}/results`, { headers, data: {
      id: crypto.randomUUID(), version: 1, score: 92, voiceId: '0:0:0', voiceName: 'Soprano', speed: 1,
      ...(kind === 'rhythm' ? { metronome: true, backing: false, delay: 0 } : { perfect: false, writtenOctave: false }),
    } });
    assert.equal(result.status(), kind === 'rhythm' ? 204 : 200, await result.text());
    const board = async () => (await request.get(base + '/leaderboard')).json();
    const before = await board();
    await open();
    await expect(page.locator('.challenge-card')).toContainText('92');
    await page.getByRole('button', { name: /重命名曲目/ }).click();
    const action = page.getByRole('menuitem', { name: '重命名曲目' });
    await expect(action).toBeVisible();
    if (process.env.PRACTICE_EVIDENCE) await action.click({ trial: true });
    await checkStep(4);
    await action.click();
    await page.getByLabel('曲目名称', { exact: true }).fill('春日练习');
    await button('重命名曲目').click();
    await expect(page.locator('.piece-heading h2')).toHaveText(/春日练习/);
    assert.deepEqual(await board(), before);
    const { questions } = await (await request.get(base + '/questions')).json();
    assert.deepEqual(questions.map(q => [q.title, q.version, q.attachmentId]), [['第二段', 1, attachmentId]]);
    await button('新建题目').click();
    await page.locator('select[name="score"]').selectOption(scoreId);
    await next();
    await expect(page.getByLabel('所属曲目')).toHaveValue(question.piece.id);
    await expect(page.getByLabel('所属曲目').locator('option:checked')).toContainText('春日练习');

    // A previous piece's ranking must not open every piece in the catalog.
    const another = await request.put(base + '/questions/' + crypto.randomUUID(), {
      headers, data: { title: '开头', first: 0, last: 1, expectedVersion: null, scoreId, attachmentId,
        revision: question.revision, tracks: [0], destination: { name: '夏日练习' } },
    });
    assert.equal(another.status(), 200, await another.text());
    await open();
    const spring = page.locator('.piece-heading h2 button').filter({ hasText: '春日练习' });
    const summer = page.locator('.piece-heading h2 button').filter({ hasText: '夏日练习' });
    await expect(spring).toHaveAttribute('aria-expanded', 'true');
    await expect(summer).toHaveAttribute('aria-expanded', 'false');
    await summer.click();
    await page.locator('.challenge-card-open').filter({ hasText: '开头' }).click();
    await button('返回题目列表').click();
    await expect(spring).toHaveAttribute('aria-expanded', 'false');
    await expect(summer).toHaveAttribute('aria-expanded', 'true');
  }
});
