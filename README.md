# MusicXML 引擎试听

- current 为合谱的 loadMusicXml、声道分配、钢琴修正与 1.8.4-samepage.34。official 为官方 alphaTab 1.9.0 直接导入。两者均在本地用对应版本 AlphaSynth 合成，读取同一 SONiVOX SF2，1×、无节拍器。输出 44.1 kHz 立体声，按相同设置转为 192 kbps MP3，不做响度归一化。
- repeat 为本次自制的四声部样谱。仅独奏 Alto，6 秒起的首遍留空是听辨点。其他三组全声部。satb 和 piano 取自 [CC0 对照](https://github.com/clydian/same-page/blob/59e124b0/browser-tests/opus-playback.test.mjs#L126)，key 是[同键合成单音](https://github.com/clydian/same-page/blob/59e124b0/packages/player/test/piano-shared-attacks.test.mjs#L7)。
- 同宽图为各引擎 ScoreRenderer 的 SVG，宽 1050 px。长谱只截第一行。未采用产品外层控件与标号。
- JSON 为完整乐谱的 MIDI 摘录。bars 每行依次为原小节索引、开始 tick、结束 tick、速度事件数组。notes 每行依次为声部索引、tick、MIDI 音高、力度、on 或 off。每四分音符 960 tick。未列控制器及其余事件。
