import { expect } from '@playwright/test';

export async function selectPracticeView(page, name) {
  await expandPracticeTools(page);
  await page.getByRole('button', { name: /显示谱面$/ }).click();
  await page.locator('.practice-view-option').filter({ hasText: name }).click();
  const trigger = page.getByRole('button', { name: /显示谱面$/ });
  await expect(trigger.locator('.practice-view-label')).toHaveText(name);
  if (name === "对照") await expect(trigger).toHaveAccessibleName("对照 显示谱面");
}
export async function changeNotationSize(page, operation, count = 1) {
  if (operation === '恢复默认谱面大小') await page.getByRole('button', { name: /谱面大小$/ }).click();
  else for (let i = 0; i < count; i++) await page.getByRole('button', { name: operation, exact: true }).click();
}

export async function setLoopRange(page, start, end) {
  const editor=page.getByRole('region',{name:'片段循环',exact:true});
  if (!(await editor.getByRole('switch',{name:'片段循环',exact:true}).isChecked())) await editor.getByRole('switch',{name:'片段循环',exact:true}).locator('xpath=ancestor::label').click();
  const from=editor.getByRole('slider',{name:/^循环起点/}),to=editor.getByRole('slider',{name:/^循环终点/});
  const set=async (input,value)=>{await input.fill(String(value));await input.dispatchEvent('pointerup');};
  if(start>Number(await to.inputValue())) {await set(to,end);await set(from,start);}
  else {await set(from,start);await set(to,end);}
  await expect(from).toHaveValue(String(start));await expect(to).toHaveValue(String(end));
}

export async function closePractice(page) {
  await page.getByRole('button',{name:/^退出练习$|^关闭音频$/}).click();
}

// Returning from MusicXML restores the expanded row and starts a fresh read.
// Register before closing: cached rows may be clickable before the read finishes.
export async function returnToAttachments(page, { choirId, scoreId }) {
  const [response] = await Promise.all([
    page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === `/api/choirs/${choirId}/attachments` && url.searchParams.get('scoreIds') === scoreId;
    }),
    closePractice(page),
  ]);
  expect(response.status()).toBe(200);
  expect(await response.finished()).toBeNull();
}

export async function expandPracticeTools(page) {
  const expand=page.getByRole('button',{name:'展开看谱工具',exact:true});
  if(await expand.isVisible()) await expand.click();
}
