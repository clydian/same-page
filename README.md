## WebKit 分页翻页边界

在 Linux Playwright WebKit、DPR 2 上，用 visual-report 的 member fixture 打开 /choirs/visual-choir/scores/visual-score。用 pdf-lib 生成 5 页 565 × 800 的五线谱，PDF 请求额外延迟 650 ms，关闭手势提示，初始窗口 1194 × 834。用触摸指针在 y=300 从 x=950 拖到 625，窗口高度改为 833，若手势取消则重做拖动，保持手指按下拍摄。before 是 fcd8912b，marker 仅在原版给 .page-reader__canvas-stage 加 background: magenta !important。after 和 darkafter 分别是修复后的原色和反色。原图为 2388 × 1666 设备像素，detail 是在 (1056,452) 裁剪 152 × 154 后最近邻放大三倍。

在 x=1132 的整列 1666 个像素，修前为 RGB(9,9,9)，示踪为 RGB(255,0,255)，修后原色为 RGB(255,255,255)，修后反色为 RGB(26,26,26)。该处是两页的空白页边。原图和各自截图局部可对应查看。此对照只验证页间单像素缝，不代表 iPad 真机整屏表现。
