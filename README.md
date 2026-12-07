# 节奏练习结算和回听截图

截图来自合谱的实际本地构建，使用 Worker、D1、合成云盘、帐号和 MusicXML。Playwright Chromium 使用 iPhone 15（393 × 659）和第七代 iPad 横屏（1080 × 810）的触控视口。

- `beta-iphone-preview-score.png`：线上 Beta 对应的 `635817ba5769882d02c2f84135f7f26c23a01a44`。自然结算为 0 分。把回听中的四次敲击移早 125 毫秒后，界面显示 100 分，D1 无成绩写入。
- `iphone-automatic-score.png`：PR 提交 `823ce361d9205ee1711d813b00cdaa172d82e531`。四次敲击自然结束，立即出现 100 分，收到 HTTP 204。
- `ipad-alignment-fixed-score.png`：同一 PR 提交。自然结算为 0 分。移动回听轨道後，成绩区仍为 0 分，「收起调整」可关闭面板。D1 无成绩写入。
