# 合谱示意片重渲染

横屏 1920×1080，竖屏 1080×1920。两版都是 997 帧、30 fps，约 33.23 秒。示意片用原创谱例和绘制的界面演示共享笔记、MusicXML 播放、视唱练习和音乐工具。两个版式共用同一条配乐、示范歌声和音效。

## 准备素材和环境

从仓库根目录进入 `media/samepage-concept-film/`。

1. 从私有 ChatGPT Library 下载 `samepage-concept-film-inputs.zip`，解压其中的 `assets/sight-singing.wav`。素材包的 SHA-256 为 `50cde05a8cae03f3176a886394a03de275eb57a34e7cc0214807ec3fbbc44895`。该音轨用 owstu 发布的 CC0 单音采样（508353、508358、508359、508361、508362、508366）编配。官方图标和片尾二维码已在 `assets/`。
2. 标题和字幕使用 **MiSans**。从 [小米 HyperOS 字体官网](https://hyperos.mi.com/font/zh/download/) 按许可获取 `MiSans.zip`，取出 `MiSans/otf/MiSans-Regular.otf` 与 `MiSans/otf/MiSans-Medium.otf` 到 `fonts/`。基线用官网包的 OTF。
3. 基线环境为 Debian 13 amd64，使用系统 Python 3.13、PyCairo、NumPy、Pillow 和 FFmpeg。软件包精确版本记录在 `debian-amd64.lock`，含字体和参与编码的库。要安装这一组版本，可在能提供这些版本的 Debian 软件源上运行 `xargs -a debian-amd64.lock apt-get install --`（需系统管理员权限）。旧包版本可从 Debian Snapshot 获取。
4. 运行 `./check-env.sh`，检查软件包版本及系统字体和片中素材的哈希。

## 导出

横屏：

```sh
/usr/bin/python3 linefilm.py output/same-page-landscape.mp4 --cover output/same-page-landscape-cover.jpg
```

竖屏：

```sh
/usr/bin/python3 portrait_film.py output/same-page-vertical.mp4 --cover output/same-page-vertical-cover.jpg
```

两个入口都导出 H.264 / AAC，并将对应的二维码画面嵌入 MP4 封面。`--cover` 同时另外保存一张 JPEG。素材准备好后可离线导出。用 `sha256sum -c baseline.sha256` 对照已交付的两支 MP4 和封面。工具链不同可能影响编码哈希，可分别核对画面、时长和音轨。

## 微调

- `film_config.py` 集中放置片头、共享字幕、功能和片尾文案，以及两版通用的镜头时间、播放旋律、配乐、音效与混音参数。片头拍点从视频开头计时，场景段从 `INTRO_LENGTH` 后计时。
- `linefilm.py` 保留横屏构图和两版共用的绘图、混音及输出逻辑。`portrait_film.py` 保留独立的竖屏构图。调整长度或坐标后，可先查相应时间点的静帧，例如 `/usr/bin/python3 portrait_film.py output/review --scale 0.5 --stills 5.56 13.76 17.65 25.73 28.77`。
- 替换 `assets/sight-singing.wav` 时使用单声道 48 kHz、16 位 PCM WAV。视唱反馈曲线由该人声音轨估计，`SING_FIRST` 和 `SING_STEP` 控制它对齐画面的时点。更换片尾目标地址时同时更新 `HOME_URL` 与 `assets/home-qr.png`，并实测扫码。
