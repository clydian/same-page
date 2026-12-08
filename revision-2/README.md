# 使用手册第二版

手册截图来自提交 `4ca3e80e2e5d4f2be883a7fa607d75c64dbcf3c0` 的生产构建。从「我的 → 应用设置 → 使用手册」进入。WebKit 模拟 iPhone 13 简体中文和第七代 iPad 英文触控视口，使用合成帐号和乐谱。

- 手机篇 [手册首屏](webkit-phone-zh-after.png) · [选择工具](webkit-phone-zh-notes.png) · [展开工具栏](webkit-phone-zh-toolbar.png) · [冷缓存离线](webkit-phone-zh-offline.png)
- iPad 篇 [手册首屏](webkit-ipad-en-after.png) · [选择工具](webkit-ipad-en-notes.png) · [展开工具栏](webkit-ipad-en-toolbar.png)
- Chromium 触屏走真实 PDF 阅读器的圈选回归，覆盖点选、圈选、组移动、对齐文字基线、调整字号及撤销重做。[实际圈选状态](reader-group-reference.png)
- 四张 SVG 的源文件共 13,577 B，独立压缩后 gzip 共 3,905 B，Brotli 共 3,419 B。图解在必备缓存清单中是 0 B。装好 PWA 应用壳后首次进入手册，四张图从本地版本化源站实传 13,577 B 正文。[浏览器请求记录](after-webkit.json)
