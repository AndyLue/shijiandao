import type { FastifyInstance } from 'fastify'
import { config } from '../config.ts'
import { db, iso, nowIso, tx, uid } from '../db.ts'
import { matchCandidates } from '../match.ts'
import { isCanonicalAmount } from '../shared.ts'
import { currentUser, type SessionUser } from '../session.ts'
import { acceptTask, startPayment, taskCheckout } from './payments.ts'
import { acceptTaskMulti, joinTask, leaveTask, removeWorker, submitWork, workersOf, WorkError, rejectWorkers } from '../task-workers.ts'
import { humanRiceError, RiceError } from '../rice.ts'
import { buildShareText } from '../shared.ts'
import { amapReady, geocodeAddress, parsePoint } from '../geo.ts'
import { cleanPhotos, photosOf, stripPhotoMentions } from '../photos.ts'

/**
 * 市场：
 * - 商品（住宿/餐饮/手艺/物品）：提供者标价，别人用稻米直接买
 * - 任务：发布后**谁都能抢**（先到先得，禁自接）；完成后发布者见证，再用稻米付给接单人
 * 平台不冻结、不托管、不记余额：钱从付款人的 Rice 账户直接进收款方的收款钱包。
 */

const fail = (reply: any, s: number, code: string, msg: string) =>
  reply.code(s).send({ ok: false, error: { code, message: msg } })

const brief = (r: any) => r && ({
  id: r.id, handle: r.handle, nickname: r.nickname ?? r.handle, area: r.area ?? null,
  avatarUrl: r.avatar_url ?? null,
  payeeReady: !!r.payee_credential && !!r.payee_wallet_id && !!r.payee_point_id,
})

export function taskEvent(taskId: string, actorId: string | null, kind: string, payload?: any) {
  db.prepare('INSERT INTO task_events (id, task_id, actor_id, kind, payload_json, created_at) VALUES (?,?,?,?,?,?)')
    .run(uid('tev'), taskId, actorId, kind, payload ? JSON.stringify(payload) : null, nowIso())
}

/** 商品下单：在事务里检查库存和未支付订单，避免两个人同时下单把库存卖超 */
export function reserveGoodsOrder(taskId: string, buyerId: string): string {
  return tx(() => {
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as any
    if (!task) throw new RiceError(404, 'NOT_FOUND')
    if ((task.kind ?? 'task') !== 'goods') throw new RiceError(409, 'NOT_A_GOODS')
    if (task.status !== 'open') throw new RiceError(409, 'NOT_AVAILABLE')
    if (task.publisher_id === buyerId) throw new RiceError(403, 'SELF_BUY')
    // 超过收银台有效期的 pending 单不再占库存
    db.prepare(`UPDATE orders SET status='expired' WHERE goods_id=? AND status='pending' AND created_at < ?`)
      .run(task.id, iso(Date.now() - config.rice.orderTtlMs))
    if (task.stock != null) {
      const pending = (db.prepare(`SELECT COUNT(*) AS n FROM orders WHERE goods_id=? AND status='pending'`).get(task.id) as any).n ?? 0
      if ((task.sold_count ?? 0) + pending >= task.stock) throw new RiceError(409, 'SOLD_OUT')
    }
    const orderId = uid('ord')
    db.prepare(
      `INSERT INTO orders (id, goods_id, seller_id, buyer_id, amount, status, created_at)
       VALUES (?,?,?,?,?, 'pending', ?)`,
    ).run(orderId, task.id, task.publisher_id, buyerId, task.reward_grains, nowIso())
    return orderId
  })
}

export function rejectTask(taskId: string, actorId: string, reason: string, via?: string) {
  return tx(() => {
    const update = db.prepare(`UPDATE tasks SET status='in_progress', reject_count=reject_count+1, updated_at=? WHERE id=? AND publisher_id=? AND status='submitted'`).run(nowIso(), taskId, actorId)
    if (!Number(update.changes)) return false
    rejectWorkers(taskId)
    taskEvent(taskId, actorId, 'rejected', { reason, ...(via ? { via } : {}) })
    return true
  })
}

export function taskView(task: any, viewer: SessionUser | null) {
  const publisher = db.prepare('SELECT * FROM users WHERE id = ?').get(task.publisher_id) as any
  const kind = task.kind ?? 'task'
  const workers = kind === 'task' ? workersOf(task) : []
  const workerIds = workers.map((w) => w.user_id)
  const workerUsers = new Map<string, any>()
  for (const id of workerIds) workerUsers.set(id, db.prepare('SELECT * FROM users WHERE id = ?').get(id))
  const worker = task.accepted_by ? workerUsers.get(task.accepted_by) ?? null : null
  const lastSub = db.prepare('SELECT * FROM submissions WHERE task_id = ? ORDER BY seq DESC LIMIT 1').get(task.id) as any
  const slots = Math.max(1, Number(task.slots) || 1)
  const reserved = kind === 'goods' && task.stock != null
    ? ((db.prepare(`SELECT COUNT(*) AS n FROM orders WHERE goods_id=? AND status='pending' AND created_at >= ?`).get(task.id, iso(Date.now() - config.rice.orderTtlMs)) as any)?.n ?? 0)
    : 0
  const joined = workers.length
  const isWorker = !!viewer && workerIds.includes(viewer.id)
  const myWorker = viewer ? workers.find((w) => w.user_id === viewer.id) ?? null : null
  const mineSub = viewer
    ? db.prepare('SELECT * FROM submissions WHERE task_id = ? AND user_id = ? ORDER BY seq DESC LIMIT 1').get(task.id, viewer.id) as any
    : null
  const rejectedAfterMine = mineSub
    ? !!db.prepare("SELECT 1 FROM task_events WHERE task_id = ? AND kind = 'rejected' AND created_at > ? LIMIT 1").get(task.id, mineSub.created_at)
    : false
  const canSubmit = !!myWorker && ['in_progress', 'submitted'].includes(task.status) && (!myWorker.submitted_at || rejectedAfterMine)

  const photos = photosOf(task)
  const description = photos.length ? stripPhotoMentions(task.description) : task.description

  return {
    id: task.id, title: task.title, description,
    skills: JSON.parse(task.skills_json || '[]'),
    category: task.category ?? null,
    coverUrl: photos[0] ?? null,
    photos,
    startAt: task.start_at, endAt: task.end_at, area: task.area, address: task.address,
    lng: task.lng ?? null, lat: task.lat ?? null, geoSource: task.geo_source ?? null,
    rewardGrains: task.reward_grains, status: task.status, kind,
    slots, joined,
    perShare: joined ? (workers[0].share ?? null) : null,
    workers: workers.map((w) => {
      const u = workerUsers.get(w.user_id)
      return {
        id: viewer && task.publisher_id === viewer.id ? w.user_id : undefined,
        handle: u?.handle ?? '', nickname: u?.nickname ?? u?.handle ?? '邻居', avatarUrl: u?.avatar_url ?? null,
        share: w.share ?? null, joinedAt: w.joined_at,
        submitted: !!w.submitted_at, accepted: !!w.accepted_at,
      }
    }),
    stock: task.stock ?? null, soldCount: task.sold_count ?? 0,
    remaining: task.stock == null ? null : Math.max(0, task.stock - (task.sold_count ?? 0) - reserved),
    rejectCount: task.reject_count, createdAt: task.created_at,
    submittedAt: task.submitted_at, finishedAt: task.finished_at,
    paymentId: task.payment_id ?? null,
    payments: viewer && task.publisher_id === viewer.id && kind === 'task'
      ? (db.prepare(`SELECT id, amount, status, payee_user_id FROM payments WHERE kind='task' AND json_extract(payload_json,'$.taskId')=? ORDER BY created_at, rowid`).all(task.id) as any[])
        .map((p) => {
          const u = workerUsers.get(p.payee_user_id)
          return { id: p.id, amount: p.amount, status: p.status, workerId: p.payee_user_id, handle: u?.handle ?? '', nickname: u?.nickname ?? u?.handle ?? '邻居' }
        })
      : undefined,
    publisher: brief(publisher),
    worker: brief(worker),
    canClaim: !!viewer && kind === 'task' && ['open', 'in_progress'].includes(task.status) &&
      task.publisher_id !== viewer.id && joined < slots && !isWorker,
    canBuy: !!viewer && kind === 'goods' && task.status === 'open' && task.publisher_id !== viewer.id &&
      (task.stock == null || (task.sold_count ?? 0) + reserved < task.stock),
    isPublisher: !!viewer && task.publisher_id === viewer.id,
    isWorker,
    latestSubmission: lastSub ? {
      id: lastSub.id, note: lastSub.note, photos: JSON.parse(lastSub.photos_json || '[]'),
      hash: lastSub.photo_hash, seq: lastSub.seq, createdAt: lastSub.created_at,
    } : null,
    mySubmission: mineSub ? {
      id: mineSub.id, note: mineSub.note, photos: JSON.parse(mineSub.photos_json || '[]'),
      hash: mineSub.photo_hash, seq: mineSub.seq, createdAt: mineSub.created_at,
    } : null,
    canSubmit,
  }
}

const TOPIC_TERMS: Record<string, readonly string[]> = {
  '住宿': ['住宿'],
  '美食': ['美食', '餐饮'],
  '活动': ['活动'],
  // 物品：老数据里的「手艺 / 其他」也算物品
  '物品': ['物品', '手艺', '其他'],
}
/** 「任务」按发布类型筛，不靠标题里有没有这个词 */
const TOPIC_KIND: Record<string, 'task' | 'goods'> = {
  '任务': 'task',
}

/** 地图模式：给只有文字地点的发布补坐标；成功/失败都落库，避免每次加载都打高德 */
const geoInFlight = new Set<string>()
function fillTaskGeo(rows: any[]) {
  if (!amapReady()) return
  const targets = rows
    .filter((r) => r.lng == null && r.geo_source !== 'failed' && String(r.address || r.area || '').trim())
    .slice(0, 8)
  for (const row of targets) {
    const key = `task:${row.id}`
    if (geoInFlight.has(key)) continue
    geoInFlight.add(key)
    const text = String(row.address || row.area || '').trim()
    void geocodeAddress(text)
      .then((point) => {
        if (point) db.prepare("UPDATE tasks SET lng = ?, lat = ?, geo_source = 'text' WHERE id = ? AND lng IS NULL").run(point.lng, point.lat, row.id)
        else db.prepare("UPDATE tasks SET geo_source = 'failed' WHERE id = ? AND lng IS NULL").run(row.id)
      })
      .finally(() => geoInFlight.delete(key))
  }
}

export async function taskRoutes(app: FastifyInstance) {
  app.get('/api/tasks', async (req, reply) => {
    const me = currentUser(req)
    const q0 = req.query as any
    const q = q0
    const scope = String(q.scope ?? 'open')
    const kind = String(q.kind ?? 'task')
    let rows: any[] = []
    if (scope === 'claimed') {
      rows = me ? db.prepare(`SELECT * FROM tasks WHERE accepted_by = ? OR id IN (SELECT task_id FROM task_workers WHERE user_id = ?) ORDER BY created_at DESC LIMIT 50`).all(me.id, me.id) as any[] : []
    } else if (scope === 'published') {
      rows = me ? db.prepare(`SELECT * FROM tasks WHERE publisher_id = ? ORDER BY created_at DESC LIMIT 50`).all(me.id) as any[] : []
    } else {
      const q = String(q0.q ?? '').trim().slice(0, 30)
      const area = String(q0.area ?? '').trim().slice(0, 20)
      const topic = String(q0.topic ?? '').trim()
      const nearLng = Number(q0.lng), nearLat = Number(q0.lat)
      const near = String(q0.sort ?? 'new') === 'near' && Number.isFinite(nearLng) && Number.isFinite(nearLat)
        && Math.abs(nearLat) <= 90 && Math.abs(nearLng) <= 180
      const topicTerms = Object.prototype.hasOwnProperty.call(TOPIC_TERMS, topic) ? TOPIC_TERMS[topic] : undefined
      const topicKind = Object.prototype.hasOwnProperty.call(TOPIC_KIND, topic) ? TOPIC_KIND[topic] : undefined
      if (topic && !topicTerms && !topicKind) return fail(reply, 400, 'INVALID_TOPIC', '未知的搜索分类')
      const where = [`status = 'open'`]
      const args: any[] = []
      if (topicKind) { where.push('kind = ?'); args.push(topicKind) }
      else if (kind !== 'all') { where.push('kind = ?'); args.push(kind) }
      if (q) {
        where.push('(title LIKE ? OR description LIKE ? OR area LIKE ? OR category LIKE ?)')
        args.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`)
      }
      if (topicTerms) {
        where.push(`(${topicTerms.map(() => '(title LIKE ? OR description LIKE ? OR category LIKE ?)').join(' OR ')})`)
        for (const term of topicTerms) args.push(`%${term}%`, `%${term}%`, `%${term}%`)
      }
      if (area) { where.push('area LIKE ?'); args.push(`%${area}%`) }
      let order = 'created_at DESC'
      if (near) {
        order = 'CASE WHEN lng IS NULL OR lat IS NULL THEN 1 ELSE 0 END, ((lng - ?) * (lng - ?) + (lat - ?) * (lat - ?)) ASC, created_at DESC'
        args.push(nearLng, nearLng, nearLat, nearLat)
      }
      rows = db.prepare(`SELECT * FROM tasks WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT 50`).all(...args) as any[]
    }
    if (String((req.query as any).geo ?? '') === '1') fillTaskGeo(rows)
    return { ok: true, data: rows.map((r) => taskView(r, me)) }
  })

  app.get('/api/tasks/:id/matches', async (req) => {
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get((req.params as any).id) as any
    if (!task) return { ok: true, data: [] }
    return { ok: true, data: matchCandidates(task, 6) }
  })

  app.post('/api/tasks', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const b = (req.body ?? {}) as any
    const kind = b.kind === 'goods' ? 'goods' : 'task'
    const title = String(b.title ?? '').trim()
    const description = String(b.description ?? '').trim()
    const reward = String(b.rewardGrains ?? '')
    if (title.length < 2 || title.length > 40) return fail(reply, 422, 'INVALID_INPUT', '标题 2–40 字')
    if (description.length < (kind === 'goods' ? 4 : 10)) return fail(reply, 422, 'INVALID_INPUT', '说明太短')
    if (!isCanonicalAmount(reward)) return fail(reply, 422, 'INVALID_INPUT', '稻米必须是正整数')
    // 照片只接受本站上传产物，最多 9 张；第一张同时当封面
    const photos = cleanPhotos(b.photos)
    const legacyCover = typeof b.coverUrl === 'string' && /^\/uploads\/[\w.-]+$/.test(b.coverUrl)
      && db.prepare('SELECT 1 FROM uploads WHERE url = ?').get(b.coverUrl) ? b.coverUrl : null
    const coverUrl = legacyCover ?? photos[0] ?? null
    const skills = Array.isArray(b.skills) ? b.skills.filter((s: any) => typeof s === 'string').slice(0, 6) : []
    // 多人任务：发布时说清需要几个人，赏金在人数满时平均分（余数给先接的人）
    const slots = kind === 'task' ? Math.min(8, Math.max(1, Number(b.slots) || 1)) : 1
    const picked = parsePoint(b.lng, b.lat)
    if (!picked) return fail(reply, 422, 'INVALID_INPUT', '请先在地图上选择地点')

    const id = uid(kind === 'goods' ? 'goods' : 'task')
    db.prepare(
      `INSERT INTO tasks (id, publisher_id, title, description, skills_json, start_at, end_at, area, address,
         lng, lat, geo_source, reward_grains, kind, category, stock, slots, photos_json, status, created_at, updated_at, cover_url)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'open', ?, ?, ?)`,
    ).run(id, me.id, title, description, JSON.stringify(skills),
      b.startAt ? String(b.startAt) : null, b.endAt ? String(b.endAt) : null,
      b.area ? String(b.area).slice(0, 40) : (me.area ?? null),
      b.address ? String(b.address).slice(0, 80) : null,
      picked ? picked.lng : null, picked ? picked.lat : null, picked ? 'map' : null,
      reward, kind,
      b.category ? String(b.category).slice(0, 12) : (kind === 'goods' ? '其他' : null),
      kind === 'goods' && b.stock !== undefined && b.stock !== '' ? Math.max(0, Number(b.stock) || 0) : null,
      slots,
      JSON.stringify(photos),
      nowIso(), nowIso(), coverUrl)
    taskEvent(id, me.id, 'created', { reward, kind })
    const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as any
    // 发布即同步：生成分享文案，客户端立刻复制并打开乡建广场的发布页
    const share = {
      text: buildShareText({
        title: kind === 'goods' ? `[时鉴] ${title}` : `[时鉴] 用稻米找人：${title}`,
        summary: kind === 'goods'
          ? `${b.category ?? '商品'} · ${reward} 稻米 · ${row.area ?? ''}`
          : `${reward} 稻米 · ${row.area ?? '乡野'} · 谁来抢`,
        url: `${config.appOrigin}/share/${kind === 'goods' ? 'goods' : 'task'}/${id}`,
      }),
      composeUrl: config.composeUrl,
      url: `${config.appOrigin}/share/${kind === 'goods' ? 'goods' : 'task'}/${id}`,
    }
    return reply.code(201).send({ ok: true, data: { ...taskView(row, me), share } })
  })

  app.patch('/api/tasks/:id/location', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get((req.params as any).id) as any
    if (!row) return fail(reply, 404, 'NOT_FOUND', '不存在')
    if (row.publisher_id !== me.id) return fail(reply, 403, 'FORBIDDEN', '只有发布者可以标记位置')
    const b = (req.body ?? {}) as any
    const reload = () => taskView(db.prepare('SELECT * FROM tasks WHERE id = ?').get(row.id), me)
    if (b.lng == null || b.lat == null) {
      // 标记 failed，避免下次地图加载又把残留的 address 自动解析回来
      db.prepare("UPDATE tasks SET lng = NULL, lat = NULL, geo_source = 'failed', updated_at = ? WHERE id = ?").run(nowIso(), row.id)
      return { ok: true, data: reload() }
    }
    const picked = parsePoint(b.lng, b.lat)
    if (!picked) return fail(reply, 422, 'INVALID_INPUT', '坐标不合法')
    const address = typeof b.address === 'string' && b.address.trim() ? b.address.trim().slice(0, 80) : null
    db.prepare("UPDATE tasks SET lng = ?, lat = ?, geo_source = 'map', address = COALESCE(?, address), updated_at = ? WHERE id = ?")
      .run(picked.lng, picked.lat, address, nowIso(), row.id)
    return { ok: true, data: reload() }
  })

  app.get('/api/tasks/:id', async (req, reply) => {
    const me = currentUser(req)
    const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get((req.params as any).id) as any
    if (!row) return fail(reply, 404, 'NOT_FOUND', '不存在')
    return { ok: true, data: taskView(row, me) }
  })

  /** 抢单/加入：人数没满都能加入；人满即进入进行中，赏金按份锁定 */
  app.post('/api/tasks/:id/claim', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const taskId = (req.params as any).id
    try {
      const joined = joinTask(taskId, me.id)
      taskEvent(taskId, me.id, 'claimed', joined)
      return { ok: true, data: taskView(db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId), me) }
    } catch (e) {
      if (e instanceof WorkError) return fail(reply, e.status, e.code, e.message)
      throw e
    }
  })

  /** 发布者把还没提交的人移出，避免一个人卡住整个任务 */
  app.delete('/api/tasks/:id/workers/:userId', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const { id, userId } = req.params as any
    try {
      removeWorker(id, me.id, userId)
      taskEvent(id, me.id, 'worker_removed', { userId })
      return { ok: true, data: taskView(db.prepare('SELECT * FROM tasks WHERE id = ?').get(id), me) }
    } catch (e) {
      if (e instanceof WorkError) return fail(reply, e.status, e.code, e.message)
      throw e
    }
  })

  app.post('/api/tasks/:id/submit', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get((req.params as any).id) as any
    if (!task) return fail(reply, 404, 'NOT_FOUND', '不存在')
    if (!['in_progress', 'submitted'].includes(task.status)) return fail(reply, 409, 'TASK_NOT_SUBMITTABLE', '当前状态不能提交')

    // 已提交且还没被驳回：重复点提交直接返回“已提交”，不重复落库
    const mine = db.prepare('SELECT * FROM submissions WHERE task_id = ? AND user_id = ? ORDER BY seq DESC LIMIT 1').get(task.id, me.id) as any
    const myWorker = workersOf(task).find((w) => w.user_id === me.id)
    const rejectedAfter = mine
      ? !!db.prepare("SELECT 1 FROM task_events WHERE task_id = ? AND kind = 'rejected' AND created_at > ? LIMIT 1").get(task.id, mine.created_at)
      : false
    if (myWorker?.submitted_at && !rejectedAfter) {
      const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id) as any
      return { ok: true, data: { ...taskView(row, me), already: true }, speak: '已经提交过了，等发布者验收。' }
    }

    const b = (req.body ?? {}) as any
    const note = String(b.note ?? '').trim()
    const photos = Array.isArray(b.photos) ? b.photos.filter((p: any) => typeof p === 'string').slice(0, 9) : []
    if (note.length < 10) return fail(reply, 422, 'INVALID_INPUT', '说明至少 10 字')
    if (!photos.length) return fail(reply, 422, 'INVALID_INPUT', '至少上传 1 张照片')

    const seq = ((db.prepare('SELECT COUNT(*) AS n FROM submissions WHERE task_id = ?').get(task.id) as any).n ?? 0) + 1
    const hashes = photos.map((p) => (db.prepare('SELECT sha256 FROM uploads WHERE url = ?').get(p) as any)?.sha256 ?? '')
    try {
      const result = submitWork(task.id, me.id, { note, photos, hashes: hashes.join(',') })
      taskEvent(task.id, me.id, 'submitted', { seq: result.seq, photos: photos.length })
      return { ok: true, data: taskView(db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id), me) }
    } catch (e) {
      if (e instanceof WorkError) return fail(reply, e.status, e.code, e.message)
      throw e
    }
  })

  /** 见证通过 = 生成付款单（收款方是接单人的收款应用） */
  app.post('/api/tasks/:id/witness', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get((req.params as any).id) as any
    if (!task) return fail(reply, 404, 'NOT_FOUND', '不存在')
    if (task.publisher_id !== me.id) return fail(reply, 403, 'FORBIDDEN', '只有发布者可以见证')
    if (task.status !== 'submitted') return fail(reply, 409, 'TASK_NOT_SUBMITTED', '当前没有待见证的成果')

    const decision = String((req.body ?? {}).decision ?? '')
    if (decision === 'reject') {
      if ((task.reject_count ?? 0) >= config.rules.maxRejects) {
        return fail(reply, 409, 'REJECT_LIMIT', `已驳回 ${config.rules.maxRejects} 次，不能再驳回；请与对方沟通或见证通过`)
      }
      const reason = String((req.body ?? {}).reason ?? '').trim()
      if (reason.length < 4) return fail(reply, 422, 'INVALID_INPUT', '驳回需要填写理由')
      if (!rejectTask(task.id, me.id, reason)) return fail(reply, 409, 'TASK_NOT_SUBMITTED', '当前没有待见证的成果')
      return { ok: true, data: taskView(db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id), me) }
    }
    if (decision !== 'pass') return fail(reply, 422, 'INVALID_INPUT', 'decision 必须是 pass 或 reject')

    const accepted = acceptTaskMulti(task.id, me.id)
    if (!accepted) return fail(reply, 409, 'TASK_NOT_SUBMITTED', '没有有效的待验收成果')
    // 多人任务：每人一笔待付款，各用自己的收款应用；缺凭证的人单独报错，不拖累其他人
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
    return {
      ok: true,
      data: {
        ...taskView(db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id), me),
        checkoutUrl: checkouts.find((c) => c.checkoutUrl)?.checkoutUrl ?? null,
        paymentError: checkouts.every((c) => !c.checkoutUrl) ? (checkouts[0]?.error ?? null) : null,
        checkouts,
      },
    }
  })

  /** 商品：直接用稻米买，钱进提供者的钱包 */
  /** 商品：直接用稻米买，可重复售卖，每笔生成一条订单 */
  app.post('/api/tasks/:id/buy', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get((req.params as any).id) as any
    if (!task) return fail(reply, 404, 'NOT_FOUND', '不存在')
    if ((task.kind ?? 'task') !== 'goods') return fail(reply, 409, 'NOT_A_GOODS', '这不是商品')
    if (task.status !== 'open') return fail(reply, 409, 'NOT_AVAILABLE', '已下架')
    if (task.publisher_id === me.id) return fail(reply, 403, 'SELF_BUY', '不能买自己的商品')
    if (task.stock != null && (task.sold_count ?? 0) >= task.stock) return fail(reply, 409, 'SOLD_OUT', '已售罄')

    const provider = db.prepare('SELECT * FROM users WHERE id = ?').get(task.publisher_id) as any
    if (!config.rice.mock && (!provider?.payee_credential || !provider?.payee_wallet_id || !provider?.payee_point_id)) {
      return fail(reply, 422, 'PAYEE_NOT_BOUND', '提供者还没有绑定完整的收款应用（应用凭证 / 钱包 ID / 积分 ID）')
    }

    let orderId: string
    try {
      orderId = reserveGoodsOrder(task.id, me.id)
    } catch (e: any) {
      const code = e instanceof RiceError ? e.code : 'RICE_UPSTREAM_ERROR'
      const status = e instanceof RiceError ? e.status : 502
      return fail(reply, status, code, code === 'SOLD_OUT' ? '已售罄' : code === 'NOT_AVAILABLE' ? '已下架' : '暂时不能下单')
    }

    try {
      const pay = await startPayment({
        payerId: me.id, payeeUserId: provider.id, kind: 'goods',
        amount: task.reward_grains, payload: { orderId, taskId: task.id },
      })
      db.prepare('UPDATE orders SET payment_id = ? WHERE id = ?').run(pay.paymentId, orderId)
      taskEvent(task.id, me.id, 'ordered', { amount: task.reward_grains, orderId })
      return { ok: true, data: { checkoutUrl: pay.checkoutUrl, amount: pay.amount, orderId } }
    } catch (e: any) {
      db.prepare(`UPDATE orders SET status = 'failed' WHERE id = ?`).run(orderId)
      return fail(reply, e?.status === 422 ? 422 : 502, e?.code ?? 'RICE_UPSTREAM_ERROR', humanRiceError(e?.code) ?? '支付通道暂时不可用')
    }
  })

  /** 我的订单 */
  app.get('/api/orders', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const role = String((req.query as any).role ?? 'buyer')
    const col = role === 'seller' ? 'seller_id' : 'buyer_id'
    const rows = db.prepare(
      `SELECT o.*, t.title, t.category, t.area FROM orders o JOIN tasks t ON t.id = o.goods_id
        WHERE o.${col} = ? ORDER BY o.created_at DESC LIMIT 50`,
    ).all(me.id) as any[]
    return {
      ok: true,
      data: rows.map((o) => ({
        id: o.id, goodsId: o.goods_id, title: o.title, category: o.category, area: o.area,
        amount: o.amount, status: o.status, createdAt: o.created_at, paidAt: o.paid_at,
      })),
    }
  })

  app.post('/api/tasks/:id/pay', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get((req.params as any).id) as any
    if (!task) return fail(reply, 404, 'NOT_FOUND', '不存在')
    if (task.publisher_id !== me.id) return fail(reply, 403, 'FORBIDDEN', '只有发布者需要付款')
    if (task.status !== 'awaiting_payment' || !task.payment_id) return fail(reply, 409, 'NOT_PAYABLE', '当前状态不需要付款')
    // 多人任务：指定付给谁，不传就付第一笔（兼容旧前端）
    const wanted = String(((req.body ?? {}) as any)?.paymentId ?? task.payment_id)
    const pay = db.prepare('SELECT * FROM payments WHERE id = ? AND kind = ?').get(wanted, 'task') as any
    if (!pay || pay.user_id !== me.id) return fail(reply, 404, 'NOT_FOUND', '付款单不存在')
    const payload = JSON.parse(pay.payload_json || '{}')
    if ((payload.taskId ?? task.id) !== task.id) return fail(reply, 404, 'NOT_FOUND', '付款单不属于这个任务')
    if (pay.status === 'paid') return fail(reply, 409, 'ALREADY_PAID', '这笔已经付过了')
    try {
      const checkout = await taskCheckout(pay.id)
      return { ok: true, data: checkout }
    } catch (e: any) {
      const message = e?.code === 'PAYEE_NOT_BOUND' ? '接单人尚未绑定收款应用'
        : e?.code === 'PAYEE_CHANGED' || e?.code === 'MANUAL_REVIEW' ? '原付款单或收款凭证需人工核对，避免重复付款'
        : e?.code === 'PAYEE_CONFIG_REQUIRED' ? '请收款人绑定收款应用的完整钱包 ID、积分 ID，并配置平台稻米积分 ID'
        : e?.code === 'PAYMENT_CLOSED' ? '付款单已关闭，请人工核对后处理'
        : humanRiceError(e?.code) ?? '支付通道暂时不可用'
      return fail(reply, e?.status === 422 ? 422 : e?.status === 409 ? 409 : 502, e?.code ?? 'RICE_UPSTREAM_ERROR', message)
    }
  })

  /** 接单人放弃：回到待匹配，避免任务永远卡在进行中 */
  app.post('/api/tasks/:id/abandon', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const taskId = (req.params as any).id
    try {
      leaveTask(taskId, me.id)
      taskEvent(taskId, me.id, 'abandoned')
      return { ok: true, data: taskView(db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId), me) }
    } catch (e) {
      if (e instanceof WorkError) return fail(reply, e.status, e.code, e.message)
      throw e
    }
  })

  app.post('/api/tasks/:id/cancel', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get((req.params as any).id) as any
    if (!task) return fail(reply, 404, 'NOT_FOUND', '不存在')
    if (task.publisher_id !== me.id) return fail(reply, 403, 'FORBIDDEN', '只有发布者可以取消')
    const isGoods = (task.kind ?? 'task') === 'goods'
    if (task.status !== 'open' && !(!isGoods && task.status === 'in_progress')) {
      return fail(reply, 409, 'TASK_NOT_CANCELLABLE', '只有待匹配或进行中（未提交）可以取消')
    }
    if (isGoods) {
      db.prepare(`UPDATE orders SET status='expired' WHERE goods_id=? AND status='pending' AND created_at < ?`)
        .run(task.id, iso(Date.now() - config.rice.orderTtlMs))
      const pending = (db.prepare(`SELECT COUNT(*) AS n FROM orders WHERE goods_id=? AND status='pending'`).get(task.id) as any).n ?? 0
      if (pending > 0) return fail(reply, 409, 'HAS_PENDING_ORDERS', '还有未完成的订单，等支付完成或超时后再下架')
    }
    db.prepare(`UPDATE tasks SET status = 'cancelled', updated_at = ? WHERE id = ?`).run(nowIso(), task.id)
    taskEvent(task.id, me.id, 'cancelled')
    return { ok: true, data: taskView(db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id), me) }
  })

  app.get('/api/tasks/:id/trace', async (req, reply) => {
    const me = currentUser(req)
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get((req.params as any).id) as any
    if (!task) return fail(reply, 404, 'NOT_FOUND', '不存在')
    if (!me || (task.publisher_id !== me.id && task.accepted_by !== me.id)) return fail(reply, 403, 'FORBIDDEN', '无权查看')
    const events = db.prepare('SELECT * FROM task_events WHERE task_id = ? ORDER BY created_at').all(task.id) as any[]
    return { ok: true, data: { events: events.map((e) => ({ ...e, payload: e.payload_json ? JSON.parse(e.payload_json) : null })) } }
  })
}
