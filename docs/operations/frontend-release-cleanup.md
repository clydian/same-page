# 前端发布清理

[Frontend release cleanup](https://github.com/clydian/same-page/actions/workflows/frontend-cleanup.yml)
每天 05:23（北京时间，21:23 UTC）生成只读预览。也可在 `main` 上手动选 `mode=preview`。
预览使用独立的 GitHub Actions 并发组，开始和结束时对比完整库存及发布状态。
工作流沿用 `production` environment 和现有 Cloudflare 凭据。定时事件只进入预览分支，
其存储适配器只提供读取操作。生产删除需要另行授权，并由操作者手动发起。

```mermaid
flowchart LR
  A[每日或手动只读预览] --> B[对账 D1 和实际 Beta 切换]
  B --> C[精确对象清单与 SHA256]
  C --> D[人工审阅与单独授权]
  D --> E[手动 apply 进入生产发布锁]
  E --> F[逐批复查并执行原清单]
```

## 预览与审查

1. 从成功运行下载 `frontend-cleanup-plan-<run>-<attempt>`，查看 `report.md` 和
   `plan.json`。只考虑私有专用桶 `same-page-frontend-releases` 内的
   `releases/<完整 SHA>/…`。乐谱、资料、APK、兼容证明、legacy、审计记录与未知路径保留。
2. 核对 Stable/Beta 和 revision。脚本核对[初始化运行 39814568384 的第 1 次执行](https://github.com/clydian/same-page/actions/runs/39814568384)，
   再把后续 deployment 绑定到确切 Actions attempt 的成功 Beta 准入，逐次推进通道；对账完整 D1 `release_promotions`
   和最终 revision。保留每个历史 Stable、当前和上一版 Beta、发布中的版本、旧治理保护项及
   无法证实的版本。核验当前及保留的历史 Stable 的封存文件和当前兼容证明；已记录的历史
   Stable 缺失单列，预期外的缺失或损坏使运行失败。
3. 七天从下一次已证实的实际切换完成时开始。旧 SHA 重新准入后再次离开 Beta 时重新计时。
   对同一当前 SHA 的重复准入不产生一次退出。D1 登记和 R2 修改时间仅用于辅助保护。
   退出后仍有写入、异常键、缺失登记及不确定的 attempt 均受保护。审计分页不完整、未能
   绑定运行、晋升链断裂或 revision 无法对账时，预览失败。
4. 审阅 `disposition=delete` 的每个版本、键、大小、ETag 和最后修改时间。记录 run ID、
   审阅的 `plan.json SHA256` 和本次明确授权。预览 artifact 保留 14 天。频繁合并时，
   定时预览可能因 `main` SHA 变化而过期。在 Actions 选当前 `main` 即时重跑手动
   `mode=preview` 并重新审阅。生产库存、审计或保护集合发生变化也应重新预览。

## 手动执行

- 安排生产维护窗口。apply 与日常 CI 共用
  `same-page-production`。先确认没有正在等待的正式发布，再发起手动 apply。
  锁外写入口包括产品控制台 `/api/admin/releases/promote`，本机
  `frontend-release.mjs` 的 `upload`、`admit`、`stop-beta`，以及直连 Cloudflare 的 D1 恢复、SQL、Worker 回滚和 R2 增删改。
- 核对发布及事故记录，确认从桥接起没有未入审计的历史指针变更或 D1 恢复。协调
  所有运维和产品管理员，从复核预览开始暂停以上写入口，直到 apply 验收完成。
  R2 批量删除按键执行，暂停覆盖最后一次读校验至删除之间的间隔。若不能确认这些条件，
  停在 preview。紧急停用 Beta 或其他带外改动会留下审计缺口。当前脚本会停止，待可核验的
  事故证据接入对账后再恢复清理。
- 在同一工作流的 `main` 手动选择 `mode=apply`，填成功预览的 `preview_run` 和完整
  `plan_sha256`，确认 `writers_paused`。工作流验证仓库、主分支、工作流、成功 attempt、
  artifact 摘要、清单摘要及当前 `main` SHA。
- 执行前与每个批次前核对完整库存、对象身份、D1 与 GitHub 审计。每批最多 500 个精确键，
  发送前记录 `pendingBatch`，状态变化即停止。时间经过也不会把其他候选加进原清单。
  中断后先查看 journal，再为剩余对象生成新预览并审阅。
- 检查 `frontend-cleanup-result-<run>-<attempt>` 中的 `apply-result.json` 是否
  `complete=true`，留存 artifact（90 天）、审查及授权记录。分别联网验证 Stable/Beta
  的进入、更新和练习谱播放器。R2 删除不可撤销，仍开着的旧页面可能拿不到此前未缓存的资源。

## 治理记录

[#609 手动清理](https://github.com/clydian/same-page/actions/runs/46026192551)
已删除 50 版、约 2.38 GB。此前盘点未获证实的约 45 MB 版本 `eea9176` 继续保留。
[该版本的 Beta 准入记录](https://github.com/clydian/same-page/actions/runs/40902914497)

2026-12-05
08:15 北京时间只读盘点约 4.00 GB，其中按实际 Beta 切换初核为 16 版、818,271,089 字节。
这些历史数字用于容量对比。R2 仍承载固定版本资源，继续保留兼容性及旧格式资源，也继续保留
GitHub 发布、D1 登记及 Stable 提升审计。 [#609 治理讨论](https://github.com/clydian/same-page/issues/609)

隔离回归运行 `npm run test:unit -- scripts/frontend-cleanup.test.js`。
`npm run test:release-channels` 在 Chromium 和 WebKit 上模拟旧 Beta 源文件与浏览器
版本缓存都已缺失，验证重新联网打开、切到新 Beta，及业务 IndexedDB 里的离线批注草稿。

## alphaTab 源码快照的复用与回退

新发布仍在构建产物中携带完整资料。未标记的历史封存清单只读原版本路径。仅当经核验的清单含
`"alphaTabSources": "shared-v1"` 时，Worker 与保护审计才按
`sharedAlphaTabKey` 查找 `third-party/alphatab/` 下的资料。每套必须同时列出
源码归档、对应 JSON、许可证和归属通知，归档摘要须与文件名一致。按上述顺序将各文件的
`[相对路径, SHA256, 字节数, MIME]` 组成数组，对紧凑 JSON 的 UTF-8 字节取 SHA256，
使用 `alphatab/v1/<摘要>/<相对路径>`。共享对象缺失或校验失败时禁止用其他副本代替。
此目录在版本清理范围外，预览标为 review。

发布前先验证本地文件与清单，再按共享地址读取。仅对不存在的对象执行条件创建，
逐个核验实际字节、长度和服务元数据，最后封存。线上仍逐个验证原固定链接。
首次发布写入完整共享资料，后续只新增变化的整套快照。历史版本和已有对象保持原样。

正常回退只撤销共享写入，保留 #1085 的读取与审计能力。切回旧通道不要求复制文件。
若必须回退至不支持共享读取的 Worker 或审计工具，先用支持共享的版本完成以下恢复。
仅切换指针无法修复旧 Worker 上的新版固定链接。

1. 单独取得恢复授权并冻结发布、清理、通道及其他写入，保持冻结直到回退核验结束。
   使用 Node 24、根目录和 android 的锁定依赖以及已有发布凭据，记录当前通道 revision。
2. 先执行只读预览 `node scripts/frontend-release.mjs restore-alphatab --expected-revision=N`，
   N 为实测 revision。按 D1 登记分页遍历，覆盖已暂存、当前和离开通道的版本。
   核查 absentSeals 仅含已清理版本，核对 sharedBuilds、files 和 missingCopies。
   出现意外缺失、内容错误或目录变化时停止回退。
3. 确认预览范围后在同一命令末追加 `--apply`，只条件创建缺失的版本副本并读回核验。
   此操作会增加存储，可安全重试，不改清单、指针或共享对象。再次只读预览，
   确认版本范围一致且 missingCopies 为零，运行保护审计并核验主备固定链接后才可回退。
   回退后重新检查两通道及历史链接。无法完成核验时继续保留兼容读取能力。
