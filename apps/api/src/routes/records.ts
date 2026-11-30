import type { FastifyInstance } from 'fastify'
import { createHash } from 'node:crypto'
import { config } from '../config.ts'
import { db, nowIso, uid } from '../db.ts'
import { currentUser } from '../session.ts'

/**
 * 实践链：不是"付费发帖"，而是交易在链上留下的痕迹。
 * - 交易成交（买商品 / 任务完成）时，系统自动给双方各写一条
 * - 用户可以补充照片与说明（可选）
 * - AI / 模型可以通过 /api/agent/records 直接补（带 X-Agent-Key）
 */

const fail = (reply: any, s: number, code: string, msg: string) =>
  reply.code(s).send({ ok: false, error: { code, message: msg } })

const SELECT = `SELECT r.*, u.nickname, u.handle, u.area
                  FROM records r JOIN users u ON u.id = r.user_id`

function hashOf(stamp: string, photos: string[], note: string) {
  const hashes = photos.map((p) => (db.prepare('SELECT sha256 FROM uploads WHERE url = ?').get(p) as any)?.sha256 ?? '')
  return createHash('sha256').update(`${stamp}\n${hashes.join(',')}\n${note}`).digest('hex')
}

export function createRecord(input: {
  userId: string
  note: string
  photos?: string[]
  place?: string | null
  tags?: string[]
  refType?: string | null
  refId?: string | null
  title?: string | null
  amount?: string | null
  counterpartyId?: string | null
  role?: string | null
  source?: string
  /** 记录时间；补记以前的实践时可指定，默认现在 */
  at?: string | null
}) {
  const photos = input.photos ?? []
  const stamp = input.at ?? nowIso()
  const hash = hashOf(stamp, photos, input.note)
  const id = uid('rec')
  db.prepare(
    `INSERT INTO records (id, user_id, note, photos_json, place, tags_json, hash,
       ref_type, ref_id, title, amount, counterparty_id, role, source, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(id, input.userId, input.note, JSON.stringify(photos), input.place ?? null,
    JSON.stringify(input.tags ?? []), hash, input.refType ?? null, input.refId ?? null,
    input.title ?? null, input.amount ?? null, input.counterpartyId ?? null,
    input.role ?? null, input.source ?? 'user', stamp)
  return { id, hash, createdAt: stamp }
}

// Early activity records used source=activity. Do not rewrite historical rows.
export const privateActivity = (r: any) => r.source === 'activity_private' || (r.source === 'activity' && r.ref_type === 'activity')
const VISIBLE = `(r.source <> 'activity_private' AND NOT (r.source = 'activity' AND COALESCE(r.ref_type, '') = 'activity') OR r.user_id = ?)`

function view(r: any, me: any) {
  const cp = r.counterparty_id
    ? (db.prepare('SELECT nickname, handle FROM users WHERE id = ?').get(r.counterparty_id) as any) : null
  const photos: string[] = JSON.parse(r.photos_json || '[]')
  const media = photos.map((url) => ({
    url,
    mime: (db.prepare('SELECT mime FROM uploads WHERE url = ?').get(url) as { mime: string } | undefined)?.mime ?? null,
  }))
  return {
    id: r.id, note: r.note,
    photos, media,
    place: r.place, tags: JSON.parse(r.tags_json || '[]'),
    hash: r.hash, createdAt: r.created_at, updatedAt: r.updated_at,
    refType: r.ref_type, refId: r.ref_id, title: r.title, amount: r.amount,
    role: r.role, source: r.source,
    counterparty: cp ? cp.nickname : null,
    isMine: !!me && r.user_id === me.id,
    author: { nickname: r.nickname, handle: r.handle, area: r.area },
  }
}

export async function recordRoutes(app: FastifyInstance) {
  app.get('/api/records', async (req, reply) => {
    const me = currentUser(req)
    const scope = String((req.query as any).scope ?? 'all')
    if (scope === 'mine' && !me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const rows = scope === 'mine' && me
      ? db.prepare(`${SELECT} WHERE r.user_id = ? ORDER BY r.created_at DESC LIMIT 100`).all(me.id)
      : db.prepare(`${SELECT} WHERE ${VISIBLE} ORDER BY r.created_at DESC LIMIT 60`).all(me?.id ?? '')
    return { ok: true, data: (rows as any[]).map((r) => view(r, me)) }
  })

  /**
   * 活动记录详情：只能看自己的记录，或自己主办的活动下的记录。
   * 返回活动、主办方和已确认到场的实践者，供活动记录页展示关系。
   */
  app.get('/api/records/:id/activity', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const row = db.prepare(`${SELECT} WHERE r.id = ?`).get((req.params as any).id) as any
    if (!row || !privateActivity(row) || row.ref_type !== 'activity') {
      return fail(reply, 404, 'NOT_FOUND', '活动记录不存在')
    }
    const activity = db.prepare(`SELECT a.*, u.id AS org_id, u.nickname AS org_nickname,
        u.handle AS org_handle, u.avatar_url AS org_avatar, u.area AS org_area
      FROM activities a JOIN users u ON u.id = a.organizer_id WHERE a.id = ?`).get(row.ref_id) as any
    if (!activity) return fail(reply, 404, 'NOT_FOUND', '活动不存在')
    if (me.id !== row.user_id && me.id !== activity.organizer_id) {
      return fail(reply, 403, 'FORBIDDEN', '只有主办方和记录本人可以查看这场活动记录')
    }
    const participants = db.prepare(`SELECT ar.user_id, ar.confirmed_at, ar.record_id,
        u.nickname, u.handle, u.avatar_url, u.area
      FROM activity_registrations ar JOIN users u ON u.id = ar.user_id
      WHERE ar.activity_id = ? AND ar.confirmed_at IS NOT NULL
      ORDER BY ar.confirmed_at`).all(activity.id) as any[]
    return {
      ok: true,
      data: {
        record: view(row, me),
        activity: {
          id: activity.id, title: activity.title, description: activity.description,
          startAt: activity.start_at, endAt: activity.end_at, location: activity.location,
          lng: activity.lng ?? null, lat: activity.lat ?? null,
        },
        organizer: {
          id: activity.org_id,
          nickname: activity.org_nickname ?? activity.org_handle ?? '主办方',
          handle: activity.org_handle ?? null,
          avatarUrl: activity.org_avatar ?? null,
          area: activity.org_area ?? null,
        },
        participants: participants.map((p) => ({
          userId: p.user_id,
          nickname: p.nickname ?? p.handle ?? '鉴行者',
          handle: p.handle ?? null,
          avatarUrl: p.avatar_url ?? null,
          area: p.area ?? null,
          confirmedAt: p.confirmed_at,
          recordId: p.record_id ?? null,
        })),
        chainNo: String(row.hash || row.id).slice(0, 12).toUpperCase(),
      },
    }
  })

  /** 手动补一条（不收费） */
  app.post('/api/records', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const b = (req.body ?? {}) as any
    const note = String(b.note ?? '').trim()
    if (note.length < 4) return fail(reply, 422, 'INVALID_INPUT', '记录至少 4 个字')
    const photos = Array.isArray(b.photos) ? b.photos.filter((p: any) => typeof p === 'string').slice(0, 9) : []
    let at: string | null = null
    if (b.at != null && b.at !== '') {
      const ts = Date.parse(String(b.at))
      if (!Number.isFinite(ts)) return fail(reply, 422, 'INVALID_INPUT', '时间格式不对')
      if (ts > Date.now() + 5 * 60 * 1000) return fail(reply, 422, 'INVALID_INPUT', '实践时间不能晚于现在')
      if (ts < Date.parse('2000-01-01T00:00:00Z')) return fail(reply, 422, 'INVALID_INPUT', '时间太早了')
      at = new Date(ts).toISOString()
    }
    const rec = createRecord({
      userId: me.id, note, photos,
      place: b.place ? String(b.place).slice(0, 40) : (me.area ?? null),
      tags: Array.isArray(b.tags) ? b.tags.filter((t: any) => typeof t === 'string').slice(0, 5) : [],
      source: 'user',
      at,
    })
    const row = db.prepare(`${SELECT} WHERE r.id = ?`).get(rec.id)
    return reply.code(201).send({ ok: true, data: view(row, me) })
  })

  /** 补充材料：只能补自己的，只能追加照片 / 改说明 / 补地点 */
  app.patch('/api/records/:id', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const row = db.prepare('SELECT * FROM records WHERE id = ?').get((req.params as any).id) as any
    if (!row) return fail(reply, 404, 'NOT_FOUND', '记录不存在')
    if (row.user_id !== me.id) return fail(reply, 403, 'FORBIDDEN', '只能补充自己的记录')
    const b = (req.body ?? {}) as any
    const locked = row.source === 'system' || row.source === 'activity_private' || row.source === 'activity'
    if (locked && b.note != null && String(b.note).trim() !== row.note) {
      return fail(reply, 409, 'RECORD_LOCKED', '系统见证记录不能改说明；需要补充请另写一条记录')
    }
    const note = locked ? row.note : (b.note != null ? String(b.note).trim() : row.note)
    if (!note || note.length < 4) return fail(reply, 422, 'INVALID_INPUT', '说明至少 4 个字')
    const existing = JSON.parse(row.photos_json || '[]')
    const extra = Array.isArray(b.photos) ? b.photos.filter((p: any) => typeof p === 'string') : []
    const photos = [...new Set([...existing, ...extra])].slice(0, 9)
    const stamp = nowIso()
    db.prepare('UPDATE records SET note = ?, photos_json = ?, place = ?, hash = ?, updated_at = ? WHERE id = ?')
      .run(note, JSON.stringify(photos), locked ? row.place : (b.place ? String(b.place).slice(0, 40) : row.place),
        hashOf(row.created_at, photos, note), stamp, row.id)
    const fresh = db.prepare(`${SELECT} WHERE r.id = ?`).get(row.id)
    return { ok: true, data: view(fresh, me) }
  })

  /** AI / 模型补链（旧入口）：新接入请用 /api/agent/chain，支持 at 时间；这里保留兼容 */
  app.post('/api/agent/records', async (req, reply) => {
    const key = String(req.headers['x-agent-key'] ?? '')
    if (!config.agentKey || key !== config.agentKey) {
      return fail(reply, 401, 'UNAUTHORIZED', 'agent key 无效')
    }
    const b = (req.body ?? {}) as any
    const user = db.prepare('SELECT * FROM users WHERE handle = ?').get(String(b.handle ?? '')) as any
    if (!user) return fail(reply, 404, 'NOT_FOUND', '用户不存在')
    const note = String(b.note ?? '').trim()
    if (note.length < 4) return fail(reply, 422, 'INVALID_INPUT', '说明至少 4 个字')
    const photos = Array.isArray(b.photos) ? b.photos.filter((p: any) => typeof p === 'string').slice(0, 9) : []
    const rec = createRecord({
      userId: user.id, note, photos, place: b.place ?? user.area,
      tags: Array.isArray(b.tags) ? b.tags.slice(0, 5) : [],
      refType: b.refType ?? null, refId: b.refId ?? null,
      title: b.title ?? null, amount: b.amount != null ? String(b.amount) : null,
      source: 'ai',
    })
    const row = db.prepare(`${SELECT} WHERE r.id = ?`).get(rec.id)
    return reply.code(201).send({ ok: true, data: view(row, user) })
  })

  app.get('/api/chain/network', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const rows = db.prepare(`SELECT id, title, created_at, source, ref_type, ref_id, counterparty_id
      FROM records WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 201`).all(me.id) as any[]
    const userById = db.prepare('SELECT id, nickname, handle, avatar_url FROM users WHERE id = ?')
    const organizer = db.prepare(`SELECT u.id, u.nickname, u.handle, u.avatar_url
      FROM activities a JOIN users u ON u.id = a.organizer_id WHERE a.id = ?`)
    const participants = db.prepare(`SELECT u.id, u.nickname, u.handle, u.avatar_url
      FROM activity_registrations ar JOIN users u ON u.id = ar.user_id
      WHERE ar.activity_id = ? AND ar.confirmed_at IS NOT NULL ORDER BY ar.confirmed_at, u.id`)
    const activityPeople = new Map<string, { organizer: any, participants: any[] }>()
    const records = rows.slice(0, 200).map((r) => {
      const people = new Map<string, any>()
      const add = (user: any, relation: string) => {
        if (!user || people.has(user.id)) return
        people.set(user.id, { id: user.id, nickname: user.nickname ?? null, handle: user.handle ?? null,
          avatarUrl: user.avatar_url ?? null, relation })
      }
      add(me, '本人')
      // Only the private activity records accepted by the activity-detail route
      // authorize the participant list; arbitrary ref_type/ref_id is not proof.
      if (privateActivity(r) && r.ref_type === 'activity' && r.ref_id) {
        if (!activityPeople.has(r.ref_id)) activityPeople.set(r.ref_id, {
          organizer: organizer.get(r.ref_id), participants: participants.all(r.ref_id),
        })
        const activity = activityPeople.get(r.ref_id)!
        if (activity.organizer) {
          add(activity.organizer, '主办方')
          for (const participant of activity.participants) add(participant, '参与者')
        }
      }
      if (r.counterparty_id) add(userById.get(r.counterparty_id), '对方')
      return { id: r.id, title: r.title, createdAt: r.created_at, source: r.source,
        refType: r.ref_type, refId: r.ref_id, people: [...people.values()] }
    })
    return { ok: true, data: { records, truncated: rows.length > 200 } }
  })

  app.get('/api/chain/:userId?', async (req) => {
    const me = currentUser(req)
    const targetId = (req.params as any).userId || me?.id
    // 没登录 / 没指定人 → 全站公开链
    const rows = targetId
      ? db.prepare(`${SELECT} WHERE r.user_id = ? AND ${VISIBLE} ORDER BY r.created_at DESC LIMIT 200`).all(targetId, me?.id ?? '') as any[]
      : db.prepare(`${SELECT} WHERE ${VISIBLE} ORDER BY r.created_at DESC LIMIT 120`).all(me?.id ?? '') as any[]
    const user = targetId
      ? (db.prepare('SELECT nickname, area FROM users WHERE id = ?').get(targetId) as any)
      : null
    return {
      ok: true,
      data: {
        items: rows.map((r) => view(r, me)),
        stats: {
          count: rows.length,
          days: new Set(rows.map((r) => String(r.created_at).slice(0, 10))).size,
          dealt: rows.filter((r) => r.amount).length,
          nickname: user?.nickname ?? null,
          area: user?.area ?? null,
        },
      },
    }
  })
}

// Attach at the root so both API shares and public landing pages are protected.
export async function privateActivityShareGuard(app: FastifyInstance) {
  app.addHook('preHandler', async (req, reply) => {
    let id: string | undefined
    const params = req.params as any
    if (req.method === 'GET' && ['/api/share/:type/:id/text', '/share/:type/:id'].includes(req.routeOptions.url ?? '') && params?.type === 'record') id = params.id
    if (req.method === 'POST' && req.routeOptions.url === '/api/share/publish') {
      const b = (req.body ?? {}) as any
      if (b.refType === 'record' && typeof b.refId === 'string') id = b.refId
    }
    if (!id) return
    const row = db.prepare('SELECT source, ref_type FROM records WHERE id = ?').get(id)
    if (row && privateActivity(row)) return reply.code(404).send({ ok: false, error: { code: 'NOT_FOUND', message: '记录不存在' } })
  })
}
