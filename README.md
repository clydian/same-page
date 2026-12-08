# 合谱播放入口与文件菜单

修改前取自 `dbe0c50a1e5805c81596540feaef87b5e865b889`，修改后取自 `801a20f3d53e88101a8fc71f727cda2cc528de84`。以相同合成数据在 Chromium 中使用 iPhone 14、iPad Pro 11 视口分别采集。录制使用 Playwright 的触摸设备配置，设备为模拟。

| 场景 | 修改前 | 修改后 |
| --- | --- | --- |
| 手机 · 阅读器无可播放版本（可上传） | ![修改前](01-phone-reader-empty-before.png) | ![修改后](01-phone-reader-empty-after.png) |
| 手机 · 同一份 PDF 的长按菜单 | ![修改前](02-phone-file-menu-before.png) | ![修改后](02-phone-file-menu-after.png) |
| 手机 · 文件库无可播放版本（可上传） | ![修改前](03-phone-library-empty-before.png) | ![修改后](03-phone-library-empty-after.png) |
| iPad · 阅读器的自动和手动版本 | ![修改前](04-ipad-reader-versions-before.png) | ![修改后](04-ipad-reader-versions-after.png) |
| iPad · 文件库的自动和手动版本 | ![修改前](05-ipad-library-versions-before.png) | ![修改后](05-ipad-library-versions-after.png) |
| 横屏 iPad · 同一文件夹的操作菜单 | ![修改前](06-ipad-folder-menu-before.png) | ![修改后](06-ipad-folder-menu-after.png) |
| 手机 · 阅读器无可播放版本（只读成员） | ![修改前](07-phone-read-only-before.png) | ![修改后](07-phone-read-only-after.png) |

同一份已上传 MusicXML 的合成谱在 Chromium 和 WebKit 各跑了两个入口。四组断网且无目录缓存、503 和恢复重试均通过。两处在失败时显示暂不可读取，没有显示空目录上传提示。
