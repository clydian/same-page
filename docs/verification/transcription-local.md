# 转谱本地验收

草稿覆盖「工具 → 转谱」的两种 PDF 来源、任务取消与失效、权限撤销，以及 MusicXML 试听与下载。客户端入口默认不编译启用。Worker 只在显式配置本地夹具且认证地址为 HTTP 回环地址时提供转谱 API。夹具按 PDF 的 SHA-256 返回对应的固定 XML，全程不连接 AI 服务。

云盘输入只接受提交时仍为当前版本的可读主谱 PDF。服务端以发起人、云盘和成员关系版本复核权限，并绑定指定乐谱及 PDF 版本。失权后服务端阻止后续交付，客户端下一次查状态时关闭试听。撤销前已下载的文件无法收回。临时上传仅在本地任务内存中使用。任务状态与 XML 由 D1 短期保存，结果十五分钟后不可读，由现有定时清理物理记录。结果可试听或下载。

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

## 托管验证待办

在服务支持的地区、获准使用的独立 API 项目里，只把公开的 `transcription.pdf` 和固定版 Score CLI 源码交给一个 OpenAI 托管沙箱。先验证 Python 3.14、Verovio 6.3.0 和 resvg-py 0.5.0 能在沙箱内安装并实际渲染。再让 Agent 仅依据 PDF 生成 XML，渲染后对照原谱并修正，把最终 XML 写到 `/workspace/outputs/`。取回后与测试目录里的参考 XML 核对四小节音高、时值、休止和速度，再在合谱内实际播放。这个实验使用真实输入图像进行识谱，本地夹具只验证文件传递和播放。清理沙箱、发布制品和用 Files API 上传的副本。额度与容器费用以获准项目为准，地区覆盖以官方清单为准。 [托管沙箱](https://developers.openai.com/api/docs/guides/agents-api/environments/openai-hosted) · [文件与制品](https://developers.openai.com/api/docs/guides/agents-api/environments/files) · [支持地区](https://help.openai.com/en/articles/7947663-chatgpt-and-openai-api-supported-countries-and-territories)

通过后再接入真实任务执行器。合谱服务端每次以发起用户和云盘范围复核读取，只向 Agent 提供指定 PDF。合谱凭证保留在服务端。生效的工具权限由服务端配置决定。失权或过期时阻断制品交付并请求终止仍在运行的托管任务。未来助理的只读工具按用户明确授权的范围逐项增加。
