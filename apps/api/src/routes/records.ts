import { createHash } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { config } from '../config.ts'
import { db, nowIso, uid } from '../db.ts'
import { startPayment } from './payments.ts'
import { currentUser } from '../session.ts'

const fail = (reply: any, s: number, code: string, msg: string) =>
  reply.code(s).send({ ok: false, error: { code, message: msg } })

function view(r: any, me: any) {
  return {
    id: r.id,
    note: r.note,
    photos: JSON.parse(r.photos_json || '[]'),
    place: r.place,
    tags: JSON.parse(r.tags_json || '[]'),
    hash: r.hash,
    createdAt: r.created_at,
    author: {
      id: r.user_id, nickname: r.nickname ?? r.handle, handle: r.handle,
      area: r.area, skills: JSON.parse(r.skills_json || '[]'),
    },
    isMine: !!me && r.user_id === me.id,
  }
}

const SELECT = `SELECT r.*, u.nickname, u.handle, u.area, u.skills_json
                  FROM records r JOIN users u ON u.id = r.user_id`

/** 写入一条实践记录（时间戳 + 照片哈希 + 正文 一起做 sha256） */
export function createRecord(input: { userId: string; note: string; photos: string[]; place?: string | null; tags?: string[] }) {
  const hashes = input.photos.map((p) => (db.prepare('SELECT sha256 FROM uploads WHERE url = ?').get(p) as any)?.sha256 ?? '')
  const stamp = nowIso()
  const hash = createHash('sha256').update(`${stamp}\n${hashes.join(',')}\n${input.note}`).digest('hex')
  const id = uid('rec')
  db.prepare(
    `INSERT INTO records (id, user_id, note, photos_json, place, tags_json, hash, created_at)
     VALUES (?,?,?,?,?,?,?,?)`,
  ).run(id, input.userId, input.note, JSON.stringify(input.photos), input.place ?? null,
    JSON.stringify(input.tags ?? []), hash, stamp)
  return { id, hash, createdAt: stamp }
}

export async function recordRoutes(app: FastifyInstance) {
  app.get('/api/records', async (req) => {
    const me = currentUser(req)
    const q = req.query as any
    const scope = String(q.scope ?? 'feed')
    const rows = scope === 'mine'
      ? (me ? db.prepare(`${SELECT} WHERE r.user_id = ? ORDER BY r.created_at DESC LIMIT 100`).all(me.id) : [])
      : db.prepare(`${SELECT} ORDER BY r.created_at DESC LIMIT 60`).all()
    return { ok: true, data: (rows as any[]).map((r) => view(r, me)) }
  })

  app.post('/api/records', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const b = (req.body ?? {}) as any
    const note = String(b.note ?? '').trim()
    const photos = Array.isArray(b.photos) ? b.photos.filter((p: any) => typeof p === 'string').slice(0, 9) : []
    const tags = Array.isArray(b.tags) ? b.tags.filter((t: any) => typeof t === 'string').slice(0, 5) : []
    if (note.length < 8) return fail(reply, 422, 'INVALID_INPUT', '记录至少 8 个字')
    if (!photos.length) return fail(reply, 422, 'INVALID_INPUT', '至少一张照片')

    const payload = { note, photos, place: b.place ? String(b.place).slice(0, 40) : (me.area ?? null), tags }
    const price = Number(config.recordPrice || '0')

    // 收费存证：先建单，付款回跳后才写入链（收款走 Rice payment-intents）
    if (price > 0) {
      try {
        const pay = await startPayment({
          payerId: me.id, payeeUserId: null, kind: 'record', amount: String(price), payload,
        })
        return reply.code(202).send({ ok: true, data: { needsPayment: true, amount: String(price), ...pay } })
      } catch (e: any) {
        return fail(reply, 502, e?.code ?? 'RICE_UPSTREAM_ERROR', '支付通道暂时不可用，请稍后重试')
      }
    }
    const rec = createRecord({ userId: me.id, ...payload })
    const row = db.prepare(`${SELECT} WHERE r.id = ?`).get(rec.id)
    return reply.code(201).send({ ok: true, data: view(row, me) })
  })

  app.get('/api/chain/:userId?', async (req) => {
    const me = currentUser(req)
    const q = req.query as any
    const targetId = (req.params as any)?.userId || (q.userId as string) || me?.id
    if (!targetId) return { ok: true, data: { records: [], stats: null } }
    const rows = db.prepare(`${SELECT} WHERE r.user_id = ? ORDER BY r.created_at DESC LIMIT 200`).all(targetId) as any[]
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(targetId) as any
    return {
      ok: true,
      data: {
        records: rows.map((r) => view(r, me)),
        stats: {
          count: rows.length,
          days: new Set(rows.map((r) => r.created_at.slice(0, 10))).size,
          nickname: u?.nickname ?? null,
          area: u?.area ?? null,
        },
      },
    }
  })
}
