import type { FastifyInstance } from 'fastify'
import { config } from '../config.ts'
import { db, nowIso, tx, uid } from '../db.ts'
import { matchCandidates } from '../match.ts'
import { isCanonicalAmount } from '../shared.ts'
import { currentUser, type SessionUser } from '../session.ts'
import { acceptTask, startPayment, taskCheckout } from './payments.ts'
import { humanRiceError } from '../rice.ts'
import { buildShareText } from '../shared.ts'
import { amapReady, geocodeAddress, parsePoint } from '../geo.ts'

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
  payeeReady: !!r.payee_credential,
})

export function taskEvent(taskId: string, actorId: string | null, kind: string, payload?: any) {
  db.prepare('INSERT INTO task_events (id, task_id, actor_id, kind, payload_json, created_at) VALUES (?,?,?,?,?,?)')
    .run(uid('tev'), taskId, actorId, kind, payload ? JSON.stringify(payload) : null, nowIso())
}

export function rejectTask(taskId: string, actorId: string, reason: string, via?: string) {
  return tx(() => {
    const update = db.prepare(`UPDATE tasks SET status='in_progress', reject_count=reject_count+1, updated_at=? WHERE id=? AND publisher_id=? AND status='submitted'`).run(nowIso(), taskId, actorId)
    if (!Number(update.changes)) return false
    taskEvent(taskId, actorId, 'rejected', { reason, ...(via ? { via } : {}) })
    return true
  })
}

export function taskView(task: any, viewer: SessionUser | null) {
  const publisher = db.prepare('SELECT * FROM users WHERE id = ?').get(task.publisher_id) as any
  const worker = task.accepted_by
    ? (db.prepare('SELECT * FROM users WHERE id = ?').get(task.accepted_by) as any) : null
  const lastSub = db.prepare('SELECT * FROM submissions WHERE task_id = ? ORDER BY seq DESC LIMIT 1').get(task.id) as any
  const kind = task.kind ?? 'task'

  return {
    id: task.id, title: task.title, description: task.description,
    skills: JSON.parse(task.skills_json || '[]'),
    category: task.category ?? null,
    coverUrl: task.cover_url ?? null,
    startAt: task.start_at, endAt: task.end_at, area: task.area, address: task.address,
    lng: task.lng ?? null, lat: task.lat ?? null, geoSource: task.geo_source ?? null,
    rewardGrains: task.reward_grains, status: task.status, kind,
    stock: task.stock ?? null, soldCount: task.sold_count ?? 0,
    remaining: task.stock == null ? null : Math.max(0, task.stock - (task.sold_count ?? 0)),
    rejectCount: task.reject_count, createdAt: task.created_at,
    submittedAt: task.submitted_at, finishedAt: task.finished_at,
    paymentId: task.payment_id ?? null,
    publisher: brief(publisher),
    worker: brief(worker),
    canClaim: !!viewer && kind === 'task' && task.status === 'open' && task.publisher_id !== viewer.id,
    canBuy: !!viewer && kind === 'goods' && task.status === 'open' && task.publisher_id !== viewer.id &&
      (task.stock == null || (task.sold_count ?? 0) < task.stock),
    isPublisher: !!viewer && task.publisher_id === viewer.id,
    isWorker: !!viewer && task.accepted_by === viewer.id,
    latestSubmission: lastSub ? {
      id: lastSub.id, note: lastSub.note, photos: JSON.parse(lastSub.photos_json || '[]'),
      hash: lastSub.photo_hash, seq: lastSub.seq, createdAt: lastSub.created_at,
    } : null,
  }
}

const TOPIC_TERMS: Record<string, readonly string[]> = {
  '住宿': ['住宿'],
  '美食': ['美食', '餐饮'],
  '活动': ['活动'],
  '生态农场': ['生态农场'],
  '青年社区': ['青年社区'],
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
      rows = me ? db.prepare(`SELECT * FROM tasks WHERE accepted_by = ? ORDER BY created_at DESC LIMIT 50`).all(me.id) as any[] : []
    } else if (scope === 'published') {
      rows = me ? db.prepare(`SELECT * FROM tasks WHERE publisher_id = ? ORDER BY created_at DESC LIMIT 50`).all(me.id) as any[] : []
    } else {
      const q = String(q0.q ?? '').trim().slice(0, 30)
      const area = String(q0.area ?? '').trim().slice(0, 20)
      const topic = String(q0.topic ?? '').trim()
      const topicTerms = Object.prototype.hasOwnProperty.call(TOPIC_TERMS, topic) ? TOPIC_TERMS[topic] : undefined
      if (topic && !topicTerms) return fail(reply, 400, 'INVALID_TOPIC', '未知的搜索分类')
      const where = [`status = 'open'`]
      const args: any[] = []
      if (kind !== 'all') { where.push('kind = ?'); args.push(kind) }
      if (q) {
        where.push('(title LIKE ? OR description LIKE ? OR area LIKE ? OR category LIKE ?)')
        args.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`)
      }
      if (topicTerms) {
        where.push(`(${topicTerms.map(() => '(title LIKE ? OR description LIKE ? OR category LIKE ?)').join(' OR ')})`)
        for (const term of topicTerms) args.push(`%${term}%`, `%${term}%`, `%${term}%`)
      }
      if (area) { where.push('area LIKE ?'); args.push(`%${area}%`) }
      rows = db.prepare(`SELECT * FROM tasks WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT 50`).all(...args) as any[]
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
    // 封图只接受本站上传产物，避免外链
    const coverUrl = typeof b.coverUrl === 'string' && /^\/uploads\/[\w.-]+$/.test(b.coverUrl)
      && db.prepare('SELECT 1 FROM uploads WHERE url = ?').get(b.coverUrl) ? b.coverUrl : null
    const skills = Array.isArray(b.skills) ? b.skills.filter((s: any) => typeof s === 'string').slice(0, 6) : []
    const picked = parsePoint(b.lng, b.lat)

    const id = uid(kind === 'goods' ? 'goods' : 'task')
    db.prepare(
      `INSERT INTO tasks (id, publisher_id, title, description, skills_json, start_at, end_at, area, address,
         lng, lat, geo_source, reward_grains, kind, category, stock, status, created_at, updated_at, cover_url)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'open', ?, ?, ?)`,
    ).run(id, me.id, title, description, JSON.stringify(skills),
      b.startAt ? String(b.startAt) : null, b.endAt ? String(b.endAt) : null,
      b.area ? String(b.area).slice(0, 40) : (me.area ?? null),
      b.address ? String(b.address).slice(0, 80) : null,
      picked ? picked.lng : null, picked ? picked.lat : null, picked ? 'map' : null,
      reward, kind,
      b.category ? String(b.category).slice(0, 12) : (kind === 'goods' ? '其他' : null),
      kind === 'goods' && b.stock !== undefined && b.stock !== '' ? Math.max(0, Number(b.stock) || 0) : null,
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
      db.prepare('UPDATE tasks SET lng = NULL, lat = NULL, geo_source = NULL, updated_at = ? WHERE id = ?').run(nowIso(), row.id)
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

  /** 抢单：先到先得，不能抢自己的，抢到即进入进行中 */
  app.post('/api/tasks/:id/claim', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get((req.params as any).id) as any
    if (!task) return fail(reply, 404, 'NOT_FOUND', '不存在')
    if ((task.kind ?? 'task') !== 'task') return fail(reply, 409, 'NOT_A_TASK', '这不是任务')
    if (task.publisher_id === me.id) return fail(reply, 403, 'SELF_CLAIM', '不能抢自己发布的任务')
    if (task.status !== 'open') return fail(reply, 409, 'ALREADY_TAKEN', '已经被别人抢走了')

    const upd = db.prepare(
      `UPDATE tasks SET status = 'in_progress', accepted_by = ?, accepted_at = ?, updated_at = ?
        WHERE id = ? AND status = 'open' AND accepted_by IS NULL`,
    ).run(me.id, nowIso(), nowIso(), task.id)
    if (Number(upd.changes) === 0) return fail(reply, 409, 'ALREADY_TAKEN', '手慢了，已经被抢走')
    taskEvent(task.id, me.id, 'claimed')
    return { ok: true, data: taskView(db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id), me) }
  })

  app.post('/api/tasks/:id/submit', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get((req.params as any).id) as any
    if (!task) return fail(reply, 404, 'NOT_FOUND', '不存在')
    if (task.accepted_by !== me.id) return fail(reply, 403, 'FORBIDDEN', '只有接单人能提交')
    if (!['in_progress', 'submitted'].includes(task.status)) return fail(reply, 409, 'TASK_NOT_SUBMITTABLE', '当前状态不能提交')

    const b = (req.body ?? {}) as any
    const note = String(b.note ?? '').trim()
    const photos = Array.isArray(b.photos) ? b.photos.filter((p: any) => typeof p === 'string').slice(0, 9) : []
    if (note.length < 10) return fail(reply, 422, 'INVALID_INPUT', '说明至少 10 字')
    if (!photos.length) return fail(reply, 422, 'INVALID_INPUT', '至少上传 1 张照片')

    const seq = ((db.prepare('SELECT COUNT(*) AS n FROM submissions WHERE task_id = ?').get(task.id) as any).n ?? 0) + 1
    const hashes = photos.map((p) => (db.prepare('SELECT sha256 FROM uploads WHERE url = ?').get(p) as any)?.sha256 ?? '')
    db.prepare(
      `INSERT INTO submissions (id, task_id, user_id, note, photos_json, photo_hash, seq, created_at) VALUES (?,?,?,?,?,?,?,?)`,
    ).run(uid('sub'), task.id, me.id, note, JSON.stringify(photos), hashes.join(','), seq, nowIso())
    db.prepare(`UPDATE tasks SET status = 'submitted', submitted_at = ?, updated_at = ? WHERE id = ?`).run(nowIso(), nowIso(), task.id)
    taskEvent(task.id, me.id, 'submitted', { seq, photos: photos.length })
    return { ok: true, data: taskView(db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id), me) }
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
      const reason = String((req.body ?? {}).reason ?? '').trim()
      if (reason.length < 4) return fail(reply, 422, 'INVALID_INPUT', '驳回需要填写理由')
      if (!rejectTask(task.id, me.id, reason)) return fail(reply, 409, 'TASK_NOT_SUBMITTED', '当前没有待见证的成果')
      return { ok: true, data: taskView(db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id), me) }
    }
    if (decision !== 'pass') return fail(reply, 422, 'INVALID_INPUT', 'decision 必须是 pass 或 reject')

    const paymentId = acceptTask(task.id, me.id)
    if (!paymentId) return fail(reply, 409, 'TASK_NOT_SUBMITTED', '没有有效的待验收成果')
    let checkoutUrl: string | null = null
    let paymentError: string | null = null
    try { checkoutUrl = (await taskCheckout(paymentId)).checkoutUrl }
    catch (e: any) { paymentError = e?.code ?? 'RICE_UPSTREAM_ERROR' }
    return { ok: true, data: { ...taskView(db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id), me), checkoutUrl, paymentError } }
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
    if (!config.rice.mock && !provider?.payee_credential) {
      return fail(reply, 422, 'PAYEE_NOT_BOUND', '提供者还没有绑定收款应用')
    }

    const orderId = uid('ord')
    db.prepare(
      `INSERT INTO orders (id, goods_id, seller_id, buyer_id, amount, status, created_at)
       VALUES (?,?,?,?,?, 'pending', ?)`,
    ).run(orderId, task.id, task.publisher_id, me.id, task.reward_grains, nowIso())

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
      return fail(reply, 502, e?.code ?? 'RICE_UPSTREAM_ERROR', humanRiceError(e?.code) ?? '支付通道暂时不可用')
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
    const pay = db.prepare('SELECT * FROM payments WHERE id = ?').get(task.payment_id) as any
    if (!pay || pay.status === 'paid') return fail(reply, 409, 'ALREADY_PAID', '这笔已经付过了')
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

  app.post('/api/tasks/:id/cancel', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get((req.params as any).id) as any
    if (!task) return fail(reply, 404, 'NOT_FOUND', '不存在')
    if (task.publisher_id !== me.id) return fail(reply, 403, 'FORBIDDEN', '只有发布者可以取消')
    if (task.status !== 'open') return fail(reply, 409, 'TASK_NOT_CANCELLABLE', '只有待匹配状态可以取消')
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
