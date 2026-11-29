# 时鉴 DAO · shijiandao

> 做过的事，留成一条链；别人愿意为它付一次稻米；稻米只能换村里真实的一晚、一餐、一门手艺。
>
> **用时间去见证，用互鉴建立信任，用平权保证每个人都有机会。**

本期是 48 小时比赛版：只做能演示的五个亮点 —— 实践链 / 互鉴 / 权益兑换核销 / 真实稻米支付 / 智能体。
任务体系与运营后台的代码保留在仓库里，默认关闭（`ENABLE_TASKS=1` / `ENABLE_ADMIN=1` 才挂载）。

---

## 1. 30 秒跑起来

```bash
pnpm install
cp .env.example .env       # 默认 DEV_LOGIN=1 + RICE_MOCK=1，无凭证也能跑全链路
pnpm dev                   # API :8788 / Web :5174

node scripts/demo.mjs      # 造演示数据：3 账户 + 3 权益 + 5 条记录 + 互鉴
node scripts/smoke.mjs     # 21 项端到端断言（会写入测试数据）
```

打开 http://localhost:5174 → 右上「登录」→ **alice / bob / carol**。

> 重置演示数据：停掉服务 → 删 `apps/api/data/app.db*` → 重启 → `node scripts/demo.mjs`。

| 开关 | 作用 | 上线前 |
| --- | --- | --- |
| `DEV_LOGIN=1` | 开发登录 + `/api/dev/seed` 发米（仅开发环境注册） | **必须 0**（production 启动会拒绝） |
| `RICE_MOCK=1` | 本地假收银台 | **必须 0**（production 启动会拒绝） |

---

## 2. 五个亮点怎么连起来

```
记一笔 ──→ 照片 + 正文 + 时间戳 → sha256 存证 → 不可编辑的实践链
             ↑
        别人点一次互鉴（一人一次、不能自证）
             ↓
稻米 ──→ 兑换权益（进托管）──→ 提供方核销 ──→ 到账
                              ↘ 7 天未核销 → 自动核销结算
                              ↘ 拒绝核销 → 原路退回
稻米从哪来 ──→ 充值入池（真实 Rice payment-intents）或 开发发米
```

**为什么稻米要托管**：xjdao 只开放了"收"（用户 → 应用钱包），没有"发"。
所以平台做托管方：真实稻米只进不出，站内账本记账，兑换先冻结、核销才付给提供方。
「稻米不可提现、只能换权益」这条原则，让"只进不出"在业务上自洽。

---

## 3. 稻米账本

```
rice_entries(user_id, kind, available_delta, frozen_delta, ref_type, ref_id, idem_key UNIQUE)
可用 = Σ available_delta     托管中 = Σ frozen_delta
```

| 动作 | 用户 | 提供方 |
| --- | --- | --- |
| 兑换权益 | 可用 −N，冻结 +N | — |
| 核销 | 冻结 −N | 可用 +N |
| 拒绝 / 退回 | 可用 +N，冻结 −N | — |
| 充值入池 | 可用 +N（经服务端查单核验） | — |

`idem_key` 唯一约束兜住重复提交；余额永远由流水算出，不单独存字段。

---

## 4. 三条 xjdao 接入

| 能力 | 用法 | 边界 |
| --- | --- | --- |
| 登录 | OAuth2 + PKCE S256，服务端换码取 `sub` | 换码**无 id_token**；scope 只有 `openid profile wallet token:read` |
| 收稻米 | `POST /v1/payment-intents` + 查单 | 金额必须是**整数字符串**；30 分钟过期；付款页**不自动回跳** |
| 分享广场 | ≤300 字文本 + 打开 `/compose` | 无预填、无发布回调，第三方拿不到发帖结果 |

登录要点（`routes/auth.ts`）：同意页走 `https://www.semi.im/oauth/authorize`（**不要**用 discovery 里的
`authorization_endpoint`）；token/userinfo 走 `https://api.semi.im`；`redirect_uri` 三处逐字一致；授权码 60 秒一次性。

支付要点（`routes/wallet.ts`）：先落库再调 Rice；`checkout_url` 校验 origin + `/point-checkout/`；回跳只定位订单，
服务端查单后五项核对（id / external_order_id / point_id / amount / transaction_id）；`jobs.ts` 每分钟兜底查单。

---

## 5. 智能体（Hermes）

`apps/api/src/ai.ts` 把两件事交给 Hermes profile `shijian`：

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
**AI 永远不写库**：返回草稿，用户确认后走普通接口落库。规则见 profile 的 `SOUL.md`（不承诺收益、不编造、不计算信任分）。

---

## 6. 页面

| 路由 | 内容 |
| --- | --- |
| `/` | 首页：主张 + 最新 4 条记录 + 4 个权益 + 三步说明 |
| `/chain` | 实践链：统计 + 记一笔（照片/地点/AI 帮我写）+ 按天时间轴 + 互鉴 |
| `/rights` | 权益市场 / 我提供的（核销码）/ 我的兑换 |
| `/rights/new` | 提供权益 |
| `/wallet` | 余额、托管中、本月收支、流水、充值 |
| `/me` | 资料内联编辑、稻米卡、我的记录、我的票根、规则 |
| `/login` | xjdao 登录 + 开发登录 |

移动端底部 tab，桌面端顶部导航，一套代码。本期不做小程序。

---

## 7. 数据模型

```
users            账户（(xjdao_issuer, xjdao_sub) 唯一）
sessions         本地会话
login_attempts   PKCE state / verifier
records          实践记录（photos_json, tags_json, hash, created_at）
record_witness   互鉴（(record_id, user_id) 唯一）
rights           权益
redemptions      兑换（code 唯一：paid / redeemed / rejected）
rice_entries     稻米流水（idem_key 唯一）
payment_attempts 充值支付尝试
uploads          照片（url + sha256）
share_events     分享埋点
notifications    站内通知
（以及默认关闭的 tasks / applications / submissions / escrows / disputes / task_events）
```

---

## 8. 部署

```bash
pnpm build                     # apps/web/dist
NODE_ENV=production pnpm start # API 同源托管前端
```

```dotenv
NODE_ENV=production
APP_ORIGIN=https://your-domain.com
SESSION_SECRET=<32B random>
DEV_LOGIN=0
RICE_MOCK=0
XJDAO_CLIENT_ID=…
XJDAO_CLIENT_SECRET=…
XJDAO_REDIRECT_URI=https://your-domain.com/auth/xjdao/callback
RICE_PAYMENT_KEY=…
RICE_POINT_ID=…
RICE_PAYEE_ACCOUNT_ID=…
MERCHANT_RETURN_URL=https://your-domain.com/rice/return
```

三个地址一次定死：`XJDAO_REDIRECT_URI`、`MERCHANT_RETURN_URL`、`APP_ORIGIN`。
演示注意：**付款人不能是收款账号本人**。

---

## 9. 验收

`node scripts/smoke.mjs` → 21/21：

```
登录 → 发米 → 提供权益 → 不能兑换自己的 → 余额不足被拒 → 兑换（托管）
→ 非提供方核销 403 → 提供方核销 → 到账 → 重复核销 409
→ 写记录（hash 64）→ 不能自证 403 → 他人互鉴 → 重复互鉴 409
→ 实践链统计 → 分享 ≤300 → 充值建单 → 智能体探活 → 未登录 401
```
