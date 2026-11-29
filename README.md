# 时鉴 DAO · shijiandao

> **稻米是唯一计价与支付手段。发任务、卖住宿餐饮、买服务，都用稻米结算。**
>
> 平台不碰钱、不记账、不托管 —— 每笔钱都从付款人的 Rice 账户，直接进收款方的收款钱包。

48 小时比赛版。唯一的交易能力来自 xjdao：`POST /v1/payment-intents` + 查单。
没有余额、没有转账、没有资金池 —— 接口没有的，这里一个都不做。

---

## 1. 跑起来

```bash
pnpm install
cp .env.example .env      # DEV_LOGIN=1 + RICE_MOCK=1
pnpm dev                  # API :8788 / Web :5174
node scripts/demo.mjs     # 4 个任务/服务 + 3 条记录
node scripts/smoke.mjs    # 23 项断言
```

登录：右上「登录」→ **alice（发布者/提供者）/ bob（接单者）/ carol**。

---

## 2. 谁收钱：一个 Rice 收款应用

| 收款方 | 收款应用 |
| --- | --- |
| 平台 | `.env` 里的 `RICE_PAYMENT_KEY`（收实践存证费） |
| 用户（接任务 / 卖住宿餐饮） | 自己注册的收款应用，在我的页绑定 |

用户绑定：`POST /api/me/payee { appId, credential, walletId?, pointId? }`
建单时后端用**收款方的凭证**调 `payment-intents`，钱进**收款方的钱包**。

---

## 3. 两条业务线

### 任务（撮合）
```
发布（免费，标价即赏金）→ 申请 → 发布者选人 → 提交成果（图片+说明+sha256）
→ 发布者见证通过 → 生成付款单（收款方=完成者）→ 发布者跳收银台付稻米 → 完成
```
驳回：填理由退回进行中，可重提。

### 服务（住宿 / 餐饮 / 手艺）
```
提供者发布（标题/说明/地点/价格）→ 买家「立即购买」→ 付稻米给提供者 → 完成
```

### 实践链（付费存证，附加亮点）
```
写记录 → 付 10 稻米给平台 → 回跳查单 → 落链（照片+正文+时间戳 → sha256，不可改）
```

---

## 4. 支付链路（两条业务线共用）

```
POST /v1/payment-intents（收款方凭证 + external_order_id + 整数字符串金额）
   ↓ 202 { checkoutUrl }
客户端跳 Rice 收银台（校验 origin + /point-checkout/）
   ↓ 用户确认付款 → 回跳
GET /rice/return?rice_order_id=…
   ↓ 服务端 GET /v1/payment-intents/{id}（收款方凭证）
五项核对：id / external_order_id / point_id / amount / transaction_id
   ↓ 通过 → 同一事务
payments.paid + 业务对象推进（任务完成 / 服务完成 / 记录落链）
```

- 先落库再调 Rice；超时用同一 `external_order_id` 重试。
- 幂等：`payments.result_id` 唯一；重复回跳不重复推进。
- 兜底：`startPaymentReconcile` 每分钟扫 pending。

---

## 5. xjdao 接入

| 能力 | 用法 |
| --- | --- |
| 登录 | OAuth2 + PKCE S256，服务端换码取 `sub`（同意页 `www.semi.im`，API `api.semi.im`） |
| 收稻米 | `POST /v1/payment-intents` + `GET /v1/payment-intents/{id}`，可按收款方凭证调用 |
| 分享 | ≤300 字文本 + 打开 `/compose`；落地页 `/share/record/:id` |

接口没有：余额查询、用户间转账、webhook、退款、订单列表。所以本应用没有余额页与转账。

---

## 6. 页面

| 路由 | 内容 |
| --- | --- |
| `/` | 主张 + 任务 + 最新记录 |
| `/tasks` | 任务 / 服务 两个 tab，发布、申请/购买 |
| `/tasks/:id` | 详情与全部操作（申请/选人/提交/见证/付款/购买） |
| `/chain` | 实践链：记一笔（付费）+ 时间轴 + 分享 |
| `/me` | 资料、收款应用绑定、我的记录、支付记录 |
| `/login` | xjdao 登录 + 开发登录 |

---

## 7. 数据模型

```
users            账户 + 收款应用绑定（payee_app_id / payee_credential / payee_wallet_id）
tasks            任务与服务（kind: task | service）
applications     申请
submissions      提交（图片 + sha256）
payments         支付单（kind, payee_user_id, amount, rice_*, status, result_id）
records          实践记录（hash, created_at）
uploads          图片（url + sha256）
task_events      任务链路事件
sessions / login_attempts / share_events
```

无余额表、无流水表。

---

## 8. 部署

```bash
pnpm build && NODE_ENV=production pnpm start
```

```dotenv
NODE_ENV=production
APP_ORIGIN=https://your-domain.com
SESSION_SECRET=<32B random>
DEV_LOGIN=0
RICE_MOCK=0
XJDAO_CLIENT_ID=…  XJDAO_CLIENT_SECRET=…  XJDAO_REDIRECT_URI=https://your-domain.com/auth/xjdao/callback
RICE_PAYMENT_KEY=…  RICE_POINT_ID=…  MERCHANT_RETURN_URL=https://your-domain.com/rice/return
RECORD_PRICE=10
```

**付款人不能是收款账号本人**；真实环境下每个收款用户都要先绑定自己的收款应用。

---

## 9. 验收

`node scripts/smoke.mjs` → 23/23：

```
登录 → 上传 → 写记录(202) → 付款 → 回跳 → 落链 → 重复回跳不重复 → 分享 ≤300
→ 发布任务 → 不能接自己的 → 申请 → 选人 → 提交 → 见证通过出付款单
→ 付款 → 任务完成 → 付款单收款方=完成者 → 智能体探活 → 未登录 401
```
