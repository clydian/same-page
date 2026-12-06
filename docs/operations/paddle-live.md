# 云盘 Paddle 正式订阅

合谱从已有云盘的「基本信息」提供正式订阅。由拥有者选择已经配置的 Go、Plus 或 Pro 年付方案。Paddle 负责结账、折扣、账单与付款方式，合谱用正式交易回调同步该云盘的权益。首期全额折扣使用同一条结账和发放路径。发布范围沿用项目的发布通道。客户购买前须发布已确认的服务条款、取消与退款及付款相关隐私说明。

## 套餐、折扣和服务配置

1. 在 Paddle Live 的 **Catalog → Products** 建立所需方案和年付价格。以确认的币种、金额和税价模式为准。每个价格覆盖单个云盘，数量为 1，每年续费一次，无试用和地区价格覆盖。新的定价使用新的价格 ID，已有订阅按签约价格核对。[Paddle 价格目录](https://developer.paddle.com/build/products/create-products-prices/)
2. 在 **Checkout → Checkout configuration** 设置已批准主域名的默认支付链接，并启用结账折扣码。按需要从 **Catalog → Discounts → New discount** 建折扣。首单使用 100% 时选择百分比，打开结账折扣码，限定到本次使用的年付价格，关闭循环折扣。在同一结账页输入该码。订单提交前核对首年实付和下一期续费金额。[Paddle 折扣指南](https://developer.paddle.com/build/products/offer-discounts-promotions-coupons/)
3. 在 Cloudflare Workers Secrets 绑定 `PADDLE_LIVE_API_KEY`、`PADDLE_LIVE_CLIENT_TOKEN` 和 `PADDLE_LIVE_WEBHOOK_SECRET`。正式 API key 使用价格读取、交易读写、折扣读取、订阅读取和调整读取权限。正式签名与沙盒签名分开，由凭据持有人直接录入 Workers Secrets。[Paddle 鉴权](https://developer.paddle.com/api-reference/about/authentication/) · [Cloudflare Workers Secrets](https://developers.cloudflare.com/workers/configuration/secrets/)
4. 配置 Worker 绑定 `PADDLE_LIVE_CATALOG`。可使用 Worker Secret，避免发布时覆盖仪表盘单独设置的普通变量。以方案键 `go`、`plus`、`pro` 保存已经确认的价格，每项为 `{priceId, currency, amount, taxMode}`。金额为币种最小单位的字符串。含税为 `internal`，另计税为 `external`。可以先配置一个方案。合谱在创建交易前核对正式价格的币种、金额、税价模式和周期。
5. 在 Paddle Live 的 **Developer tools → Notifications** 添加 `/api/billing/paddle/live-webhook`，订阅 `transaction.completed`、`subscription.updated`、`subscription.activated`、`subscription.canceled`、`subscription.past_due`、`subscription.paused`、`subscription.resumed`、`adjustment.created` 和 `adjustment.updated`。通过既有发布流程应用 D1 迁移和部署 Worker。[Paddle Webhooks](https://developer.paddle.com/webhooks/about/)

## 首单与续费

- 先完成[隔离沙盒验收](paddle-sandbox.md)。正式环境从已有测试云盘发起，普通成员只能查看用量。由拥有者本人核对总额并提交。应用 100% 折扣时，核对正式交易为 `completed`、实收为零、回调成功、刷新后该云盘额度生效。另用一笔经本人确认的正金额交易核对真实扣款，发款到账在收款账户核对。
- 购买后通过合谱的 Paddle 入口或 Paddle 发来的订阅邮件管理续费。首单验证结束后选择期末取消，并核对合谱同步了取消状态与 Paddle 的下期不续费。若使用一次性测试折扣，完成后在 Paddle 停用。
- 每笔确认的交易提供对应期间的额度。期末取消在本期结束前保留已付权益。续费失败保留有效的已付期间，过期后恢复购买前的额度。立即取消或当前期间全额退款后，恢复购买前额度；部分退款不改变权益。恢复额度保留文件和成员，超出恢复后的额度时，相关新增操作受限。
- 若实际成交后未发放，核对 Paddle 的交易、通知投递与绑定云盘。创建结果未知时先查 Paddle，再处置预留，避免重复创建。拥有权在结账期间变更时由运营核对该笔交易。已订阅的云盘通过取消后重新订阅切换方案。
