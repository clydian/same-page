# 合谱 MusicXML 迁移对照

下载 compare.html 后用浏览器打开即可离线查看七组对照图和十四段试听。图上为 A，图下为 B。谱面渲染宽度均为 1050 px，反复样例截取第一行。

- current 是 1.8.4-samepage.34，official 是 1.9.0 加本次兼容补丁。两边均经过合谱 loadMusicXml、assignPlaybackChannels、MidiFileGenerator（applyTranspositionPitches=false）和 preparePianoPlaybackMidi。
- 通过 AlphaSynth 内存输出合成，同一 SONiVOX，44.1 kHz 双声道，1× 原速，无节拍器。repeat 单听 Alto，其他全部声部。MP3 为 192 kbps。summary.json 列出编码前 float32 PCM 的 SHA-256，顺序为 A、B。
- 每组 JSON 记录 bars 里的源小节下标、起止 tick 和速度事件，notes 里的轨道、tick、音高、力度和开关。包含静音轨道。未列控制器、弯音及旧引擎专用滑音事件。相同音符表不能保证输出相同。
- satb 和 piano 取自同仓库 opus-playback 的 CC0 样谱。key、flat、trill 来自 piano-shared-attacks、native-source-pitch-spelling 和 native-source-notation-playback 的合成例子。repeat 是原创 13 小节排练样例，slide 是单个 A4 的演示。均无真人录音或私人乐谱。
- 乐谱由 alphaTab.net 渲染。此分支仅存放审查材料，未加入产品包。
