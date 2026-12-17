# Go 与 Plus 一次付费使用一年

已登录且加入符合条件的 Free 云盘的成员，可以从「基本信息 → 升级」购买 Go 或 Plus。已有一次付费 Go 的云盘由拥有者安排接续 Plus。提前续买从已有有效期末接续，一次付费订单到期没有自动扣款。权益属于云盘。发票和账单仅在付款人的账户中显示，退出云盘后仍可查看。

## 发布可售目录

正式目录是 `wrangler.jsonc` 的 `vars.PADDLE_LIVE_OFFERS` JSON 对象。每版包含 `version` 以及可选的 `go`、`plus`，字段金额单位为分。下面的商品和价格编号是占位符，须替换为经过核对的 Paddle Live 编号。

```json
{
  "version": "go-plus-1",
  "go": {
    "priceId": "pri_…",
    "productId": "pro_…",
    "pricing": {
      "base": { "currency": "USD", "amount": "1900" },
      "china": { "country": "CN", "currency": "CNY", "amount": "9900" }
    }
  },
  "plus": {
    "priceId": "pri_…",
    "productId": "pro_…",
    "pricing": {
      "base": { "currency": "USD", "amount": "7900" },
      "china": { "country": "CN", "currency": "CNY", "amount": "39900" }
    }
  }
}
```

1. 核对选中的两个 Paddle 价格为有效的一次付费标准价格，`billing_cycle` 和 `trial_period` 均为 `null`，数量上下限为 1，税另计（`external`）。用发布 Worker 所用的 Live API 密钥，对 Go 和 Plus 各预览中国大陆和美国账单地址。未税小计应分别是 Go CNY 99／USD 19、Plus CNY 399／USD 79。非 USD 自动换汇须关闭，修改商户级设置前检查其他商品。[地区定价](https://developer.paddle.com/build/products/offer-localized-pricing/) · [报价预览](https://developer.paddle.com/api-reference/transactions/preview-transaction-create/)
2. 首次切换用同一版本发布完整目录、Worker 和客户端。先应用排在 `0060_transcription_jobs.sql` 之后的 `0061_paddle_offer_snapshot.sql`，再发布读取报价快照的 Worker 和客户端。Paddle 凭据继续使用 Worker Secrets，并核对 `/api/billing/paddle/pay` 默认付款链接和 `/api/billing/paddle/live-webhook` 通知目标。[合谱发布流程](production-release.md)
3. 发布后在方案页和符合条件的 Free 云盘「基本信息 → 升级」检查两地报价与购买入口。确认新版客户端的用量请求携带 `billing=catalog-v1`。有 Go 有效期的云盘仍可由拥有者安排接续 Plus。已获授权的实际付款按下方流程验收。
4. 日常改价在 Paddle 新建价格，再只改目录的版本、价格编号和报价。暂停新购时从下一版移除对应条目。页面和新单使用这次发布的目录，已创建订单用保存的报价结账和结算。保留仍被待付款订单或历史订阅使用的 Paddle 价格和记录。配置异常会暂停由该目录发起的新单，已有订单的通知与账单管理仍按原记录处理。

改价需要回退时，通过发布流程恢复上一版目录，继续使用能读取 `offer_snapshot` 的 Worker。这样回退之前建好的订单仍可结算。

通知目标继续接收 `transaction.created`、`transaction.ready`、`transaction.updated`、`transaction.canceled`、`transaction.completed`、`adjustment.created`、`adjustment.updated`。已存在的订阅仍通过 `subscription.updated`、`subscription.activated`、`subscription.canceled`、`subscription.past_due`、`subscription.paused` 和 `subscription.resumed` 同步。[通知目标](https://developer.paddle.com/webhooks/about/notification-destinations/)

### Worker API 密钥的最小权限

| 权限 | Worker 用途 |
| --- | --- |
| `price.read`、`currency_conversion.read` | 直接读取价格与自动换汇设置，核对 Go 和 Plus 地区报价。 |
| `transaction.write` | 创建交易和取消待付款交易。Paddle 的写权限自动包含 `transaction.read`，覆盖报价预览、交易回读和下载发票。 |
| `address.read`、`discount.read`、`adjustment.read` | 读取结算请求 `include=discount,adjustments,address` 中展开的关联对象。读取待付款的地区报价订单 `include=address` 也需要 `address.read`。 |
| `subscription.read` | 核对历史订阅、自动续费和状态变更。 |
| `customer_portal_session.write` | 仅用于保留历史订阅在合谱内的「管理账单」入口。Paddle 用它控制订阅响应中的 `management_urls`，合谱在交给付款人前移除登录 token。 |

`include` 中的每种关联对象都需要对应的读取权限。下单成功只验证了创建路径。缺少关联对象权限时，Paddle 的回读可返回 403，合谱的结算回调会返回 502。[Paddle 权限规则](https://developer.paddle.com/api-reference/about/permissions/)

### 开放购买前的只读预检

由获授权的操作者在安全环境中使用与 Worker 的 `PADDLE_LIVE_API_KEY` 相同的 Live API 密钥，请求使用 `Paddle-Version: 1`。只记录 HTTP 状态、Paddle 错误码和核对结果。密钥、真实订单号、返回载荷和门户链接都留在安全环境内。

1. 选一笔获授权查看且已完成的 Go 交易，调用 `GET /transactions/{transaction_id}?include=discount,adjustments,address`。确认返回 200、状态为 `completed`、展开地址的 ID 与 `address_id` 一致，以及账单国家、币种和未税小计匹配 Go 报价。折扣和调整按该笔交易实际情况核对，Paddle 仅在存在关联记录时展开它们。[Paddle 交易回读](https://developer.paddle.com/api-reference/transactions/get-transaction/)
2. 对一笔已有的自动续费订阅调用 `GET /subscriptions/{subscription_id}`。确认返回 200、订阅与交易对应。若保留合谱内的管理入口，再确认 `management_urls` 提供查看或取消链接。[Paddle 订阅读取](https://developer.paddle.com/api-reference/subscriptions/get-subscription/)
3. 如果没有可用的已完成交易或历史订阅，至少用同一把密钥调用 Live API 根路径 `GET /`，核对 `caller.permissions` 并记下哪项实际回读仍待验。有 403 时先核对缺少的权限，通过下单或报价预览不能代替结算权限核验。[Paddle 权限核对](https://developer.paddle.com/api-reference/about/permissions/)

## 正式结账与首单验收

如果今后已授权的 Live 测试计划使用测试折扣，先在 Paddle 结账应用获准的折扣，再核对币种和最终待付金额与授权一致，最后由付款人确认。零元单可验结账和权益发放，微信真实扣款仍需正金额交易验证。

1. 从标准 Free 云盘的「基本信息 → 升级」选择待验方案，使用实际账单地址核对币种、未税小计、税费和完整应付金额。银行卡由 Paddle 提供。Paddle 在商户已启用微信支付、账单国家为中国大陆、桌面结账且币种为 CNY 或 USD 的一次性交易中提供微信扫码。[微信支付](https://developer.paddle.com/concepts/payment-methods/wechat/) · [银行卡](https://developer.paddle.com/concepts/payment-methods/card/)
2. 由获授权的付款人确认付款。微信授权后等待收款时，合谱显示「正在确认付款」，仍可回到同一笔订单查看。Paddle 返回同一笔 `completed` 交易且实收后，核对签名通知返回 `2xx`。标准 Free 云盘购买 Go 后显示 5 GB、25 位成员和到期日，购买 Plus 后显示 25 GB、100 位成员和到期日。已有 Go 的云盘若安排接续 Plus，先保留 Go 的额度，到期再启用 Plus。
3. 付款人在个人账户核对发票。微信真实扣款的证据是 Paddle 记录的 `wechat_pay` 及正金额捕获。折扣测试可验证订单和权益路径。实际发款入账按 Paddle 结算记录核对。历史订阅的收据链接和更新付款方式链接应分别验收。[微信完成事件](https://developer.paddle.com/changelog/2025/wechat-pay-payment-method/) · [发票](https://developer.paddle.com/api-reference/transactions/get-transaction-invoice/)

## 创建结账中断

- 在 Live 通知目标中核对已订阅 [`transaction.created`](https://developer.paddle.com/webhooks/transactions/transaction-created/)。若没有这项通知，丢失创建响应的草稿可能一直没有后续事件。原有的 ready、updated、canceled、completed 交易通知仍需保留。
- 创建请求收到 [Paddle 限流拒绝](https://developer.paddle.com/errors/shared/too_many_requests/)（HTTP 429 且错误码为 `too_many_requests`）后，合谱按 `Retry-After` 的秒数暂停这个云盘的新结账，缺少有效秒数时等待 60 秒。到时由用户再次选择方案。
- 超时、5xx、缺少明确错误码的 429 或无法解析的响应均保留原记录。原付款人可从「基本信息 → 云盘订阅」刷新或反馈问题。合谱只用验签通过的 API 交易通知定位 `custom_data.samepage_live_checkout` 对应的创建记录，回读并核对交易号、原标识和方案后才能继续原单或确认已取消。开通权益仍须通过结算核验。
- 若一直未恢复，获授权的维护人员应按云盘、付款人和创建时间定位原记录，核对同一标识的 Paddle 交易和通知投递。存在对应通知时可请求重送。没有可靠依据时保持锁定，包括旧版遗留的 `creating` 记录。刷新、等待超时或查不到交易都不能证明未创建。

## 退款、续买与提醒

- 同一云盘只允许一笔待确认订单。其他成员只看到升级正在处理。若 Paddle 创建结果未知，先核对该笔交易，避免重复下单。若换了账单国家但结账仍显示旧价，停止提交；合谱不会按错价发放权益。
- 全额退款撤销该笔订单购买的期间。其他订单及其期限保留，部分退款不改变权益。有效期结束后恢复原额度，文件、乐谱和成员保留，超出额度时限制新增。
- 云盘拥有者打开云盘时，合谱在有效期末前 60 天和 7 天内各提示一次。按当前连续有效期和拥有者去重，续买后使用新到期日。提示只包含到期日，不发送邮件或披露付款信息。
