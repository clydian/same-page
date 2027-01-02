# CI 检查与开发反馈

PR 更新触发按变更范围选择的检查，同一 PR 新运行取消旧运行。`main` push 验证实际合并结果；生产部署继续串行，迁移和部署不被后续 push 中断。原有 required check 名称 `verify` 保持不变。

2026-10-23 实际启用了 GitHub branch protection：必需检查为 GitHub Actions
（app id 15368）的 `verify`，并开启 `strict=true` 和管理员约束。2026-10-25 已通过 GitHub API 调整为
**保留必需的 `verify`，关闭必须跟上最新 main 的要求**（`strict=false`，GitHub 的 loose 模式）。
这样一批 PR 的当前版本各自通过必需检查且满足其他合并条件后，可以逐个合并；前一个 PR
使 main 前进，不再仅因此要求后面的 PR 更新分支并重跑。新增提交仍须满足检查，失败或取消
不作为成功放行；冲突和未解决讨论仍需处理，管理员约束及禁止 force push/删除的配置保留。

这个取舍允许两个单独通过检查的 PR 在组合后出现问题。main push 的 CI 继续验证实际合并结果，
部署继续受 `verify`、发布范围和通道开关控制；main 失败时暂停后续批量合并，修复或回退问题提交。
关闭 strict 不保证 main 始终为绿，也不等于 GitHub auto-merge 或合并队列。

### GitHub 设置与回读

分支保护保存在 GitHub 仓库设置中，提交或合并仓库文件不会自动改变这些设置。
2026-10-25 已实际执行以下 PATCH，并回读确认 `strict=false`、必需检查仍为
GitHub Actions 的 `verify`（app id 15368）；管理员约束、讨论解决要求及禁止强推/删除保持原值。

```sh
# 只修改 strict 字段，保留现有必需检查及其来源。
gh api --method PATCH repos/clydian/same-page/branches/main/protection/required_status_checks \
  -F strict=false

gh api repos/clydian/same-page/branches/main/protection/required_status_checks \
  --jq '{strict, checks}'
```

预期结果为 `strict: false`，`checks` 为 `[{"context":"verify","app_id":15368}]`。
需要恢复严格模式时，对同一端点执行 `PATCH -F strict=true`，再回读确认。
这份文档记录已应用的策略及操作方法，不会由 CI 自动同步或覆盖 GitHub 设置。

GitHub 官方说明：[strict 与 loose 必需检查](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches#require-status-checks-before-merging)。

### 诊断证据

scope 的日志与 summary 记录实际 checkout SHA、Git tree、parents、比较 base、event、attempt
和 Node 版本；squash 前后 SHA 不同是正常情况，判断同代码重跑必须比较 tree、scope 与运行环境。
重跑不代表修复，首次失败单独保留；不为业务断言增加自动 retries 或放宽阈值。

platform 的合成 PWA 检查保留 `DEBUG=pw:browser` 原生浏览器 stderr 与退出信息，
以及可读取的 cgroup 内存计数前后快照，位于 artifact 的 `platform-runtime/`。
这用于区分脚本网络失败与浏览器进程/IPC 异常；没有进程或 OOM 证据时不能归因于 runner。
日志管道保留原始非零退出码，不增加重试。生命周期失败的严格缓存审计仍然阻止 `verify`。

## 流程

`scope` 不安装依赖：运行 CI 范围回归测试，然后比较完整 Git diff。checks、backend、visual 和 build 同时启动；smoke/platform 等待 build 的统一构建产物（仅 PWA 时不需要构建产物），各自只执行选中的步骤：

| Job | 职责 |
| --- | --- |
| `checks` | lint、typecheck、Node/组件测试 |
| `backend` | 按 scope 顺序运行 Worker 与迁移验证；与前端检查并行，数据库保持独立隔离 |
| `visual` | 使用 2 个 runner 执行所选核心交互及本次变更的核心用例，相关扩展独立报告 |
| `build` | 统一生产构建、封存校验产物；不等待浏览器环境安装 |
| `platform` | 隔离构建验证 PWA 双版本交接与公开介绍，下载并校验生产产物后检查存储兼容与加载预算 |
| `smoke` | 下载并校验同份产物，以 4 个 runner 执行真实 Worker/D1/R2 核心流程（云盘小范围使用 2 个）；相关扩展独立报告 |
| `verify` | 等待以上全部结束；被选中的 job 必须成功，未选中的必须为 skipped；失败、取消、意外跳过均不能通过 |

`checks` 在安装依赖前先运行发布存储边界预检及其回归，用经审查的 stable 封存清单
提前发现 Dexie/Zod 或共享持久格式边界变更。预检不使用生产凭据；部署仍核对实际 stable。
基线来源和更新约束见[发布说明](production-release.md#日常发布与恢复)。

`npm ci` 的 `prepare` 已生成播放器。CI 的主构建和 PR 扩展构建随后复制原生源码，再运行
`build:artifacts`。不生成文件的 `tsc -b` 仍在必需的 checks 中执行，检查失败会阻止 verify 和部署。
本地 `npm run build` 仍可独立构建和检查类型。

`npm run test:migrations` 为乐谱和身份分别建立私有本地 D1，按文件顺序执行 SQL 并核对迁移前后的数据。
只有文件名回填、所有权准备和身份预检继续调用原有命令行助手，交接前先关闭绑定，不共享可写实例。

`npm run test:pwa-update` 在一个临时工作区准备两对真实构建。根路径两份产物移出 dist 后，
交接和生命周期测试可以与通道构建及验证同时运行。两个任务都结束后才清理，任一失败都阻止通过。
根路径的一对用于多窗口交接、旧壳升级、产品介绍离线展示和诊断，带发布通道的一对用于离线播放器升级。每个版本分别生成并校验预缓存、存储契约和探针。平台兼容检查随后读取构建 job 封存的确切生产产物。

日常部署要求 `verify` 成功、本次 main 变更选择发布，并且 repository variable
`RELEASE_CHANNELS_ENABLED=true`。等待期间可能让位给已验证的后代，实际发布以 Beta 指针和准入步骤为准。详见[累计检查与生产锁](production-release.md#日常发布与恢复)。
若前一轮发布受阻，后续修复合入后未选择构建，先确认当前 main 尚未发布且没有同版部署在途。
在 Actions → CI → Run workflow 选择 `main`，勾选“重新验证当前 main 并发布 Beta”。这会完整验证并沿用生产锁、迁移、Worker 部署和 Beta 准入，不切换 Stable。
拿到锁时 main 已前进则停止。核对运行 SHA、`Admit verified frontend to beta` 步骤及同一产物的 Extended 结果。
初始化来源见[发布记录](production-release.md#初始化记录)。

视觉核心检查两片、smoke 核心检查四片（云盘小范围两片）。核心浏览器范围由变更路径决定。任一必跑分片失败都阻止 verify。PR 的相关扩展和测试版发布后的完整扩展由独立工作流报告，不阻止发布，但其失败必须被调查。

## 测试版发布后的扩展检查

核心／扩展分类表示失败是否阻止测试版，不表示扩展测试只能在发布后运行。
按[测试精简审计](test-value-audit-2026-10-28.md)保留核心门禁；PR 另运行本次相关扩展，
测试版准入后仍运行完整扩展，供稳定版提升时查看。

PR 使用现有比较基准，由 `scripts/browser-test-plan.mjs` 生成两份清单：

- 只新增或修改同一套核心浏览器测试的 PR，逐个执行改动文件，分片数不超过文件数。
  smoke 仍构建和验封。只要有删除、重命名、扩展用例、其他文件或比较历史缺失，就回到原有选择逻辑。
  main push 保持原范围。
- 仅修改已有局部实现的 PR，按阅读与批注、云盘与材料、播放与练习、工具、转录及账号生命周期
  取专项并集，同时必跑未归入专项的权限、身份隔离、同步与离线等核心用例。分类见
  `scripts/browser-test-plan.mjs`。新增、删除、改名、未知路径、共享边界和 main 不走这个优化。
  原有 library 展示叶子范围独立保留。修改的核心浏览器用例始终加入对应套件。
- 相关扩展：新增／修改且归于 extended 的测试；在独立 `Extended browser verification`
  工作流显示真实结果，不纳入 required `verify`，不通过 `continue-on-error` 隐藏失败。
- 套件内非测试文件（含二进制 fixture）、共享测试脚本、runner、依赖和相关 workflow
  变化时，保守扩大两套浏览器检查：现有 fixture 存在跨目录消费者，不维护易漂移的逐文件映射。
  比较历史不可用也扩大验证，不能解释成没有改动。删除的测试不会作为可执行文件传给 runner。

选择与发布布尔值分离，纯测试 PR 不再默认跑全套。两个清单共用分类器，去重后交给现有
Node runner；计划与执行都使用同一比较 base，PR 先取 merge-base，push 按 before→HEAD。
PR summary 记录清单及选择原因。普通源码改动不能自动精确推断全部 E2E 影响：修复应补充
回归；已有用例无需改动时，可用 `node --test <测试文件>` 明确补验，不维护源码→E2E 大表。

独立工作流对每个 PR 先执行轻量计划，没有相关用例时不安装浏览器或构建。
只有 visual 时直接运行开发服务器测试；只有选中 smoke 才构建并封存该 PR 的隔离产物，
不等待主 CI，因而不会延长核心门禁关键路径。相关分片最多两片，单文件使用一片；
后续 PR 提交取消旧 PR 扩展运行，main 的实际发布及发布后取证不被取消。

合并 main 后，核心门禁重新验证实际合并结果。成功准入测试版后，独立工作流校验原始
封存产物并运行完整扩展。PR 的相关结果不写线上验证记录，不能代替该候选发布后的完整
结果；相关 smoke 构建与 main 原始产物均不能代替真实设备验收。

结果记录步骤只表示状态是否成功写入；测试失败由原 visual/smoke job 保持工作流失败，
不在记录成功后再次主动退出失败。定位实例与删除边界见
[合并后失败与测试精简审计](ci-failure-audit-2026-10-28.md)。

准入成功后记录 `running`，扩展 job 完成后记录 success/failure/cancelled；结果附到该
build_id 和已准入 manifest digest。独立工作流先验证原 CI 的指定 attempt 确实成功准入
测试版，按 artifact ID 固定原始构建；完成后写入的 digest 必须与已准入产物一致。
若原 artifact 因重跑或过期不可用，扩展检查失败并显示不可用，不另行重建。产品后台仅
显示当前测试版对应的最近记录及 Actions
链接。该记录只由通过所选 `verify` 并成功准入测试版的工作流写入，因此可显示发布前
所选 CI 检查已通过；这不是对未选中的检查宣称通过。旧版本、记录丢失和运行超过一小时
未完成时显示暂无结果或不可用，不能当作通过。
由于写入异常或工作流取消可能使最后一次记录滞后，页面标注更新时间，
调查时应查看对应 Actions；扩展检查不改变自动发布测试版，也不代替人工确认。
稳定版提升不重新运行 CI，后台展示属于提示，不增加提升硬门禁；保留原有权限、
并发版本校验与 stable/candidate 兼容证明。检查失败由维护者调查，数据、权限或核心
流程问题应停止提升并处理测试版；修复测试或产品后重新运行对应版本的验证。

## 范围选择

不使用顶层 `paths-ignore`，避免 required check 长期 pending。PR 比较当前合并提交与 base 的共同祖先；push 比较事件 `before` 到当前提交，包含一次 push 的所有提交。禁用 rename 检测以同时检查新旧路径，NUL 分隔支持特殊文件名，不受 GitHub 顶层过滤的 300 文件限制。

| 改动 | 选中的检查（非文档改动始终 lint/typecheck） |
| --- | --- |
| `README.md`、`CONTEXT.md`、`AGENTS.md`、`docs/**/*.md` | diff whitespace |
| `docs/operations/` 内 PNG/JPEG/WebP、子目录 `evidence.json` | 同上；这些审查证据不被应用或构建读取 |
| 客户端生产代码（下列展示叶子模块除外） | 客户端、核心视觉、构建、加载预算、核心真实存储 smoke；其余浏览器覆盖在测试版后运行 |
| 仅 drive-settings-dialog / drive-header / upload-fab（可混合文档） | 客户端、library 视觉组、构建、入口/离线存储 smoke；不运行加载预算 |
| PWA 入口/导航/更新提示、app、auth/offline/platform 生产代码 | 客户端路径加真实 PWA 双版本交接 |
| Worker 生产代码 | Worker、构建、真实存储 smoke |
| 共享运行时代码 | 客户端、Worker、视觉、构建、加载预算、smoke |
| 客户端/Worker 测试 | 对应测试，不构建、不部署 |
| D1 migration | Worker、迁移、构建、smoke |
| 视觉测试文件、视觉 setup | 视觉测试，不构建、不部署 |
| 共享浏览器 fixture 代码 | 视觉、构建、加载预算、smoke |
| 常规生产工作流 `.github/workflows/ci.yml` | 完整验证；main push 选择部署，仍受发布开关限制 |
| 依赖、构建配置或未知路径 | 完整验证 |

多个路径取检查的并集。未知事件、缺失历史、空 diff、不可识别文件均回退完整验证。文档中的 JS、未知 JSON、运行时图片仍不属于轻量白名单。如果将来运行时或构建开始消费审查证据，必须先更新分类器。

共享或未知验证脚本保守运行全部验证，但不自动部署。生产客户端、Worker、共享代码、静态资源、migration 和常规生产工作流 `ci.yml` 的 main push 选择部署；是否实际执行还受上述通道桥接冻结限制。其他 CI 工作流、测试和验证脚本本身不触发部署。`ci.yml` 的注释修改也按同一文件级规则验证发布。完整规则以 `scripts/ci-scope.mjs` 为准。精确模块、消费者和 library 测试组见 [#174 审计](test-audit-174.md#模块与-ci-选择)。仅全部改动都属于展示叶子模块或文档时才收窄；混合其他路径回到 all。选择器自身变动执行完整验证。

## 测试的职责

历史矩阵精简及 CI 瓶颈判断见 [2026-10-10 审查](test-value-audit-2026-10-10.md)。此前测试价值边界与逐文件判断见 [2026-09-09 审查](test-value-audit-2026-09-09.md)。常规 CI 保护应用自己的行为和平台集成：原生触摸能滚动、笔记不漂移、离线与权限正确；不验证浏览器惯性曲线、营销布局左右顺序或固定装饰间距。精确时间只用于应用自己的截止期限、过期/重试规则或可控的逻辑时钟。加载脚本保留各阶段测量、身份校验和粗粒度预算，移除单次缓存返回 200ms 与重开必须快于冷开的判断；缓存复用与返回不等网络由受控挂起响应的功能测试保护。

新增测试应说明它阻止的用户损失、现有覆盖的缺口以及最低成本的可靠验证层。诊断期间的对照实验不自动转为永久门禁；删除或合并时记录保留的风险覆盖。布局断言优先检查可达、遮挡、溢出和触控区域，不把当前排版实现固化成产品规则。

测试是否保留，以可观察错误及独立覆盖为标准，不以 TDD 来源、用例数量或覆盖率百分比为标准。清理结论与保留风险见 [测试审查记录](test-audit-2026-09-06.md)。

2026-10-23 后续清理删除五个只比较退役 player/native tarball 的历史差分测试；
历史制品与源码归档保留。当前包行为、release-artifact、迁移和兼容检查继续运行，
`packages/player/test/native-source-distribution.test.mjs` 保护当前安装包 peer、源码摘要、
不可变输出，并核对实际发布的 license/notice 原字节。
浏览器 retention 每组保留三次更新，足以跨过 current/rollback/candidate 回收边界；
纯策略层的二十次循环保留。缓存数量上限、真实 BFCache、跨窗否决、草稿与 lazy chunk 断言未放宽。
关闭回收的临时错误注入在第三个候选时仍会失败，避免以减少次数制造空转门禁。

### 体验笔记与练习谱的独立场景

`preview-notes-smoke` 按访客登录/PDF、连接提示变化、已登录 XML、已登录音频、
无 experience 参数的直接链接分为五项；每项独立 browser context、IndexedDB、请求/错误记录和失败证据。
保留实际登录的身份转换，明确断言访客笔记不会出现在已登录体验中；每项仍执行真实 PDF
落笔、刷新后可见、云端仅有不可编辑共享层，以及无笔记/个人层写请求、无页面错误的验证。

`musicxml-startup` 保留四项独立持久化 profile。`prepared-reopen` 在首次网络准备期间切换 PDF，
返回练习谱后复用这次准备生成的缓存。刷新后的本地原文和目录边界、本地读取超时后原事务恢复并自动保存、
普通音频各自从独立 profile 开始。每次 MusicXML 打开都验证真实音符、一次 MIDI 生成、一次新授权及原文请求次数。
普通音频从全新 profile 打开，仍禁止加载 XML 引擎/音色资源。两文件只共享本引擎只读后端种子数据
和正常登录所得 cookie，不共享本机数据。保留每引擎原有 180 秒总预算、两种引擎和原等待上限。

失败证据分别位于 `preview-notes/<engine>-<scenario>/` 与
`musicxml-startup/<engine>-<scenario>/`。用 Node 原生完整名称过滤可单独运行，例如：

```sh
# 先准备与 smoke 一样的生产构建；以下过滤只用于本地定位，CI 默认全量运行。
SAME_PAGE_RELEASE_CHANNELS=1 npm run build
node --test --test-name-pattern='^webkit: MusicXML startup local-directory-boundary$' browser-tests/musicxml-startup.test.mjs
node --test --test-name-pattern='^chromium: preview notes stay local signed-in-direct-link$' browser-tests/preview-notes-smoke.test.mjs
```

「我的」页的应用设置、云盘内身份及权限链接合同集中到 `personal-settings-links.test.tsx`。
浏览器用例 `workspace-tabs.test.mjs` 检查底栏页面切换、当前云盘范围、乐谱位置恢复和视唱挑战入口；
相关用例继续覆盖关于页/首页跳转、云盘选择器焦点和窄屏布局。
本批不改 PWA 更新/生命周期脚本、共享存储 fixture、浏览器分片或范围选择，避免改变 #564 的调查条件。

- `npm test`：Node 规则和 jsdom 组件。客户端纯逻辑文件用 `*.node.test.ts` 命名，由 `vitest.node.config.ts` 收集，不启动 DOM、React cleanup 或 IndexedDB setup。jsdom 使用单个 setup hook，先卸载 React 再清理 IndexedDB，保持逐用例数据库隔离。
- `npm run test:worker`：纯认证配置/安全逻辑在 Node，真实路由、D1、R2、权限与生命周期在 workerd。保留实际迁移初始化和隔离，不为省时间改成共享可变数据库。MSW 3、Vitest 5 与 Cloudflare 测试插件保持兼容的 peer 组合；Worker 集成测试关闭 `fsModuleCache`，避免 Workerd 读取宿主机的模块缓存路径。
- `npm run test:browser-ui`：Node 原生 global setup 只启动一个隔离 Vite dev 服务，每台最多两个文件并行。各测试仍独立拥有浏览器 context、IndexedDB、API route 和 fixture session；没有重试。直接 `node --test visual-report/<file>.test.mjs` 仍可独立启动服务。
- `npm run test:smoke`：必须先 build。与 CI 一样，每个分片最多并行两个文件，文件内按原顺序执行。每次 fixture 调用都独占监听端口、Vite 缓存目录和本地 workerd 的 D1/R2，验证生产 API、PDF 字节、下载、浏览器关闭重开后的离线副本、笔记并发和诊断提交；不改成 API mock。

视觉回归保留两种浏览器引擎、最窄视口、关键断点两侧、横竖屏、200% 文本、44px 点击目标和真实内容溢出断言。相同完整流程不重复遍历每个设备商品名；这些都是模拟视口，不代表实机验收。

### 键盘遮挡的分层

验证码与邀请码被遮挡会阻止认证或进入云盘；这些是交互可用性回归，jsdom 无法验证
真实布局及滚动结果。因此代表性路径保留为发布前浏览器门禁，详细布局组合使用同一套
场景实现，在测试版发布后执行，不删除断言或重复核心组。

| 阶段 | 文件与责任 |
| --- | --- |
| 发布前 `gate` | `auth-keyboard.test.mjs`：双引擎验证码可见、焦点/草稿、恢复与关闭键盘；保留 Chromium 原生视口缩放/平移，防止仅用模拟视口造成误判。 |
| 发布前 `gate`，也属 `library` | `join-keyboard.test.mjs`：双引擎主页与文件库加入入口；检查真实弹窗裁剪、草稿、键盘关闭、重开及原文件库位置恢复。 |
| 测试版发布后 `extended` | `join-keyboard-extended.test.mjs`：双引擎首次加入内联页、横屏连续视口高度变化；分别补充页面组合与内部滚动裁剪的边界覆盖。 |

加入场景共用 `join-keyboard-cases.mjs`，只按场景分组，避免两套测试实现漂移。
分类由 `scripts/browser-test-selection.mjs` 执行，选择器回归保护核心与扩展归属及分片完整性。
`join-keyboard-extended.test.mjs` 新增或修改时也自动在 PR 提前验证，仍保持非阻塞扩展属性。
此安排不改变真实 Worker 的邀请准入、权限和数据隔离检查。

自动化模拟键盘视口变化；原生 Chromium 缩放检查也不等同 iPhone 系统键盘。
iPhone Safari／主屏幕安装版的小屏输入、切去邮箱再返回、横竖屏和键盘收起仍需人工验收，
按[发布 runbook](production-release.md#人工验收脚本)记录设备与结果，不能用模拟通过代替实机通过。

### 核心机制的手动复查

核心逻辑变更或每月抽查时，选涉及的行。先用 Node 24 在一次性 worktree 运行 `npm ci` 和对应基线。无需生产凭据，不加入 PR 门禁。

| 机制 | 基线命令 | 复查边界 |
| --- | --- | --- |
| 离线笔记 | `npm run test:client -- annotations/sync.test.ts` | Dexie + fake-indexeddb，模拟网络。手工逐项放过重复、缺项或陌生回执，观察重开后的队列和版本。 |
| 权限 | `npm run test:worker:integration -- worker/admin-flow.test.ts worker/lifecycle-flow.test.ts` | 真实 Worker 路由和隔离 D1。分别把 adminAuthority 的会话有效期放宽一天、移除账号删除条件，检查 R2 写入期间到期和恢复登录。 |
| 删除与引用 | `npm run test:worker:integration -- worker/attachments-flow.test.ts` | 隔离 R2 和 D1。单独漏查 score_attachment_files 引用，确认在用附件仍可读取的断言能失败。 |
| 缓存 | `npm run test:unit -- drive-library-cache` 和 `npm run test:client -- reader-document-cache` | 目录隔离和 PDF 引用释放。内存模型与模拟加载无法验证真机内存回收。 |
| 应用版本 | `npm run test:unit -- release-permission` | 通道切换、过期和离线许可。Cache 替身无法验证真实浏览器升级。 |

[缓存属性测试](https://github.com/clydian/same-page/pull/1338)用 fast-check 5.0.1，目录 seed 1337（48 轮），PDF seed 2026（16 轮）。在同一版本的 `fc.assert` 参数中填失败报告的 `seed`、`path` 和 `endOnFailure: true`，重跑对应命令。
[离线笔记矩阵](https://github.com/clydian/same-page/pull/1343)固定枚举，可追加 `-t 'duplicate, edit=true'`，无需随机种子。复查历史结果时，分别检出缓存 `6a0fe49d`、笔记与引用及版本许可 `3c7730a6`。

下例按范围自动变异。先核对行号仍对应 PDF 释放和版本许可逻辑，分别保存报告。只在临时目录运行，勿提交配置、故障或报告。

```bash
tools=$(mktemp -d)
npm install --prefix "$tools" --ignore-scripts --no-audit @stryker-mutator/core@10.3.0 @stryker-mutator/vitest-runner@10.3.0 vitest@5.1.2
sed 's@src/client/\*\*/\*.test.{ts,tsx}@src/client/reader/reader-document-cache.test.ts@' vitest.client.config.ts > vitest.pdf.config.ts
review_mutations() {
  printf '{"plugins":["%s/node_modules/@stryker-mutator/vitest-runner/dist/src/index.js"],"testRunner":"vitest","vitest":{"configFile":"vitest.%s.config.ts"},"mutate":%s,"concurrency":2,"reporters":["clear-text","json"],"coverageAnalysis":"perTest","timeoutMS":%s}\n' "$tools" "$1" "$2" "$3" > stryker.conf.json
  "$tools/node_modules/.bin/stryker" run && cp reports/mutation/mutation.json "$tools/$4.json"
}
review_mutations node '["src/client/score-library/drive-library-cache.ts"]' 5000 library
review_mutations pdf '["src/client/reader/reader-document-cache.ts:125-145","src/client/reader/reader-document-cache.ts:213-224"]' 8000 pdf
review_mutations node '["service-worker/release-permission.ts:48-63"]' 5000 release
```

前后固定业务代码、依赖和测试范围，自动变异按位置、算子和替换内容配对，不复用增量缓存。手工故障每次只注入一项，复跑后还原，单独列样本。分别记录检出、存活、无覆盖、超时和编译错误，只有目标断言失败才算检出。保留无法证明等价的存活项，检查原有检出是否丢失，不外推全仓。

## 产物与发布

PWA 测试在 Chromium/WebKit 验证首页动画的按需缓存和静态离线兜底；构建审计限制应用壳预缓存为 20 MiB，并检查 PDF 和播放引擎的离线依赖。预算、缓存生命周期与回归职责见 [预缓存说明](pwa-precache.md)。

构建时，`scripts/client-script-budget.ts` 沿静态导入关系去重统计未压缩 JS。应用入口上限为 1,330,000 字节，含节拍器路由的总上限为 1,370,000 字节。两条路径都禁止直接或间接加载 MusicXML 引擎。引擎仍随应用离线缓存，打开练习谱时才执行。

本地控制台的 `window.__SAME_PAGE_DIAGNOSTICS__.experience()` 可查看当前文档的 LCP、INP（毫秒）、CLS（无单位）和最近 100 次操作耗时（毫秒）。未采到的指标留空。操作包括节拍器启动到首次节拍回调、翻页请求或滑动松手到目标页就绪并获准切换、落笔和阅读器恢复可见到下一帧回调。帧回调发生在绘制前，不能代表像素已经显示或用户已经听到声音。记录只保存在内存中，不上传。打开乐谱的冷启动和再次打开耗时仍通过 `loadingPerformance()` 查看。

platform 的 PWA 测试构建 `pwa-e2e-first`、`pwa-e2e-second` 并验证真实 Service Worker 交接。build 独立构建真实源码；platform 测量加载预算前移除合成 dist、下载并校验真实构建包。smoke 使用同份包，与 PWA/加载检查并行；合成版本不得发布。`npm run test:loading-performance` 单独执行时仍先 build。

需要构建或 smoke 的运行（包括 PR）封存并上传 `release-<SHA>`；各 smoke 分片下载同次运行的包，提取后先校验 SHA256 清单与源码 SHA，再启动浏览器。PR 包只供本次验证，deploy 只允许需要部署的 main push 或上述 main 手动补发，并等待 checks、全部 visual/smoke 分片及 build/platform 的汇总 `verify` 成功。部署下载同次运行的产物，校验 SHA256 清单，直接发布而不重建。产物保留 14 天；过期需重新验证生成。visual/smoke 各分片使用独立 artifact 名称，platform 也保留 `artifacts/verification/` 的已有合成证据，失败时也上传，不能放入生产会话或私人内容。

build 固定 `SAME_PAGE_RELEASE_CHANNELS=1`，产物使用 `/_releases/<SHA>/` 并包含通道选择能力。
这与 Worker runtime `RELEASE_CHANNELS_ENABLED` 分开控制；不能因为需要准备通道包就开启生产路由，
也不能在重试时重建同一 SHA。首次手动流程从成功 main CI 下载两个原始 ZIP：桥接版本和明确支持的
旧生产基线。无生产 secrets 的 validate job 核对完整 CI、artifact 归属、摘要与封存身份，并运行两份
实际 storage probe 的 Chromium/WebKit 转换矩阵。production job 在既有生产锁内再次校验，
以原字节完成归档、上传、runtime=false 部署、线上验收及 stable/beta 同版本初始化。
该 workflow 只有 prepare，不提供 enable 入口；实机验收前保持普通 main 部署冻结。

`npm run check` 运行所有常规检查；`npm run check:full` 再包含 PWA 更新及加载预算，是本地验证超集。生产身份、准入与锁见 [交付契约](delivery-contract.md) 和 [发布流程](production-release.md)。

## 浏览器分片

`scripts/run-browser-tests.mjs` 自动扫描文件，通过分类器及变更计划选择 all/library/gate/extended/related 范围。visual 使用 Node 原生 `--test-shard=index/count` 按文件分片。smoke 按历史文件耗时均衡负载，每个核心分片的测试步骤限时六分钟。新文件自动加入核心范围，library 使用按消费者审计的名单。非法参数、缺失 library 文件或文件数少于分片数都会失败。

各 runner 使用相同源码和候选文件列表。分片检查使用仓库实际清单，验证分片并集完整、互不重复且覆盖新增文件。
依赖生产资源的外观、退出练习、播放准备与练习焦点检查随 smoke 读取该工作流验封后的构建，
保留各自的预览进程与会话。播放加载失败恢复还要求资源带版本前缀，本地可用
`SAME_PAGE_RELEASE_CHANNELS=1 npm run build` 一次准备好全部用例。

本地不传分片时仍运行完整范围。可单独运行：

```bash
node scripts/run-browser-tests.mjs visual all 1/4
node scripts/run-browser-tests.mjs smoke library 1/2
# 给定 CI 规范化后的比较 SHA：必跑核心／相关扩展。无相关用例时 related 明确空跑退出。
node scripts/run-browser-tests.mjs visual gate 1/2 "$TEST_BASE"
node scripts/run-browser-tests.mjs visual related 1/1 "$TEST_BASE"
```

### 缩短核心检查的等待时间

从 Actions 运行创建到 `verify` 完成计时。单列起跑与上下游 job 之间的排队和调度间隔。
构建后并行的 smoke 取最后完成的一片，与 visual、checks、backend、platform 的完成时间比较。
扩展工作流、main 上的部署和发布后验证另计。

- 带发布通道的 storage fixture 完成真实迁移后，直接用同一套本地绑定写入预览目录和封存清单，
  不再另起两个 Wrangler CLI。退出绑定后 Vite 才打开这份存储。独立视觉与性能预览各自建库，
  双版本验证仍由专用种子选择版本。
- 临时工作区首次构建播放器并复制源码，每个版本照常执行 `build:artifacts`。
  仅去掉临时副本内不生成文件的项目类型检查。必需的 `checks` 和正式 `npm run build` 仍会执行它。
- `read-transport.test.ts` 用受控时钟和独立响应覆盖断网、响应头超时、慢速持续下载和 502 切线。
  `resilient-update` 不再为这四项在两种引擎重复安装测试壳。Chromium 和 WebKit 仍验证流中断、
  停滞取消、无凭据切线、CORS、完整性、保留可用旧壳和恢复更新。
- 首调格式、密度和声部的详细组合只在 Chromium 窄屏验证。双引擎继续验证播放提示、偏好恢复和
  重新加载谱行。节拍器异常拍速由 `metronome.node.test.ts` 判断，浏览器保留离线播放、
  测速应用和点击目标稳定性。清除旧验收用的固定成功截图，保留失败取证。
- 价格与政策仍在两个引擎、两种语言检查购买条件和入口。中文页面各加载一次，原页切换四种宽度检查溢出。
  工作区在 iPad 视口内实际旋转，检查工具可见且可点击。保留最窄手机和触控手势检查。
- 两种引擎使用实际跨域附件会话核对主机 Cookie 和连接面板。都保留拒绝访问、隐藏响应头、版本冲突和
  媒体分段读取。额外的真实挂起超时只跑 Chromium，离线资格和超时消息由 `musicxml-source.test.ts` 补齐。
- 两种引擎仍播放多曲谱并跨曲循环。24 曲的远距离跳转使用 Chromium。注入的 iPhone 音频会话能力
  分配给 WebKit，无此能力时的兼容提示使用 Chromium。删除旧验收截图，保留失败证据和首声测量。

## 本地浏览器检查

本地首次运行浏览器测试前安装两个引擎；本地 Linux 可加 `--with-deps` 安装系统依赖：

```bash
npx playwright install chromium webkit
```

CI 的 visual、smoke、platform、常规发布、扩展浏览器检查及稳定性实验使用与锁文件同版、固定 digest 的官方
Playwright Noble 容器，保留 Node 24；不在测试 job 临时执行 apt 或下载浏览器。
1.66.1 镜像没有预装 Python。浏览器任务用 `actions/setup-python` 准备 Python 3.12，供失败时脱敏追踪文件。
安装 npm 依赖后执行 `.github/scripts/verify-browsers.mjs`，核对版本、Python 取证依赖和
两引擎真实启动。Playwright 升级须同步更新 `ci.yml`、`browser-extended.yml` 与 `browser-stability.yml` 的全部
镜像版本和 digest。原始失败、取舍与验证边界见 [环境准备记录](browser-test-stability.md#ci-环境准备--391-与-2026-10-22-后续修复)。

发布容器在 checkout 后、准入前，将当前 `$GITHUB_WORKSPACE` 精确登记到作业 HOME 的
Git `safe.directory`；checkout 自身的登记只存在于它的临时 HOME，不能供后续发布脚本使用。
`test:ci` 通过真实 Git 所有权检查和发布准入 CLI 验证此边界，其他目录仍保持不受信。

完整检查会启动
本地 workerd/Vite、临时 D1 和浏览器，并多次构建；不需要生产凭据，不操作生产数据。
`check:full` 不应与其他构建命令在同一工作目录并行运行。

```bash
npm run test:browser-ui
```

浏览器布局与交互测试继续存放于 `visual-report/`，内部 runner 和 CI job 仍使用 `visual`
标识。该目录不再生成供人工审阅的整套截图与 HTML 报告。共享请求数据由
`visual-report/fixtures.mjs` 提供；未知 `/api/*` 请求返回 404，避免访问实际业务数据，
由 `visual-report/fixtures.test.mjs` 保留回归保护。测试按需保存的截图与失败证据仍然保留。

UI 改动可按涉及的页面临时截图检查。模拟视口不证明 Safari 工具栏、虚拟键盘、PWA
全屏、安全区或 Apple Pencil 的实机表现，设备验收见
[发布 runbook](production-release.md#人工验收脚本)。

## 安装与性能评估

Node 使用 lockfile 和 npm 下载缓存，安装命令为 `npm ci --prefer-offline --no-audit --no-fund`。不缓存可变测试数据库，不复用未经本次验证的发布产物。

2026-09-06 两次成功 PR 的 verify 用时 740 秒、640 秒，视觉分别 229/206 秒、storage smoke 100/90 秒、依赖安装 18/13 秒。当时瓶颈是串行关键路径、重复浏览器启动与错误范围放大，不能继续把提速主要归因于 npm 缓存。修改后的真实 Actions 数据与本地验证边界记录在测试审查记录及 [#174 后续审计](test-audit-174.md) 中。

参考：[GitHub jobs 与依赖](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-jobs)、[依赖缓存](https://docs.github.com/en/actions/concepts/workflows-and-actions/dependency-caching)、[Node 24 全局测试 setup](https://nodejs.org/docs/latest-v24.x/api/test.html#global-setup-and-teardown)、[Vitest 并行](https://v4.vitest.dev/guide/parallelism)。
