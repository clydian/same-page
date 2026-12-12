# Go 与 Plus 一次付费使用一年

已登录且加入符合条件的 Free 云盘的成员，可以从「基本信息 → 升级」购买 Go 或 Plus。已有一次付费 Go 的云盘由拥有者安排接续 Plus。提前续买从已有有效期末接续，一次付费订单到期没有自动扣款。权益属于云盘。发票和账单仅在付款人的账户中显示，退出云盘后仍可查看。

## 开放 Plus

1. 核对 SamePage Plus 的 Live 标准价格为一次付费，`billing_cycle` 和 `trial_period` 都是 `null`，数量上下限都为 1。基础价格 USD 79，只为中国大陆（`CN`）覆盖 CNY 399，税另计（`external`）。用同一把 Live Worker API 密钥验证 CN 与 US 的未税预览，以及下方原有权限和已完成交易读回。Paddle 的地区换汇与付款方式设置沿用 Go。[地区定价](https://developer.paddle.com/build/products/offer-localized-pricing/) · [微信支付](https://developer.paddle.com/concepts/payment-methods/wechat/)
2. 先发布 D1 迁移 `0056_paddle_one_time_paid_terms.sql`、Worker 和客户端。确认新版客户端的用量请求携带 `billing=plus-v1`，Go 仍可用。旧 Worker 无法加载 Plus 的一次付费条目。已开立的历史 Plus 订单按其快照结算，已订阅的用户可继续管理原订阅。[合谱发布流程](production-release.md)
3. 在原 `PADDLE_LIVE_CATALOG` 对象中加入 `"plus":{"priceId":"pri_…","productId":"pro_…","purchaseMode":"one_time"}`，其余条目原样保留。购买暂停时移除该条目，继续运行新版 Worker 来结算已创建的订单。
4. 由获授权付款人在标准 Free 云盘的「基本信息 → 升级」选 Plus。桌面浏览器用实际大陆账单地址检查 Paddle 是否显示微信扫码，同时核对未税 ¥399。其他地区用实际账单地址检查银行卡和未税 USD 79。核对税费与最终金额后由付款人确认。确认订单完成且收款成功后，合谱应显示 25 GB、100 位成员、到期日，账户中可查看发票。已有一次付费 Go 的云盘，结账前应显示 Plus 开始日期，Go 到期接续 Plus。过渡期间保持 Go 的原额度，已排期时不再接受新订单。

## Go 发布与配置

1. 在 Paddle Live 的 SamePage Go 商品（`pro_01m95camwn2rr9ggg8rftbk4gs`）下新增 **One-time** 标准价格。确认 API 回读的 `billing_cycle` 和 `trial_period` 都是 `null`。基础价格 USD 19，只为中国大陆（`CN`）覆盖 CNY 99，税另计（`external`），数量上下限都为 1。记录商品和新价格的 ID，原订阅使用的价格及订单继续保留。[Paddle 地区定价](https://developer.paddle.com/build/products/offer-localized-pricing/)
2. 核对 Paddle Live 已启用 **WeChat Pay**。Paddle 在桌面结账、账单国家为中国且币种为 CNY 或 USD 时提供扫码。预览 CN 和 US 两个账单地址分别得到 CNY 99 和 USD 19 的未税小计。非 USD 自动换汇须关闭，修改这个商户级设置前检查其他商品。[微信支付](https://developer.paddle.com/concepts/payment-methods/wechat/) · [报价预览](https://developer.paddle.com/api-reference/transactions/preview-transaction-create/)
3. 通过既有发布流程应用 D1 迁移至 `0055_go_one_time.sql`，并发布 Worker 和客户端。核对 Paddle 默认付款链接为 `https://samepage.clyapps.com/api/billing/paddle/pay`，以及原有三个 Live Worker 凭据和通知目标有效。[合谱发布流程](production-release.md) · [默认付款链接](https://developer.paddle.com/build/transactions/default-payment-link/)
4. 核对通知目标为 `https://samepage.clyapps.com/api/billing/paddle/live-webhook`。使用真实平台事件，包括 `transaction.ready`、`transaction.updated`、`transaction.canceled`、`transaction.completed`、`adjustment.created`、`adjustment.updated`。继续保留原订阅的 `subscription.updated`、`subscription.activated`、`subscription.canceled`、`subscription.past_due`、`subscription.paused` 和 `subscription.resumed`。[通知目标](https://developer.paddle.com/webhooks/about/notification-destinations/)
5. 完成下方只读预检后，将 `PADDLE_LIVE_CATALOG` 的 Go 条目替换为 `{"go":{"priceId":"pri_…","productId":"pro_…","purchaseMode":"one_time"}}`，保留其他现有价格条目。旧 Go 配置不再接受新订单。发布后的客户端在结账前记录一次性购买条款，原待付款订单可按原条款继续，已开通的自动续费订阅由付款人在 Paddle 管理。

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

## 微信首单验收

如果今后已授权的 Live 测试计划使用测试折扣，先在 Paddle 结账应用获准的折扣，再核对币种和最终待付金额与授权一致，最后由付款人确认。零元单可验结账和权益发放，微信真实扣款仍需正金额交易验证。

1. 由付款人用桌面浏览器打开标准 Free 云盘，从「基本信息 → 升级」购买 Go。账单地址选实际大陆地址。确认未税价 ¥99、完整应付金额、一次性交易，再由本人决定是否用微信扫描 Paddle 的二维码。
2. 授权和完成收款之间，合谱显示「正在确认付款」。关闭付款窗口后可回到同一笔订单查看进度。在 Paddle 查到同一笔 `completed` 交易、付款方式为 `wechat_pay` 且已捕获金额，核对签名通知成功返回 `2xx`。合谱仅为该云盘开通 Go，标准 Free 云盘显示 5 GB、25 位成员和到期日。
3. 付款人在个人账户核对发票。只有用微信支付正金额并看到 Paddle 捕获的这笔交易，才验证了真实扣款。折扣测试可验证订单和权益路径。实际发款入账按 Paddle 结算记录另行核对。历史订阅的收据链接和更新付款方式链接仍应分别验收。[微信完成事件](https://developer.paddle.com/changelog/2025/wechat-pay-payment-method/) · [发票](https://developer.paddle.com/api-reference/transactions/get-transaction-invoice/)

## 创建结账中断

- 在 Live 通知目标中核对已订阅 [`transaction.created`](https://developer.paddle.com/webhooks/transactions/transaction-created/)。若没有这项通知，丢失创建响应的草稿可能一直没有后续事件。原有的 ready、updated、canceled、completed 交易通知仍需保留。
- 创建请求收到 [Paddle 限流拒绝](https://developer.paddle.com/errors/shared/too_many_requests/)（HTTP 429 且错误码为 `too_many_requests`）后，合谱按 `Retry-After` 的秒数暂停这个云盘的新结账，缺少有效秒数时等待 60 秒。到时由用户再次选择方案。
- 超时、5xx、缺少明确错误码的 429 或无法解析的响应均保留原记录。原付款人可从「基本信息 → 云盘订阅」刷新或反馈问题。合谱只用验签通过的 API 交易通知定位 `custom_data.samepage_live_checkout` 对应的创建记录，回读并核对交易号、原标识和方案后才能继续原单或确认已取消。开通权益仍须通过结算核验。
- 若一直未恢复，获授权的维护人员应按云盘、付款人和创建时间定位原记录，核对同一标识的 Paddle 交易和通知投递。存在对应通知时可请求重送。没有可靠依据时保持锁定，包括旧版遗留的 `creating` 记录。刷新、等待超时或查不到交易都不能证明未创建。

## 退款、续买与提醒

- 同一云盘只允许一笔待确认订单。其他成员只看到升级正在处理。若 Paddle 创建结果未知，先核对该笔交易，避免重复下单。若换了账单国家但结账仍显示旧价，停止提交；合谱不会按错价发放权益。
- 全额退款撤销该笔订单购买的期间。其他订单及其期限保留，部分退款不改变权益。有效期结束后恢复原额度，文件、乐谱和成员保留，超出额度时限制新增。
- 云盘拥有者打开云盘时，合谱在有效期末前 60 天和 7 天内各提示一次。按当前连续有效期和拥有者去重，续买后使用新到期日。提示只包含到期日，不发送邮件或披露付款信息。
