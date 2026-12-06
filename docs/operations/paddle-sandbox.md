# 云盘升级的 Paddle 沙盒验收

首发购买流程从已有云盘设置的用量页进入。拥有者可选择能提升该盘额度的 Go、Plus 或 Pro。当前沙盒流程应用容量和成员数时保留存量更大的额度，乐谱数由容量约束。配置齐全时，入口才会在隔离环境的拥有者用量页出现。

使用独立的测试 Worker 和 D1，或使用本地 Worker 数据。`PADDLE_SANDBOX_API_KEY` 仅需读取价格和创建交易的权限，`PADDLE_SANDBOX_CLIENT_TOKEN` 使用 `test_` token，`PADDLE_SANDBOX_WEBHOOK_SECRET` 绑定沙盒通知目的地的凭据。将三个沙盒价格 ID 分别绑定到 `PADDLE_SANDBOX_GO_PRICE_ID`、`PADDLE_SANDBOX_PLUS_PRICE_ID` 和 `PADDLE_SANDBOX_PRO_PRICE_ID`。这三个价格应为人民币年度周期、含税、无试用和地域覆盖，对应 ¥99、¥199、¥399。通过环境 Secret 管理凭据。

在沙盒配置默认支付链接，并将 `transaction.completed` 发送到隔离服务的 `/api/billing/paddle/sandbox-webhook`。本地测试可以按 Paddle 指南转发这一路径，请使用测试身份及独立测试数据。[Paddle 沙盒上线清单](https://developer.paddle.com/build/go-live-checklist/) · [Webhook 快速开始](https://developer.paddle.com/webhooks/about/)

- 用现有测试云盘打开「Paddle 沙盒升级」，核对所选套餐、含税总额和年度计费，再完成沙盒付款。
- 用量页刷新后核对额度和 Paddle 交易状态。重发同一回调，检查云盘不会重复更新。用不同登录身份确认只有拥有者能创建升级。
- 若回到页面看到交易正在处理，查看 Paddle 沙盒中的交易状态后再处置。系统保留创建结果未确认的标记，以免重试创建第二笔交易。

正式发布需要补齐订阅生命周期，包括续费失败、期末取消、退款、降级和数据取回。还需验收 live 账号的价格、真实结账、权益和入账，并确认付款相关条款及隐私说明的生效版本。
