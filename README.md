# 时鉴 DAO · shijiandao

> **花 10 稻米，把一次实践钉在时间里。**
>
> 用时间去见证，用互鉴建立信任，用平权保证每个人都有机会。

48 小时比赛版。交易形态只有一个，且完全落在 xjdao 提供的接口上：
**用户把稻米付给应用（Rice payment-intents）→ 服务端查单核验 → 才写入实践链。**
没有站内余额、没有转账、没有权益核销 —— 接口没有的能力，这里一个都不做。

---

## 1. 30 秒跑起来

```bash
pnpm install
cp .env.example .env      # DEV_LOGIN=1 + RICE_MOCK=1，无凭证也能跑全链路
pnpm dev                  # API :8788 / Web :5174

node scripts/demo.mjs     # 4 条记录，每条都走一次「建单 → 收银台 → 回跳 → 落链」
node scripts/smoke.mjs    # 15 项端到端断言
```

打开 http://localhost:5174 → 右上「登录」→ **alice / bob / carol**。

| 开关 | 作用 | 上线前 |
| --- | --- | --- |
| `DEV_LOGIN=1` | 开发登录 | **必须 0**（production 启动会拒绝） |
| `RICE_MOCK=1` | 本地假收银台 | **必须 0**（production 启动会拒绝） |
| `RECORD_PRICE=10` | 一条记录的价格（稻米） | 按业务定 |

---

## 2. 一笔交易的完整链路

```
用户写记录（照片 + 正文 + 地点）
   ↓  POST /api/records
后端定价 10 稻米，落 payments(pending)，调 POST /v1/payment-intents
   ↓  202 { checkoutUrl }
浏览器跳 Rice 收银台 → 用户确认付款
   ↓  回跳
GET /rice/return?rice_order_id=…
   ↓  服务端 GET /v1/payment-intents/{id}
五项核对：id / external_order_id / point_id / amount / transaction_id
   ↓  通过
同一事务：payments → paid，生成 records（照片哈希 + 正文 + 服务端时间戳 → sha256）
   ↓  303
/chain?state=paid  这条实践已经写进链里
```

- **先落库再调 Rice**：超时用同一 `external_order_id` 重试，拿回同一支付单。
- **回跳不授权**：只用来定位订单，必须服务端查单。
- **幂等**：`payments.result_id` 唯一挂记录；重复回跳不会落第二条。
- **兜底**：`startPaymentReconcile` 每分钟扫 pending 支付单补入账。

---

## 3. 三条 xjdao 接入（全部）

| 能力 | 用法 | 边界 |
| --- | --- | --- |
| 登录 | OAuth2 + PKCE S256，服务端换码取 `sub` | 换码**无 id_token**；scope 只有 `openid profile wallet token:read` |
| 收稻米 | `POST /v1/payment-intents` + 查单 | 金额是**整数字符串**；30 分钟过期；付款页**不自动回跳** |
| 分享广场 | ≤300 字文本 + 打开 `/compose` | 无预填、无发布回调 |

登录要点：同意页走 `https://www.semi.im/oauth/authorize`（**不要**用 discovery 里的 `authorization_endpoint`）；
token/userinfo 走 `https://api.semi.im`；`redirect_uri` 三处逐字一致；授权码 60 秒一次性。

**接口没有的**：余额查询、用户间转账、webhook、退款、订单列表。所以本应用没有余额页、没有转账、没有权益核销。

---

## 4. 智能体（Hermes）

| 接口 | 用途 |
| --- | --- |
| `POST /api/ai/record` | 一句话 → 80–160 字实践记录 + 2–4 个标签 |
| `POST /api/ai/card` | 一句话 → 时鉴卡草稿（昵称/简介/技能/时段/区域/缺项） |
| `GET /api/ai/health` | 探活，返回走的是 api 还是 cli |

```dotenv
HERMES_MODE=auto        # auto | api | cli | off
HERMES_PROFILE=shijian
HERMES_BIN=/path/to/hermes
HERMES_BASE_URL=http://127.0.0.1:8646
HERMES_API_KEY=<该 profile 的 API_SERVER_KEY>
HERMES_MODEL=deepseek-v4-flash
```

`auto` 先打 OpenAI 兼容端点，失败回落 `hermes -p shijian -z`，再失败用规则抽取。
**AI 永远不写库**：返回草稿，用户确认后走普通接口落库（而落库前还要过一次支付）。

---

## 5. 页面

| 路由 | 内容 |
| --- | --- |
| `/` | 主张 + 最新 4 条记录 + 三步说明 |
| `/chain` | 实践链：统计 + 记一笔（照片/地点/AI 帮我写）+ 按天时间轴 + 分享 |
| `/me` | 资料编辑、我的记录、支付记录、规则 |
| `/login` | xjdao 登录 + 开发登录 |

---

## 6. 数据模型

```
users            账户（(xjdao_issuer, xjdao_sub) 唯一）
sessions         本地会话
login_attempts   PKCE state / verifier
records          实践记录（photos_json, tags_json, hash, created_at）
payments         支付单（kind, amount, payload_json, rice_*, status, result_id）
uploads          照片（url + sha256）
share_events     分享埋点
```

无余额表、无流水表、无权益表 —— 因为不做站内资金。

---

## 7. 部署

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
RICE_PAYMENT_KEY=…  RICE_POINT_ID=…  RICE_PAYEE_ACCOUNT_ID=…  MERCHANT_RETURN_URL=https://your-domain.com/rice/return
RECORD_PRICE=10
```

三个地址一次定死；**付款人不能是收款账号本人**。

---

## 8. 验收

`node scripts/smoke.mjs` → 15/15：

```
登录 → 上传(sha256) → 写记录先建单(202) → 收银台付款 → 回跳查单
→ 付款后才落链(hash 64) → 重复回跳不重复 → 支付记录挂到记录 → 分享 ≤300
→ 落地页可打开 → 智能体探活 → 实践链聚合 → 未登录 401
```
