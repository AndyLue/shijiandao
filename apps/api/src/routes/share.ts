import type { FastifyInstance } from 'fastify'
import { buildShareText } from '../shared.ts'
import { config } from '../config.ts'
import { db, nowIso, uid } from '../db.ts'
import { currentUser } from '../session.ts'

export async function shareRoutes(app: FastifyInstance) {
  app.get('/api/share/:type/:id/text', async (req, reply) => {
    const { type, id } = req.params as { type: string; id: string }
    let title = ''
    let summary = ''
    let url = ''
    if (type === 'task' || type === 'goods') {
      const t = db.prepare(
        `SELECT t.id, t.title, t.description, t.reward_grains, t.kind, t.category, t.area, n.nickname
           FROM tasks t JOIN users n ON n.id = t.publisher_id WHERE t.id = ?`,
      ).get(id) as any
      if (!t) return reply.code(404).send({ ok: false, error: { code: 'NOT_FOUND', message: '不存在' } })
      const isGoods = (t.kind ?? 'task') === 'goods'
      title = isGoods ? `[时鉴] ${t.title}` : `[时鉴] 用稻米找人：${t.title}`
      summary = isGoods
        ? `${t.category ?? '商品'} · ${t.reward_grains} 稻米 · ${t.area ?? ''}`
        : `${t.reward_grains} 稻米 · ${t.area ?? '乡野'} · 谁来抢`
      url = `${config.appOrigin}/share/${isGoods ? 'goods' : 'task'}/${t.id}`
    } else if (type === 'record') {
      const r = db.prepare(
        `SELECT r.id, r.note, r.created_at, u.nickname FROM records r JOIN users u ON u.id = r.user_id WHERE r.id = ?`,
      ).get(id) as any
      if (!r) return reply.code(404).send({ ok: false, error: { code: 'NOT_FOUND', message: '记录不存在' } })
      title = `[时鉴] ${r.nickname} 的实践记录`
      summary = String(r.note).slice(0, 40)
      url = `${config.appOrigin}/share/record/${r.id}`
    } else {
      return reply.code(400).send({ ok: false, error: { code: 'INVALID_INPUT', message: 'type 只能是 record / task / goods' } })
    }

    try {
      return { ok: true, data: { text: buildShareText({ title, summary, url }), url, composeUrl: config.composeUrl } }
    } catch (e: any) {
      return reply.code(422).send({ ok: false, error: { code: 'INVALID_INPUT', message: e.message } })
    }
  })

  app.post('/api/share/events', async (req) => {
    const me = currentUser(req)
    const b = (req.body ?? {}) as any
    const action = String(b.action ?? 'copy')
    if (!['copy', 'open_compose'].includes(action)) return { ok: true, data: { recorded: false } }
    db.prepare('INSERT INTO share_events (id, user_id, ref_type, ref_id, action, created_at) VALUES (?,?,?,?,?,?)')
      .run(uid('she'), me?.id ?? null, String(b.refType ?? ''), String(b.refId ?? ''), action, nowIso())
    return { ok: true, data: { recorded: true } }
  })
}
