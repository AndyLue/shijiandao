import type { FastifyInstance } from 'fastify'
import { config } from '../config.ts'
import { db, iso, nowIso, uid } from '../db.ts'
import { matchCandidates } from '../match.ts'
import { isCanonicalAmount } from '../shared.ts'
import { startPayment, taskCheckout } from './payments.ts'
import { createRecord } from './records.ts'
import { rejectTask, reserveGoodsOrder, taskEvent, taskView } from './tasks.ts'
import { currentUser } from '../session.ts'
import { parsePoint, searchPlaces } from '../geo.ts'
import { cleanPhotos, photosInText, stripPhotoMentions } from '../photos.ts'
import { joinTask, submitWork, WorkError, acceptTaskMulti, workersOf } from '../task-workers.ts'

/**
 * 机器接口：给 Hermes（或任何智能体）用。
 * 认证：X-Agent-Key + handle。
 * 每个动作都返回 { ok, data, speak }，speak 是给人看的一句话，智能体可以直接转述。
 */

const ok = (data: any, speak: string) => ({ ok: true, data, speak })
const jsonArr = (v: any) => { try { const x = JSON.parse(v || '[]'); return Array.isArray(x) ? x : [] } catch { return [] } }
const profileOf = (u: any) => ({
  handle: u.handle, nickname: u.nickname, bio: u.bio ?? '', area: u.area ?? null,
  skills: jsonArr(u.skills_json), slots: jsonArr(u.slots_json), skillsText: u.skills_text ?? '',
  avatarUrl: u.avatar_url ?? null,
  payeeReady: !!u.payee_credential && !!u.payee_wallet_id && !!u.payee_point_id,
})
const bad = (code: string, message: string, speak?: string) => ({
  ok: false, error: { code, message }, speak: speak ?? message,
})

function auth(req: any) {
  const key = String(req.headers['x-agent-key'] ?? '')
  if (!config.agentKey || key !== config.agentKey) return { error: bad('UNAUTHORIZED', 'agent key 无效') }
  const handle = String((req.body as any)?.handle ?? (req.query as any)?.handle ?? '').trim()
  if (!handle) return { error: bad('INVALID_INPUT', '缺少 handle') }
  const user = db.prepare('SELECT * FROM users WHERE handle = ?').get(handle) as any
  if (!user) return { error: bad('NOT_FOUND', `找不到用户 ${handle}`) }
  return { user }
}

export async function agentRoutes(app: FastifyInstance) {
  /** 地点搜索：给对话里的 AI 用，按描述返回候选，不让用户自己记经纬度 */
  app.get('/api/agent/geo', async (req, reply) => {
    const { error } = auth(req)
    if (error) return reply.code(401).send(error)
    const q = String((req.query as any)?.q ?? '').trim().slice(0, 80)
    if (q.length < 2) return ok({ query: q, candidates: [] }, '给我一个更具体的地点，我再搜。')
    const candidates = await searchPlaces(q)
    return ok({ query: q, candidates },
      candidates.length ? `找到 ${candidates.length} 个地点，请让用户确认。` : '没搜到地点，请用户在地图上选。')
  })

  /* ---------- 发布 ---------- */
  app.post('/api/agent/tasks', async (req, reply) => {
    const { user, error } = auth(req)
    if (error) return reply.code(401).send(error)
    const b = (req.body ?? {}) as any
    const title = String(b.title ?? '').trim()
    const givenPhotos = photosInText(b.description, b.title)
    const photos = cleanPhotos([...(Array.isArray(b.photos) ? b.photos : []), ...givenPhotos])
    const description = (photos.length ? stripPhotoMentions(String(b.description ?? '')) : String(b.description ?? '')).trim()
    const reward = String(b.rewardGrains ?? b.reward ?? '')
    if (title.length < 2 || title.length > 40) return reply.code(422).send(bad('INVALID_INPUT', '标题 2–40 字', '标题长度不合适，换一个？'))
    if (description.length < 10) return reply.code(422).send(bad('INVALID_INPUT', '描述至少 10 字', '再补两句要做什么，我才好发。'))
    if (!isCanonicalAmount(reward)) return reply.code(422).send(bad('INVALID_INPUT', '稻米必须是正整数', '赏金得是整数，比如 30。'))
    const picked = parsePoint(b.lng, b.lat)
    if (!picked) return reply.code(422).send(bad('INVALID_INPUT', '发布任务必须带地图坐标 lng/lat', '先把任务地点在地图上定下来，再发布。'))

    const id = uid('task')
    const skills = Array.isArray(b.skills) ? b.skills.slice(0, 6) : []
    const slots = Math.min(8, Math.max(1, Number(b.slots) || 1))
    db.prepare(
      `INSERT INTO tasks (id, publisher_id, title, description, skills_json, area, address,
         lng, lat, geo_source, reward_grains, kind, slots, photos_json, cover_url, status, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?, 'map', ?, 'task', ?, ?, ?, 'open', ?, ?)`,
    ).run(id, user.id, title, description, JSON.stringify(skills),
      b.area ? String(b.area).slice(0, 40) : (user.area ?? null),
      b.address ? String(b.address).slice(0, 80) : null,
      picked.lng, picked.lat, reward, slots, JSON.stringify(photos), photos[0] ?? null, nowIso(), nowIso())
    taskEvent(id, user.id, 'created', { reward, slots, via: 'agent' })
    // 发布即给一份定向推荐（只做提示，不改变抢单规则）
    const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as any
    const candidates = matchCandidates(row)
    const tip = candidates.length
      ? `可能合适的人：${candidates.map((c) => `${c.nickname}（${c.reason}）`).join('；')}。任务仍然公开，谁都能抢。`
      : '暂时没有资料对得上的邻居，先公开挂着。'
    return ok(
      { id, status: 'open', share: shareOf('task', id), candidates },
      `已发布任务「${title}」，赏金 ${reward} 稻米。${tip}`,
    )
  })

  app.post('/api/agent/goods', async (req, reply) => {
    const { user, error } = auth(req)
    if (error) return reply.code(401).send(error)
    const b = (req.body ?? {}) as any
    const title = String(b.title ?? '').trim()
    const givenPhotos = photosInText(b.description, b.title)
    const photos = cleanPhotos([...(Array.isArray(b.photos) ? b.photos : []), ...givenPhotos])
    const description = (photos.length ? stripPhotoMentions(String(b.description ?? '')) : String(b.description ?? '')).trim()
    const price = String(b.rewardGrains ?? b.price ?? '')
    if (title.length < 2) return reply.code(422).send(bad('INVALID_INPUT', '标题至少 2 字'))
    if (description.length < 4) return reply.code(422).send(bad('INVALID_INPUT', '说明至少 4 字'))
    if (!isCanonicalAmount(price)) return reply.code(422).send(bad('INVALID_INPUT', '价格必须是正整数'))
    const picked = parsePoint(b.lng, b.lat)
    if (!picked) return reply.code(422).send(bad('INVALID_INPUT', '上架商品必须带地图坐标 lng/lat', '先把商品地点在地图上定下来，再上架。'))

    const id = uid('goods')
    const stock = b.stock === undefined || b.stock === '' || b.stock === null ? null : Math.max(0, Number(b.stock) || 0)
    db.prepare(
      `INSERT INTO tasks (id, publisher_id, title, description, skills_json, area, address,
         lng, lat, geo_source, reward_grains, kind, category, stock, photos_json, cover_url, status, created_at, updated_at)
       VALUES (?,?,?,?, '[]', ?, ?, ?, ?, 'map', ?, 'goods', ?, ?, ?, ?, 'open', ?, ?)`,
    ).run(id, user.id, title, description,
      b.area ? String(b.area).slice(0, 40) : (user.area ?? null),
      b.address ? String(b.address).slice(0, 80) : null,
      picked.lng, picked.lat, price,
      b.category ? String(b.category).slice(0, 12) : '其他', stock,
      JSON.stringify(photos), photos[0] ?? null, nowIso(), nowIso())
    taskEvent(id, user.id, 'created', { price, via: 'agent' })
    return ok({ id, status: 'open', stock, share: shareOf('goods', id) },
      `已上架「${title}」，${price} 稻米${stock == null ? '，不限量' : `，库存 ${stock}`}。`)
  })

  /* ---------- 查询 ---------- */
  app.get('/api/agent/market', async (req, reply) => {
    const { user, error } = auth(req)
    if (error) return reply.code(401).send(error)
    const q = req.query as any
    const kind = q.kind === 'goods' ? 'goods' : 'task'
    const where = [`status = 'open'`, `kind = ?`]
    const args: any[] = [kind]
    if (q.q) { where.push('(title LIKE ? OR description LIKE ?)'); args.push(`%${q.q}%`, `%${q.q}%`) }
    if (q.area) { where.push('area LIKE ?'); args.push(`%${q.area}%`) }
    const rows = db.prepare(`SELECT * FROM tasks WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT 10`).all(...args) as any[]
    return ok(rows.map((r) => ({
      id: r.id, title: r.title, description: r.description, kind: r.kind, category: r.category,
      price: r.reward_grains, area: r.area, stock: r.stock, soldCount: r.sold_count, status: r.status,
    })), rows.length ? `找到 ${rows.length} 条在售${kind === 'goods' ? '商品' : '任务'}。` : '现在没有匹配的。')
  })

  app.get('/api/agent/me', async (req, reply) => {
    const { user, error } = auth(req)
    if (error) return reply.code(401).send(error)
    const published = db.prepare(`SELECT * FROM tasks WHERE publisher_id = ? ORDER BY created_at DESC LIMIT 20`).all(user.id) as any[]
    const claimed = db.prepare(`SELECT * FROM tasks WHERE accepted_by = ? OR id IN (SELECT task_id FROM task_workers WHERE user_id = ?) ORDER BY created_at DESC LIMIT 20`).all(user.id, user.id) as any[]
    const orders = db.prepare(`SELECT o.*, t.title FROM orders o JOIN tasks t ON t.id = o.goods_id WHERE o.buyer_id = ? ORDER BY o.created_at DESC LIMIT 20`).all(user.id) as any[]
    const viewer = currentUser(req)
    const chainCount = (db.prepare("SELECT COUNT(*) AS n FROM records WHERE user_id = ? AND ((source <> 'activity_private' AND NOT (source = 'activity' AND COALESCE(ref_type, '') = 'activity')) OR user_id = ?)").get(user.id, viewer?.id ?? '') as any).n
    return ok({
      ...profileOf(user),
      published: published.map(brief), claimed: claimed.map(brief),
      orders: orders.map((o) => ({ id: o.id, title: o.title, amount: o.amount, status: o.status })),
      chainCount,
    }, `你发布 ${published.length} 条、在办 ${claimed.length} 条、买过 ${orders.length} 单、链上 ${chainCount} 条。`)
  })

  /* ---------- 个人资料 ---------- */
  app.patch('/api/agent/profile', async (req, reply) => {
    const { user, error } = auth(req)
    if (error) return reply.code(401).send(error)
    const b = (req.body ?? {}) as any
    const str = (v: any, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : undefined)
    const skills = Array.isArray(b.skills)
      ? [...new Set(b.skills.filter((x: any) => typeof x === 'string').map((x: string) => x.trim().slice(0, 20)).filter(Boolean))].slice(0, 8)
      : undefined
    const slots = Array.isArray(b.slots)
      ? b.slots.filter((x: any) => typeof x === 'string').map((x: string) => x.trim().slice(0, 20)).filter(Boolean).slice(0, 6)
      : undefined
    const skillsText = typeof b.skillsText === 'string' ? b.skillsText.trim().slice(0, 500) : undefined
    db.prepare(
      `UPDATE users SET nickname = COALESCE(?, nickname), bio = COALESCE(?, bio), area = COALESCE(?, area),
         skills_json = COALESCE(?, skills_json), slots_json = COALESCE(?, slots_json),
         skills_text = COALESCE(?, skills_text), onboarded_at = COALESCE(onboarded_at, ?) WHERE id = ?`,
    ).run(str(b.nickname, 24) ?? null, str(b.bio, 120) ?? null, str(b.area, 40) ?? null,
      skills ? JSON.stringify(skills) : null, slots ? JSON.stringify(slots) : null,
      skillsText ?? null, nowIso(), user.id)
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id) as any
    return ok(profileOf(row), '资料已更新。')
  })

  /* ---------- 活动 ---------- */
  app.get('/api/agent/activities', async (req, reply) => {
    const { user, error } = auth(req)
    if (error) return reply.code(401).send(error)
    const rows = db.prepare(`SELECT a.*, u.nickname AS organizer_nickname, u.handle AS organizer_handle,
        (SELECT COUNT(*) FROM activity_registrations r WHERE r.activity_id = a.id AND r.confirmed_at IS NOT NULL) AS confirmed,
        (SELECT COUNT(*) FROM activity_registrations r WHERE r.activity_id = a.id) AS signed,
        EXISTS(SELECT 1 FROM activity_registrations r WHERE r.activity_id = a.id AND r.user_id = ?) AS joined
      FROM activities a JOIN users u ON u.id = a.organizer_id
      WHERE a.start_at >= ? ORDER BY a.start_at LIMIT 15`).all(user.id, iso(Date.now() - 86400000)) as any[]
    return ok(rows.map((a) => ({
      id: a.id, title: a.title, startAt: a.start_at, endAt: a.end_at, location: a.location,
      organizer: a.organizer_nickname ?? a.organizer_handle, joined: !!a.joined,
      signed: a.signed, confirmed: a.confirmed,
    })), rows.length ? `接下来有 ${rows.length} 场活动。` : '接下来没有已排期的活动。')
  })

  app.post('/api/agent/activity/join', async (req, reply) => {
    const { user, error } = auth(req)
    if (error) return reply.code(401).send(error)
    const b = (req.body ?? {}) as any
    const id = String(b.activityId ?? '')
    const act = db.prepare('SELECT * FROM activities WHERE id = ?').get(id) as any
    if (!act) return reply.code(404).send(bad('NOT_FOUND', '活动不存在'))
    if (act.organizer_id === user.id) return reply.code(409).send(bad('SELF_JOIN', '主办方不用报名自己的活动'))
    if (!act.end_at || !Number.isFinite(Date.parse(act.end_at)) || Date.parse(act.end_at) <= Date.now()) {
      return reply.code(409).send(bad('ACTIVITY_ENDED', '活动已结束，不能报名'))
    }
    const result = db.prepare('INSERT OR IGNORE INTO activity_registrations (id, activity_id, user_id, created_at) VALUES (?,?,?,?)')
      .run(uid('areg'), act.id, user.id, nowIso())
    return ok({ activityId: act.id, joined: true, already: !result.changes },
      result.changes ? `已报名「${act.title}」，等主办方确认。` : `你已经报名过「${act.title}」了。`)
  })

  app.post('/api/agent/activity/leave', async (req, reply) => {
    const { user, error } = auth(req)
    if (error) return reply.code(401).send(error)
    const b = (req.body ?? {}) as any
    const id = String(b.activityId ?? '')
    const reg = db.prepare('SELECT * FROM activity_registrations WHERE activity_id = ? AND user_id = ?').get(id, user.id) as any
    if (!reg) return reply.code(404).send(bad('NOT_JOINED', '你还没有报名这个活动'))
    if (reg.confirmed_at || reg.record_id) return reply.code(409).send(bad('ALREADY_CONFIRMED', '主办方已确认到场，不能退出'))
    db.prepare('DELETE FROM activity_registrations WHERE id = ?').run(reg.id)
    const act = db.prepare('SELECT title FROM activities WHERE id = ?').get(id) as any
    return ok({ activityId: id, joined: false }, `已取消「${act?.title ?? '活动'}」的报名。`)
  })

  /* ---------- 撤回 / 改商品 ---------- */
  app.post('/api/agent/cancel', async (req, reply) => {
    const { user, error } = auth(req)
    if (error) return reply.code(401).send(error)
    const id = String((req.body ?? {}).taskId ?? '')
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as any
    if (!task) return reply.code(404).send(bad('NOT_FOUND', '不存在'))
    if (task.publisher_id !== user.id) return reply.code(403).send(bad('FORBIDDEN', '只有发布者可以撤回'))
    const isGoods = (task.kind ?? 'task') === 'goods'
    if (task.status !== 'open' && !(!isGoods && task.status === 'in_progress')) {
      return reply.code(409).send(bad('TASK_NOT_CANCELLABLE', '只有待匹配或进行中（未提交）可以撤回'))
    }
    if (isGoods) {
      db.prepare(`UPDATE orders SET status='expired' WHERE goods_id=? AND status='pending' AND created_at < ?`)
        .run(task.id, iso(Date.now() - config.rice.orderTtlMs))
      const pending = (db.prepare(`SELECT COUNT(*) AS n FROM orders WHERE goods_id=? AND status='pending'`).get(task.id) as any).n ?? 0
      if (pending > 0) return reply.code(409).send(bad('HAS_PENDING_ORDERS', '还有未完成的订单，等支付完成或超时后再下架'))
    }
    db.prepare(`UPDATE tasks SET status = 'cancelled', updated_at = ? WHERE id = ?`).run(nowIso(), task.id)
    taskEvent(task.id, user.id, 'cancelled', { via: 'agent' })
    return ok({ id: task.id, status: 'cancelled' }, `已撤回「${task.title}」。`)
  })

  app.post('/api/agent/goods/update', async (req, reply) => {
    const { user, error } = auth(req)
    if (error) return reply.code(401).send(error)
    const b = (req.body ?? {}) as any
    const id = String(b.taskId ?? '')
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as any
    if (!task) return reply.code(404).send(bad('NOT_FOUND', '不存在'))
    if (task.publisher_id !== user.id) return reply.code(403).send(bad('FORBIDDEN', '只有发布者可以改'))
    if ((task.kind ?? 'task') !== 'goods') return reply.code(409).send(bad('NOT_GOODS', '这不是上架的商品'))
    if (['cancelled', 'completed'].includes(task.status)) return reply.code(409).send(bad('BAD_STATE', '已下架或已完成的商品不能改'))
    const price = b.price ?? b.rewardGrains
    if (price !== undefined && !isCanonicalAmount(String(price))) return reply.code(422).send(bad('INVALID_INPUT', '价格必须是正整数'))
    let stock: number | null | undefined
    if (b.stock !== undefined) {
      if (b.stock === null || b.stock === '') stock = null
      else {
        const n = Number(b.stock)
        if (!Number.isInteger(n) || n < 0) return reply.code(422).send(bad('INVALID_INPUT', '库存必须是非负整数，留空表示不限量'))
        stock = n
      }
    }
    db.prepare(`UPDATE tasks SET reward_grains = COALESCE(?, reward_grains), stock = CASE WHEN ? THEN ? ELSE stock END, updated_at = ? WHERE id = ?`)
      .run(price !== undefined ? String(price) : null, b.stock !== undefined ? 1 : 0, stock ?? null, nowIso(), task.id)
    const fresh = db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id) as any
    return ok({ id: task.id, price: fresh.reward_grains, stock: fresh.stock }, `已更新「${task.title}」：${fresh.reward_grains} 稻米${fresh.stock == null ? '，不限量' : `，库存 ${fresh.stock}`}。`)
  })

  app.get('/api/agent/share', async (req, reply) => {
    const { error } = auth(req)
    if (error) return reply.code(401).send(error)
    const q = req.query as any
    const type = String(q.type ?? 'task')
    const id = String(q.id ?? '')
    if (type !== 'activity') {
      const task = db.prepare('SELECT id, title, kind FROM tasks WHERE id = ?').get(id) as any
      if (!task) return reply.code(404).send(bad('NOT_FOUND', '不存在'))
      const url = `${config.appOrigin.replace(/\/$/, '')}/tasks/${task.id}`
      return ok({ type: task.kind === 'goods' ? 'goods' : 'task', id: task.id, title: task.title, url }, '链接已生成。')
    }
    const act = db.prepare('SELECT id, title FROM activities WHERE id = ?').get(id) as any
    if (!act) return reply.code(404).send(bad('NOT_FOUND', '活动不存在'))
    const url = `${config.appOrigin.replace(/\/$/, '')}/activities/${act.id}`
    return ok({ type: 'activity', id: act.id, title: act.title, url }, '链接已生成。')
  })

  app.get('/api/agent/chain', async (req, reply) => {
    const { user, error } = auth(req)
    if (error) return reply.code(401).send(error)
    const q = req.query as any
    const target = q.handle ? (db.prepare('SELECT * FROM users WHERE handle = ?').get(q.handle) as any) : user
    // A shared agent key does not authenticate the claimed handle. Private rows
    // require an independently authenticated session belonging to that user.
    const viewer = currentUser(req)
    const rows = db.prepare(
      `SELECT r.*, u.nickname FROM records r JOIN users u ON u.id = r.user_id
        WHERE r.user_id = ? AND ((r.source <> 'activity_private' AND NOT (r.source = 'activity' AND COALESCE(r.ref_type, '') = 'activity')) OR r.user_id = ?)
        ORDER BY r.created_at DESC LIMIT 20`,
    ).all(target?.id ?? user.id, viewer?.id ?? '') as any[]
    return ok(rows.map((r) => ({
      id: r.id, note: r.note, title: r.title, amount: r.amount, role: r.role,
      photos: JSON.parse(r.photos_json || '[]'), createdAt: r.created_at, source: r.source,
    })), `链上最近 ${rows.length} 条记录。`)
  })

  /* ---------- 接单 / 交付 ---------- */
  app.post('/api/agent/claim', async (req, reply) => {
    const { user, error } = auth(req)
    if (error) return reply.code(401).send(error)
    const taskId = String((req.body as any)?.taskId ?? '')
    try {
      const joined = joinTask(taskId, user.id)
      taskEvent(taskId, user.id, 'claimed', { via: 'agent', ...joined })
      const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as any
      return ok({ id: taskId, status: task.status, joined: joined.joined, slots: joined.slots },
        joined.full ? `你加入了「${task.title}」，名额已满，可以开工了。` : `你加入了「${task.title}」，还差 ${joined.slots - joined.joined} 人。`)
    } catch (e) {
      if (e instanceof WorkError) return reply.code(e.status).send(bad(e.code, e.message, e.message))
      throw e
    }
  })

  app.post('/api/agent/submit', async (req, reply) => {
    const { user, error } = auth(req)
    if (error) return reply.code(401).send(error)
    const b = (req.body ?? {}) as any
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(String(b.taskId ?? '')) as any
    if (!task) return reply.code(404).send(bad('NOT_FOUND', '任务不存在'))
    if ((task.kind ?? 'task') !== 'task') return reply.code(409).send(bad('NOT_A_TASK', '这不是任务'))
    if (!['in_progress', 'submitted'].includes(task.status)) return reply.code(409).send(bad('BAD_STATE', '当前状态不能提交'))
    const mine = db.prepare('SELECT * FROM submissions WHERE task_id = ? AND user_id = ? ORDER BY seq DESC LIMIT 1').get(task.id, user.id) as any
    const myWorker = workersOf(task).find((w: any) => w.user_id === user.id)
    const rejectedAfter = mine
      ? !!db.prepare("SELECT 1 FROM task_events WHERE task_id = ? AND kind = 'rejected' AND created_at > ? LIMIT 1").get(task.id, mine.created_at)
      : false
    if (myWorker?.submitted_at && !rejectedAfter) {
      return ok({ id: task.id, status: task.status, already: true }, '已经提交过了，等发布者验收。')
    }
    const note = String(b.note ?? '').trim()
    const photos = Array.isArray(b.photos) ? b.photos.slice(0, 9) : []
    if (note.length < 10) return reply.code(422).send(bad('INVALID_INPUT', '说明至少 10 字', '再描述一下你交付了什么。'))
    if (!photos.length) return reply.code(422).send(bad('INVALID_INPUT', '至少一张照片', '先传一张图，我再提交。'))

    const hashes = photos.map((p: string) => (db.prepare('SELECT sha256 FROM uploads WHERE url = ?').get(p) as any)?.sha256 ?? '')
    try {
      const result = submitWork(task.id, user.id, { note, photos, hashes: hashes.join(',') })
      taskEvent(task.id, user.id, 'submitted', { seq: result.seq, via: 'agent' })
      const fresh = db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id) as any
      return ok({ id: task.id, status: fresh.status, pending: result.pending },
        result.allSubmitted ? `已提交「${task.title}」的成果，所有人交齐了，等发布者见证。` : `已提交「${task.title}」的成果，还在等同组其他人。`)
    } catch (e) {
      if (e instanceof WorkError) return reply.code(e.status).send(bad(e.code, e.message, e.message))
      throw e
    }
  })

  /* ---------- 见证 / 付款 ---------- */
  app.post('/api/agent/witness', async (req, reply) => {
    const { user, error } = auth(req)
    if (error) return reply.code(401).send(error)
    const b = (req.body ?? {}) as any
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(String(b.taskId ?? '')) as any
    if (!task) return reply.code(404).send(bad('NOT_FOUND', '任务不存在'))
    if (task.publisher_id !== user.id) return reply.code(403).send(bad('FORBIDDEN', '只有发布者可以见证'))
    if (task.status !== 'submitted') return reply.code(409).send(bad('BAD_STATE', '没有待见证的成果'))

    if (String(b.decision) === 'reject') {
      if ((task.reject_count ?? 0) >= config.rules.maxRejects) {
        return reply.code(409).send(bad('REJECT_LIMIT', `已驳回 ${config.rules.maxRejects} 次，不能再驳回`))
      }
      const reason = String(b.reason ?? '').trim()
      if (reason.length < 4) return reply.code(422).send(bad('INVALID_INPUT', '驳回要写理由'))
      if (!rejectTask(task.id, user.id, reason, 'agent')) return reply.code(409).send(bad('BAD_STATE', '没有待见证的成果'))
      return ok({ id: task.id, status: 'in_progress' }, `已驳回，理由：${reason}`)
    }

    if (b.decision !== 'pass') return reply.code(422).send(bad('INVALID_INPUT', 'decision 必须是 pass 或 reject'))
    const accepted = acceptTaskMulti(task.id, user.id, 'agent')
    if (!accepted) return reply.code(409).send(bad('BAD_STATE', '没有有效的待验收成果'))
    const checkouts: any[] = []
    for (const pid of accepted.paymentIds) {
      const pay = db.prepare('SELECT * FROM payments WHERE id = ?').get(pid) as any
      const payee = db.prepare('SELECT handle, nickname FROM users WHERE id = ?').get(pay.payee_user_id) as any
      try {
        const c = await taskCheckout(pid)
        checkouts.push({ paymentId: pid, handle: payee?.handle ?? '', nickname: payee?.nickname ?? '', amount: pay.amount, checkoutUrl: c.checkoutUrl })
      } catch (e: any) {
        checkouts.push({ paymentId: pid, handle: payee?.handle ?? '', nickname: payee?.nickname ?? '', amount: pay.amount, error: e?.code ?? 'RICE_UPSTREAM_ERROR' })
      }
    }
    const first = checkouts.find((c) => c.checkoutUrl)
    const missing = checkouts.filter((c) => !c.checkoutUrl)
    const paymentError = checkouts.every((c) => !c.checkoutUrl) ? (checkouts[0]?.error ?? null) : null
    return ok({
      id: task.id, status: 'awaiting_payment', checkoutUrl: first?.checkoutUrl ?? null,
      paymentId: accepted.paymentIds[0], checkouts, total: accepted.total, workers: accepted.workers, paymentError,
    }, paymentError
      ? (paymentError === 'PAYEE_NOT_BOUND'
        ? '见证通过，实践记录已生成；有参与者还没绑定收款应用，暂不能付款。'
        : paymentError === 'PAYEE_CONFIG_REQUIRED'
          ? '见证通过；请收款人绑定完整收款钱包 ID 和积分 ID，并配置平台稻米积分 ID。'
          : paymentError === 'MANUAL_REVIEW'
            ? '见证通过；原付款单或上游收款钱包信息需人工核对，暂不提供付款链接。'
            : '见证通过，实践记录已生成；付款单暂未生成，可稍后重试。')
      : missing.length
        ? `见证通过，${accepted.workers} 人共 ${accepted.total} 稻米；${missing.length} 人还没绑定收款应用，先付其余人。`
        : `见证通过，${accepted.workers} 人共 ${accepted.total} 稻米，每人一笔付款待本人确认。`)
  })

  app.post('/api/agent/buy', async (req, reply) => {
    const { user, error } = auth(req)
    if (error) return reply.code(401).send(error)
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(String((req.body as any)?.taskId ?? '')) as any
    if (!task || (task.kind ?? 'task') !== 'goods') return reply.code(404).send(bad('NOT_FOUND', '商品不存在'))
    if (task.publisher_id === user.id) return reply.code(403).send(bad('SELF_BUY', '不能买自己的商品'))

    const seller = db.prepare('SELECT * FROM users WHERE id = ?').get(task.publisher_id) as any
    if (!config.rice.mock && (!seller?.payee_credential || !seller?.payee_wallet_id || !seller?.payee_point_id)) {
      return reply.code(422).send(bad('PAYEE_NOT_BOUND', '提供者还没有绑定完整的收款应用'))
    }
    let orderId: string
    try {
      orderId = reserveGoodsOrder(task.id, user.id)
    } catch (e: any) {
      return reply.code(e?.status ?? 502).send(bad(e?.code ?? 'RICE_UPSTREAM_ERROR', e?.code === 'SOLD_OUT' ? '已售罄' : '暂时不能下单'))
    }
    try {
      const pay = await startPayment({
        payerId: user.id, payeeUserId: seller.id, kind: 'goods',
        amount: task.reward_grains, payload: { orderId, taskId: task.id },
      })
      db.prepare('UPDATE orders SET payment_id = ? WHERE id = ?').run(pay.paymentId, orderId)
      return ok({ orderId, checkoutUrl: pay.checkoutUrl, amount: pay.amount },
        `订单已生成：${task.title}，${pay.amount} 稻米。打开收银台付款：${pay.checkoutUrl}`)
    } catch (e: any) {
      db.prepare(`UPDATE orders SET status='failed' WHERE id=?`).run(orderId)
      return reply.code(e?.status === 422 ? 422 : 502).send(bad(e?.code ?? 'RICE_UPSTREAM_ERROR', '生成付款单失败'))
    }
  })

  app.post('/api/agent/pay', async (req, reply) => {
    const { user, error } = auth(req)
    if (error) return reply.code(401).send(error)
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(String((req.body as any)?.taskId ?? '')) as any
    if (!task) return reply.code(404).send(bad('NOT_FOUND', '任务不存在'))
    if (task.publisher_id !== user.id) return reply.code(403).send(bad('FORBIDDEN', '只有发布者付款'))
    if (task.status !== 'awaiting_payment' || !task.payment_id) return reply.code(409).send(bad('NOT_PAYABLE', '当前不需要付款'))
    const pay = db.prepare('SELECT * FROM payments WHERE id = ?').get(task.payment_id) as any
    if (!pay) return reply.code(409).send(bad('NOT_PAYABLE', '找不到付款单'))
    try {
      const checkout = await taskCheckout(pay.id)
      return ok({ checkoutUrl: checkout.checkoutUrl }, `收银台：${checkout.checkoutUrl}`)
    } catch (e: any) {
      const message = e?.code === 'PAYEE_NOT_BOUND' ? '接单人尚未绑定收款应用'
        : e?.code === 'PAYEE_CHANGED' || e?.code === 'MANUAL_REVIEW' ? '原付款单或收款凭证需人工核对，避免重复付款'
        : e?.code === 'PAYEE_CONFIG_REQUIRED' ? '请收款人绑定收款应用的完整钱包 ID、积分 ID，并配置平台稻米积分 ID'
        : e?.code === 'PAYMENT_CLOSED' ? '付款单已关闭，请人工核对后处理'
        : '支付通道不可用'
      return reply.code(e?.status === 422 ? 422 : e?.status === 409 ? 409 : 502).send(bad(e?.code ?? 'RICE_UPSTREAM_ERROR', message))
    }
  })

  /* ---------- 定向推荐 ---------- */
  app.get('/api/agent/match/:taskId', async (req, reply) => {
    const { error } = auth(req)
    if (error) return reply.code(401).send(error)
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get((req.params as any).taskId) as any
    if (!task) return reply.code(404).send(bad('NOT_FOUND', '任务不存在'))
    if ((task.kind ?? 'task') !== 'task') return reply.code(409).send(bad('NOT_TASK', '只有任务需要找人'))
    const list = matchCandidates(task)
    return ok({ taskId: task.id, candidates: list },
      list.length
        ? `有 ${list.length} 位可能合适：${list.map((c) => `${c.nickname}（${c.reason}）`).join('；')}。任务仍公开，谁都能抢。`
        : '暂时没有资料对得上的邻居，先让任务公开挂着。')
  })

  /* ---------- 实践链 ---------- */
  app.post('/api/agent/chain', async (req, reply) => {
    const { user, error } = auth(req)
    if (error) return reply.code(401).send(error)
    const b = (req.body ?? {}) as any
    const note = String(b.note ?? '').trim()
    if (note.length < 4) return reply.code(422).send(bad('INVALID_INPUT', '记录至少 4 字'))
    let at: string | null = null
    if (b.at != null && b.at !== '') {
      const ts = Date.parse(String(b.at))
      if (!Number.isFinite(ts)) return reply.code(422).send(bad('INVALID_INPUT', '时间格式不对，用 ISO 8601'))
      if (ts > Date.now() + 5 * 60 * 1000) return reply.code(422).send(bad('INVALID_INPUT', '实践时间不能晚于现在'))
      if (ts < Date.parse('2000-01-01T00:00:00Z')) return reply.code(422).send(bad('INVALID_INPUT', '时间太早了'))
      at = new Date(ts).toISOString()
    }
    const rec = createRecord({
      userId: user.id, note,
      photos: Array.isArray(b.photos) ? b.photos.slice(0, 9) : [],
      place: b.place ?? user.area, tags: Array.isArray(b.tags) ? b.tags.slice(0, 5) : [],
      title: b.title ?? null, amount: b.amount != null ? String(b.amount) : null,
      source: 'ai',
      at,
    })
    return ok({ id: rec.id, hash: rec.hash }, '已写进实践链。')
  })
}

const brief = (t: any) => ({
  id: t.id, title: t.title, kind: t.kind, status: t.status,
  price: t.reward_grains, area: t.area, stock: t.stock, soldCount: t.sold_count,
})

function shareOf(kind: 'task' | 'goods', id: string) {
  const url = `${config.appOrigin}/share/${kind}/${id}`
  return { url, composeUrl: config.composeUrl }
}
