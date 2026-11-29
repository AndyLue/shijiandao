# 时鉴DAO · 第一版功能范围（v1 待确认稿）

> 依据：你的《时鉴DAO 需求设计》+ xjdao integration 仓库（2026-11-28 最新 main：INDEX / semi-oauth-login / xjdao-article-sharing / README / openapi.json）
> 结论先行：**产品逻辑成立，但有一处平台能力缺口必须先拍板**——第三方接口目前只能"收稻米"，没有"发稻米"。
> v1 用「托管池账本」把这处缺口变成设计优势，验收标准可以一条不少地跑通。

---

## 1. 我理解的模型（三句话）

- 任何账户功能完全平权：发任务、接任务、见证、提供权益、兑换，认证只影响 xjdao 返回的信任分与徽章展示。
- 稻米只有一条主线：**发布即冻结 → 见证通过才结算**；不通过就退回或进纠纷；余额 = 流水之和，流水只增不改。
- 信任不本地计算、履历不可编辑：所有"这人靠不靠谱"的材料要么来自 xjdao，要么是带服务端时间戳的存证记录。

三道主链路：

```
发布者: 发任务(冻结N稻米) → 选申请人 → [48h内见证] → 通过 → 接单者得米 / 驳回 → 退回进行中 / 超时 → 自动通过
接单者: 浏览推荐 → 申请 → 被选中 → 提交(照片+说明) → 等见证 → 得米 → 用米换权益
权益方: 提供权益(定价N稻米) → 被兑换(接单者扣米) → 7天内核销 / 超时自动核销 / 拒绝进纠纷
```

---

## 2. 平台真实调用面 vs 你的设计假设

| 你要的能力 | 官方文档现状 | 结论 |
| --- | --- | --- |
| 登录（OAuth2 + PKCE） | ✅ 支持 | 可实现，但有 4 处细节要按文档改（见 §3） |
| 分享文章到乡建广场 | ✅ 支持，但只能「复制文本 + 打开 /compose」 | 无预填、无发布回调，第三方拿不到发帖结果 |
| 向用户收取积分 | ✅ `POST /v1/payment-intents` + 查单 | 可实现，金额必须是整数字符串 |
| **从应用钱包发放积分** | ❌ **文档没有** | 见 §4，这是 v1 唯一的结构性风险 |

发放缺失的原话（README §5）：

> 当前公开商户接口只有建单和查单。尚未提供 webhook、自动扣款授权、退款、取消、修改金额、订单列表以及按外部订单号查单接口。

以及：

> 支付订单接口仍只接收金额和外部订单号，应用不能借此冒认 actor、source_app_id 或写入任意公私备注。多收款人和独立备注使用钱包付款接口。

如果你手上有 xjdao 另外给的「应用钱包 → 用户」发放文档或节点钱包权限，请直接给我，v1 的出账动作只换一个 adapter，其余不动。

---

## 3. 四处接口细节要按文档改（你的稿子里写的是另一套）

| 你写的 | 文档/实测 | 影响 |
| --- | --- | --- |
| `scope=identity profile` | 支持的 scope 只有 `openid` / `profile` / `wallet` / `token:read` | 用 `openid profile`，`identity` 会授权失败 |
| `POST /api/oauth/token` | `https://api.semi.im/oauth/token`（无 `/api` 前缀） | 换码 404 |
| `GET /api/oauth/userinfo` | `https://api.semi.im/oauth/userinfo` | 同上 |
| `access_token` 900 秒 | 文档：源码访问 token 常量 10 年，refresh 30 天 | 别按 900 秒写刷新逻辑；我们登录后立刻建本地会话，不依赖长期 token |

另外两个坑（文档明写、但容易被实现成 bug）：

- 浏览器同意页必须是 `https://www.semi.im/oauth/authorize`；discovery 里的 `authorization_endpoint` 指向 API 的参数检查路由，用错必挂。
- 换码响应**没有 `id_token`**，身份只能取 userinfo 的 `sub`。

还有一处文案矛盾：原则 4 写「不可转账、不可交易」，§5.3 写「可转账、可交易」——按原则执行。

---

## 4. 关键架构决策：托管池（v1 的地基）

### 4.1 问题

你的账本要支持：冻结 → 结算给另一个人 → 退回 → 兑换 → 核销后退回。这些动作在**用户之间**搬稻米。
平台 API 只能把稻米从"用户"收到"应用钱包"，不能反向。所以照字面实现，第二笔就卡死。

### 4.2 解法

把平台定位成**托管方**，而不是过路账房：

```
真实稻米层（Rice）：用户 ──充值──> 应用钱包（只进不出）
站内账本层（我们的库）：余额 = 流水之和；冻结/结算/兑换/退回 全在账本内完成
```

- 用户余额是平台对用户的负债，稻米实物全在应用钱包里沉淀。
- 运营发"种子稻米"不需要真实转账——池子里已经有米，只是记账发给用户。
- 「稻米不可提现、只能换权益」这条原则，正好让"只进不出"在业务上是**自洽**的，不是妥协。
- 将来 xjdao 开放发放接口时，只需把「账本出账」这一步接上真实转账，账本模型不用改。

### 4.3 代价（要写进产品说明）

- 这是事实上的资金池，真实运营涉及预付资金合规；比赛 demo 无碍，上线前要法务过一遍。
- 用户充值是"寄存"不是"购买"，文案要写清"不可提现"，与原则 4 一致。

### 4.4 账本实现（防对不上账）

单一流水表，每条记录同时给出两个增量：

```
rice_entries(user_id, kind, available_delta, frozen_delta, ref_type, ref_id, idem_key UNIQUE, created_at)
可用余额 = Σ available_delta      冻结余额 = Σ frozen_delta
```

- 冻结：`available -N, frozen +N`
- 结算：发布者 `frozen -N`；接单者 `available +N`（两行，同一 idem_key 前缀）
- 退回：`available +N, frozen -N`
- 兑换：`available -N`；核销失败/超时未用：`available +N`（引用原单）

`idem_key` 保证"重复提交不重复发放"；余额永远由流水算出来，不单独存字段（或存缓存字段但每日对账）。

---

## 5. v1 功能范围

### P0 · 必须交付（验收标准能一条不少跑完）

| # | 模块 | 内容 | 页面 | 净编码 |
| --- | --- | --- | --- | --- |
| 1 | 身份 | xjdao OAuth（PKCE）+ 本地会话 + 引导页（昵称/一句话/技能/时段/区域，可跳过）+ 信任分展示位（字段可配，缺失显示"未开放"） | `/login` `/onboarding` | 0.3d |
| 2 | 任务主流程 | 发布（冻结）→ 申请 → 确认 → 提交（1–9 张照片 + 说明 + sha256）→ 见证（通过/驳回，驳回计数≤2）→ 结算；5 态状态机 + 48h 自动通过定时任务 | `/` `/tasks/new` `/tasks/:id` `/my/tasks` | 0.9d |
| 3 | 稻米账本 | 流水表 + 余额/冻结计算 + 充值（真实 payment-intent：建单→收银台→回跳查单→入账）+ 种子发放（后台）+ 幂等 | `/wallet` | 0.4d |
| 4 | 权益 | 提供（名称/类型/价格/有效期/说明）→ 兑换（扣余额，出核销码）→ 提供方核销 / 7 天自动核销 / 未使用退回 / 拒绝进纠纷 | `/rights` `/rights/:id` `/verify` | 0.5d |
| 5 | 我的 | 资料 + 稻米卡（余额/本月收/本月支/冻结中）+ 我的任务三 tab + 流水明细 | `/me` | 0.3d |
| 6 | 运营后台 | 任务看板（待匹配/进行中/超时未见证/纠纷）+ 稻米看板（发放/消耗/冻结/异常）+ 种子发放（单次&每日上限）+ 纠纷裁定 | `/admin` | 0.3d |
| 7 | 分享 | 任务/权益 → 生成 ≤300 字文本 + 复制 + 打开 `/compose`，埋点记录 | 组件 | 0.1d（已有） |

P0 合计约 **2.8 人日**的编码量；我这边能压到 1–1.5 天，剩下的时间留给你联调和改需求。

### P1 · 有余力再加（按此顺序）

1. **推荐排序**（距离 40 / 技能 30 / 时间 20 / 信任分 10）——没有 GPS 时用"区域选择 + 同城优先"近似。
2. **实践链**（时间轴 + 当天照片集）——不需要新表，直接从任务事件流生成。
3. **荣誉墙**（5 个徽章）——规则计算，不存状态。
4. **AI 对话建档**——最不稳，放最后；降级为表单 + 关键词抽取（关键词命中即算技能）。
5. **小程序端**——只做浏览 + 任务详情 + 我的任务，不做发布/见证（发布要传图 + 选人，移动端成本高）。

### 明确不做（v1）

- 纠纷的完整生命周期（3 个工作日 SLA、部分发放、证据上传）→ 只保留"纠纷中"状态 + 后台裁定按钮（发放/退回两选一）
- 原图 + 压缩图双存 → 只存压缩图 + 原图 sha256
- 推送通知 → 只做站内通知列表 + 小红点
- 真实 GPS 距离 → 区域选择 + 同城优先
- 自动派单 / AI 排序、多品类运营、等级体系、DAO 投票、链上存证
- 手机号注册、本地认证审核、本地信任分计算

---

## 6. 数据模型草案

```
users            (id, xjdao_sub UNIQUE, handle, nickname, bio, skills_json, slots_json, area,
                  trust_score, trust_level, badge, onboarded_at)
sessions         (id, user_id, token_hash, expires_at)
login_attempts   (state PK, verifier, redirect_to, expires_at, consumed_at)

tasks            (id, publisher_id, title, desc, skills_json, start_at, end_at, area, address,
                  reward_grains, status, reject_count, accepted_by, accepted_at, submitted_at,
                  witness_deadline, finished_at, escrow_id)
applications     (id, task_id, applicant_id, message, status, created_at)  UNIQUE(task_id, applicant_id)
submissions      (id, task_id, user_id, note, photos_json, photo_hash, client_time, server_time, seq)
escrows          (id, task_id UNIQUE, payer_id, amount, status)

rights           (id, provider_id, title, type, price_grains, valid_until, usage_note, status)
redemptions      (id, right_id, user_id, pay_grains, status, code UNIQUE, redeemed_at, expires_at)

rice_entries     (id, user_id, kind, available_delta, frozen_delta, ref_type, ref_id,
                  idem_key UNIQUE, memo, created_at)
payment_attempts (同 daoye：external_order_id, rice_payment_id, transaction_id UNIQUE, amount, status)

disputes         (id, task_id, opener_id, reason, status, ruling, ruled_by, ruled_at)
seed_grants      (id, user_id, amount, operator_id, idem_key, created_at)  -- 记录在 rice_entries
notifications    (id, user_id, kind, payload_json, read_at, created_at)
share_events     (id, user_id, ref_type, ref_id, action, created_at)
```

关键唯一约束：`rice_entries.idem_key`、`payment_attempts.rice_transaction_id`、`redemptions.code`、`applications(task_id, applicant_id)`、`escrows.task_id`、`tasks.accepted_by ≠ publisher_id`（应用层 + 触发器式校验）。

---

## 7. 验收对齐（把 §12 的标准变成可自动跑的用例）

`node scripts/smoke.mjs` 跑这一串，全绿才算 v1 完成：

1. A、B 分别用 xjdao OAuth 登录（开发期允许 dev-login 替身），本地账户各自映射到唯一 sub。
2. 后台给 A 发 100 种子稻米 → A 余额 100。
3. A 发布任务 60 稻米 → A 可用 40、冻结 60、任务「待匹配」；A 不能申请自己的任务（断言 403）。
4. B 申请 → A 确认 → 任务「进行中」，其他申请自动失效。
5. B 提交 2 张照片 + 说明 → 任务「已提交」，照片 sha256 落库。
6. A 见证通过 → 冻结 60 转给 B（A 冻结 0，B 可用 60），任务「已完成」。
7. B 用 60 兑换 A 提供的「住宿抵扣券」→ B 余额 0，出核销码。
8. A 核销 → 兑换完成；A 若 7 天不核销 → 自动核销（定时任务）。
9. 重复点"见证通过"、重复回跳、重复提交 → 稻米只发一次（幂等断言）。
10. 后台能按任务 ID 查到：申请 → 提交 → 见证 → 两笔流水 + 交易号，全链路可追。
11. 分享文案 ≤300 字且 URL 完整。

另加 3 条"坏路径"：稻米不足不能发布、驳回 2 次后进纠纷、非发布者不能见证。

---

## 8. 需要你拍板（4 个问题）

1. **发放接口**：xjdao 是否另外给了「应用钱包 → 用户」的发放文档/权限？
   没有 → 按 §4 托管池做（今天就能开工）；有 → 给我文档，我按真实接口做出账，其余不变。
2. **信任分字段**：能否今天问到"信任分是否在 `profile` scope 的 UserInfo 里、字段名叫什么"？
   问不到 → 显示"信任分未开放"，推荐权重里那 10% 按比例分给其余三项（否则排序会失真）。
3. **小程序这版要不要**？建议：只做浏览 + 任务详情 + 我的任务（约 0.5 天）；发布/见证留 Web。
4. **是否直接演进现有仓库**：建议在 `~/workspace/xjdao/shijian` 新起一个仓库，复用 daoye 的 auth / session / 账本 / 核销码 / 分享代码（约 40% 可直接搬），不并存两套。
