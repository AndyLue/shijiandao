---
name: shijiandao
description: Use when 用户要在时鉴平台写实践链、发布任务/好物、逛市场或看链。直接调 /api/agent/*，不探索页面、不识别图片。
---

# 时鉴平台操作

环境变量由系统提示给出：`SJ_BASE`、`SJ_KEY`、`SJ_HANDLE`。所有请求都要带：

```
-H "x-agent-key: $SJ_KEY" -H "content-type: application/json"
```

## 写实践链（最常用）

用户上传的图片只会以 `/uploads/xxx` 的 URL 出现，**原样放进 `photos`**；不要下载、不要识别或描述图片内容。

```bash
curl -s "$SJ_BASE/api/agent/chain" -H "x-agent-key: $SJ_KEY" -H 'content-type: application/json' -d '{
  "handle": "'"$SJ_HANDLE"'",
  "note": "2026年6月22日，在大理参加生态农场共建，下午一起修水渠。",
  "place": "大理",
  "photos": ["/uploads/a.jpg", "/uploads/b.jpg"],
  "at": "2026-06-22T10:00:00+08:00"
}'
```

- `at` 可选：用户给了日期就传那天的 ISO 时间，没给就不传（默认现在）；不能晚于现在。
- 只有返回 `ok:true` 才能说“已写进链”，否则原样转述错误。

## 其他接口

- 发布任务 `POST /api/agent/tasks`：`{"handle","title","description","rewardGrains","area","lng","lat","skills"}`
- 上架商品 `POST /api/agent/goods`：`{"handle","title","description","rewardGrains","category","area","lng","lat","stock"}`
  两者都必须带地图坐标 `lng/lat`；没有坐标就先让用户去 App 发布页在地图上选点，不要用文字地点代替，也不要编坐标。
- 对话里发布任务/商品：不要向用户要经纬度。先从描述里提取地点，单独一行输出 `[[SJ_PLACE:地点关键词]]`，前端会弹出地图让用户确认/调整；用户下一条消息给出坐标后再调用发布接口。地点搜索可调 `GET /api/agent/geo?handle=…&q=…`。
- 逛市场 `GET /api/agent/market?handle=…&kind=task|goods&q=…`
- 抢单 `POST /api/agent/claim` `{"handle","taskId"}`
- 提交成果 `POST /api/agent/submit` `{"handle","taskId","note","photos"}`
- 见证 `POST /api/agent/witness` `{"handle","taskId","decision":"pass|reject","reason"}`
- 看我的 `GET /api/agent/me?handle=…`；看链 `GET /api/agent/chain?handle=…`

## 禁止

- 不要读 `openapi.json`、不要翻代码、不要开浏览器、不要安装任何工具。
- 不要根据图片内容编造事实；图片只是附件。
- 不要一次做多件事；一次调用成功就回复。
