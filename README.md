# 合谱音乐术语 · PR #922 复核材料

截图来自 `c2d0fb058f333bc32e9a622d8e294fa4734ed7dd` 的生产构建和本地合成云盘。手机在 Chromium 159 的 iPhone 13 设备配置（390 × 664 CSS 像素）中，完成应用壳安装后断网，从「我的 → 工具 → 音乐术语」进入。iPad 在 WebKit 27.2 的 iPad Pro 11 设备配置（834 × 1194）中，从体验云盘的「我的 → 工具 → 音乐术语」进入。两者均由浏览器直接截图。

## 现有练习谱覆盖核对

另以合谱保存的 13 首单曲复核稿、巴赫合辑的 185 个曲目及公开体验盘的 1 首线上附件核对词典。各曲按 MusicXML 可见文字、声部标签、力度和清楚的记号检查，归并大小写、缩写及组合指示。补录 28 项通用术语或记号，并加入实际出现的中文声部简称。实谱源文件及曲内原文均保留在私有工作区，`repertoire-audit.json` 只汇总数量。保存的复核稿版本和线上发布版本可能不同。

## 开放多语名称

选自 Leonard Goldberg / Anotona 的 [v1.0 CSV](https://huggingface.co/datasets/anotona-music/music-theory-terms-100-languages/tree/e074283f5c75dcd588003294a76df18f2ad19905)，[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。以应用词条为单位挑选，按名称去重。

```sh
curl -fL https://huggingface.co/datasets/anotona-music/music-theory-terms-100-languages/resolve/e074283f5c75dcd588003294a76df18f2ad19905/anotona-music-terms-v1.csv -o anotona.csv
sha256sum anotona.csv
python3 import-labels.py /path/to/same-page > recounted-open-term-names.json
diff -u /path/to/same-page/src/client/music-glossary/open-term-names.json recounted-open-term-names.json
```

原 CSV 的 SHA-256 为 `17c23a819f34c716c48c1139ae32c9227a120b7f12619547dd58c0b466a8b792`。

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
