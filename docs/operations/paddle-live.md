# 云盘 Paddle 正式订阅

拥有者通过已有云盘「基本信息」的「升级」入口，在独立页面选择已配置的 Go、Plus 或 Pro 年付方案。Paddle 负责结账、折扣、账单与付款方式，合谱用正式交易回调同步该云盘的权益。首期全额折扣使用同一条结账和发放路径。发布范围沿用项目的发布通道。客户购买前须发布已确认的服务条款、取消与退款及付款相关隐私说明。

## 套餐、折扣和服务配置

1. 在 Paddle Live 的 **Catalog → Products** 为 SamePage Go（`pro_01m95camwn2rr9ggg8rftbk4gs`）建立一条标准年付价格。基础价为 USD 19，仅添加中国大陆（`CN`）一项地区覆盖，固定为 CNY 99。税另计（`external`），数量固定为 1，每年续费一次，无试用。一条价格 ID 同时用于两个地区及按价格限定的折扣。其他方案仍用各自的固定价格配置。新的定价使用新的价格 ID，已有订阅按签约价格核对。[Paddle 地区定价](https://developer.paddle.com/build/products/offer-localized-pricing/)
2. 在 **Checkout → Checkout configuration** 设置已批准主域名的默认支付链接，并启用结账折扣码。按需要从 **Catalog → Discounts → New discount** 建折扣。首单使用 100% 时选择百分比，打开结账折扣码，限定到本次使用的年付价格，关闭循环折扣。在同一结账页输入该码。订单提交前核对首年实付和下一期续费金额。[Paddle 折扣指南](https://developer.paddle.com/build/products/offer-discounts-promotions-coupons/)
3. 在 Cloudflare Workers Secrets 绑定 `PADDLE_LIVE_API_KEY`、`PADDLE_LIVE_CLIENT_TOKEN` 和 `PADDLE_LIVE_WEBHOOK_SECRET`。正式 API key 使用价格读取、交易读写、折扣读取、订阅读取和调整读取权限。Go 还需要 `currency_conversion.read`。正式凭据、价格 ID 和签名与沙盒分开，由凭据持有人直接录入 Workers Secrets。[Paddle 鉴权](https://developer.paddle.com/api-reference/about/authentication/) · [Cloudflare Workers Secrets](https://developers.cloudflare.com/workers/configuration/secrets/)
4. 在 **My account → Settings → Currencies** 确认非 USD 币种的自动换汇关闭，使未覆盖地区回到 Go 的 USD 基础价。这个设置作用于整个 Paddle 商户，改变前核对其他商品。合谱在打开 Go 结账前，读取设置并用 Paddle API 分别预估 CN 与 US 账单地址的未税小计。[Paddle 自动换汇](https://developer.paddle.com/build/products/offer-localized-pricing/#turn-on-automatic-currency-conversion)
5. 配置 Worker 绑定 `PADDLE_LIVE_CATALOG`。Go 使用 `{"go":{"priceId":"pri_…"}}`，把示例替换为正式 Go 年付价格 ID。可使用 Worker Secret，避免发布时覆盖仪表盘单独设置的普通变量。`plus`、`pro` 若已配置，保留 `{priceId, currency, amount, taxMode}`。金额为币种最小单位的字符串，含税为 `internal`，另计税为 `external`。
6. 在 Paddle Live 的 **Developer tools → Notifications** 添加 `/api/billing/paddle/live-webhook`，订阅 `transaction.ready`、`transaction.updated`、`transaction.canceled`、`transaction.completed`、`subscription.updated`、`subscription.activated`、`subscription.canceled`、`subscription.past_due`、`subscription.paused`、`subscription.resumed`、`adjustment.created` 和 `adjustment.updated`。通过既有发布流程应用 D1 迁移和部署 Worker。[Paddle Webhooks](https://developer.paddle.com/webhooks/about/)

## Go 账单国家与结账验收

- 方案页和升级页通过当前站点的 Cloudflare 国家信号预估展示价格，未识别时显示 USD 基础价。这个信号不参与下单或发放额度。公开方案页只显示该地区已公布的方案价格。升级页接受已配置的方案，其他币种的套餐报价由 Paddle 结账时展示。Paddle.js 在浏览器里打开服务端创建的交易，Go 实际单价由结账中的账单国家确定。合谱下单不提交 IP、界面语言或买家自报币种，发放额度前从 Paddle 复核账单地址、币种、税前小计、税、折扣和实收。当前正式结账在主域名提供。[Paddle 地区定价](https://developer.paddle.com/build/products/offer-localized-pricing/)
- 打开正式购买前，在独立的 Paddle Sandbox 目录配置同样的 Go 价格。用服务端 `POST /transactions` 创建自动收款草稿，省略币种和地址，仅用返回的 `transactionId` 打开 Checkout。对同一草稿依次填写 CN、US、GB 或 HK，再回到 CN，确认付款前的未税小计依次为 CNY 99、USD 19、USD 19、CNY 99，并核对税、折扣及续费。公开 Sandbox 示例已验证同一草稿切换国家会重算，合谱目录的服务端草稿仍需实测。[预建交易的 Checkout](https://developer.paddle.com/build/transactions/pass-transaction-checkout/)
- 沙盒分别核对无折扣正金额与首期限定 Go 价格的 100% 折扣。两种交易都须为 `completed`，次年恢复该账单地区的正常年价。复测过时报价、重复通知及云盘绑定。如果 Paddle 变更账单国家后仍显示旧金额，暂停验收。待付款的旧报价会被关闭。若支付先完成或已订阅客户跨价格地区后续费不符，合谱拒绝按该笔交易发放新的权益，由运营核对 Paddle 交易与订阅并处理。[Paddle 订阅币种规则](https://developer.paddle.com/changelog/2024/presented-currency-changes/)

## 首单与续费

- 先完成[隔离沙盒验收](paddle-sandbox.md)。正式环境从已有测试云盘发起，普通成员只能查看用量。由拥有者本人核对总额并提交。应用 100% 折扣时，核对正式交易为 `completed`、实收为零、回调成功、刷新后该云盘额度生效。另用一笔经本人确认的正金额交易核对真实扣款，发款到账在收款账户核对。
- 购买后通过合谱的 Paddle 入口或 Paddle 发来的订阅邮件管理续费。首单验证结束后选择期末取消，并核对合谱同步了取消状态与 Paddle 的下期不续费。若使用一次性测试折扣，完成后在 Paddle 停用。
- 每笔确认的交易提供对应期间的额度。期末取消在本期结束前保留已付权益。续费失败保留有效的已付期间，过期后恢复购买前的额度。立即取消或当前期间全额退款后，恢复购买前额度；部分退款不改变权益。恢复额度保留文件和成员，超出恢复后的额度时，相关新增操作受限。
- 若实际成交后未发放，核对 Paddle 的交易、通知投递与绑定云盘。创建结果未知时先查 Paddle，再处置预留，避免重复创建。拥有权在结账期间变更时由运营核对该笔交易。已订阅的云盘通过取消后重新订阅切换方案。
