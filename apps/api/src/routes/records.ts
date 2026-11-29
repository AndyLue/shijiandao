import { createHash } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { db, nowIso, uid } from '../db.ts'
import { notify } from '../notify.ts'
import { currentUser } from '../session.ts'

const fail = (reply: any, s: number, code: string, msg: string) =>
  reply.code(s).send({ ok: false, error: { code, message: msg } })

function view(r: any, me: any) {
  const w = db.prepare('SELECT COUNT(*) AS n FROM record_witness WHERE record_id = ?').get(r.id) as any
  const mine = me
    ? db.prepare('SELECT id FROM record_witness WHERE record_id = ? AND user_id = ?').get(r.id, me.id)
    : null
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
    witnessCount: Number(w?.n ?? 0),
    witnessed: !!mine,
    isMine: !!me && r.user_id === me.id,
  }
}

const SELECT = `SELECT r.*, u.nickname, u.handle, u.area, u.skills_json
                  FROM records r JOIN users u ON u.id = r.user_id`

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

    const hashes = photos.map((p) => (db.prepare('SELECT sha256 FROM uploads WHERE url = ?').get(p) as any)?.sha256 ?? '')
    const stamp = nowIso()
    // 存证：时间戳 + 照片哈希 + 正文，一起做 sha256
    const hash = createHash('sha256').update(`${stamp}\n${hashes.join(',')}\n${note}`).digest('hex')

    const id = uid('rec')
    db.prepare(
      `INSERT INTO records (id, user_id, note, photos_json, place, tags_json, hash, created_at)
       VALUES (?,?,?,?,?,?,?,?)`,
    ).run(id, me.id, note, JSON.stringify(photos),
      b.place ? String(b.place).slice(0, 40) : (me.area ?? null),
      JSON.stringify(tags), hash, stamp)

    const row = db.prepare(`${SELECT} WHERE r.id = ?`).get(id)
    return reply.code(201).send({ ok: true, data: view(row, me) })
  })

  app.post('/api/records/:id/witness', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const { id } = req.params as { id: string }
    const rec = db.prepare('SELECT * FROM records WHERE id = ?').get(id) as any
    if (!rec) return fail(reply, 404, 'NOT_FOUND', '记录不存在')
    if (rec.user_id === me.id) return fail(reply, 403, 'SELF_WITNESS', '不能互鉴自己的记录')
    const exists = db.prepare('SELECT id FROM record_witness WHERE record_id = ? AND user_id = ?').get(id, me.id)
    if (exists) return fail(reply, 409, 'ALREADY_WITNESSED', '你已经互鉴过了')

    db.prepare('INSERT INTO record_witness (id, record_id, user_id, created_at) VALUES (?,?,?,?)')
      .run(uid('wit'), id, me.id, nowIso())
    notify(rec.user_id, 'witness', '有人互鉴了你的记录', `${me.nickname ?? me.handle} 见证了这条实践`, { type: 'record', id })
    const w = db.prepare('SELECT COUNT(*) AS n FROM record_witness WHERE record_id = ?').get(id) as any
    return { ok: true, data: { witnessCount: Number(w.n), witnessed: true } }
  })

  app.get('/api/chain/:userId?', async (req) => {
    const me = currentUser(req)
    const q = req.query as any
    const targetId = (req.params as any)?.userId || (q.userId as string) || me?.id
    if (!targetId) return { ok: true, data: { records: [], stats: null } }
    const rows = db.prepare(`${SELECT} WHERE r.user_id = ? ORDER BY r.created_at DESC LIMIT 200`).all(targetId) as any[]
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(targetId) as any
    const wit = db.prepare('SELECT COUNT(*) AS n FROM record_witness w JOIN records r ON r.id = w.record_id WHERE r.user_id = ?')
      .get(targetId) as any
    return {
      ok: true,
      data: {
        records: rows.map((r) => view(r, me)),
        stats: {
          count: rows.length,
          days: new Set(rows.map((r) => r.created_at.slice(0, 10))).size,
          witnesses: Number(wit?.n ?? 0),
          nickname: u?.nickname ?? null,
          area: u?.area ?? null,
        },
      },
    }
  })
}
