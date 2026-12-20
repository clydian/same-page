# 合成谱重开对照

将脚本复制到待测提交根目录，先执行 npm ci 和 npm run build，安装系统 Chromium 到 /usr/bin/chromium。在隔离工作目录执行 node journey.mjs base 或 node journey.mjs after。脚本使用仓库本地测试服务器、合成账号和 PDF，在上级目录新建临时浏览器目录，按视口覆盖截图。每轮先访问云盘、等待 SW 安装、打开第一份谱，关闭整个浏览器后用原用户目录启动新进程。触屏视口采用 Chromium 默认像素比。弱网只对页面 API 返回值附加 900 ms，未限制带宽，不能代表真机。离线用 Playwright context.setOffline。

- journey.mjs 三次，base.json 和 after.json 为 d10ae36b 上应用改动前后。base 截图来自第三次，after2 来自第二次。用同一点击完成后 340 ms 发起截图，截图有调度延迟。
- check.mjs 三次（后两轮重复同一视口序列，pre 和 post 截图取第一次），pre.json 和 post.json 为 946d15e6 和 ef7f8aa2，热重进后还操作翻页滑杆验证第二页画布。
- files 是导航到文件行出现，tap 为点击在页面时钟中的时间。shell 和 paint 相对点击计时，按 requestAnimationFrame 观察阅读器外壳及当前页活动画布。随后调用 expectSampleScoreContent 读取非空深浅像素。back 是点击返回到链接可见的 Playwright 观察值。时间单位均为毫秒。
- weak 的 index 0、1、2 分别为已保存谱重开、同谱热重进和未缓存谱。log 为页面接口尝试，按请求开始、方法、路径末段、响应交付时间、Content-Length 排列。尚未交付或中止时省略最后两项。仅统计业务 PDF 正文，不含 Worker 脚本和引擎代码。等待、请求次数均来自测试脚本，不改变产品埋点。
