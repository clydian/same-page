# 独立发布公开产品介绍

普通浏览器的首页展示区和应用内「产品介绍」读取同一份内容。应用从 `/app` 启动，仍指向 `/` 的已安装图标沿用原启动流程。显式访问首页会打开介绍，现有邀请和登录回跳继续使用原链接。应用壳与运行脚本继续使用同一个已校验的构建。

## 首次上线

1. 用下面的命令从已经公开的官网版本导出介绍，并发布第一份快照。
2. 走现有 Worker 部署流程，确认同域 API 已返回该快照，再通过 Stable 审批交付客户端。已安装的旧版仍需经过原有安全交接。编辑中的客户端可以继续运行旧壳。
3. 以后改介绍时只运行介绍发布命令。此操作独立于 Worker 部署、Stable 晋升、Beta 准入和服务工作线程激活。

## 检查与发布

在含发布工具的受信任工作树中用 Node 24 执行。素材和多语言文字来自指定 Git 提交，导出范围由 `src/shared/public-intro.ts` 的名单限定。介绍文案来自各语言的 `public-intro.json`，与其他页面复用的工具名称保留在 `entry.json`。旧版 Git 提交仍可从原 `entry.json` 重新发布。改版涉及的词条、替换的动图以及新增条目均须在显式批准的内容范围内。

```sh
node scripts/publish-public-intro.mjs check <已认可的完整GitSHA> --expected-revision=<当前介绍修订号>
```

使用已有前端 R2 发布权限。安装根目录与 `android` 的锁定依赖后，用现有 Cloudflare 账号和 API token 环境变量执行。首次发布的当前修订号为 `0`。此后读取同域 `GET /api/public-intro/v1` 的 `revision`，检查上一步输出中的全部语言和新旧媒体，再将命令的 `check` 改为 `publish`。

发布先上传并回读按 SHA-256 寻址的 WebP，再用 R2 条件写入换掉当前快照。若有人抢先发布，核对其修订再决定下一次发布。回滚时用相同流程重新发布先前已认可的内容，修订号仍递增。已有前端版本清理只处理应用发布目录，介绍媒体使用自己的对象前缀。介绍发布独立于安装配置与应用缓存。[Cloudflare R2 条件写入](https://developers.cloudflare.com/r2/api/s3/api/#object-level-operations)

## 读取与回退

- 首页或应用内介绍打开时，通过匿名请求在线读取当前快照。快照使用 `no-store`；内容地址的图和动图使用一年不可变 HTTP 缓存。介绍响应只有公开数据，禁止重定向，校验协议后才写入独立的浏览器离线缓存。
- 网络超时、服务器错误或协议异常时，使用最后一次验证成功的快照。没有已验证副本时提示联网查看，并可重试。离线时显示已经缓存的图片，动图按需加载。
- 非首页导航、登录、邀请、应用启动和业务数据没有进入介绍缓存的路径。旧客户端只认识原有应用壳，必须先取得支持该协议的应用版本。

## 浏览器验证

平台 CI 运行 `npm run test:pwa-update -- --public-intro`，公开介绍和离线播放器升级共用一对通道构建。单独验收时可先构建稳定端，再运行验证脚本。候选端在隔离目录生成。脚本使用同域的本地 Worker、合成云盘和实际发布桶接口，每个浏览器的双标签使用同一上下文。

```sh
SAME_PAGE_RELEASE_CHANNELS=1 VITE_CONNECTIONS_ENABLED=false npm run build
node scripts/verify-public-intro.mjs
```

可用 `SAME_PAGE_PREVIOUS_INTRO_DIST` 提供迁移前的通道构建产物，以额外复现已受旧 Service Worker 控制时读取旧首页。默认截图和步骤结果保存在 `artifacts/verification/public-intro`。WebKit 使用 iPad 视口与模拟的 iOS 启动信号。
