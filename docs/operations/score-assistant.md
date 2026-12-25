# 乐谱助理

## 仅产品后台的唯一管理员可预览

1. 复用[产品后台](product-admin.md)的 `product_administrators` 名单，无需另设预览账号。仅当名单恰有一人时，该账号可进入助理。无人或多人时关闭预览。不要为测试助理增删后台成员。管理员仍须有该云盘的真实成员权限。
2. 正常发布后刷新登录会话，用管理员与普通成员交叉检查同一份测试谱。只有前者的会话返回布尔标记并出现入口。旧客户端可能仍有入口，本版 Worker 在扣量和推理前重新检查问答、取页和听写权限。Beta 与 Stable 规则相同。
3. 关闭助理请关闭 `ASSISTANT_ENABLED`，勿为此撤销后台权限。正式开放需另行评审修改。[质量记录](assistant-quality.md)按本人账号单独授权，默认关闭，不随管理员更换而转移。

## 模型配置

构建默认包含 Cloudflare Gemma 4 问答和 Whisper 语音输入。CI 会生成 Workers AI 绑定 `AI`。仅已获准的预览账号可用。

首次上线前核实目标账户的 Workers AI 套餐和共享用量。应用不设全站每日调用次数上限，个人默认每天 100% 额度。模型调用次数不等同于 Neurons，不能保证付费账户零超额费用。代码不会升级套餐。应用启动、打开面板和检查权限均不调用模型。

在阅读器右下角点击 XML 播放入口上方的歌者圆钮。按默认配置发布后，发送问题会调用真实模型，测试截图中的回答仅用于演示。面板右上角的斜箭头可在小窗和应用内全屏之间切换，全屏时按 Esc 返回小窗。切换保留草稿、当前回答和录音状态。

以下为可选的 GitHub Actions 仓库变量，修改后需重新构建并走发布流程。密钥只放在 Worker secret 中。普通本地构建默认关闭，`npm run build:assistant` 使用同样的 Gemma 默认值。

| 配置 | 用途 |
| --- | --- |
| `SCORE_ASSISTANT_ENABLED` | CI 默认 `1`，设为 `0` 可在下次发布同时关闭前端入口与后端 |
| `ASSISTANT_GEMMA` | 默认 `1`，使用 `@cf/google/gemma-4-26b-a4b-it`。缺少 AI 绑定时不可用，不会自动转到 OpenAI |
| `ASSISTANT_OPENAI` | 默认关闭，只有显式设为 `1` 且另配独立密钥才开放 OpenAI |
| `ASSISTANT_OPENAI_KEY` | Worker secret，使用独立 OpenAI API 项目密钥，禁止复用转谱密钥 |
| `ASSISTANT_MODEL` | 留空时 OpenAI 仅开放 [GPT-6 Luna](https://developers.openai.com/api/docs/models/gpt-6-luna)。[GPT-6.1 Terra](https://developers.openai.com/api/docs/models/gpt-6.1-terra) 默认置灰。显式白名单包含 `gpt-6.1-terra` 时仍可使用，例如 `gpt-6-luna,gpt-6.1-terra`。暂停期间请确认已有白名单不含 Terra |
| `ASSISTANT_COMPACTION` | 可选。设为 `1` 仅对显式配置的首个 OpenAI 模型启用，须确认该模型兼容 |
| `ASSISTANT_DAILY_POINTS` | 可选正整数，个人每日对话点数，留空默认 100，显式设为 0 不设个人上限 |
| `ASSISTANT_DICTATION` | 默认 `1`，设为 `0` 关闭语音输入 |

至少启用一家服务。面板顶部直接选择具体模型，默认使用列表首项，启用 Gemma 时它排在首位。服务器复核所选模型，不会查询项目的模型列表或自动验证可用性。仅可选择服务端允许的模型，失败时不自动切换。新版 Responses 使用 `low` 推理强度。Gemma 4 和 Luna 按基础点数扣除，Terra 按 10 倍扣除，实际 API 单价不同。Gemma 使用 Workers AI Chat Completions，OpenAI 使用 Responses。两者共用只读工具、权限、回答校验和个人额度。Gemma 与语音转写共享 Cloudflare 账户的 Workers AI 免费额度。

个人点数按账号跨云盘、跨模型共享，每天 00:00（UTC）刷新。启用个人额度后，标题下仅显示个人今日剩余百分比，默认以 100 个内部单位为基数。额度不足时按设备时区显示下次重置时间和 UTC 偏移，时区信息只在本地使用。

- 每次推理前按输入预扣。文本每 1,000 字符向上取整计 1 点，每张图另计 3 点。文字包括会话上下文、目录、谱码和实际读取的资料。原生压缩项每 4 个密文字符折算为 1 个输入字符。余额不足以预扣时拒绝本次调用。
- 服务返回完整用量后，按这一步实际输入与输出 token 之和，每 1,000 token 向上取整计 1 点，再乘模型倍率。服务统计的系统提示、工具定义和工具参数也计入总量，缓存和推理明细不重复相加。例如输入 900、输出 101，基础用量为 2 点。每步多退少补，最多扣完当天余额。已生成的回答仍会交付，下一步推理前重新检查余额。跨日结算不影响次日额度。
- 服务未返回有效用量时保留预扣。Workers AI 明确返回[错误码 3036](https://developers.cloudflare.com/workers-ai/platform/errors/) 时，问答和语音都提示共享免费额度已用完。只退回被拒调用的预扣，已完成的资料查阅仍计入用量。语音转写和打开面板不扣个人点。点数只用于分配资源，与账单无固定换算比例。

新版每用户每分钟最多 10 次对话请求（含取图续答），另允许 30 次面板检查，同一账户只允许一次在途分析。个人额度不能保证全站金额上限。OpenAI 用量查项目控制台，Gemma 用量查 Workers AI 控制台，实际费用以 API 项目账单为准。转谱积分和 ChatGPT 订阅均不参与。

## 本机对话

- 正文支持 Markdown、表格和公式。禁用 HTML、远程图片与链接跳转。声部、键盘和试听由程序验证谱码后生成。音准和练习入口可独立提供，须用户点按。

- 点标题可新建、切换或删除对话。每段保留最近 30 轮，历史回答中的琴键和试听可以再次使用。生成中可以查看列表，停止或完成后再切换对话或模型。切换模型另开对话。Terra 暂停期间仍可查看原对话和草稿，不能发送或重试。可在顶部选择可用模型另开对话。
- 同一账号、会话、云盘和谱版内，翻页、查看工具、收起面板都保留对话和在途回答。翻页只改变下一问的默认页。跨页追问向同一模型发送已完成的文字摘要，标明提问页、实际调取的 PDF 页及谱码编号，不能据此推断 PDF 页与小节对应关系。首次打开、重新联网、每次发送和手动重试均检查权限。每次请求仍由 Worker 复核页级上下文。真正退出阅读器或切换谱版会中止请求，重新进入需在线鉴权后恢复。
- 复核确认仍是同一成员、云盘和谱版时，资料变化或其他模型停用会隐藏旧会话，保留当前输入框文字与附图，等待用户确认后再发送。服务端发现请求上下文过期时仍拒绝请求，客户端只重新检查访问权限，不自动重发问题。成员权限撤销或身份变化时清空当前面板。
- 图片会话只在当前阅读器内存中使用。录音、图片、密钥、工具票据和压缩项不保存。勾选与自评仅供当次操作。
- 本机 IndexedDB 用 AES-GCM 加密，对话密钥由服务器鉴权后按账号、成员、云盘、谱和 PDF 版本派生。登出不删除密文。更换成员或版本、密钥轮换、其他模型停用时无法恢复相应历史。授权资料或谱码变更会隐藏依赖旧证据的整段记录，防止后续轮次引用失效资料。清除浏览器站点数据会丢失记录。没有云同步。
- 历史问题、结论与证据按顺序置于新问题之前。超过 12,000 个序列化字符时，客户端批量摘录开头和较早的问题与回答片段，保留约 6,000 字符的近期问答。摘录可能遗漏细节，不额外调用模型。历史内容不作为查阅许可或权威音符数据。
- 新版使用本地摘录，旧版仍支持可选的 OpenAI 压缩项。

## 谱面与授权

仅限在线成员。问题最多 2,000 字符。回答使用模型服务默认输出长度，仍受服务上限、请求超时和流式缓冲保护（262,144 个 UTF-16 码元）约束。质量记录中的回答仍最多保留脱敏后的前 12,000 个码元。请先确认有权将选段发给所选服务。点击发送后，模型根据问题决定需要查阅的资料。若有可用资料，所选服务会收到资料名称和按需读取的内容。普通请求不发送图片。模型可以直接回答，也可以按需查询谱码范围、按页看图或调取附件。仅主动附图或框选时首轮直接发送图片。OpenAI 使用 `store:false`，服务商保留政策仍适用。取消会中止本地等待，已发出的请求可能产生费用。

- 优先使用明确关联当前 PDF 版本的谱码。否则默认使用本谱唯一上传的 XML 或 MXL。候选多份时可在输入框上方选择，未选择则不读取谱码。仅有旧版谱码时提示并跳过。点回答中的小节范围可查看来源文件名。单谱 XML 和 MXL 文件及解包后各限 2 MiB，拒绝 opus 集合，移调或无法确认的片段不提供试听。普通问题只提供目录信息和可用谱码的文件名。首次调用 `read_musicxml` 才加载谱码，按请求复用播放器解包和有序解析。可先查 `indexOnly` 获取曲名、分谱、小节总数和编号窗口，再按 `start/count`（从 1 开始，含弱起）、`start/end` 或印刷编号 `bars` 查阅。缺失或重复编号按位置区分。以四分音符统一时值，区分休止和无法确认的内容。每段按序列化长度约 12,000 字符截取，可按 next 续读，每次 HTTP 请求的谱码工具共用约 20,000 字符预算。互动组件使用最近一次成功读取的片段。页码与小节号不自动映射。
- 页图请求由模型给出当前或指定页码，Worker 检查范围并签发与本轮上下文及参数绑定的票据。客户端只从当前 PDF 或已列出的附件按页渲染，最长边 1280 像素。续答重新鉴权并复核签名，图片仅作视觉推断，不能生成音符。每轮最多读取一张 PDF 页图。
- 钢琴使用谱码实际音高，同小节内可按起音次序切换音组，不把先后起音叠成和弦。声部走向和分声部试听比较两个小节首次起音中同一分谱、谱表和声部的唯一音符。练习谱仍由用户选择附件。不自动跳小节。
- 点加号后可拍照、从相册选择或截取本页。可拖动框选，也可展开“调整选区”，用方向键或点按滑块调整四条边界。拍照入口由系统决定是否直接调起相机。每次一张照片，原图最大 20 MB，浏览器须能解码。设备本地重新编码为最长边 1280 像素以内的 JPEG，仅发送时上传。附图优先于谱码，作为图像推断依据，不能证明来自当前谱面。后续新问题沿用附图，移除或更换只影响下一问。已发送的问题按原图重试，不会取用下一条草稿中的图片。原图不在时需重新附图发送。

## 按需查阅资料

- 直接提问即可。模型按需查阅，目录最多 100 项，范围限于当前页已同步的本人和有效共享层文字批注，以及当前谱的 Markdown 和 PDF 附件。无其他成员的个人层、手写、音频、跨谱查询或写入能力。
- 各层按位置最多 20 条完整文字批注、合计 3000 字符。Markdown 只取开头 8000 字节中的前 3000 字符。超出部分标记截断。只有请求 PDF 时浏览器才加载该附件并渲染一页。可在问题里指定页码，未指定时要求模型取第 1 页，传给 Worker 的图片数据 URL 合计最多 600000 字符。
- [AI SDK 7](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling) 使用 `streamText` 和 `toolCallConcurrency: 1`，同一步的工具按顺序共享读取预算和取图状态。默认由模型选择工具，不自动重试。演示请求也保留自动选择，模型通过原生工具提交组件。必填属性提示包含 A2UI Basic v1 的顶层和 `allOf` 属性。工具说明提供一个可调整的绑定示例。校验失败时仅按白名单反馈组件类型、位置、字段及必填项。SDK 将参数校验错误反馈给模型，同一次无效调用只按终态记录一次，不保存错误原文。合谱另行检查树深、重复引用、数据绑定、动作及媒体权限。工具回传已接受的控件、谱段位置和布局数量，遇到不合规布局会给出受限的错误类别、位置及修正建议。质量记录只增加固定类别和可选的组件序号。新版读谱器用 `X-Assistant-Feedback: 1` 接收分段试听和部分结果，同一声部同一谱段只显示一次。组件未生成时保留通过校验的讲解和控件，并显示重试提示。重试期间保留可用回答和控件，完整的新结果通过校验后才替换。取图续答的签名票据保留前面谱段的查询和控件选择，Worker 复核权限后从同一份谱码恢复。普通回答一次推理。模型按需调用 `read_sources`（累计至多 3 项资料）、`read_page`、`read_musicxml` 或 `show_components`，可分步核对。工具执行时复核授权，推理前检查额度，含取图续答最多六次推理，最后一步只答文字。仅工具调用通过组件结构、绑定及资源校验后才生成界面，支持 A2UI 1.0 全部 18 类基础组件与音乐控件。正文中的协议片段不会触发动作。识别到误输出的组件协议时保留前面的讲解，允许用户重试。明确要求的代码示例仍按 Markdown 显示。

首次启用建议用有授权的合成谱和较低的个人额度，分别提问一次谱码和图像，检查回答、用量和失败提示。未配置服务时不会回放样例。

## 语音输入

随乐谱助理默认开启，发布构建自动生成 Workers AI 绑定，无需 OpenAI 密钥。本地验证请使用替身。设置 `ASSISTANT_DICTATION=0` 并重新发布可停止转写，不影响打字。

点击麦克风后才请求权限。停止录音或达到 60 秒时，浏览器把单声道 16 kHz PCM 发给 Worker，后者构造 WAV 并调用 `@cf/openai/whisper-large-v3-turbo`。转写只填入草稿，点击发送才向问答模型提问。录音中取消、离开面板或切到后台会丢弃录音。应用不持久保存音频。已发出的请求可能产生用量。

每用户每分钟最多 6 次，防止短时间重复提交。不设全站每日转写次数上限。Workers AI 免费额度为同一账户每天合计 10,000 Neurons，每天 00:00（UTC）重置。Workers Free 耗尽后无法继续转写，Workers Paid 超出部分自动计费。启用前请核实套餐及账户其他用量。语音不可用时仍可打字，问答模型单独计费。[Cloudflare 计费说明](https://developers.cloudflare.com/workers-ai/platform/pricing/)


## 本地回归

运行 `npm run test:assistant` 构建启用助理的版本并执行 Chromium 回归。使用本地合成谱、真实的本地资料复核和受控的模型响应，覆盖下载失败后重试、键盘框选、跨页原图重试、批注变更后重连及权限撤销。无需生产凭据。助理的 JS 和 CSS 按需获取，下载失败可再次点击助理按钮，阅读谱面不依赖这些资源。

## 流式协议与上线核验

流式问答用 [AI SDK 的输出超时](https://ai-sdk.dev/docs/reference/ai-sdk-core/stream-text)，每步首个有效分块及相邻有效分块间最多等待 35 秒，心跳不续时。单次服务端请求最多 90 秒，账号占用到期留出 10 秒释放余量，完成即释放。客户端整轮含权限检查和取图续答最多 105 秒。旧非流式请求保持 35 秒。

新版请求带 `protocol: 3` 和 `Accept: text/event-stream`。使用 [AI SDK UI 消息流](https://ai-sdk.dev/docs/ai-sdk-ui/chatbot-tool-usage) 的 text-delta 和 data-result。后者携带已校验终态或客户端取图请求，释放账户锁后才发送。发送失败或断流时原位保留问题、已有文字和重试入口。重试沿用原问题、原页、同一模型和原始附图意图，复核当前权限与资料版本，保留下一条草稿，重新计费。断网与主动停止分开显示，恢复联网不会自动重发。停止会中止读取、尝试取消推理并刷新余额。上游可能仍在执行，暂忙时由用户手动重试。租约最长约 45 秒。兼容 JSON 和旧事件协议，仅协议 2 的旧阅读器回传最多两小节的组件证据。排错可查看 assistant_step、assistant_tool、assistant_failed 的阶段和类别，不记录问题、工具实参、谱面或原始响应。

[Gemma](https://developers.cloudflare.com/workers-ai/models/gemma-4-26b-a4b-it/) 通过 [createAI](https://developers.cloudflare.com/agents/models/ai-sdk/) 使用现有绑定。无需 Gateway。新协议不使用 JSON Mode 或正文尾标记。仅在已有授权且确认免费余量的独立测试账户执行下列命令。它会产生真实用量。项目根目录使用仓库 Node 版本，先完成 `npm ci` 和 `npm run build:player`，通过已有环境安全提供两个变量。以 REST 转发 SDK 的模型输入，复用实际 lesson、工具和合成谱，不经过生产服务或个人额度系统。

```bash
node --input-type=module <<'JS'
import {createJiti} from "jiti"
import {musicXmlFixture} from "./browser-tests/musicxml-fixture.mjs"
const {CLOUDFLARE_ACCOUNT_ID:id,CLOUDFLARE_API_TOKEN:key}=process.env
if(!id||!key) throw Error("Missing test account or token")
const load=createJiti(import.meta.url)
const {lesson}=await load.import("./worker/assistant/lesson.ts")
const {openScore}=await load.import("./worker/assistant/passage.ts")
const read=openScore(musicXmlFixture(12))
const ai={run:(model,input,{signal})=>fetch(
  `https://api.cloudflare.com/client/v4/accounts/${id}/ai/run/${model}`,
  {method:"POST",redirect:"error",signal,headers:{Authorization:"Bearer "+key,
    "Content-Type":"application/json"},body:JSON.stringify(input)})}
try{
 const result=await lesson({model:"@cf/google/gemma-4-26b-a4b-it",ai},
   "介绍乐谱前8小节，并用键盘让我试听",[],1,2,
   {name:"duo.musicxml",read},
   {entries:[],used:[],read:async()=>[]},undefined,AbortSignal.timeout(90_000),async()=>{},"duo.pdf")
 console.log(result.info.bars?.map(b=>b.number),result.answer.blocks.map(b=>b.type))
}catch(e){console.error(e.name==="Error" && e.call?"Requested a page, verify in reader":"Check test binding or model");process.exitCode=1}
JS
```

核对是否输出 1 至 8 及 Text、Keyboard。模型也可能选择取图或不选控件，须单独记录。官方适配器处理 SSE 的 `choices[0].delta.tool_calls`，按 index 合并参数。合法调用可随 `tool_calls` 或 `stop` 完成。替身无法证明真实模型会选对工具。

完整核验需在已授权测试阅读器打开合成 PDF（第 1 页从第 9 小节开始），附上独立的同曲 MusicXML，分别问「介绍乐谱前8小节，并用键盘让我试听」「那分析下文档的前两句」「这页开头的小节是哪些」「什么是纯五度」。核对第八小节试听、分句依据或不确定性、按需取页与编号核对、一般问答不传图。断网后检查部分正文和原问题仍在，恢复网络后原位重试，下一条草稿应保留。
