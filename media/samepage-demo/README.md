# 合谱宣传片定稿

只维护 `media/samepage-demo-workflow`，不合入主分支。产品基底为录屏时的 `e5dbe11e47e1f86529f566a3723a48e2c484f42c`。定稿为 `Hepu.mp4`，720 × 1280、24 fps、4,722 帧、196.75 秒、19,516,655 字节，含 6 个章节。以 [SHA-256](output.sha256) 为验收标准。

## 从干净检出导出

从私人 ChatGPT Library 下载 **Hepu-Production.zip** 到仓库外，例如 `$HOME/Hepu-Production.zip`。[输入指纹](inputs.sha256) 唯一标识所需压缩包。保留原包，无需解压、其他录屏、成片或 Gemini 凭证。不要把私人素材放进 Git。预留 500 MB 临时空间。

参考环境为 Debian 13 x86_64、Python 3.12.14、ffmpeg 7:7.1.5-0+deb13u1、libx264-164 2:0.164.3108+git31e19f9-2+b1、fonts-noto-cjk 1:20240730+repack1-1。预先安装相应系统包。在本分支仓库根目录执行以下命令。

```bash
D=media/samepage-demo
A="$HOME/Hepu-Production.zip"
python3 -m venv "$HOME/.venvs/hepu-film"
source "$HOME/.venvs/hepu-film/bin/activate"
python -m pip install -r "$D/requirements.txt"
bash "$D/render.sh" "$A" --check
bash "$D/render.sh" "$A" "$HOME/Hepu.mp4"
```

安装依赖后可离线运行。脚本校验压缩包与字体，在临时目录用无声画面、独立混音和章节封装成片，恢复 AVC 编码器与码率元数据，校验文件指纹并完整解码后才写入目标。目标须在仓库外且不存在。复核已导出的文件可运行 `python "$D/verify.py" "$HOME/Hepu.mp4"`。若指纹不符，先核对工具链和输入，不要覆盖定稿指纹。不同编码器构建或 CPU 特性可能导致哈希不同。

## 需要调整画面时

同一套素材支持两种操作。默认命令复用定稿的 H.264 视频流 `picture.mp4`，重新编码音频并写入章节，以便逐字节还原签收文件。需要改画面时，使用以下命令从无声底片、截图和跟敲实录逐帧合成。此模式不读取 `picture.mp4`，会应用 `film.py` 的修改。

```bash
bash "$D/render.sh" "$A" "$HOME/Hepu-edit.mp4" --compose
```

重编码模式执行解码检查。H.264 多线程码率控制可能使压缩字节不同，不能用 MP4 指纹判定改片结果。未修改脚本时，可直接校验编码前全部 4,722 帧的 RGB24 数据（约 13 GB，经管道流式处理）。

```bash
set -o pipefail
D=$(realpath "$D")
A=$(realpath "$A")
tmp=$(mktemp -d)
python -m zipfile -e "$A" "$tmp"
(cd "$tmp" && python "$D/film.py" | sha256sum -c "$D/frames.sha256")
```

检查后可删除上述临时目录。补录素材的试验请在独立解压目录进行，保留私人原包和指纹。

## 时间轴与输入

| 成片时间 | 定稿内容 |
| --- | --- |
| 00:00 | 品牌开场和四项功能总览 |
| 00:09.300 | 笔记共享。全团「看指挥」在开头，男高音圈第四拍，个人层红线。钢琴按键从零基帧 956、973、990、1006 开始 |
| 00:53.320 | 先打开首调，再显示音级。男高音 75%，其他声部 25% |
| 01:29.710 | 五项附件、范读和离线状态。春季音乐会文件夹内打开演出曲目单并合并导出 PDF |
| 02:11.460 | 《晚风》第一乐句。02:16.860 衔接「合谱里，还有专门的视唱练习。」保留人声、钢琴回听和音高轨迹。约 02:50.5 进入《春日回响》第 32–33 小节，成绩与排名均为 89.97 分 |
| 03:12.083 | 扫码片尾 |

- [旁白](narration.srt) 为成片时间，含 32 段口播。屏幕提示有精简。[章节](chapters.txt) 使用毫秒。
- [合成脚本](film.py) 的 C 表定义切点，T 表为触点。底片时间 t 在 137 秒处停留 36 帧，此后成片时间 w 比 t 晚 1.5 秒。
- 私有包内 `plates.mkv` 是无声底片，保留定稿需要的录屏特写、版面、部分字幕与片尾，替换区域已留空。根目录、library 和 demo 下的截图用于合成界面、标注和交互。rhythm 下为实录帧、时间戳、成绩和练习谱。示例域名与团内排名仅供演示。
- `sound.f32` 是定稿混音，48 kHz、双声道交错、小端 32 位浮点，已包含少年声旁白和演示原声。更改 SRT 不会改写声轨或画面。无需语音生成服务。

## 可选的节奏补录

重建定稿直接用上面的命令。仅节奏段另提供实机补录脚本。使用 Node 24、系统 Chromium 和没有 rec 目录的干净工作区。补录使用本地测试数据，实际点击延迟与成绩会变化，输出不会自动替换定稿。

```bash
npm ci
npm run build
unzip -p "$A" rhythm/score.musicxml > "$HOME/hepu-rhythm.musicxml"
node media/samepage-demo/record.mjs "$HOME/hepu-rhythm.musicxml"
```

核对 rec 下帧图、meta.json 与 result.png。其余画面按定稿素材重建，无需访问线上账号。
