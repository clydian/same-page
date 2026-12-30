import assert from "node:assert/strict";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { startStorageFixture } from "./storage-fixture.mjs";

test("real Worker: create trial, upload and rename a score, clear trash and close drive", {timeout:90_000}, async t => {
  const fixture=await startStorageFixture({authenticated:true,previewEntry:false});
  t.after(()=>fixture.stop());
  const browser=await chromium.launch();t.after(()=>browser.close());
  const context=await browser.newContext({ locale: "zh-CN", viewport:{width:390,height:844},serviceWorkers:"block"});
  const account=fixture.accounts[0];
  const login=await context.request.post(`${fixture.origin}/api/auth/sign-in/email`,{headers:{origin:fixture.origin},data:{email:account.email,password:account.password}});
  assert.equal(login.status(),200);
  assert.equal((await login.json()).user.id, account.id);
  const page=await context.newPage();
  const libraryPath = `/app/choirs/${fixture.choirId}`;
  await page.goto(`${fixture.origin}/drives`);
  // While the membership directory loads, /drives already marks its own Home tab as current.
  await expect(page).toHaveURL(`${fixture.origin}${libraryPath}`);
  const home = page.getByRole("navigation", { name: "主导航", exact: true }).getByRole("link", { name: "首页", exact: true });
  await expect(home).toHaveAttribute("href", `${libraryPath}/drives`);
  await home.click();
  await expect(page).toHaveURL(`${fixture.origin}${libraryPath}/drives`);
  await page.getByRole("button", { name: "切换云盘：本地链路云盘", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "切换云盘", exact: true });
  await picker.getByRole("button", { name: "创建云盘", exact: true }).click();
  await page.getByLabel("云盘名称",{exact:true}).fill("周末排练");
  await page.getByLabel("你在云盘内的显示名").fill("指挥");
  await page.getByRole("button",{name:"免费创建",exact:true}).click();
  // Lose only the committed reply. Setup must reach invitations without another write.
  await page.getByText("自定义", { exact: true }).click();
  await page.getByRole("textbox", { name: "共享层 1 名称", exact: true }).fill(" 弦乐 ");
  const writes = [];
  await page.route("**/initial-layers", async route => {
    const response = await route.fetch();
    writes.push(response.status());
    if (response.status() === 204) await route.abort();
    else await route.fulfill({ response });
  });
  await page.getByRole("button", { name: "下一步", exact: true }).click();
  await expect(page.getByRole("button", { name: "复制邀请链接", exact: true })).toBeVisible();
  assert.deepEqual(writes, [204]);
  await page.getByRole("button", { name: "完成", exact: true }).click();
  await expect(page.getByRole("heading",{name:"周末排练",exact:true})).toBeVisible();
  const driveId = new URL(page.url()).pathname.split("/").at(-1);
  await page.getByRole("button",{name:"上传第一份 PDF",exact:true}).click();
  const upload = page.getByRole("dialog", { name: "上传 PDF", exact: true });
  const notices = page.getByRole("region", { name: "操作提示", exact: true });
  await upload.getByLabel("选择 PDF 文件").setInputFiles({name:"试用乐谱.pdf",mimeType:"application/pdf",buffer:fixture.pdf});
  await expect(notices.getByRole("status")).toHaveText("上传完成");
  await expect(upload.getByRole("list", { name: "上传状态" })).toHaveCount(0);
  await notices.getByRole("button", { name: "关闭操作提示" }).click();
  await expect(notices).toHaveCount(0);
  await upload.getByRole("button", { name: "关闭", exact: true }).click();
  const score = page.getByRole("link", { name: "试用乐谱", exact: true });
  await expect(score).toBeVisible();
  const list=await (await context.request.get(`${fixture.origin}/api/choirs/${driveId}/scores`)).json();
  assert.equal(list.scores.length,1);
  assert.equal(list.scores[0].fileName, "试用乐谱.pdf");
  const scoreId=list.scores[0].id;
  await page.getByRole("button", { name: "试用乐谱 更多操作", exact: true }).click();
  await page.getByRole("menuitem", { name: "重命名", exact: true }).click();
  const rename = page.getByRole("dialog", { name: "重命名", exact: true });
  await rename.getByRole("textbox", { name: "文件名", exact: true }).fill("排练乐谱");
  await rename.getByRole("button", { name: "确认", exact: true }).click();
  await expect(rename).toHaveCount(0);
  await expect(score).toHaveCount(0);
  const renamed = page.getByRole("link", { name: "排练乐谱", exact: true });
  await expect(renamed).toBeVisible();
  await page.getByRole("button", { name: "排练乐谱 更多操作", exact: true }).click();
  await page.getByRole("menuitem", { name: "移到回收站", exact: true }).click();
  const trash = page.getByRole("dialog", { name: "移到回收站", exact: true });
  const [trashResponse] = await Promise.all([
    page.waitForResponse(response => response.url() === `${fixture.origin}/api/choirs/${driveId}/scores/${scoreId}` && response.request().method() === "DELETE"),
    trash.getByRole("button", { name: "移到回收站", exact: true }).click(),
  ]);
  assert.equal(trashResponse.status(), 204);
  await expect(renamed).toHaveCount(0);
  await expect(notices.getByRole("status")).toContainText("文件已移到回收站");
  await page.goto(`${fixture.origin}/choirs/${driveId}/settings/trash`);
  await page.getByRole("button", { name: "排练乐谱 的更多操作", exact: true }).click();
  await page.getByRole("menuitem", { name: "彻底删除", exact: true }).click();
  await expect(page.getByRole("alertdialog")).toContainText("所有成员的笔记");
  await page.getByRole("button",{name:"确认彻底删除",exact:true}).click();
  await expect(page.getByText("回收站为空。",{exact:true})).toBeVisible();
  assert.equal((await context.request.get(`${fixture.origin}/api/choirs/${driveId}/scores/${scoreId}/pdf`)).status(),404);
  await page.goto(`${fixture.origin}/choirs/${driveId}/settings/info`);
  const usage = page.getByRole("region", { name: "云盘用量", exact: true });
  await expect(usage.getByText("Free", { exact: true })).toBeVisible();
  await expect(usage.getByText("0 / 10", { exact: true })).toBeVisible();
  await expect(usage.getByText("1 / 5", { exact: true })).toBeVisible();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await page.getByRole("button",{name:"彻底删除云盘",exact:true}).click();
  await page.getByLabel("输入云盘名称“周末排练”确认").fill("周末排练");
  const [purgeResponse] = await Promise.all([
    page.waitForResponse(response => response.url() === `${fixture.origin}/api/choirs/${driveId}/purge` && response.request().method() === "POST"),
    page.getByRole("button", { name: "确认彻底删除", exact: true }).click(),
  ]);
  assert.equal(purgeResponse.status(), 204);
  await expect(page).toHaveURL(`${fixture.origin}/app/drives`);
  await expect(page.getByRole("heading", { name: "选择云盘", exact: true })).toBeVisible();
  const remainingDrive = page.getByRole("link", { name: /本地链路云盘/ });
  await expect(remainingDrive).toBeVisible();
  await expect(remainingDrive).toHaveAttribute("href", libraryPath);
  assert.equal((await context.request.get(`${fixture.origin}/api/choirs/${driveId}/bootstrap`)).status(),404);
});
