# alphaTab 1.9

根项目固定 npm 官方 `@coderline/alphatab` 和 `@coderline/alphatab-vite` 的相同版本，player 固定相同 peer。Node 24 下运行 `npm ci`，使用 `--ignore-scripts` 时另执行 `npm run build:player`。不再构建或安装独立 fork。插件负责 Worker、Worklet 和资源，Vite 拆出一份共享核心。playbackAssets 将 Worker 入口限制在 `/app/` 作用域内，由 service worker 映射入口及其相对导入的核心到同一份发布资源。普通曲库页不应执行引擎。

[兼容补丁](../../packages/player/alphatab.patch) 只覆盖 npm 的未压缩 ESM 核心和声明。构建脚本检查版本和补丁结果的 SHA-256，重复运行时跳过完全一致的文件。更新补丁后从干净安装开始，不能在上次产物上叠加。以下复现均使用仓库合成输入。

| 上游缺口 | 回归入口 |
| --- | --- |
| MusicXML 的 extend 延音横线、syllabic 音节连接及 print-object="no" 休止符。沿用 1.9 的歌词行和空拍，按声部与歌词行连接 | native-source-notation-playback 的 lyrics connect |
| forward / backup 的舍入余量被导入成全谱最短拍，普通小节也被迫独占一行。沿用 ModelUtils 的零值容差 | 同文件 fractional forward |
| 仅第二遍的音符提前发声、提示音、中途调号与谱号、波音默认音程、和弦断奏及震音时值 | player 的 native-source-notation-playback |
| #498 同起点多条分句线在原生单值端点处被覆盖，跨谱表匹配被过滤。保留编号、起止音及方向，待全部谱表就绪再关联，沿用原生曲线绘制 | native-source-notation-playback 的 numbered phrase slurs（长短线叠加、跨谱表、编号不符） |
| 文档顺序相反的跨声部延音和渲染序列化 | musicxml-crossvoice-ties |
| 无音高映射时误发音、括号降低力度 | unpitched-playback、musicxml-notehead-parentheses |
| 同一拍两条演唱指令只保留末条 | 浏览器 musicxml-playback |
| 密集索引丢失源声部编号、同轨多个钢琴被合并 | offbeat-wedge-stop、piano-shared-attacks、sight-singing.node |
| 从连线中间开始练习时起始渲染器为空 | sight-singing.node 的 incoming ties |
| 复合拍次重音、预备拍期间跟谱提前、暂停后重启 | rhythm-audio、sight-singing.node、浏览器 practice-rhythm |
| 暂停时尚在加载的 Worklet 随后仍会连接。每次播放独立取消加载，延迟完成不能启动音源 | 浏览器 musicxml-audio-startup 的 pause、end、back |
| 先读完乐谱、后收到合成器 ready 时重复生成 MIDI | 浏览器 musicxml-startup 的 prepared-reopen |
| 人声滑入滑出符号和逐音滑音。原生 PerNotePitchBend 以声道和音高为键，会影响同键齐唱。保留原生 NoteBendEvent 和传输格式，在空闲槽区分发音，仅 GM 52–54 响应 | native-source-notation-playback 的 tied vocal attack、rhythm-audio 的 vocal slides |
| 七种实时键盘音色共享已有 SoundFont 与 Worklet | 浏览器 piano |

上游 [开发版 MusicXmlImporter](https://github.com/CoderLine/alphaTab/blob/47970fd0bd98333534a68df925ff1d5826b358d7/packages/alphatab/src/importer/MusicXmlImporter.ts#L4373) 已实现新歌词模型及隐藏休止符。稳定版覆盖后移除 lyricConnectors 的导入、复制、序列化和绘制，以及休止符 isEmpty 赋值。浮点空拍独立核验，保留真实间隔。

升级时一起更新根依赖、peer、版本校验和 lockfile。按上表逐项在新上游移除对应 hunk 和声明，运行 `npm run test:player`、`npm run test:unit` 及对应入口。若上游未覆盖，重新对比干净 npm 包生成 LF 统一差异并更新 patch-alphatab.mjs 的输出 SHA-256。移除最后一项后删除补丁和应用步骤。保留按声部分配、同键、力度与练习等产品逻辑。不要复制整个上游项目。

## MPL 2.0

`npm run copy:native-source` 生成按 npm 上游 gitHead 和归档 SHA-256 寻址的源码、声明、差异、许可和声明头。升级时同步更新上游 gitHead 和 .gitignore 的生成路径。旧版 public/third-party/alphatab 快照供历史版本使用，不能覆盖。源包按需提供，不进入离线预缓存。上游署名继续保留。
