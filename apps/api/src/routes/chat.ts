import type { FastifyInstance } from 'fastify'
import { config } from '../config.ts'
import { currentUser } from '../session.ts'

/**
 * 站内对话：把用户的话（和上下文）转给 Hermes profile，由 Hermes 用 skill 调本平台的 /api/agent/*。
 * 平台自己不做意图解析，只负责：身份、鉴权、上下文、超时与降级。
 */

function systemPrompt(me: any) {
  const base = config.appOrigin.replace(/:5174$/, ':8788')
  return [
    '你是「时鉴」平台里的助理，帮用户在乡建 DAO 上完成真实操作。',
    `当前用户：@${me.handle ?? '—'}（昵称 ${me.nickname}），所在地区 ${me.area ?? '未填'}。`,
    '',
    '你能做的事（通过执行 shell 命令调用本平台 API）：',
    `  环境变量：export SJ_BASE=${base}  SJ_KEY=${config.agentKey || '<未配置>'}  SJ_HANDLE=${me.handle ?? ''}`,
    '  发布任务   POST $SJ_BASE/api/agent/tasks   {"handle","title","description","rewardGrains","area","skills"}',
    '  上架商品   POST $SJ_BASE/api/agent/goods   {"handle","title","description","rewardGrains","category","area","stock"}',
    '  逛市场     GET  $SJ_BASE/api/agent/market?handle=…&kind=task|goods&q=…',
    '  抢单       POST $SJ_BASE/api/agent/claim   {"handle","taskId"}',
    '  提交成果   POST $SJ_BASE/api/agent/submit  {"handle","taskId","note","photos":["/uploads/x.jpg"]}',
    '  见证       POST $SJ_BASE/api/agent/witness {"handle","taskId","decision":"pass|reject","reason"}',
    '  买商品     POST $SJ_BASE/api/agent/buy     {"handle","taskId"}',
    '  付赏金     POST $SJ_BASE/api/agent/pay     {"handle","taskId"}',
    '  写实践链   POST $SJ_BASE/api/agent/chain   {"handle","note","photos":["/uploads/x.jpg"],"place"}',
    '  看我的     GET  $SJ_BASE/api/agent/me?handle=…',
    '  看链       GET  $SJ_BASE/api/agent/chain?handle=…',
    '',
    '所有请求都要带 header：-H "x-agent-key: $SJ_KEY" -H "content-type: application/json"。',
    '',
    '规矩（必须遵守）：',
    '1. 稻米金额一律整数。缺关键信息（数量、时间、地点、价格、技能）先问一句，不要自己补细节；不得已补了，必须在回复里点出来并请用户确认。',
    '2. 付款类操作只能返回 checkoutUrl 让用户自己打开收银台，绝不代替用户付款。',
    '3. 不要编造结果：只有接口返回 ok:true 才能说“已发布/已抢到”。',
    '4. 回复用中文，短句，先说结果再说细节；一次只做一件事。',
    '5. 用户发来图片时会以 /uploads/xxx 的 URL 出现，提交成果/写链时放进 photos。',
  ].join('\n')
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
      return { ok: true, data: { reply: String(content).trim(), model: config.hermes.model } }
    } catch (e: any) {
      const msg = e?.name === 'TimeoutError' ? '智能体超时了，稍后再试' : '智能体连接失败'
      return reply.code(504).send({ ok: false, error: { code: 'AI_TIMEOUT', message: msg } })
    }
  })
}
