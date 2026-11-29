# 时鉴 DAO — Hermes profile（shijian）

本目录是「时鉴」项目用到的那一份 Hermes profile 的**可版本化部分**，不含任何密钥、会话或运行时状态。

## 本项目用到哪些 profile

只有一个：`shijian`。

- 生产：`/home/hermes-sj/.hermes/profiles/shijian`，由 `shijian-hermes.service` 以
  `hermes -p shijian gateway run` 启动，监听 `127.0.0.1:8646`。
- 本地开发：`~/.hermes/profiles/shijian`（同一套 config / SOUL / skill 的副本）。
- 其它本地 profile（coder / writer / investor / econ-analyst / general-assistant /
  office-assistant）是通用助手，和本项目无关，**不要**跟着进仓库。

后端通过 `HERMES_PROFILE`（默认 `shijian`）引用它，见 `apps/api/src/config.ts`。

## 目录内容

```
hermes/
  README.md                    ← 本文件
  profile/SOUL.md              ← 该 profile 的人格与规则（部署时复制到 profile 根目录）
  skills/shijiandao/SKILL.md   ← 项目专用技能：/api/agent/* 的精确调用配方
  config.example.yaml          ← 关键配置模板（脱敏，仅作参考）
```

## 什么进仓库，什么不进

进：`SOUL.md`、`skills/shijiandao/`、脱敏后的配置模板、部署说明。

不进（属于秘密或运行时状态）：

| 路径 | 原因 |
|---|---|
| `.env` | `DEEPSEEK_API_KEY`、`API_SERVER_KEY` 等密钥 |
| `auth.json` | 供应商 OAuth token |
| `state.db`、`sessions/`、`response_store.db` | 聊天记录与用户隐私 |
| `memories/` | 个人长期记忆 |
| `logs/`、`cache/`、`models_dev_cache.json` | 日志与可重建缓存 |
| `gateway.pid` / `*.sock` / `*.lock` | 运行时锁与进程文件 |

## 部署 / 还原

1. 建 profile（若不存在）：
   ```bash
   hermes profile create shijian
   ```
2. 复制人格与技能：
   ```bash
   cp hermes/profile/SOUL.md   ~/.hermes/profiles/shijian/SOUL.md
   mkdir -p ~/.hermes/profiles/shijian/skills
   cp -R hermes/skills/shijiandao ~/.hermes/profiles/shijian/skills/
   ```
3. 按 `config.example.yaml` 配模型与工具集（**用 `hermes config set`，不要手改 config.yaml**）。
4. 在 profile 的 `.env` 里写真实密钥（**只在服务器上写，不进仓库**）：
   ```
   DEEPSEEK_API_KEY=…
   API_SERVER_ENABLED=true
   API_SERVER_HOST=127.0.0.1
   API_SERVER_PORT=8646
   API_SERVER_KEY=…
   ```
5. 启动：
   ```bash
   hermes -p shijian gateway run
   ```

平台的 `HERMES_BASE_URL` 指到 `http://127.0.0.1:8646/v1`，`HERMES_API_KEY` 与
`API_SERVER_KEY` 一致；对话系统提示由 `apps/api/src/routes/chat.ts` 生成，不再依赖
SOUL 里的旧版接口清单。
