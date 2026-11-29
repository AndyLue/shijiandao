# 时鉴 DAO · shijiandao

> **稻米是唯一的钱。** 有事找人做，有货卖邻居，都用稻米结算。
> 钱从一个人的 Rice 账户直接进另一个人的收款钱包 —— 平台不经手。

📄 方案文档：[`docs/方案-v202611.md`](docs/方案-v202611.md) ｜ 功能清单：[`docs/功能清单.md`](docs/功能清单.md)

48 小时比赛版。交易能力只来自 xjdao：`payment-intents` 建单 + 查单。
没有余额、没有转账、没有资金池。

---

## 1. 跑起来

```bash
pnpm install
cp .env.example .env      # DEV_LOGIN=1 + RICE_MOCK=1 + AGENT_KEY=...
pnpm dev                  # API :8788 / Web :5174
node scripts/demo.mjs     # 2 商品 + 2 任务 + 2 笔真实成交 + 3 条记录
node scripts/smoke.mjs    # 41 项断言
```

登录：右上「登录」→ **alice（发布者/提供者）/ bob（抢单/买家）/ carol**。

## 2. 三条线

### 任务：谁都能抢
```
发布（标稻米赏金）→ 抢单（先到先得）→ 提交成果（图+说明+sha256）
→ 发布者见证通过 → 生成付款单（收款方=接单人）→ 发布者付稻米 → 完成
```

### 商品：直接买，可卖很多次
```
提供者发布（分类 + 稻米价 + 库存[可选]）→ 买家「用稻米买」→ 生成订单 → 钱进提供者钱包
→ 成交 → 商品继续在售，直到库存卖完
```

### 发布即同步广场
```
发布任务 / 商品 → 服务端 POST https://xjdao.net/v1/posts（用户令牌 + Idempotency-Key）
→ 201 返回 post_url → 前端显示「查看广场帖子」
```
> xjdao 提供直接发帖接口；不再打开 `/compose`。令牌只有 900 秒，过期或缺少 `posts:write` 时返回 `needAuth`，前端带 pending 去 OAuth 授权，回跳后自动重试同一对象。

### 实践链：成交自己长出来
```
成交 → 双方各一条记录（+稻米 / −稻米、对方、哈希）
     → 用户补照片、补说明
     → AI 也可通过 /api/agent/records 补链
```

## 3. 谁收钱：一个 Rice 收款应用

| 收款方 | 用哪个凭证建单 |
| --- | --- |
| 商品提供者 / 接单人 | 它自己绑定的收款应用（`/api/me/payee`） |
| 平台 | 不收款（本期平台不抽成、不收费） |

## 4. 支付链路

```
POST /v1/payment-intents（收款方凭证）→ 202 checkoutUrl
→ 跳 Rice 收银台 → 回跳 /rice/return
→ 服务端查单 + 五项核对（id/单号/积分/金额/交易号）
→ 幂等落账 → 结单（任务完成 / 商品成交）→ 写链
```
兜底：每分钟扫 pending；重复回跳不重复推进。

## 5. xjdao 接入

| 能力 | 用法 |
| --- | --- |
| 登录 | 按 `xjdao-oauth-login.md`：`www→/oauth/authorize`，`xjdao.net/api/oauth/token` + `/api/oauth/userinfo`，scope `identity profile posts:write` |
| 发帖 | 有 `posts:write` 时 `POST /v1/posts` 直发（幂等键）；无/过期 → OAuth 授权后自动重试，不回退 `/compose` |

接口没有：余额查询、用户间转账、webhook、退款、订单列表。

## 6. 页面

| 路由 | 内容 |
| --- | --- |
| `/` | 主张 + 待抢任务 + 最新链上记录 |
| `/tasks` | 任务 / 商品 两个 tab，发布与列表 |
| `/tasks/:id` | 抢单 / 购买 / 提交 / 见证 / 付款 |
| `/chain` | 实践链时间轴 + 手动补一条 + 补照片 + 分享 |
| `/chat` | 智能体对话：发布 / 抢单 / 提交 / 写链，可附图 |
| `/me` | 资料、收款应用绑定、我的记录、支付记录 |
| `/login` | xjdao 登录 + 开发登录 |

## 7. 数据

```
users          账户 + 收款应用绑定
tasks          kind: task | goods（category, stock, sold_count）
submissions    成果（图片 + sha256）
payments       支付单（payee_user_id, rice_*, status, result_id）
orders         订单（goods_id, seller_id, buyer_id, amount, payment_id, status）
records        实践链（ref_type/ref_id/title/amount/counterparty/role/source/hash）
uploads        图片（url + sha256）
task_events    任务事件
```

## 7.5 上线前必填（时签 DAO）

已配：应用 ID `3n3gqjswiz6vt`、积分 ID `3mzxyyt7uxaph`、收款钱包 ID `3n3gqjswh5yvt`、返回地址 `https://117.72.30.72:8899`；登录 client 已向 xjdao 管理员登记（回调同样是裸 origin `https://117.72.30.72:8899`，不带路径）。

还缺一项，见 `.env.production.example`：

| 变量 | 从哪拿 |
| --- | --- |
| `RICE_PAYMENT_KEY` | xjdao 应用卡片 →「查看密钥」→ 复制 |
| `XJDAO_CLIENT_ID` / `XJDAO_CLIENT_SECRET` | 已拿到，只放服务端；Semi 的 client_id 不通用（会报 `Unknown client_id`） |

裸 origin 回调：xjdao 会回 `https://117.72.30.72:8899/?code=…&state=…`，API 根路由会 303 到 `/auth/xjdao/callback`。前面有 nginx 时，别把 `/` 全量交给静态文件，否则 `code/state` 会被吞掉。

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
XJDAO_CLIENT_ID=…  XJDAO_CLIENT_SECRET=…  XJDAO_REDIRECT_URI=https://your-domain.com
RICE_PAYMENT_KEY=…  RICE_POINT_ID=…  MERCHANT_RETURN_URL=https://your-domain.com/rice/return
AGENT_KEY=<AI 写链密钥>
```

真实环境：**付款人不能是收款账号本人**；每个要收钱的用户都要先绑定自己的收款应用。

## 8.1 现网部署（117.72.30.72）

- 入口：`http://117.72.30.72/` → 301 `https://117.72.30.72:8899/`（OAuth 回调登记在 8899，登录必须走 HTTPS；证书是签给 IP 的自签证书，浏览器提示继续访问即可）
- 代码：`/opt/shijiandao`；服务：systemd `shijiandao`，只监听 `127.0.0.1:8898`
- nginx：`/etc/nginx/sites-available/shijiandao.conf`；证书：`/etc/nginx/ssl/shijiandao/`
- 环境：`/opt/shijiandao/.env`（600，不进仓库）
- 更新：本地 `pnpm --filter @sj/web build`，同步 `apps/api/src`、`apps/web/dist`、`packages/shared` 后 `systemctl restart shijiandao`
- 当前 `HERMES_MODE=off`：AI 网关还没部署到这台机，登录/任务/商品/实践链/支付是真实接口，AI 对话会显示未连接

## 9. 验收

`node scripts/smoke.mjs` → 41/41：

```
登录 → 上传 → 手动记录 → 补照片 → 发布任务 → 禁自抢 → 抢单 → 禁重复抢
→ 提交 → 见证出付款单 → 付款 → 完成 → 收款方=接单人
→ 发布商品（库存 2）→ 购买 → 仍在售 → 再买 → 售罄 → 409 → 双方订单可见
→ 搜索命中 → 双方链上各一条（±稻米）
→ AI 补链 → 错误 key 被拒 → 分享 ≤300 → 落地页 → 智能体探活 → 未登录 401
```
