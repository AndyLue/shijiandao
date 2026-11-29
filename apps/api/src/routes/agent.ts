import type { FastifyInstance } from 'fastify'
import { config } from '../config.ts'
import { db, nowIso, uid } from '../db.ts'
import { matchCandidates } from '../match.ts'
import { isCanonicalAmount } from '../shared.ts'
import { acceptTask, startPayment, taskCheckout } from './payments.ts'
import { createRecord } from './records.ts'
import { rejectTask, taskEvent, taskView } from './tasks.ts'
import { currentUser } from '../session.ts'

/**
 * 机器接口：给 Hermes（或任何智能体）用。
 * 认证：X-Agent-Key + handle。
 * 每个动作都返回 { ok, data, speak }，speak 是给人看的一句话，智能体可以直接转述。
 */

const ok = (data: any, speak: string) => ({ ok: true, data, speak })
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
  /* ---------- 发布 ---------- */
  app.post('/api/agent/tasks', async (req, reply) => {
    const { user, error } = auth(req)
    if (error) return reply.code(401).send(error)
    const b = (req.body ?? {}) as any
    const title = String(b.title ?? '').trim()
    const description = String(b.description ?? '').trim()
    const reward = String(b.rewardGrains ?? b.reward ?? '')
    if (title.length < 2 || title.length > 40) return reply.code(422).send(bad('INVALID_INPUT', '标题 2–40 字', '标题长度不合适，换一个？'))
    if (description.length < 10) return reply.code(422).send(bad('INVALID_INPUT', '描述至少 10 字', '再补两句要做什么，我才好发。'))
    if (!isCanonicalAmount(reward)) return reply.code(422).send(bad('INVALID_INPUT', '稻米必须是正整数', '赏金得是整数，比如 30。'))

    const id = uid('task')
    const skills = Array.isArray(b.skills) ? b.skills.slice(0, 6) : []
    db.prepare(
      `INSERT INTO tasks (id, publisher_id, title, description, skills_json, area, address,
         reward_grains, kind, status, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?, 'task', 'open', ?, ?)`,
    ).run(id, user.id, title, description, JSON.stringify(skills),
      b.area ? String(b.area).slice(0, 40) : (user.area ?? null),
      b.address ? String(b.address).slice(0, 80) : null, reward, nowIso(), nowIso())
    taskEvent(id, user.id, 'created', { reward, via: 'agent' })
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
    const description = String(b.description ?? '').trim()
    const price = String(b.rewardGrains ?? b.price ?? '')
    if (title.length < 2) return reply.code(422).send(bad('INVALID_INPUT', '标题至少 2 字'))
    if (!isCanonicalAmount(price)) return reply.code(422).send(bad('INVALID_INPUT', '价格必须是正整数'))

    const id = uid('goods')
    const stock = b.stock === undefined || b.stock === '' || b.stock === null ? null : Math.max(0, Number(b.stock) || 0)
    db.prepare(
      `INSERT INTO tasks (id, publisher_id, title, description, skills_json, area, address,
         reward_grains, kind, category, stock, status, created_at, updated_at)
       VALUES (?,?,?,?, '[]', ?, ?, ?, 'goods', ?, ?, 'open', ?, ?)`,
    ).run(id, user.id, title, description,
      b.area ? String(b.area).slice(0, 40) : (user.area ?? null),
      b.address ? String(b.address).slice(0, 80) : null, price,
      b.category ? String(b.category).slice(0, 12) : '其他', stock, nowIso(), nowIso())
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
    const claimed = db.prepare(`SELECT * FROM tasks WHERE accepted_by = ? ORDER BY created_at DESC LIMIT 20`).all(user.id) as any[]
    const orders = db.prepare(`SELECT o.*, t.title FROM orders o JOIN tasks t ON t.id = o.goods_id WHERE o.buyer_id = ? ORDER BY o.created_at DESC LIMIT 20`).all(user.id) as any[]
    const viewer = currentUser(req)
    const chainCount = (db.prepare("SELECT COUNT(*) AS n FROM records WHERE user_id = ? AND ((source <> 'activity_private' AND NOT (source = 'activity' AND COALESCE(ref_type, '') = 'activity')) OR user_id = ?)").get(user.id, viewer?.id ?? '') as any).n
    return ok({
      handle: user.handle, nickname: user.nickname, payeeReady: !!user.payee_credential,
      published: published.map(brief), claimed: claimed.map(brief),
      orders: orders.map((o) => ({ id: o.id, title: o.title, amount: o.amount, status: o.status })),
      chainCount,
    }, `你发布 ${published.length} 条、在办 ${claimed.length} 条、买过 ${orders.length} 单、链上 ${chainCount} 条。`)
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
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as any
    if (!task) return reply.code(404).send(bad('NOT_FOUND', '任务不存在', '没找到这个任务。'))
    if (task.publisher_id === user.id) return reply.code(403).send(bad('SELF_CLAIM', '不能抢自己的任务', '这是你自己发的。'))
    if (task.status !== 'open') return reply.code(409).send(bad('ALREADY_TAKEN', '已经被抢走了', '手慢了，已经被抢走。'))
    const upd = db.prepare(
      `UPDATE tasks SET status='in_progress', accepted_by=?, accepted_at=?, updated_at=? WHERE id=? AND status='open' AND accepted_by IS NULL`,
    ).run(user.id, nowIso(), nowIso(), task.id)
    if (!Number(upd.changes)) return reply.code(409).send(bad('ALREADY_TAKEN', '已经被抢走了', '手慢了。'))
    taskEvent(task.id, user.id, 'claimed', { via: 'agent' })
    return ok({ id: task.id, status: 'in_progress' }, `抢到了「${task.title}」，记得交付后提交成果。`)
  })

  app.post('/api/agent/submit', async (req, reply) => {
    const { user, error } = auth(req)
    if (error) return reply.code(401).send(error)
    const b = (req.body ?? {}) as any
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(String(b.taskId ?? '')) as any
    if (!task) return reply.code(404).send(bad('NOT_FOUND', '任务不存在'))
    if (task.accepted_by !== user.id) return reply.code(403).send(bad('FORBIDDEN', '只有接单人能提交'))
    if (!['in_progress', 'submitted'].includes(task.status)) return reply.code(409).send(bad('BAD_STATE', '当前状态不能提交'))
    const note = String(b.note ?? '').trim()
    const photos = Array.isArray(b.photos) ? b.photos.slice(0, 9) : []
    if (note.length < 10) return reply.code(422).send(bad('INVALID_INPUT', '说明至少 10 字', '再描述一下你交付了什么。'))
    if (!photos.length) return reply.code(422).send(bad('INVALID_INPUT', '至少一张照片', '先传一张图，我再提交。'))

    const seq = ((db.prepare('SELECT COUNT(*) AS n FROM submissions WHERE task_id = ?').get(task.id) as any).n ?? 0) + 1
    const hashes = photos.map((p: string) => (db.prepare('SELECT sha256 FROM uploads WHERE url = ?').get(p) as any)?.sha256 ?? '')
    db.prepare(`INSERT INTO submissions (id, task_id, user_id, note, photos_json, photo_hash, seq, created_at) VALUES (?,?,?,?,?,?,?,?)`)
      .run(uid('sub'), task.id, user.id, note, JSON.stringify(photos), hashes.join(','), seq, nowIso())
    db.prepare(`UPDATE tasks SET status='submitted', submitted_at=?, updated_at=? WHERE id=?`).run(nowIso(), nowIso(), task.id)
    taskEvent(task.id, user.id, 'submitted', { seq, via: 'agent' })
    return ok({ id: task.id, status: 'submitted' }, `已提交「${task.title}」的成果，等发布者见证。`)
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
      const reason = String(b.reason ?? '').trim()
      if (reason.length < 4) return reply.code(422).send(bad('INVALID_INPUT', '驳回要写理由'))
      if (!rejectTask(task.id, user.id, reason, 'agent')) return reply.code(409).send(bad('BAD_STATE', '没有待见证的成果'))
      return ok({ id: task.id, status: 'in_progress' }, `已驳回，理由：${reason}`)
    }

    if (b.decision !== 'pass') return reply.code(422).send(bad('INVALID_INPUT', 'decision 必须是 pass 或 reject'))
    const paymentId = acceptTask(task.id, user.id, 'agent')
    if (!paymentId) return reply.code(409).send(bad('BAD_STATE', '没有有效的待验收成果'))
    try {
      const pay = await taskCheckout(paymentId)
      return ok({ id: task.id, status: 'awaiting_payment', checkoutUrl: pay.checkoutUrl, paymentId },
        `见证通过，实践记录已生成；付款尚未完成，请本人打开收银台确认：${pay.checkoutUrl}`)
    } catch (e: any) {
      const paymentError = e?.code ?? 'RICE_UPSTREAM_ERROR'
      return ok({ id: task.id, status: 'awaiting_payment', checkoutUrl: null, paymentId, paymentError },
        paymentError === 'PAYEE_NOT_BOUND'
          ? '见证通过，实践记录已生成；接单人尚未绑定收款应用，暂不能付款。'
          : paymentError === 'PAYEE_CONFIG_REQUIRED'
            ? '见证通过；请收款人绑定完整收款钱包 ID 和积分 ID，并配置平台稻米积分 ID。'
            : paymentError === 'MANUAL_REVIEW'
              ? '见证通过；原付款单或上游收款钱包信息需人工核对，暂不提供付款链接。'
              : '见证通过，实践记录已生成；付款单暂未生成，可稍后重试。')
    }
  })

  app.post('/api/agent/buy', async (req, reply) => {
    const { user, error } = auth(req)
    if (error) return reply.code(401).send(error)
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(String((req.body as any)?.taskId ?? '')) as any
    if (!task || (task.kind ?? 'task') !== 'goods') return reply.code(404).send(bad('NOT_FOUND', '商品不存在'))
    if (task.publisher_id === user.id) return reply.code(403).send(bad('SELF_BUY', '不能买自己的商品'))
    if (task.status !== 'open') return reply.code(409).send(bad('NOT_AVAILABLE', '已下架或售罄'))
    if (task.stock != null && (task.sold_count ?? 0) >= task.stock) return reply.code(409).send(bad('SOLD_OUT', '已售罄'))

    const seller = db.prepare('SELECT * FROM users WHERE id = ?').get(task.publisher_id) as any
    const orderId = uid('ord')
    db.prepare(`INSERT INTO orders (id, goods_id, seller_id, buyer_id, amount, status, created_at) VALUES (?,?,?,?,?, 'pending', ?)`)
      .run(orderId, task.id, seller.id, user.id, task.reward_grains, nowIso())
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
      return reply.code(502).send(bad(e?.code ?? 'RICE_UPSTREAM_ERROR', '生成付款单失败'))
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
