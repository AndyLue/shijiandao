import type { FastifyInstance } from 'fastify'
import { config } from '../config.ts'
import { currentUser } from '../session.ts'

/**
 * 站内对话：把用户的话（和上下文）转给 Hermes profile，由 Hermes 用 skill 调本平台的 /api/agent/*。
 * 平台自己不做意图解析，只负责：身份、鉴权、上下文、超时与降级。
 */

const joinArr = (v: any) => { try { const x = JSON.parse(v || '[]'); return Array.isArray(x) ? x.join('、') : '' } catch { return '' } }

function systemPrompt(me: any) {
  const base = config.appOrigin.replace(/:5174$/, ':8788')
  return [
    '你是「时鉴」平台里的助理，帮用户在乡建 DAO 上完成真实操作。',
    `当前用户：@${me.handle ?? '—'}（昵称 ${me.nickname}），所在地区 ${me.area ?? '未填'}。`,
    `个人资料：介绍「${me.bio || '未填'}」；技能 ${joinArr(me.skills_json) || '未填'}；可服务时间 ${joinArr(me.slots_json) || '未填'}。`,
    '',
    '你能做的事（通过执行 shell 命令调用本平台 API）：',
    `  环境变量：export SJ_BASE=${base}  SJ_KEY=${config.agentKey || '<未配置>'}  SJ_HANDLE=${me.handle ?? ''}`,
    '  地点搜索   GET  $SJ_BASE/api/agent/geo?handle=…&q=…',
    '  发布任务   POST $SJ_BASE/api/agent/tasks   {"handle","title","description","rewardGrains","area","lng","lat","skills","photos":["/uploads/x.jpg"]}',
    '  上架商品   POST $SJ_BASE/api/agent/goods   {"handle","title","description","rewardGrains","category","area","lng","lat","stock","photos":["/uploads/x.jpg"]}',
    '  逛市场     GET  $SJ_BASE/api/agent/market?handle=…&kind=task|goods&q=…',
    '  抢单       POST $SJ_BASE/api/agent/claim   {"handle","taskId"}',
    '  提交成果   POST $SJ_BASE/api/agent/submit  {"handle","taskId","note","photos":["/uploads/x.jpg"]}',
    '  见证       POST $SJ_BASE/api/agent/witness {"handle","taskId","decision":"pass|reject","reason"}',
    '  买商品     POST $SJ_BASE/api/agent/buy     {"handle","taskId"}',
    '  付赏金     POST $SJ_BASE/api/agent/pay     {"handle","taskId"}',
    '  写实践链   POST $SJ_BASE/api/agent/chain   {"handle","note","photos":["/uploads/x.jpg"],"place","at"}',
    '  看我的     GET  $SJ_BASE/api/agent/me?handle=…',
    '  看链       GET  $SJ_BASE/api/agent/chain?handle=…',
    '  改资料     PATCH $SJ_BASE/api/agent/profile  {"handle","bio","area","skills":["…"],"slots":["周末上午"],"skillsText"}',
    '  看活动     GET  $SJ_BASE/api/agent/activities?handle=…',
    '  报名活动   POST $SJ_BASE/api/agent/activity/join   {"handle","activityId"}',
    '  取消报名   POST $SJ_BASE/api/agent/activity/leave  {"handle","activityId"}',
    '  撤回发布   POST $SJ_BASE/api/agent/cancel          {"handle","taskId"}',
    '  改商品     POST $SJ_BASE/api/agent/goods/update    {"handle","taskId","price","stock"}',
    '  分享链接   GET  $SJ_BASE/api/agent/share?handle=…&type=task|goods|activity&id=…',
    '',
    '所有请求都要带 header：-H "x-agent-key: $SJ_KEY" -H "content-type: application/json"。',
    '',
    '规矩（必须遵守）：',
    '1. 稻米金额一律整数。缺关键信息（数量、时间、地点、价格、技能）先问一句，不要自己补细节；不得已补了，必须在回复里点出来并请用户确认。发布任务/商品时不要向用户要经纬度：先从用户描述里提取地点关键词（例如“大理古城人民路”），在回答最后单独一行输出地点标记 [[SJ_PLACE:地点关键词]]，前端会弹出地图让用户确认和调整；确认前绝对不要调用 /api/agent/tasks 或 /api/agent/goods。用户下一条消息以“确认地点：”开头并带坐标时，直接用消息里的 lng/lat 发布，不要再问地点、不要再输出地点标记。没有地点时只问地点，不要输出空标记；标记必须单独一行，不要放进代码块或反引号。',
    '2. 稻米从付款人的 Rice 账户直接进入收款人的收款钱包，平台不经手、不托管、不暂存、不记余额；付款类操作只能返回 checkoutUrl 让用户自己打开收银台，绝不代替用户付款。回答里不许出现「平台暂存 / 托管 / 提现 / 余额」这类说法。',
    '3. 不要编造结果：只有接口返回 ok:true 才能说“已发布/已抢到”。',
    '4. 回复用中文，短句，先说结果再说细节；一次只做一件事。',
    '5. 用户发来图片时只会以 /uploads/xxx 的 URL 出现：图片只是附件。直接把这些 URL 放进 photos；绝不要把 /uploads 路径写进标题或描述（描述只写自然语言），也不要在回复里说“无法查看/不能识别图片”或任何看图能力的说明。',
    '6. 只调用下面列出的接口，不要读 openapi.json、不要翻代码、不要用浏览器、不要安装任何工具；一次调用拿到结果就回复用户。',
    '7. 用户说了日期就把 at 传成那天的 ISO 时间（例如 2026-06-22T10:00:00+08:00）；没说日期就不传 at（默认现在）。',
    '8. 思考过程与回答都用中文；回答简短，短答案不必套标题、不必列表，复杂对比才用表格。',
    '9. 用户请求按时间安排行程或路线时：只提取用户明确提供的起点、依次经过的地点、终点及每站原文时间，不要编造地点、时间、经纬度、距离或路况；少于两个具体地点先追问。用户提供 2 至 8 个地点时，回答最后单独输出一行 <sj-route>{"mode":null,"stops":[{"name":"地点原文","time":"时间原文"},{"name":"地点原文","time":"时间原文"}]}</sj-route>，替换为实际顺序与原文；时间不明确填空字符串，明确说步行则 mode 用 walking，明确说驾车则用 driving，没说出行方式填 null 让用户选择。不要放入代码块，不要自行查询或生成坐标；前端会让用户逐站确认地图地点，再通过高德真实道路路线规划。明确告知行程时间、路况需要用户核对，不要声称已经完成路线规划。',
    '10. 资料只在用户明确要求时改：介绍最多 120 字，技能最多 8 个（每个 20 字内），可服务时间最多 6 条；只用用户说过的和链上真实记录，不要编技能，拿不准先问一句；只传这次要改的字段，没提到的字段一个都不要传；绝不改昵称、头像、稻米、任务、活动、别人的资料。改完一句话确认改了什么。撤回发布、取消报名前先复述对象问一句“确认吗”，用户已明确说撤回就直接做。',
    '11. 用户问“你还能做什么”时，用 6–8 条短句列：发任务/上架、接单/提交、验收/付款、报名活动、改资料（介绍/技能/可服务时间）、撤回发布、改商品价格库存、生成分享链接、写实践链；每条不超过一行。',
    '12. 发布任务、上架商品、抢单、提交、付款成功后的回复最多 3 行：标题、金额/状态一句话、需要的话给链接。不要列任务 ID、经纬度、英文字段、完整候选解释，也不要主动给加价/改写建议，除非用户问。',
  ].join('\n')
}

function secretValues(): string[] {
  return [config.agentKey, config.hermes.apiKey, config.rice.paymentKey, config.xjdao.clientSecret, config.sessionSecret]
    .filter((s): s is string => typeof s === 'string' && s.length >= 8)
}

function redactSecrets(value: string): string {
  let out = String(value ?? '')
  for (const secret of secretValues()) out = out.split(secret).join('***')
  return out
}

export async function chatRoutes(app: FastifyInstance) {
  app.get('/api/chat/health', async () => ({
    ok: true,
    data: { enabled: config.hermes.mode !== 'off', mode: config.hermes.mode, model: config.hermes.model, baseUrl: !!config.hermes.baseUrl },
  }))

  app.post('/api/chat', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return reply.code(401).send({ ok: false, error: { code: 'UNAUTHORIZED', message: '请先登录' } })
    const body = (req.body ?? {}) as any
    const history = Array.isArray(body.messages) ? body.messages.slice(-10) : []
    if (!history.length) return reply.code(422).send({ ok: false, error: { code: 'INVALID_INPUT', message: '消息为空' } })

    if (config.hermes.mode === 'off' || !config.hermes.baseUrl) {
      return reply.code(503).send({ ok: false, error: { code: 'AI_OFF', message: '智能体未启用' } })
    }

    try {
      const res = await fetch(`${config.hermes.baseUrl.replace(/\/$/, '')}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${config.hermes.apiKey}`,
        },
        body: JSON.stringify({
          model: config.hermes.model,
          messages: [{ role: 'system', content: systemPrompt(me) }, ...history],
          temperature: 0.3,
          stream: false,
        }),
        signal: AbortSignal.timeout(Math.max(config.hermes.timeoutMs, 90_000)),
      })
      const text = await res.text()
      if (!res.ok) {
        return reply.code(502).send({ ok: false, error: { code: 'AI_UPSTREAM', message: `Hermes ${res.status}`, detail: text.slice(0, 300) } })
      }
      let json: any = null
      try { json = JSON.parse(text) } catch { /* sse? */ }
      const content = json?.choices?.[0]?.message?.content ?? ''
      if (!content) {
        return reply.code(502).send({ ok: false, error: { code: 'AI_EMPTY', message: '智能体没有返回内容' } })
      }
      return { ok: true, data: { reply: redactSecrets(String(content).trim()), model: config.hermes.model } }
    } catch (e: any) {
      const msg = e?.name === 'TimeoutError' ? '智能体超时了，稍后再试' : '智能体连接失败'
      return reply.code(504).send({ ok: false, error: { code: 'AI_TIMEOUT', message: msg } })
    }
  })

  /**
   * 流式对话：把 Hermes 的 reasoning_content / content 逐段转成 SSE。
   * 客户端事件：thinking / answer / tool / error / done。
   * Hermes 的 /v1/chat/completions 是 OpenAI 兼容流，reasoning_content 是真实思考过程。
   */
  app.post('/api/chat/stream', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return reply.code(401).send({ ok: false, error: { code: 'UNAUTHORIZED', message: '请先登录' } })
    const body = (req.body ?? {}) as any
    const history = Array.isArray(body.messages) ? body.messages.slice(-10) : []
    if (!history.length) return reply.code(422).send({ ok: false, error: { code: 'INVALID_INPUT', message: '消息为空' } })
    if (config.hermes.mode === 'off' || !config.hermes.baseUrl) {
      return reply.code(503).send({ ok: false, error: { code: 'AI_OFF', message: '智能体未启用' } })
    }

    const controller = new AbortController()
    const limit = Math.max(config.hermes.timeoutMs, 90_000) + 30_000
    const timer = setTimeout(() => controller.abort(), limit)
    let finished = false

    reply.hijack()
    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    const send = (payload: any) => {
      if (!reply.raw.writableEnded) reply.raw.write(`data: ${JSON.stringify(payload)}\n\n`)
    }
    reply.raw.on('close', () => { if (!finished) controller.abort() })
    send({ type: 'phase', phase: 'thinking' })

    const pending = { thinking: '', answer: '' }
    const holdback = Math.max(0, ...secretValues().map((secret) => secret.length))
    const emitDelta = (kind: 'thinking' | 'answer', chunk: string) => {
      pending[kind] += chunk
      const safe = redactSecrets(pending[kind])
      if (safe.length > holdback) {
        const cut = safe.length - holdback
        send({ type: kind, text: safe.slice(0, cut) })
        pending[kind] = safe.slice(cut)
      }
    }
    const flushDeltas = () => {
      for (const kind of ['thinking', 'answer'] as const) {
        if (!pending[kind]) continue
        send({ type: kind, text: redactSecrets(pending[kind]) })
        pending[kind] = ''
      }
    }

    try {
      const upstream = await fetch(`${config.hermes.baseUrl.replace(/\/$/, '')}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer ' + config.hermes.apiKey,
        },
        body: JSON.stringify({
          model: config.hermes.model,
          messages: [{ role: 'system', content: systemPrompt(me) }, ...history],
          temperature: 0.3,
          stream: true,
        }),
        signal: controller.signal,
      })

      if (!upstream.ok || !upstream.body) {
        const detail = await upstream.text().catch(() => '')
        send({ type: 'error', message: `智能体 ${upstream.status}`, detail: detail.slice(0, 200) })
        return
      }

      const reader = upstream.body.getReader()
      const decoder = new TextDecoder()
      let buf = ''
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
        let idx = buf.indexOf('\n\n')
        while (idx >= 0) {
          const block = buf.slice(0, idx)
          buf = buf.slice(idx + 2)
          for (const line of block.split('\n')) {
            if (!line.startsWith('data:')) continue
            const raw = line.slice(5).trim()
            if (!raw || raw === '[DONE]') continue
            let json: any
            try { json = JSON.parse(raw) } catch { continue }
            const delta = json?.choices?.[0]?.delta ?? {}
            if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
              emitDelta('thinking', delta.reasoning_content)
            }
            if (typeof delta.content === 'string' && delta.content) {
              emitDelta('answer', delta.content)
            }
            if (Array.isArray(delta.tool_calls)) {
              for (const tc of delta.tool_calls) {
                const name = tc?.function?.name
                if (name) send({ type: 'tool', name })
              }
            }
          }
          idx = buf.indexOf('\n\n')
        }
      }
      flushDeltas()
      send({ type: 'done' })
    } catch (e: any) {
      if (!(controller.signal.aborted && reply.raw.destroyed)) {
        flushDeltas()
        const msg = e?.name === 'AbortError' ? '智能体超时了，稍后再试' : '智能体连接失败'
        send({ type: 'error', message: msg })
      }
    } finally {
      finished = true
      clearTimeout(timer)
      if (!reply.raw.writableEnded) reply.raw.end()
    }
  })
}
