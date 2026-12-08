# 合谱音乐术语 · PR #922 复核材料

截图来自 `f3d2e41d6faea683d2ebc58c47de999105ae4c48` 的生产构建和本地合成云盘。手机在 Chromium 159 的 iPhone 13 设备配置（390 × 664 CSS 像素）中，完成应用壳安装后断网，从「我的 → 工具 → 音乐术语」进入。iPad 在 WebKit 27.2 的 iPad Pro 11 设备配置（834 × 1194）中，从体验云盘的「我的 → 工具 → 音乐术语」进入。两者均由浏览器直接截图。

## 复现汇总

在此目录执行以下命令。下载和解包的位置均在此目录下。脚本用 Python 标准库，借助发布的 ZIP 索引只读取整份合唱谱的 MusicXML 所在范围并校验 CRC。

```sh
git clone https://github.com/PawChorale/pawchorale.github.io.git paw
git -C paw checkout 6deed00e740d286be3f13b94c4b77bb6c973051c
git clone https://github.com/Chorale-Corpus/Bach_JS.git bach
git -C bach checkout 909dc011c7167f947c5a3be3306697da3f533c68
python3 download_paw.py
python3 count.py glossary-corpus.json > recounted.json
diff -u statistics.json recounted.json
```

语料为 [PawChorale 1.0.0](https://doi.org/10.5281/zenodo.21777039) 及 [Chorale-Corpus Bach_JS v1.1](https://doi.org/10.5281/zenodo.21798158)。主样本只选发布授权清单中标为 CPDL 或公版的 197 份。按作品页、曲名加作曲者、音高与节奏指纹核验重版。对每份作品收集所有声部的可见标记，以术语集合做跨声部去重。各来源列内按谱去重，最终汇总对各来源再次合并去重。全文匹配和小型复合指示表保留了可复核的文字标记匹配依据。歧义缩写及没有同一方向内可见对应提示的播放属性另计。

`terms.tsv` 每行是产品词条键、术语、逗号分隔的别名和教学优先级，用竖线分隔。`statistics.json` 是已运行的按谱汇总。命令生成的 `glossary-corpus.json` 与 PR 的产品统计文件可逐字节比较。没有收录源谱和歌词。

巴赫语料引用：Gerhardt, K., Hentschel, J., Phan, V. D., Kirsch, M., Kirsch, K., & Gotham, M. R. H. (2026). Beyond Ba(t)ch: A Multimodal Meta-Corpus of Digital Chorale Transcriptions and Related Data. Transactions of the International Society for Music Information Retrieval, 9(1), 440–455. [论文](https://doi.org/10.5334/tismir.226)
