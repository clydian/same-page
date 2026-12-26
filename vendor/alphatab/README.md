# Same Page alphaTab 维护

日常开发直接使用根 `package.json` 指定的 `vendor/` 原生包，不编译原生引擎，不需要 Chorus 或其他私有仓库。播放器源码在 `packages/player`。

`@coderline/alphatab-vite` 固定为 1.8.4。插件 1.9.0 无法识别当前定制引擎的 `alphaTabUrl`，导致离线清单缺少 Worker 和 AudioWorklet 的共享入口。升级时一并核对引擎和插件版本，并运行 `npm run build` 验证离线清单。

## 修改并重建

- `SOURCE-MANIFEST.json` 记录迁入基线：公开上游 `022a45c8e42370f9e12e68949d11eada370da83d`、原修改源提交、树及文件校验值。它是历史基线，不是后续编辑文件的校验清单。
- `changes.patch` 从该公开上游恢复完整修改树（包括新增、删除及二进制变更）。
- `modified-source/` 保存完整修改文件、原生测试及其测试输入，作为本仓库可直接编辑的覆盖层。新增修改文件按上游相对路径放入此目录；需要删除文件时同步调整补丁。

使用 Node 24，修改 `modified-source/` 后，在仓库根目录执行：

```sh
npm run build:native -- --version 1.8.4-samepage.24 --output /tmp/same-page-native-24
```

命令从固定公开上游建立独立临时 Git checkout，应用补丁和当前覆盖层，提交源码快照，再构建并打包。它只访问公开 alphaTab 和 npm，不访问 Chorus。输出目录必须为空，临时 checkout 保留供检查和原生测试；路径打印在输出中。运行 checkout 内与修改相关的原生测试，再运行完整原生测试。打包成功不代表测试通过。

输出包括固定原生制品、完整修改源码档案、许可证和 `native-package-manifest.json`。构建时间与本地 Git 元数据会影响制品字节，不承诺逐字节可重现。迁入基线的源码树可以与 `SOURCE-MANIFEST.json` 的 `sourceTree` 核对。

确认验证通过后，把新制品放入 `vendor/`，更新根 `package.json` 的原生依赖和 `packages/player/package.json` 的精确 peer，执行 `npm install` 更新 lockfile。运行 `npm run test:player`、产品 Node/客户端测试、生产构建和实际 Worker／播放／离线浏览器回归；涉及音符、速度或定位时核对实际 MIDI 和小节边界。

## 分发和兼容

`npm run build` 会调用本地 `packages/player/scripts/copy-native-source.mjs`，校验原生 peer 和源码档案完整性，将源码及许可证追加到 `public/third-party/alphatab/`。已公开快照不可替换或删除，旧 PWA 客户端使用的版本资源继续遵守现有保留策略。

迁入时保持当前原生 tgz 和字体／音色不变，不改变用户数据、存储格式、附件字节、鉴权或播放协议。MPL 许可证和原作者通知保留；源码 URL 中原有提交标识是追溯信息，不是远程运行依赖。

## samepage.16：同次开谱复用已生成的 MIDI

原生 API 每次收到新 Score 时只自动生成一次 MIDI；同一调用栈及 synth 晚到的 ready 不再重复生成或载入。当前 API 内保留带 `midiLoad` 修正的 MIDI、tick shift、同步点和移调信息，synth 就绪后仅接收当前有效结果。tick lookup 仍在开谱时立即建立，包括禁用播放器的场景。显式 `loadMidiForScore()` 继续强制重建；播放器模式变更会重新准备，结束销毁会释放该准备结果。这不是跨练习会话的可变播放器缓存。

受控覆盖层新增完整 `AlphaTabApiBase.ts`、`AlphaSynthWebWorkerApi.ts` 和 16 项实际 API／generator／wrapper／synth 回归，覆盖两种就绪顺序、自动模式、快速换谱、显式重建、MIDI 修正、同步点、移调与销毁后的迟到事件。Worker API 的 `loadedMidiInfo` 返回私有状态，修复上游 getter 自递归，保证尚未加载 MIDI 时订阅 `midiLoaded` 以及加载后的即时状态订阅都安全。钢琴共享击键修正仍使用公开 `midiLoad` 接口，候选钢琴谱所需的独立校正生成保持不变。

## samepage.17：合并双标与 MIDI 准备

此制品完整保留已合入的 samepage.15 同音符 accent／strong-accent 与 tenuto 共存，以及 samepage.16 的单次基础 MIDI 生成和 Worker MIDI 状态 getter 修复。生成的 Note JSON／clone 字段与源谱双标测试一并保留；没有选择旧制品覆盖新显示能力。版本只更新本地固定原生依赖、精确 peer 和源码分发身份，历史 `.15`、`.16` 包与公开源码快照保留。

## samepage.18：整合 main 的括号音头修复

保留 main `c015021e` 发布的 native16 制品与全部音头源码，同时保留本 PR 的 MIDI 生命周期修复。上文 samepage.16 的 MIDI 说明指本 PR 历史候选，不能用来标识 main 的正式 native16；历史公开源码快照不变。当前组合制品为 native18。


## samepage.19：练习节拍与跳转预备拍 · #575

原生 synth 按分母拍打高／低木鱼拍声，首拍重音、复拍子三拍分组次重音。MIDI 每个小节写入拍号元数据，使弱起和反复后的拍点重置在真实小节边界；小节内变速按同一时间轴重新计算拍点。
预备拍读取寻址目标（含边界同刻的拍号与速度），暂停时重置预备序列并保留主音乐位置。`PositionChangedEventArgs` 新增预备拍次、总拍数、序号与完成标记；Worker 原样传递，谱面游标不跟随预备的独立 tick。会话据序号隔离连续寻址的旧回调。
新增 `PracticeRhythm` 实际 sequencer/synth 回归；更新 MIDI 装饰音测试对重复小节元数据的处理及变更拍声的 PCM 参考。完整原生测试与未修改基线均有同样的 64 个既有基线失败，当前 1860 项通过（基线 1857），无新增失败。相关 68 项音频测试全部通过。

## samepage.20：休止符位置历史控制（被 samepage.22 修正取代）· #559

MusicXML `<rest>` 的完整 `display-step`／`display-octave` 通过 `Beat.restDisplayStep` 保留为显示用自然音级坐标（C0=0、E4=30）。按 [W3C display-step 定义](https://www.w3.org/2021/06/musicxml40/musicxml-reference/elements/display-step/) 原 native20 仅按谱号种类定位，遗漏了 clef-octave-change；该合同与相关完整性结论已由下节 native22 修正。percussion 谱号按普通 G4 treble 解释，不套用调号、发声移调或独立 octave-shift 方向。显式位置保留原休止和独立声部，不交给自动碰撞算法移位或合并；无位置、位置不完整或无效时沿用默认布局。

JSON／生成的 clone 传递可选显示字段；旧 JSON 缺字段时默认 null，旧客户端可忽略新字段。只改显示，不改音符、时值、力度、MIDI 或小节边界。11 种默认休止的 SVG 与 MIDI／位置 JSON 已和 native19 逐字节核对一致；原谱明确位置的休止会按源声明改变显示，不能把这种变化当默认布局回归。

完整原生测试为 **1885 通过、64 失败、1 跳过**。这 64 项与原候选失败名单逐名一致，仅移除了本次三项已解释的预期差异，包含 62 项既有视觉参考失败及两项 AlphaTex round-trip 来源元数据差异；不代表完整测试绿色。只更新了 `partwise-staff-change` 的两处源 D5 坐标快照及 `02b-Rests-PitchedRests`、`22d-Parenthesized-Noteheads` 两张经源文件和实际图核对的参考图，没有放宽比较器或全量接受 golden。最终制品仍需按上文流程通过实际播放器准备链、Worker 双布局和产品回归。

保留 native19 及更早固定制品、已公开源码档案与许可证；此次构建的旧控制产物也保留在独立目录，不以新包替换历史来源。旧20包及已公开源码档案保留，21留作独立琶音控制；本次休止修正使用新版本22，后续琶音集成计划23。

## samepage.22：休止符遵守当前时点的八度谱号 · #559

显式休止坐标同时使用 `getClefAt(beat.displayStart)` 与 `getClefOttavaAt(beat.displayStart)`，按八度谱号作 ±7／14 个自然音级的显示换算。G8下移谱号的中线是 B3，B4 应在其上方整八度；不能改 XML 坐标来补偿旧20的遗漏。percussion 始终按普通 G4 treble，不叠加 clef octave；instrument transpose 和独立 beat ottava 不参与休止定位。

初始 `clef-octave-change=2` 的枚举同时从误用的15mb改为15ma，与既有 timed 路径一致。修正该显示谱号枚举也会纠正此特殊输入的音头显示八度；输入音符 realValue、播放事件和时序不变。模型、JSON字段与旧默认休止路径不变。

当前源码定向休止测试50通过、1个外部谱probe跳过，覆盖 G/F ±1/2八度、两布局、时点变更、percussion、独立transpose/ottava、旧JSON/clone及MIDI。旧20的1885/64/1是历史控制结果，不能当成22的全套结果；新22固定制品、完整原生与产品/Worker门槛由后续构建验证补齐，不在源码测试阶段宣称完成。

最终native22制品源提交 `a320a5478087ba88f4940ac2faaaf2eb4d0638a3`，包SHA256 `ed80b5cf6bac013604aaf33b755c826be3811232987895486f02badaf42f1537`。完整原生1910通过、64失败、1跳过，失败逐名精确等于native20已知64项，无新增；不称全套绿色。最终安装包player356、产品typecheck和生产构建通过，真实Chrome renderer Worker分页/横向均完成110小节、333字段传输，无Worker错误；v28全曲8456MIDI事件和110边界均精确等于native19的r10准备结果。全曲源谱验收与耳听不由这些工程门槛替代，最终head CI/部署另行确认。

## samepage.23：钢琴MusicXML逐音琶奏与跨谱表共享线

保留native22全部休止位置和谱号八度修正。MusicXML每个明确标记的音头通过SourceArpeggio模型/JSON/clone保留number、direction、unbroken；同part、同起点、同number的非拨弦/非打击乐成员分组，默认由低到高，无箭头不擅自画箭头。只明确标记一个音头不会擅自扩到全和弦。跨谱表的共同线按可见成员高度绘制，隐藏音头不决定可见线端点；unbroken=no可分开线，但共享播放组。

播放默认总展开跨度为min(最短成员拍时长/不同音高数,四分音符tick/4)，并受每个发声尾点限制；是产品短琶奏解释，不是MusicXML或原谱给定毫秒。共用同音高头同刻起音，延音续头/非演奏cue不新起音，所有原音尾和小节边界保持。只后移相应noteOn与中性per-note bend reset，不影响旧拨弦brush。

最终制品源提交`72e2fdee21e71190f75131f5de68b64acfd9779c`，包SHA256`8a98b721ae2bd88a957bf9e16371f45e552365c3b7c8ac22f47c892a4d6d1d6e`。完整原生1955通过、64失败、1外部probe跳过；64失败逐名等于native22/20已知集合，无新增，没有放宽比较器或直接从新输出接受期望。最终player356、typecheck和生产构建通过。实际110小节五轨谱27个成员/7组：完整8456MIDI事件仅20个起音及其20个中性reset时间改变，所有音尾/其余字段和110小节边界精确保护。235.217秒完整离线PCM有限、连续，无整秒静音块，零设备play/addSamples；不当作耳听验收。真实Worker双布局及最终head CI/部署见verification记录。旧19/20/22及已公开源码档案保持。

## samepage.24：无声音映射的念白保持静音 · #647

MusicXML `unpitched` 只有在所用乐器声明了有效 `midi-unpitched`（1–128）时才产生声音；未指定 note/instrument 时沿用该 part 的默认乐器。无映射的念白保留原符头、歌词、节拍和定位，通过既有 articulation 的 `outputMidiNumber=-1` 内部哨兵在 MIDI 生成前跳过，不增加用户数据字段或修改附件。明确映射到 MIDI 0（MusicXML 值1）、其他打击乐和普通有音高 MIDI 0 继续播放。静音音符也不生成逐音 bend reset；JSON/clone 传递沿用已有 articulation 字段。历史固定制品和已公开源码档案保留。

## samepage.25：重排谱面显示 MusicXML falloff

MusicXML `<falloff/>` 随对应音头传递到渲染 Worker，在可见标准谱音头右侧绘制 SMuFL 短下滑记号并预留空间。它只表达谱面记号，回放沿用原始音高、节奏和音符事件。旧序列化数据缺省时不绘制。

## samepage.27：同声部跨谱表倚音符梁

同小节的完整 MusicXML 跨谱表倚音符梁按源顺序共享布局和回放位置，保留符梁层数与斜线。相邻谱表各一段、上谱表符干向下且下谱表向上的单层符梁直接横跨两谱表。同组等值且可放入主音前休止或留白的 `make-time` 使用源值。其他受支持的拍前及拍上倚音沿用既有时值规则。跨小节、不完整符梁和混合方向的多层符梁仍走既有路径。

## samepage.28：AudioWorklet 直接向合成 Worker 补样本

练习播放的补样请求、PCM、清空缓冲及已消费样本计数通过每次播放独立的消息端口传递。已验证 Chromium 主线程阻塞期间可继续补样，进度仍以实际消费的样本计数为准。实测 WebKit 的跨线程端口派送仍随主线程阻塞。播放编号防止迟到的端口接入下一次播放。端口转移失败时使用原转发路径。

## samepage.30：重排谱面显示 MusicXML scoop

MusicXML `<scoop/>` 随可见音头传给渲染 Worker。标准谱使用 Bravura 的滑入记号，在临时升降号和音头之间留出位置，并支持同一音头同时显示右侧的 `<falloff/>`。原 XML 音高、时值和生成的合成事件保持一致。

## samepage.31：MusicXML 人声滑入和滑落

MusicXML 的 `scoop` 和 `falloff` 在 SONiVOX 合唱和人声音色中分别于音头滑入、音尾滑落。音量、起止拍点和目标音高沿用原音符。演绎取两个半音，窗口最多为对应片段时值的三分之一或谱速下的 160 ms，随练习速度缩放。连音线连接的同音从首音读滑入、从末音读滑落。合成事件绑定一次发声，同声部同音高的其他音符也能保持其原音高。钢琴及其他音色沿用固定音高，标准 MIDI 文件继续使用原音符事件。
