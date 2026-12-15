# 转谱上线与本地验收

成员在工具中选择当前可读 PDF 或临时上传，确认页数和付款方。每页 1 点。个人和云盘账本初始均为空，没有赠送、购买或客户端增发接口。拥有者可以使用云盘点数，其他成员通过成员管理授权。只有请求 `?credits=1` 时才交换扩展权限，旧版保存会保留已有授权。

迁移 0060 先于 Worker。后端校验身份、页数、余额和权限，在创建任务的同一事务内预留点数。每个用户只允许一个运行中任务，重试沿用 UUID。提交有效结果后完成扣点，失败、取消、超时及运行中失权退回。已经交付的结果过期不重复退款。回滚时保留新增表和列，先停止新任务并等待正在运行的任务结算和清理。

正式环境在 Worker Secret 配置 TRANSCRIPTION_OPENAI_KEY。每个任务使用一个独立托管环境，准备固定版 Score CLI 和页面图像后交给 GPT-6.3 Astra low，单会话配置 200 美分限制。前台和每分钟的后台任务共用轮询锁，最长等待 5 分钟。成功后只交付通过服务端格式检查的 MusicXML，用户仍需核对内容。会话和制品清理失败时由后续轮询重试。仅 HTTP 回环地址可使用固定 PDF 摘要匹配的本地夹具。

## 用量分析

每次创建转谱任务记一行，试听和下载不调用模型。会话累计值覆盖写入，不累计轮询次数。缓存输入、推理输出分别是输入、输出的子集。缺失值保留 NULL。用量记录按开始时间保留 90 天，不保存提示词或响应正文，任务 ID 可与点数账本关联。以下按模型、页数、来源和结果比较样本。会话美分可能滞后，最终费用应核对平台账单。

```sql
SELECT model, effort, source, pages, outcome, count(*) AS attempts,
       count(recorded_cents) AS priced, avg(recorded_cents) AS avg_cents,
       avg(input_tokens - cached_input_tokens) AS uncached, avg(cached_input_tokens) AS cached,
       avg(output_tokens) AS output, avg(reasoning_tokens) AS reasoning,
       avg(ended_at - started_at) AS elapsed_ms
FROM transcription_usage WHERE model <> 'fixture'
GROUP BY model, effort, source, pages, outcome;
```

云盘输入只接受提交时仍为当前版本的可读主谱 PDF。服务端以发起人、云盘和成员关系版本复核权限，并绑定指定乐谱及 PDF 版本。失权后服务端阻止后续交付，客户端下一次查状态时关闭试听。撤销前已下载的文件无法收回。临时上传发送到托管环境，不写入云盘。任务状态与 XML 由 D1 短期保存，结果十五分钟后不可读，由现有定时清理物理记录。结果可试听或下载。

## 在本地跑真实产品入口

```bash
npm ci
npx playwright install chromium
npm run build
mkdir -p /tmp/samepage-transcription-screenshots
TRANSCRIPTION_SCREENSHOTS=/tmp/samepage-transcription-screenshots node --test browser-tests/transcription.test.mjs
```

测试以本地认证、D1、R2 和真实页面运行。手机尺寸走当前云盘 PDF，平板尺寸走临时上传及试听。两种输入使用同一段原创四小节合成谱。PDF 由配对的 MusicXML 渲染生成，可用来固定界面和文件链路的预期。浏览器验收同时检查合谱播放器的 Web Audio 输出。

## 单独核对 Score CLI

```bash
uv venv --python 3.14 /tmp/samepage-score-025
uv pip install --python /tmp/samepage-score-025/bin/python \
  'score-cli @ git+https://github.com/clydian/score-cli.git@ba2eac636b334b86196609b7bc013b05056e199c'
/tmp/samepage-score-025/bin/score-cli validate browser-tests/fixtures/transcription.musicxml
/tmp/samepage-score-025/bin/score-cli render browser-tests/fixtures/transcription.musicxml \
  --scope system --measure 1 --output /tmp/samepage-transcription-system.png
```

## 托管验证结果

2026-12-15 使用 Agents API 和 gpt-6-astra 在小型托管沙箱完成一次公开合成 PDF 盲测。沙箱安装了 Python 3.14.8、Score CLI 0.2.25、Verovio 6.3.0 和 resvg-py 0.5.0。仅提供 PDF 和精简后的 CLI 安装包，未提供参考 XML。会话创建至完成并读取用量耗时 78.4 秒，平台当时记录约 0.57 美元，包含 143714 个输入 token（117452 个缓存）和 2632 个输出 token。其后项目账单显示 8 次请求共 146346 token，模型费用约 0.58 美元。这是单次会话估值，不能用于推算其他谱面的准确率、延迟或最终账单。

已下载 XML、系统渲染图和校验记录，清理远端制品与会话，撤销临时密钥。四小节的 9 个音符、1 个休止符、各自时值和速度 92 均与参考匹配。回看没有发现需要更正的音符，纠错能力尚未验证。本地 Score CLI 校验通过，将真实结果注入浏览器夹具后，试听和下载回归通过。当时的本地实现尚未接入托管服务。

### 同一份四小节 PDF 的低成本对照

两次使用相同 PDF（SHA-256 为 `9b26d44cdc606a03453e4e2da8479b44aace82bb3004a7cf19cd5234b9cce056`）、Score CLI 0.2.25 和小型沙箱。均从创建会话前计时到读取用量，包含准备环境，未计下载、清理及本地验收。参考 XML 只在本地使用。

| 方案 | 输入（其中缓存） | 输出 | 总 token | 耗时 | 会话记录 |
|---|---:|---:|---:|---:|---:|
| GPT-6 Astra，Agent 自行安装 | 143714（117452） | 2632 | 146346 | 78.4 秒 | $0.57 |
| GPT-6.3 Astra，low，启动前安装及转图 | 61318（46672） | 694 | 62012 | 49.5 秒 | $0.19 |

第二次使用 `setup_commands`，未启用独立预热。会话支出按美分向下取整，不能代表最终账单。每个方案仅跑一次，同时改变了模型、推理设置、图像尺寸和工具流程，不能据此推断预装的单独贡献。

平台按模型显示两次费用分别为 0.58 和 0.19 美元。第二次取回的 MusicXML 在本地通过 Score CLI 结构校验、四小节播放事件比较和合谱浏览器试听下载测试。副标题被误标为作曲者。只下载到 XML，缺少远端 check.json 和 render.png。原会话已删除，无法确认是否执行了托管回看，不能按等质量全流程比较。后续在本地用原始 XML 补跑了 review。脚本随后补充了制品保留提示、有限次数查询、制品清单与分别判定内容和回看记录的逻辑，这些补充仅在本地验证过。

## 托管验证范围

在服务支持的地区、获准使用的独立 API 项目里，只把公开的 `transcription.pdf`、固定版 Score CLI 源码和沙箱辅助脚本交给一个 OpenAI 托管沙箱。先验证 Python 3.14、Verovio 6.3.0 和 resvg-py 0.5.0 能在沙箱内安装并实际渲染。再让 Agent 仅依据 PDF 生成 XML，渲染后对照原谱并修正，把最终 XML 写到 `/workspace/outputs/`。取回后与测试目录里的参考 XML 核对四小节音高、时值、休止和速度，再在合谱内实际播放。这个实验使用真实输入图像进行识谱，本地夹具只验证文件传递和播放。清理沙箱、发布制品和用 Files API 上传的副本。额度与容器费用以获准项目为准，地区覆盖以官方清单为准。 [托管沙箱](https://developers.openai.com/api/docs/guides/agents-api/environments/openai-hosted) · [文件与制品](https://developers.openai.com/api/docs/guides/agents-api/environments/files) · [支持地区](https://help.openai.com/en/articles/7947663-chatgpt-and-openai-api-supported-countries-and-territories)

合谱服务端每次以发起用户和云盘范围复核读取，只向 Agent 提供指定 PDF。合谱凭证保留在服务端。生效的工具权限由服务端配置决定。失权或过期时阻断制品交付并请求终止仍在运行的托管任务。未来助理的只读工具按用户明确授权的范围逐项增加。

## 单次托管盲测

脚本只接受上述公开样谱和固定摘要的源码归档。上传内容为 PDF、过滤后的 CLI 安装包和 sandbox.py，参考 XML 留在本机。先在仓库根目录运行离线预检。

```bash
trial=$(mktemp -d)
python3 -m venv "$trial/venv"
"$trial/venv/bin/pip" install openai==3.69.1
curl -fsSL https://codeload.github.com/clydian/score-cli/tar.gz/ba2eac636b334b86196609b7bc013b05056e199c -o "$trial/score.tgz"
"$trial/venv/bin/python" scripts/transcription-hosted.py "$trial/score.tgz"
```

只有显式传入 `--live` 才创建一个计费会话。用独立项目的临时密钥设置进程环境变量 `OPENAI_API_KEY`，不要把密钥写到仓库或命令历史里。使用前确认项目授权、地区和额度。受限密钥需要 Agents → Write 和 Model capabilities → Responses → Write。仅开启前者会在启动任务时收到缺少 `api.responses.write` 的 401。会话支出限制设为 200 美分，等待上限五分钟，实际费用以平台为准。脚本不自动重试创建。中断后根据打印的会话 ID 检查残留制品和会话，测试结束撤销临时密钥。

```bash
"$trial/venv/bin/python" scripts/transcription-hosted.py "$trial/score.tgz" --live "$trial/output"
```

默认用 setup_commands 在 Agent 启动前安装工具并用 PDFium 渲染单页原谱。可选的 `--prewarm` 需要项目有预热权限，先等待单独的环境 ready 再创建会话。两种方式均为本次任务准备独立环境，不能跨用户复用工作区。默认使用 GPT-6.3 Astra 和 low，`--model gpt-6-astra` 只切换模型，不会还原历史脚本。独立预热接口尚未在托管环境实测。

Agent 查看 source.png 并写出 outputs/result.musicxml，随后调用 `venv/bin/python sandbox.py review` 做校验和从首小节到末小节的单页范围渲染，修改后必须重新运行。脚本保存 metrics.json 和 artifacts.json，检查校验记录中的 XML 和图片摘要。人工核对输出目录中的 check.json、render.png 和原谱。脚本仅比较这个单声部样本的小节、音高、休止、相对时值和播放速度。通过后用下载的 XML 替换本地测试输入，验证播放器和下载。这个浏览器测试仍使用本地 Worker 夹具，不会再次计费，也不能证明 Worker 已接入真实执行器。

```bash
TRANSCRIPTION_RESULT_XML="$trial/output/result.musicxml" node --test browser-tests/transcription.test.mjs
```
