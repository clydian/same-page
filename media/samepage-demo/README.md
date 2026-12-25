# 合谱宣传片

本分支 `media/samepage-demo-workflow` 只维护一个成片。固定使用录屏当天的产品源代码、[31 句定稿旁白](narration.srt)和两份私有输入。导出文件为 `SamePage.mp4`，720 × 1280，24 fps，4,686 帧，195.25 秒。不要合入主分支。

## 从干净检出复现

从私人 Library 取下列两份素材，放入仓库外同一目录。原始录屏按表中名称保存。可用 [SHA-256](inputs.sha256) 核对原文件。请勿把素材、录音、生成文件或访问凭证提交到仓库。

| 本地文件 | 用途 |
| --- | --- |
| `reference.mp4` | 25,626,806 字节的原始演示录屏，提供谱面、笔记、附件、片头片尾和功能原声 |
| `SamePage-Final-Assets.zip` | 定稿少年声旁白、已混好的开场第二句与视唱和回听，以及跟敲实录帧、时间戳、节拍器和触点采样、示例谱、过渡画面与成绩截图 |

参考环境为 Debian 13 x86_64，Python 3.12、FFmpeg 和 ffprobe 7.1.5（libx264、FFV1）、Noto Sans CJK 常规及粗体。输出目录预留 8 GB。以下命令从仓库根目录执行。先安装系统包 ffmpeg 和 fonts-noto-cjk。

```bash
D=media/samepage-demo
A="$HOME/SamePage-inputs"
python3 -m venv "$HOME/.venvs/samepage-film"
source "$HOME/.venvs/samepage-film/bin/activate"
python -m pip install -r "$D/requirements.txt"
bash "$D/render.sh" "$A" --check
bash "$D/render.sh" "$A" "$HOME/SamePage.mp4"
```

第二条 bash 命令独立校验输入和字体，在输出目录的临时子目录重建，完成检查后才交付。目标已存在会停止。无需网络、应用登录、现成成片或语音服务。不会扫描其他素材。缺文件或哈希不符时，请按表核对私有输入与工具链，勿直接修改校验值。

## 时间轴与画面

| 成片时间 | 画面及声音 |
| --- | --- |
| 00:00 | 品牌开场，集体排练到个人练习。功能总览底部在「来看看」处淡入新句 |
| 00:09.300 | 笔记共享。保留谱面、第四拍圈注、分层、权限与颜色 |
| 00:53.320 | 乐谱播放。首调与声部音量示范，静音只作口头提示 |
| 01:29.710 | 资料管理。保留范读原声、范唱及曲目说明，离线段停在文件库 |
| 02:11.460 | 个人练习。02:28 以「啊」试唱，第四拍低约半音，02:44 回听与钢琴对照。02:49 开始节奏练习，02:55.5 进入跟敲，03:01 显示 94.15 分，随后介绍分享与排名 |
| 03:10.583 | 片尾保留标语和二维码，口播「合谱，扫码了解更多吧！」 |

- `edit.py` 以源时间定义剪辑区间、切点和配音位置。先拼接原声，再混入旁白。三个立体声片段已经含底声，按 48 kHz 浮点采样直接替换。其余配音按编号读取 WAV，编号从 00 开始。
- `film.py` 和 `rhythm.py` 按固定帧号处理推拉、文件库和跟敲。从第 4056 帧（以零为起点）插入 324 帧，替换 131 帧。主画面来自私有录屏，无需重新操作账号或重新布置示例内容。
- `captions.py` 按源时间读取 `subtitles.json`。跟敲字幕和成绩画面由 `rhythm.py` 与实录合成。`intro.py` 按帧同步总览文字。`narration.srt` 记录成片口播时间，画面提示经过精简。
- `encode.sh` 在首个关键帧边界拼接片头与主体，写入六个章节和立体声。所有中间文件只在临时目录使用。

## 核验

默认检查混音、AAC、分辨率、帧数、时长、章节、40 MB 上限和全片解码。重新编码可能导致压缩像素和 MP4 哈希变化。若有私人定稿文件，可另外运行以下命令。第二个文件只用于验收，先用 [定稿指纹](output.sha256) 核验身份，再逐帧比较。要求平均 SSIM 大于 0.998，最低大于 0.98。

```bash
python "$D/verify.py" "$HOME/SamePage.mp4" "$A/approved.mp4"
```

## 需要补录跟敲时

仅此段提供自动实机录制。保留原定稿时直接执行上方的复现命令。其他镜头的原始操作依赖录屏中的演示数据，无法由该脚本自动重建。

使用 Node 24、系统 Chromium（/usr/bin/chromium），从仓库根目录运行。使用本地测试数据和临时账号，不访问生产用户数据。录屏目录 rec 必须尚不存在。

```bash
npm ci
npm run build
python -m zipfile -e "$A/SamePage-Final-Assets.zip" "$A/capture"
node media/samepage-demo/record.mjs "$A/capture/score.musicxml"
```

脚本载入《春日回响》男高音第 32–33 小节的示例谱。中文触屏视口 600 × 800，像素比 1.5，速度 96 BPM。预备四拍后按三连音、附点和切分模拟 13 次敲击，第 10 次略提前。记录页面帧、实际按键时间、声音调度及成绩弹窗。实时录制受机器延迟影响，分数可能变化。

检查 rec/result.png 和 rec/meta.json。需要试合成时，在素材副本中用本次 rec 目录替换同名目录，从副本内调用本分支的 rhythm.py，输出 practice.mkv 和 practice.raw（48 kHz 双声道 f32le）。补录不会自动替换定稿。
