# 官网介绍的独立发布

首页展示区和应用设置里的「产品介绍」读取同一份多语言快照。独立内容包括标题、介绍、功能卡片、配图和动图。登录、安装入口、工作区和使用手册的路由继续随应用发布。

文案在各语言的 `src/i18n/messages/<locale>/public-intro.json`。配图和动图在 `src/client/assets/home/`。与其他页面共用的两个练习名称仍来自 `entry.json`，修改这些文件走应用检查。快照只导出明确列入介绍的字段。

- **使用手册** `/help` 仍读取随应用发布的现有章节。#904 在改写章节、折叠层次和图解。待该 PR 合入后，可以从新结构选出纯文字与插图，增加明确的手册内容协议，复用同域读取、不可变快照、原子切换及离线副本。带操作入口、试用额度和应用流程的界面继续由应用负责。
- **价格** 现有 `GET /api/pricing/market` 只返回地区，方案页金额来自应用中的价格定义，云盘的可购报价受账号和云盘资格限制。介绍快照没有金额或可售目录。方案页的在线报价、离线无实时报价状态、目录版本及结账一致性由 #938 或后续处理。#936 的 Plus 补充也独立评审。

## 首次迁移

1. 合并前由有权限的发布人员准备 GitHub Environment `public-intro`，部署分支限受保护的 `main`。设置变量 `PUBLIC_INTRO_R2_ACCOUNT_ID` 和两项 S3 密钥 `PUBLIC_INTRO_R2_ACCESS_KEY_ID`、`PUBLIC_INTRO_R2_SECRET_ACCESS_KEY`。可使用另含 `PUBLIC_INTRO_R2_SESSION_TOKEN` 的临时凭证。权限限现有私有桶 `same-page-frontend-releases` 的对象读写。优先使用限制到 `public-intro/v1/` 的临时凭证，并按过期时间轮换。长期凭证的最小范围是整个桶，涵盖同桶应用产物。两种方式均无需 Worker、D1、DNS 或支付权限。[R2 临时凭证](https://developers.cloudflare.com/r2/api/s3/temporary-credentials/)
2. 首个含兼容客户端的 main 验证通过后，CI 先写入并回读初始快照和素材。发布成功才允许这次应用部署继续。Worker 部署后、Beta 准入前，CI 检查同域 `GET /api/public-intro/v1` 能读到所有语言，图片地址可读。Stable 继续按既有流程审批。启用前，缺少有效对象返回可重试的 503。
3. 已受旧 Service Worker 控制的浏览器可能继续打开旧页面。旧应用把介绍内置于应用资源，须经一次原有的安全更新交接才能改用在线介绍。发布内容时无需重新安装，也无需触发应用更新。正在编辑的应用及其本地保存使用原流程。

## 日常发布与回退

- 仅改介绍语言文件、其 WebP 和文档时，同一个 CI 的 `scope` 选中介绍验证，`verify` 仍是必需检查。这个分支验证候选提交、精确的语言和词条名单、WebP 文件及快照大小。main 的候选还会重新验证。内容发布不构建应用，不进 Beta/Stable，不运行 D1。
- 混合更改保留应用检查和原发布路径。介绍协议改动需继续兼容已发布的 v1 消费端，否则经过独立的协议迁移。纯介绍发布按队列串行执行，比较已发布和候选的 Git 历史。过时运行不回写，提交当前指针时再做 R2 条件写入。[R2 条件写入](https://developers.cloudflare.com/r2/api/s3/api/#object-level-operations)
- R2 存放按字节散列寻址的图和快照。全部对象成功写入且回读校验后，才切换 `public-intro/v1/live.json`。指针记录上一快照散列，已发布快照不会被发布脚本清除。历史 `current.json` 继续支持尚未创建新指针的环境。
- 回退内容时提交只涉及介绍内容的 revert PR。新 main 重新发布上一份文案和图，修订号照常递增，浏览器可用相同规则存入新副本。若需要回退应用，按原有发布流程切回应用通道。已经采用外部介绍的应用仍需可用的同域 v1 读接口。

## 浏览器读取与验证

每次打开官网或进入产品介绍时，浏览器匿名向同域 API 请求快照。通过历史记录恢复页面或重新切回标签页时再次请求。JSON 响应使用 `no-store`，散列寻址的 WebP 使用长期缓存。读不到在线快照时使用本机最后一次验证成功的版本，未保存副本时提示联网并可重试。图和动图仅在已缓存时可离线加载。

```sh
npm ci
SAME_PAGE_RELEASE_CHANNELS=1 VITE_CONNECTIONS_ENABLED=false npm run build
node scripts/verify-public-intro.mjs
```

可选 `SAME_PAGE_PREVIOUS_INTRO_DIST` 指向迁移前按通道构建的 `dist`，验证同域 API 已返回新版时，旧 Service Worker 下的旧应用仍显示内置介绍。浏览器脚本使用本机 Worker、R2、合成乐谱和笔记，截图在 `artifacts/verification/public-intro/`。
