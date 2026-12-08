# 练习读谱证据

基线 `7994fc18855a36a845f9da965278f784ce81d6bf`，PR 提交 `57587f479562eb09fda5f72abf4595fd5de720d1`。使用生产构建、隔离本地 Worker、已登录的合成云盘成员和匿名 MusicXML。每个设备的前后两组截图均来自实际题目清单。加载图在已显示百分比且正文仍在传输时截取。设备为 Chromium 模拟视口，未测实体设备。

| 练习与视口 | 加载，修改前与修改后 | 见谱，修改前与修改后 |
| --- | --- | --- |
| 视唱 · 手机 390 × 664 | [前](before-sight-singing-phone-loading.png) · [后](after-sight-singing-phone-loading.png) | [前](before-sight-singing-phone-ready.png) · [后](after-sight-singing-phone-ready.png) |
| 节奏 · 手机 390 × 664 | [前](before-rhythm-phone-loading.png) · [后](after-rhythm-phone-loading.png) | [前](before-rhythm-phone-ready.png) · [后](after-rhythm-phone-ready.png) |
| 视唱 · iPad 820 × 1180 | [前](before-sight-singing-ipad-loading.png) · [后](after-sight-singing-ipad-loading.png) | [前](before-sight-singing-ipad-ready.png) · [后](after-sight-singing-ipad-ready.png) |
| 节奏 · iPad 820 × 1180 | [前](before-rhythm-ipad-loading.png) · [后](after-rhythm-ipad-loading.png) | [前](before-rhythm-ipad-ready.png) · [后](after-rhythm-ipad-ready.png) |
| 视唱 · 桌面 1440 × 900 | [前](before-sight-singing-desktop-loading.png) · [后](after-sight-singing-desktop-loading.png) | [前](before-sight-singing-desktop-ready.png) · [后](after-sight-singing-desktop-ready.png) |
| 节奏 · 桌面 1440 × 900 | [前](before-rhythm-desktop-loading.png) · [后](after-rhythm-desktop-loading.png) | [前](before-rhythm-desktop-ready.png) · [后](after-rhythm-desktop-ready.png) |

## 网络与缓存

[主线记录](before.json) · [PR 记录](after.json) · [节奏 V2 确认后](after-rhythm-phone-v2.png)

代理仅对版本化取谱请求加入约 800 ms 等待，并以每 200 ms 最多 1200 B 送出正文。样本为 21,693 B。代理记录 API 响应头和传输时长。页面事件以点题为起点，记录 IndexedDB 请求完成、首次练习内容挂载和首次谱面 SVG 出现的帧。练习内容挂载包含缓存权限和摘要检查、MusicXML 解析以及 React 提交。离线挂载前也核对已安装的播放器资源。浏览器进程退出后使用同一持久化配置冷重开。

## 独立页面布局清单

| 页面与状态 | 实查 | 建议 |
| --- | --- | --- |
| 云盘视唱题库、节奏题库，仅有一道发布题 | 手机卡宽 175/358 px，iPad 386/788 px，桌面 456/928 px。卡片停在网格左半列。 [手机](audit-sight-list-phone.png) · [iPad](audit-rhythm-list-ipad.png) · [桌面](audit-rhythm-list-desktop.png) | 单卡可在手机跨列，在大屏居中并保留卡片的阅读宽度。 |
| 视唱与节奏的新建题，云盘无可选 MusicXML，选段预览尚未出现 | 手机上字段随表单宽度。iPad 和桌面表单较宽，输入和操作集中在表单左侧。 [手机](audit-sight-singing-create-phone.png) · [iPad](audit-sight-singing-create-ipad.png) · [桌面](audit-sight-singing-create-desktop.png) | 可讨论空态表单居中，选谱后展开预览区域。 |
| 阅读偏好、使用手册、节拍器静止 | 手机主要区块随视口。iPad 和桌面阅读偏好卡宽 672 px、使用手册宽 736 px、节拍器宽 432 px，均居中。 [阅读偏好](audit-notes-desktop.png) · [使用手册](audit-help-ipad.png) · [节拍器](audit-metronome-desktop.png) | 保留阅读和控制的限宽。 |
| 云盘基本信息、本机存储空清单、工具入口 | 基本信息在宽屏采用导航和主内容双列，手机为单列。本机存储主区居中，空清单靠左显示说明。工具菜单横向使用两列。 [基本信息](audit-settings-ipad.png) · [本机存储](audit-storage-desktop.png) · [工具入口](audit-tools-phone.png) | 保留这些布局。 |

[视口测量](audit.json)
