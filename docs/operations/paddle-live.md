# 云盘 Paddle 正式订阅

已加入普通 Free 云盘并登录的成员可以在「基本信息 → 升级」购买 Go。Paddle 账单归下单用户，Go 权益归云盘。首单验收用 Paddle Live 的 100% 首期折扣，走日常结账和回调发放流程。Beta 和稳定版沿用现有发布通道，共用主域名 Worker。客户购买前须发布已确认的服务条款、取消与退款及付款相关隐私说明。

## Beta 发布前 · Paddle Live 可预配

预配期间，Worker 的 `PADDLE_LIVE_CATALOG` 保持未配置 Go。以下操作本身不会在合谱打开 Go 购买入口。

1. **建 Go 年付价格。** 在 **Catalog → Products** 打开 SamePage Go（`pro_01m95camwn2rr9ggg8rftbk4gs`）。新建一条标准年付价格。基础价填 USD 19。地区覆盖只加中国大陆（`CN`）CNY 99。选择税另计（`external`），无试用，数量最小和最大都填 1。记录新价格的 `pri_…`。已有订阅继续使用签约价格。[Paddle 地区定价](https://developer.paddle.com/build/products/offer-localized-pricing/)
2. **核对自动换汇。** 在 **My account → Settings → Currencies** 查看非 USD 币种的自动换汇。Go 的规则要求这些自动换汇关闭，CN 的手动覆盖仍优先生效。此设置会影响整个 Paddle 商户，修改前核对其他商品。可通过 Paddle `POST /transactions/preview` 填写 CN 和 US 的账单地址，分别核对未税小计为 CNY 99 和 USD 19。预估不会创建交易。[换汇设置](https://developer.paddle.com/api-reference/settings/get-currency-conversions/) · [交易预估](https://developer.paddle.com/api-reference/transactions/preview-transaction-create/)
3. **核对默认付款链接。** 在 **Checkout → Checkout configuration** 查看 **Default payment link**。待新版付款页发布后再保存下方的合谱地址。Paddle 要求先保存默认付款链接，才能创建交易。[默认付款链接](https://developer.paddle.com/build/transactions/default-payment-link/)
4. **建首单折扣。** 在 **Catalog → Discounts → New discount** 选择百分比 100%，启用结账时输入折扣码。只限定到第 1 步的 Go 价格。关闭循环折扣，并只将折扣码交给验收人。[Paddle 折扣指南](https://developer.paddle.com/build/products/offer-discounts-promotions-coupons/)
5. **准备 Paddle 凭据。** 在 **My account → Settings → Authentication** 准备 Live API key 和 `live_` 客户端 token。按 Worker 实际调用配置 `price.read`、`transaction.read`、`transaction.write`、`subscription.read` 和 `currency_conversion.read`。Worker 通过 `transaction.read` 在回读订单时包含账单地址、折扣和调整。API key 由凭据持有人保管，发布后直接写入 Workers Secrets。[价格读取](https://developer.paddle.com/api-reference/prices/get-price/) · [交易回读](https://developer.paddle.com/api-reference/transactions/get-transaction/) · [交易创建](https://developer.paddle.com/api-reference/transactions/create-transaction/) · [订阅读取](https://developer.paddle.com/api-reference/subscriptions/get-subscription/)

## Beta 发布后 · 接通合谱

1. 通过既有发布流程应用 D1 迁移至 `0054_paddle_live_payer_and_consent.sql`。确认主域名 Worker 和验收者使用的前端均包含成员结账与条款确认，核对 `/terms`、`/refunds` 和 `/privacy` 的公开文案。[合谱发布流程](production-release.md) · [Paddle 上线清单](https://developer.paddle.com/build/go-live-checklist/)
2. 在 Paddle Live 的 **Events → Notifications** 新建或核对正式通知目标 `https://samepage.clyapps.com/api/billing/paddle/live-webhook`。使用 URL 通知，选择接收真实平台事件，订阅下列事件。[通知目标](https://developer.paddle.com/webhooks/about/notification-destinations/)
   - 交易：`transaction.ready`、`transaction.updated`、`transaction.canceled`、`transaction.completed`
   - 订阅：`subscription.updated`、`subscription.activated`、`subscription.canceled`、`subscription.past_due`、`subscription.paused`、`subscription.resumed`
   - 调整：`adjustment.created`、`adjustment.updated`
3. 在主域名 Worker 的 **Workers Secrets** 绑定 `PADDLE_LIVE_API_KEY`、`PADDLE_LIVE_CLIENT_TOKEN` 和该通知目标的 `PADDLE_LIVE_WEBHOOK_SECRET`。确认通知目标已启用。[Cloudflare Workers Secrets](https://developers.cloudflare.com/workers/configuration/secrets/)
4. 打开 `https://samepage.clyapps.com/api/billing/paddle/pay`，确认显示合谱付款页。把这条不带参数的地址保存为 Paddle Live 的 **Default payment link**。收到带 `_ptxn` 的链接时，页面使用已绑定的客户端 token 让 Paddle.js 自动打开结账。裸地址只显示打开完整付款链接的提示。
5. 最后加入 `PADDLE_LIVE_CATALOG` 的 Go 条目 `{"go":{"priceId":"pri_…"}}`。换成已核对的 Live 价格 ID。保留现有的 `plus`、`pro` 固定价格条目（如有）。这一绑定让符合条件的 Free 云盘成员看到 Go。Beta 控制前端版本，Worker 的目录绑定由该主域名共用。

## 正式零元首单 · 由付款人本人操作

1. 进入主域名的新版。打开新建的标准 Free 云盘（50 MB、10 份乐谱、5 位成员），从已加入的账号进入「基本信息 → 升级」，同意服务条款和退款政策，选择 Go。已有非标准云盘可能保留更高或不限的额度。
2. 在 Paddle 填写实际账单地址。核对未税年价。中国大陆应为 CNY 99，其他地区应为 USD 19。输入首期 100% 折扣码。确认**本期应付为零**，并核对下一期的扣款日期和正常年价。仅在本期总额为零时由本人提交。[Paddle 零元首单](https://developer.paddle.com/build/go-live-checklist/#test-and-go-live)
3. 在 Paddle 查到同一笔 `completed` 交易，确认本期实收为零。在通知日志确认回调收到 `2xx`。刷新合谱用量，确认仅下单云盘开通 Go，存储 5 GB，成员上限 25。
4. 从付款账号的「账户 → 订阅账单」进入 Paddle，使用结账邮箱核验。核对下一期报价并安排期末取消。确认 Paddle 显示下期不续费，合谱同步期末取消。停用本次验收折扣码。[下一期报价](https://developer.paddle.com/api-reference/subscriptions/get-subscription/)

零元首单覆盖正式结账、订阅创建、回调和权益发放。实际扣款要用一笔由验收人单独确认的正金额订单验证。发款到账应在收款账户核对。

对外开放前另验收 Paddle 发来的付款链接及更新付款方式链接。确认链接能从未登录合谱的浏览器打开。核对更新付款方式产生的零元交易的通知结果与权益状态。[更新付款方式](https://developer.paddle.com/build/subscriptions/update-payment-details/)

## 订阅状态与异常

- 合谱以 Paddle 的账单地址核对 Go 实际报价。地区预估只用于显示。如果变更账单国家后 Paddle 仍显示旧价，停止提交。合谱尝试取消尚待付款的错价交易。交易已经完成时，合谱拒绝按错价发放权益，由运营核对交易和订阅。[Paddle 地区定价](https://developer.paddle.com/build/products/offer-localized-pricing/)
- 云盘只保留一笔待结账订单或有效订阅。付款人离开云盘后仍可通过个人账户或 Paddle 邮件管理账单，云盘权益照常按到账与订阅状态核验。待结账或订阅结束前，云盘不能彻底删除。
- 期末取消和续费失败保留有效的已付期间。过期、立即取消或当前期间全额退款后，恢复购买前的额度。部分退款不改变权益。恢复额度保留文件和成员，超额时限制新增操作。
- 若交易完成后未发放，核对 Paddle 交易、通知投递和绑定云盘。创建结果未知时先查交易状态，避免重复创建。
