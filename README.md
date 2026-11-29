# 时鉴 DAO · shijiandao

> 一个基于实践与互鉴的信任网络。任何账户都能发布任务、接取任务、见证他人、积累稻米。
> 认证通过 xjdao 完成，只提升信任度，不改变功能权限。
>
> **用时间去见证，用互鉴建立信任，用平权保证每个人都有机会。**

---

## 1. 30 秒跑起来

```bash
# Node ≥ 22、pnpm ≥ 9
pnpm install
cp .env.example .env      # 默认 DEV_LOGIN=1 + RICE_MOCK=1，无凭证也能跑全链路
pnpm dev                  # API :8788 + Web :5174
```

打开 http://localhost:5174 ，右上「登录」→ 选 **alice（发布者）/ bob（接单者）/ admin（运营）**。

```bash
node scripts/smoke.mjs    # 27 项端到端断言（无需凭证）
node scripts/demo.mjs     # 造演示数据：3 账户 + 种子稻米 + 3 任务 + 2 权益
```

| 开关 | 作用 | 上线前 |
| --- | --- | --- |
| `DEV_LOGIN=1` | 开发登录；`DEV_ADMIN_HANDLE` 指定运营账号 | **必须 0**（production 启动会拒绝） |
| `RICE_MOCK=1` | 本地假收银台 | **必须 0**（production 启动会拒绝） |

---

## 2. 三道主链路

```
发布者：发任务(冻结 N 稻米) → 从申请人里选一个 → [48h 内见证]
        → 通过：接单者到账 / 驳回：回到进行中(最多2次) / 超时：系统自动通过
接单者：逛推荐 → 申请 → 被选中 → 提交(1–9 张照片 + 说明 + sha256) → 等见证 → 稻米入账
权益方：提供权益 → 被兑换(托管冻结) → 7 天内核销 / 超时自动核销 / 拒绝则退回
```

状态机：`待匹配 → 进行中 → 已提交 → 已完成`；旁支 `已取消`（仅待匹配可取消）、`纠纷中`（被驳回 2 次后可发起，运营裁定）。

---

## 3. 稻米账本（这一层比功能重要）

xjdao 开放的支付接口只能**收**稻米（用户 → 应用钱包），没有反向发放；
但任务要「冻结 → 结算给另一个人 → 退回」，全是用户之间的流转。

所以平台做成**托管方**：

```
真实层：用户 ──充值──> 应用钱包（只进不出）
账本层：余额 = 流水之和；冻结 / 结算 / 兑换 / 退回 全在账本内完成
```

- 运营发「种子稻米」不需要真实转账——池子里已经有米，只是记账发给用户。
- 「稻米不可提现、只能换权益」这条产品原则，让「只进不出」在业务上自洽。
- xjdao 将来开放发放接口，只需把出账那一步接上真实转账，账本模型不动。

实现：

```
rice_entries(user_id, kind, available_delta, frozen_delta, ref_type, ref_id, idem_key UNIQUE)
可用 = Σ available_delta     冻结 = Σ frozen_delta
```

| 动作 | 用户 | 对方 |
| --- | --- | --- |
| 发布冻结 | 可用 −N，冻结 +N | — |
| 见证通过 | 冻结 −N | 可用 +N |
| 取消/退回 | 可用 +N，冻结 −N | — |
| 兑换权益 | 可用 −N，冻结 +N（托管） | 核销时才 +N |
| 权益退回 | 可用 +N，冻结 −N | — |

`idem_key` 唯一约束保证重复提交不重复发放；余额永远由流水算出。

---

## 4. 三条 xjdao 接入

| 能力 | 用法 | 边界 |
| --- | --- | --- |
| 登录 | OAuth2 授权码 + PKCE S256，服务端换码取 `/oauth/userinfo` 的 `sub` | 换码**无 id_token**；scope 只有 `openid profile wallet token:read` |
| 收稻米 | `POST /v1/payment-intents` + 查单，用于「充值入池」 | 金额必须是**整数字符串**；订单 30 分钟；付款页**不自动回跳** |
| 分享广场 | 生成 ≤300 字文本 + 打开 `/compose` | 无预填、无发布回调，第三方拿不到发帖结果 |

登录要点（`apps/api/src/routes/auth.ts`）：

- 浏览器同意页走 `https://www.semi.im/oauth/authorize`，**不要**用 discovery 里的 `authorization_endpoint`。
- token / userinfo 走 `https://api.semi.im/oauth/token`、`/oauth/userinfo`。
- `redirect_uri` 注册 / 授权 / 换码三处逐字一致；授权码 60 秒一次性。
- 信任分：`XJDAO_TRUST_FIELD` 配字段名，平台返回才存；留空或没返回就显示「未开放」，本地绝不自算。

支付要点：

- 先落库再调 Rice；超时用同一 `external_order_id` 重试。
- `checkout_url` 校验 origin + `/point-checkout/` 前缀。
- 回跳只定位订单；服务端查单后五项核对（id / external_order_id / point_id / amount / transaction_id）。
- 幂等靠 `payment_attempts.rice_transaction_id`、`rice_entries.idem_key` 唯一约束。
- 用户不点返回也没关系：`jobs.ts` 每分钟兜底查单。

---

## 4.5 智能体（可选，不阻塞主流程）

`apps/api/src/ai.ts` 把两件事交给 Hermes profile `shijian`：

| 接口 | 用途 |
| --- | --- |
| `POST /api/ai/card` | 自然语言 → 时鉴卡草稿（nickname / bio / skills / slots / area / missing / reply） |
| `POST /api/ai/recommend` | 从当前待匹配任务里挑 Top5，附技能/时间/距离依据 |
| `GET /api/ai/health` | 探活，返回走的是 api 还是 cli |

三种模式（`.env`）：

```dotenv
HERMES_MODE=auto        # auto | api | cli | off
HERMES_PROFILE=shijian
HERMES_BIN=/Users/andy/.hermes/hermes-agent/.hermes/bin/hermes
HERMES_BASE_URL=http://127.0.0.1:8646
HERMES_API_KEY=<profile 自己的 key>
HERMES_MODEL=deepseek-v4-flash
```

`auto` 先打 OpenAI 兼容端点，失败则回落到 `hermes -p shijian -z`，再失败则用规则抽取/规则排序。
**AI 永远不写库**：返回的是草稿，用户在界面上确认后才走普通接口落库。

## 5. 数据模型

```
users            账户（(xjdao_issuer, xjdao_sub) 唯一，信任分缓存位）
sessions         本地会话
login_attempts   PKCE state / verifier（10 分钟）

tasks            任务（reject_count、witness_deadline、accepted_by）
applications     申请（(task_id, applicant_id) 唯一）
submissions      提交（照片 + sha256 + 序号）
escrows          托管（task_id 唯一：held / released / refunded）
task_events      全链路事件

rights           权益
redemptions      兑换（code 唯一：paid / redeemed / rejected）
rice_entries     稻米流水（idem_key 唯一）
payment_attempts 支付尝试
seed_grants      种子发放（单次 / 每日上限）
disputes         纠纷
notifications    站内通知
uploads          照片（url + sha256）
share_events     分享埋点
```

---

## 6. 页面

| 路由 | 内容 |
| --- | --- |
| `/` | 推荐任务（距离 40 / 技能 30 / 时间 20 / 信任分 10）+ 我的稻米 |
| `/tasks/new` | 发布（校验余额 → 冻结） |
| `/tasks/:id` | 申请 / 选人 / 提交成果 / 见证 / 纠纷 |
| `/rights` | 权益市场 / 我提供的（核销码）/ 我的兑换 |
| `/rights/new` | 提供权益 |
| `/wallet` | 余额、冻结、本月收支、流水、充值 |
| `/me` | 资料、稻米卡、我的任务三 tab、荣誉墙、规则 |
| `/admin` | 任务看板 / 稻米看板 / 种子发放 / 纠纷裁定 / 异常预警 |

移动端底部 tab bar，桌面端顶部导航，一套代码。本期不做小程序。

---

## 7. 部署

```bash
pnpm build                     # 构建到 apps/web/dist
NODE_ENV=production pnpm start # API 同源托管前端
```

生产必须配置：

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

演示注意：**付款人不能是收款账号本人**——准备两个账号（A 注册应用收款，B 有稻米余额付款）。

---

## 8. 已知边界（平台没开放，不是 bug）

- 只能收稻米不能发稻米 → 托管池 + 站内账本（§3）。
- 无 webhook / 退款 / 取消 / 订单列表 → 查单 + 定时兜底。
- 广场无预填、无发布回调 → 只复制文本，UI 不写「已发布」。
- 信任分字段未确认 → 显示「未开放」，推荐里那 10% 摊给其余三项。
- 纠纷只做两选一裁定（发放 / 退回），不做部分发放与 SLA 计时。
- 通知只落表，未做推送与红点。

---

## 9. 验收

`node scripts/smoke.mjs` —— 27/27 全绿，覆盖：

```
登录 → 种子稻米 → 发布冻结 → 自接拦截 → 申请 → 确认 → 上传(sha256) → 提交
→ 见证 → 结算 → 重复见证拦截 → 提供权益 → 兑换(托管) → 越权核销拦截
→ 核销到账 → 重复核销拦截 → 分享文本 ≤300 → 全链路追踪 → 充值建单 → 未登录拦截
```
