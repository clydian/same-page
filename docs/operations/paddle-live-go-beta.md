# Go 正式环境零元验收

这是一次面向指定拥有者和指定已有测试云盘的验收。生产 Worker 的开关默认关闭。沙盒与正式交易分别使用各自的 API、客户端令牌、回调签名和交易记录。先走完 [Paddle 沙盒订单和 webhook](paddle-sandbox.md#go-首单验收)，再安排正式环境验收。

## 一、确认 Go 年付价格

在 Paddle 切到 **Live**。打开 **Catalog → Products**，确认获批的 Go 年付价格和对应的 `pri_` ID。记录实际币种、最小货币单位的常规定价，以及税价模式（`internal` 含税或 `external` 另计税）。价格需要启用，每一年计费一次，无试用期或地区价格覆盖。本次验收也需要确认结账默认支付链接使用已批准的合谱主域名。合谱沙盒的 CNY 含税年价可用来对照已有配置，正式币种、金额和税价模式由验收人确认。[Paddle 上线清单](https://developer.paddle.com/build/go-live-checklist/)

## 二、创建仅限这次验收的折扣

1. 在 Paddle Live 打开 **Catalog → Discounts**，新建一个标准百分比折扣，折扣为 **100%**。
2. **Restrict to** 选定唯一的 Go 年付价格（`pri_`），范围精确到价格。关闭 **Recurring** 和在结账页兑换的选项。无需生成优惠码。可将使用次数上限设为 1 作为补充，合谱在服务端检查账号和云盘。
3. 保存后记下 `dsc_` ID。核对该折扣是有效的、只应用首期并且无法由买家在结账页手动兑换。验收期间保留这份配置直到订阅取消核对完成。[Paddle 折扣字段](https://developer.paddle.com/api-reference/discounts/create-discount/)

## 三、授权配置后开启一次验收

由有权限的操作者在 Cloudflare 中管理目标 Worker 的加密 Secrets，通过批准的发布流程应用迁移并开启验收。凭据只进入 Workers 的 Secret 存储，协作时可由持有人自行录入或用获授权的环境绑定。若在 Dashboard 操作，先确认当前操作是否会生成或部署版本。[Cloudflare Workers Secrets](https://developers.cloudflare.com/workers/configuration/secrets/)

- `PADDLE_LIVE_GO_BETA_API_KEY` 使用 Paddle Live **My account → Settings → Authentication** 中的受限 API key，权限仅需 `price.read`、`discount.read`、`transaction.read`、`transaction.write`、`subscription.read`。[Paddle API 鉴权](https://developer.paddle.com/api-reference/about/authentication/)
- `PADDLE_LIVE_GO_BETA_CLIENT_TOKEN` 使用上述认证页面的 Live 客户端令牌。**Developer tools → Notifications** 添加仅发出 `transaction.completed` 的目标，正式路径为 `/api/billing/paddle/live-go-beta-webhook`，为该目标配置独立的 `PADDLE_LIVE_GO_BETA_WEBHOOK_SECRET`。[Paddle Webhook](https://developer.paddle.com/webhooks/about/)
- 在受控的 Worker 环境中绑定 `PADDLE_LIVE_GO_BETA_OWNER_USER_ID` 和 `PADDLE_LIVE_GO_BETA_DRIVE_ID`，并填入 `PADDLE_LIVE_GO_BETA_PRICE_ID`、`PADDLE_LIVE_GO_BETA_DISCOUNT_ID`、`PADDLE_LIVE_GO_BETA_CURRENCY`、`PADDLE_LIVE_GO_BETA_UNIT_AMOUNT` 和 `PADDLE_LIVE_GO_BETA_TAX_MODE`。核对人、云盘、价格、折扣和主域名后，才启用 `PADDLE_LIVE_GO_BETA_ENABLED=true`。合谱只在受控入口创建并复用该笔交易。

## 四、本人结账并核对停止续费

1. 用指定拥有者账号进入测试云盘 **设置 → 基本信息 → Go 正式环境验收**。由本人核对首年实收为零、价格和周期均正确后完成结账。看到任何非零总额就关闭结账并核对配置。
2. 在 Paddle Live **Transactions** 核对交易为完成、总额为零，**Notifications** 核对签名回调成功。刷新用量，核对 Go 及该测试云盘的 5 GB 和 25 名成员上限（已有更高额度时保留）。用另一个账号和云盘核对入口的范围。
3. 在 Paddle Live **Subscriptions** 找到该笔交易关联的订阅，选择取消并在**当前计费周期结束时**生效。返回合谱用量页点 **核对是否取消续费**。验收完成的条件是 Paddle 显示期末取消且没有下一笔续费交易，或订阅已正式取消。[Paddle 取消订阅](https://developer.paddle.com/api-reference/subscriptions/cancel-subscription/)
4. 核对完成后停用该折扣和 Beta 开关。若交易创建结果未知，先在 Paddle 核对同一笔意图与交易后再处置预留记录。若交易已完成但权益未发放，先查正式 webhook 通知日志和当前拥有权。

这份验收以正式结账、零元交易、回调、该云盘开通和停止续费为交付证据。正金额付款与实际入账单独验收。
