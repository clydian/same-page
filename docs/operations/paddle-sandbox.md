# 云盘升级的 Paddle 沙盒验收

首发购买流程从已有云盘设置的「基本信息」进入。拥有者可选择能提升该盘额度的 Go、Plus 或 Pro。当前沙盒流程应用容量和成员数时保留存量更大的额度，乐谱数由容量约束。配置齐全时，入口才会在隔离环境的拥有者用量区下方出现。

使用独立的测试 Worker 和 D1，或使用本地 Worker 数据。`PADDLE_SANDBOX_API_KEY` 仅需读取价格和创建交易的权限，`PADDLE_SANDBOX_CLIENT_TOKEN` 使用 `test_` token，`PADDLE_SANDBOX_WEBHOOK_SECRET` 绑定沙盒通知目的地的凭据。将三个沙盒价格 ID 分别绑定到 `PADDLE_SANDBOX_GO_PRICE_ID`、`PADDLE_SANDBOX_PLUS_PRICE_ID` 和 `PADDLE_SANDBOX_PRO_PRICE_ID`。这三个价格应为人民币年度周期、含税、无试用和地域覆盖，对应 ¥99、¥199、¥399。通过环境 Secret 管理凭据。

在沙盒配置默认支付链接，并将 `transaction.completed` 发送到隔离服务的 `/api/billing/paddle/sandbox-webhook`。本地测试可以按 Paddle 指南转发这一路径，请使用测试身份及独立测试数据。[Paddle 沙盒上线清单](https://developer.paddle.com/build/go-live-checklist/) · [Webhook 快速开始](https://developer.paddle.com/webhooks/about/)

## Go 首单验收

- [ ] **Paddle 沙盒订单。** 拥有者从已有的测试云盘打开 Go 测试结账，核对 ¥99 含税年价，使用 Paddle 测试卡完成订单。确认交易完成、签名回调送达、刷新后只有该云盘获得权益。重发回调，确认只发放一次，并用普通成员验证无法创建交易。若交易创建结果未确认，先查沙盒交易状态再处置。
- [ ] **正式环境 Beta。** 先确认正式币种、计税方式、价格映射和该账户实际可用的付款方式。由服务端将 Go 的结账和发放限定为一个指定用户及一个已有测试云盘。可用仅限这次验收、仅首期的 100% 折扣验证正式结账、回调和开通。零元订单必须走独立的内部规则，普通订单继续严格校验价格和金额。验收后取消测试订阅并停用折扣。[Paddle 上线清单](https://developer.paddle.com/build/go-live-checklist/#test-and-go-live)
- [ ] **本人确认扣款。** 如需验证实扣，由验收人确认结账显示的金额、税额和周期，并亲自完成一笔金额大于零的正式 Go 订单。核对支付、回调、云盘权益及 Paddle 交易与余额记录。另在 Paddle 发款后核对实际收款账户的入账。[Paddle 发款说明](https://www.paddle.com/help/manage/get-paid/when-and-how-do-i-get-paid)

公开打赏单独评估。Paddle 禁止未销售实际软件或服务的纯打赏，本清单只验收 Go 订阅。[Paddle 可接受使用政策](https://www.paddle.com/help/start/intro-to-paddle/what-am-i-not-allowed-to-sell-on-paddle)

当前沙盒仅从 `transaction.completed` 发放首次升级。正式发布还需实现并验收续费失败、期末取消、退款、降级和数据取回，并确认生效的付款条款和隐私说明。
