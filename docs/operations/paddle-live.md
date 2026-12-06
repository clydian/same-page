# Go 一次付费使用一年

已登录且加入非预览云盘的成员，可以从「基本信息 → 升级」为符合条件的云盘购买 Go。提前续买从已有有效期末接续，一次付费订单到期没有自动扣款。Go 权益属于云盘。发票和账单仅在付款人的账户中显示，退出云盘后仍可查看。

## 发布与配置

1. 在 Paddle Live 的 SamePage Go 商品（`pro_01m95camwn2rr9ggg8rftbk4gs`）下新增 **One-time** 标准价格。确认 API 回读的 `billing_cycle` 和 `trial_period` 都是 `null`。基础价格 USD 19，只为中国大陆（`CN`）覆盖 CNY 99，税另计（`external`），数量上下限都为 1。记录商品和新价格的 ID，原订阅使用的价格及订单继续保留。[Paddle 地区定价](https://developer.paddle.com/build/products/offer-localized-pricing/)
2. 核对 Paddle Live 已启用 **WeChat Pay**。Paddle 在桌面结账、账单国家为中国且币种为 CNY 或 USD 时提供扫码。预览 CN 和 US 两个账单地址分别得到 CNY 99 和 USD 19 的未税小计。非 USD 自动换汇须关闭，修改这个商户级设置前检查其他商品。[微信支付](https://developer.paddle.com/concepts/payment-methods/wechat/) · [报价预览](https://developer.paddle.com/api-reference/transactions/preview-transaction-create/)
3. 通过既有发布流程应用 D1 迁移至 `0055_go_one_time.sql`，并发布 Worker 和客户端。核对 Paddle 默认付款链接为 `https://samepage.clyapps.com/api/billing/paddle/pay`，以及原有三个 Live Worker 凭据和通知目标有效。新路径沿用 `price.read`、`transaction.read`、`transaction.write`、`currency_conversion.read`，已有订阅仍需 `subscription.read`。[合谱发布流程](production-release.md) · [默认付款链接](https://developer.paddle.com/build/transactions/default-payment-link/)
4. 核对通知目标为 `https://samepage.clyapps.com/api/billing/paddle/live-webhook`。使用真实平台事件，包括 `transaction.ready`、`transaction.updated`、`transaction.canceled`、`transaction.completed`、`adjustment.created`、`adjustment.updated`。继续保留原订阅的 `subscription.updated`、`subscription.activated`、`subscription.canceled`、`subscription.past_due`、`subscription.paused` 和 `subscription.resumed`。[通知目标](https://developer.paddle.com/webhooks/about/notification-destinations/)
5. 将 `PADDLE_LIVE_CATALOG` 的 Go 条目替换为 `{"go":{"priceId":"pri_…","productId":"pro_…","purchaseMode":"one_time"}}`，保留其他现有价格条目。旧 Go 配置不再接受新订单。发布后的客户端在结账前记录一次性购买条款，原待付款订单可按原条款继续，已开通的自动续费订阅由付款人在 Paddle 管理。

## 微信首单验收

1. 由付款人用桌面浏览器打开标准 Free 云盘，从「基本信息 → 升级」购买 Go。账单地址选实际大陆地址。确认未税价 ¥99、完整应付金额、一次性交易，再由本人决定是否用微信扫描 Paddle 的二维码。
2. 授权和完成收款之间，合谱显示「正在确认付款」。关闭付款窗口后可回到同一笔订单查看进度。在 Paddle 查到同一笔 `completed` 交易、付款方式为 `wechat_pay` 且已捕获金额，核对签名通知成功返回 `2xx`。合谱仅为该云盘开通 Go，标准 Free 云盘显示 5 GB、25 位成员和到期日。
3. 付款人在个人账户核对发票。只有用微信支付正金额并看到 Paddle 捕获的这笔交易，才验证了真实扣款。折扣测试可验证订单和权益路径。实际发款入账按 Paddle 结算记录另行核对。历史订阅的收据链接和更新付款方式链接仍应分别验收。[微信完成事件](https://developer.paddle.com/changelog/2025/wechat-pay-payment-method/) · [发票](https://developer.paddle.com/api-reference/transactions/get-transaction-invoice/)

## 退款、续买与提醒

- 同一云盘只允许一笔待确认订单。其他成员只看到升级正在处理。若 Paddle 创建结果未知，先核对该笔交易，避免重复下单。若换了账单国家但结账仍显示旧价，停止提交；合谱不会按错价发放权益。
- 全额退款撤销该笔订单购买的期间。其他订单及其期限保留，部分退款不改变权益。有效期结束后恢复原额度，文件、乐谱和成员保留，超出额度时限制新增。
- 云盘拥有者打开云盘时，合谱在有效期末前 60 天和 7 天内各提示一次。按当前连续有效期和拥有者去重，续买后使用新到期日。提示只包含到期日，不发送邮件或披露付款信息。
