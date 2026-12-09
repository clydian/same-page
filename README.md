# 练习返回键与节奏自动校准

基线 ae2ab8b9f3b08dc050c7ebdf6146f634b4dffb62，改后 0ba99f74c1a76a3590c76aa19bf2b96cc60ed62a。两次都从云盘「工具」进入视唱和节奏练习，以本地已登录测试云盘运行合谱的生产构建。Chromium 用 iPhone 13（390 × 664）和 iPad Pro 11（834 × 1194）视口与触控配置。横屏另注入 24px 上、36px 左、20px 右和 12px 下安全区。视口尺寸和坐标均为 CSS 像素。

- [改前完整截图与坐标](before) / [改后完整截图与坐标](after)
- [手机视唱](comparison/phone-sight-singing.png) / [手机节奏](comparison/phone-rhythm.png)
- [iPad 视唱](comparison/ipad-sight-singing.png) / [iPad 节奏](comparison/ipad-rhythm.png)

比较图上排为改前，下排为改后。每行从左至右为练习列表、谱面加载、谱面内容，以完整截图的左上角裁切供并排对照。脚本暂缓路由模块、题目列表和谱面请求，记录各状态返回按钮左上角的坐标，然后通过 Enter 返回列表、模拟触控返回工具。

[节奏成绩](rhythm-auto-result.png) / [节奏回看](rhythm-auto-review.png)。用浏览器键盘事件和确定性时间戳测得自动延迟 +75 ms，分数 67.29，回看仍标出 1 次漏敲和 1 次多敲。模拟云盘的成绩接口成功入榜，提交中的 delay 为 75，榜单查询返回 67.29。

[PR #941](https://github.com/clydian/same-page/pull/941) · [当前 Head 的 CI](https://github.com/clydian/same-page/actions/runs/48256297378)。短横屏下使用同样的紧凑顶栏，模拟安全区后的按钮坐标为 (52, 27.19)。两种练习的路由加载、列表加载、列表、谱面加载、谱面内容及返回列表坐标一致。
