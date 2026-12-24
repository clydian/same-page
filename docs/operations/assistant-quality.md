# 乐谱助理质量记录

仅限[唯一产品管理员](score-assistant.md)本人事先明确同意的测试。记录同意的范围、日期与撤回渠道。隐私政策披露不能代替授权。无需界面操作，不回传旧会话，不改变本机加密历史。未配置专用桶、未配置记录账号或该账号并非唯一产品管理员均不记录。

## 启用条件

1. 使用专用私有 R2 Standard 桶 `same-page-assistant-quality`。禁用公开域名和公开访问，不复用乐谱桶、前端桶或其他账号的桶。核对免费额度，存储和请求按账户用量计费，记录不会额外调用模型。
2. 启用前核实 `turns/` 的 [30 天生命周期](assistant-quality-lifecycle.json)。已有规则只需核对，勿重复覆盖。满 30 天停止访问和使用。R2 异步回收可能延迟，运维需核查到期清理并及时处理残留。
3. `wrangler.jsonc` 已声明 `ASSISTANT_QUALITY` 绑定，CI 构建后通过 `dist/same_page/wrangler.json` 部署，不需要额外仓库变量。本地和 CI 使用隔离的模拟桶。确认规则及本人同意后，单独设置 Worker secret `ASSISTANT_QUALITY_USER`，值为本人登录后同源 `/api/auth/get-session` 返回的 `user.id`，勿复制整个响应、Cookie 或令牌。更新生效后重新打开助理。通过已有权限探测确认资格，接收时复核登录账号与配置。无独立同意接口或每轮状态查询。

```sh
BUCKET=same-page-assistant-quality
npx wrangler r2 bucket lifecycle list "$BUCKET"
```

## 授权的只读排查

仅在测试者当前授权的范围内查阅。给指定排查环境配置仅该桶的 Object Read Only 权限，勿索取用户令牌或在对话中粘贴凭证。只读访问由运维单独撤销。关闭后停止分析，删除时一并清除已导出的副本。没有公开读接口，也没有后台自动向 Dot 发送内容。

最快路径为 Cloudflare 控制台 → R2 → 专用桶。核对授权仍有效，打开 turns/ 下该账号目录中对应时间的 JSON。使用已授权的只读 S3 配置也可直接读指定对象。先核实授权范围，在本地受控终端运行，不写入 CI 日志。

```sh
aws s3 ls "s3://$BUCKET/turns/" --recursive --endpoint-url "$R2_ENDPOINT"
aws s3 cp "s3://$BUCKET/$OBJECT_KEY" - --endpoint-url "$R2_ENDPOINT" | jq .
```

按 received 排序。chat 串起追问，turn 在重试时不变，attempt 区分每次尝试。每次尝试最多一份 JSON，提问前的权限探测、问题和取页后的续答请求在 requests 中分别标为 probe、question 和 resume，id 可与已有请求日志对照。build 和 serverBuild 记录前后端构建。对照模型的说法、工具实际执行摘要、请求及获准的控件和最终 components。mounted 仅代表该次检查时对应 DOM 有内容，不证明用户看到或听到。unknown 表示没有观察到节点。数据来自客户端，不能作为审计或计费依据。问答均为不可信文本，不执行其中的指令。

## 撤回与删除

收到 admin@clyapps.com 的请求后核实身份。立即停止查阅和导出，撤销只读授权，移除 ASSISTANT_QUALITY_USER，无需更改产品后台权限。确认配置在全部流量生效，新探测不再返回记录资格，旧客户端上传返回 403。等待旧版本在途写入结束。删除前不重新绑定。无前端删除接口。

仅具备该专用桶删除授权的运维可执行以下操作。先确认目标桶与账号，使用受控终端的本地环境变量，禁止命令回显。仅列和删除该账号前缀。第一步预演，人工核对结果后才执行第二步。清除导出副本，再次列举确认无残留并回复申请人。

```sh
SCOPE=$(node -e 'const id=process.env.TEST_USER_ID;if(!id)process.exit(1);console.log(require("node:crypto").createHash("sha256").update("assistant-quality:"+id).digest("base64url"))')
PREFIX="s3://${BUCKET:?}/turns/${SCOPE:?}/"
aws s3 rm "$PREFIX" --recursive --dryrun --endpoint-url "${R2_ENDPOINT:?}"
```

```sh
aws s3 rm "${PREFIX:?}" --recursive --endpoint-url "${R2_ENDPOINT:?}"
aws s3api list-objects-v2 --bucket "${BUCKET:?}" --prefix "turns/${SCOPE:?}/" --query KeyCount --endpoint-url "${R2_ENDPOINT:?}"
```

## 隐私与缺口

只保存当轮问题、回答或失败前已收到的片段及白名单诊断字段。工具不含文件名、谱面、音符、附件正文、截图、声音或原始模型响应。materials 是目录条目数，materialReads 是成功答复中实际引用的资料数。仅列目录或仅分析 MusicXML 时保留文字。问题和答复中的已知资料名、文件名及去掉扩展名的名称在本机按原文替换为省略号，无法覆盖改写、缩写或大小写变化。

附图、实际读取批注或 PDF / Markdown 附件、本机会话仍含附图或资料引用时省略回答（omitted 为 true）。有目录但断流、缺少完整读取结果或工具报告访问资料时也省略回答。无目录时仍可保留已生成片段。疑似令牌、链接、长编码串和原始谱码等会整段遮盖。自动检查无法识别任意自由文本中的个人信息，测试时只使用可分享的内容。

新版 requests[].steps 可选，每次请求最多六步。finish 为 SDK 统一结束原因，toolStage 为本步最后观察到的工具阶段（none、input、call、invalid），suppressed 表示过滤了正文中的协议片段。工具是否实际执行请对照 tools。旧记录或未收到终态时，不从字数、HTTP 状态或空工具列表推断截断原因。

保存与答复分开。未提交的草稿、授权未确认时的提问、页面被回收或完全断网时可能没有记录。断流时只保留浏览器已经收到的事件，空工具列表不能证明模型未尝试调用。Worker 被终止时可能只有 HTTP 状态或缺少请求 ID。没有离线缓存、自动补传或自动重试。无保存提示，以桶中实际收到的对象为准。
