import type { FastifyInstance } from 'fastify'
import { config } from '../config.ts'
import { db, nowIso, uid } from '../db.ts'
import { assertCheckoutUrl, createIntent } from '../rice.ts'
import { isCanonicalAmount } from '../shared.ts'
import { currentUser, type SessionUser } from '../session.ts'
import { payeeCredential, startPayment } from './payments.ts'

/**
 * 任务：发布 → 申请 → 选人 → 提交 → 发布者见证 → 生成付款单 → 发布者用稻米付给完成者。
 * 平台不冻结、不托管、不记余额：钱直接从发布者的 Rice 账户进完成者的收款钱包。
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

export function taskView(task: any, viewer: SessionUser | null) {
  const publisher = db.prepare('SELECT * FROM users WHERE id = ?').get(task.publisher_id) as any
  const worker = task.accepted_by
    ? (db.prepare('SELECT * FROM users WHERE id = ?').get(task.accepted_by) as any) : null
  const apps = db.prepare(
    `SELECT a.*, u.handle, u.nickname, u.area, u.skills_json, u.payee_credential
       FROM applications a JOIN users u ON u.id = a.applicant_id
      WHERE a.task_id = ? ORDER BY a.created_at`,
  ).all(task.id) as any[]
  const lastSub = db.prepare('SELECT * FROM submissions WHERE task_id = ? ORDER BY seq DESC LIMIT 1').get(task.id) as any

  return {
    id: task.id, title: task.title, description: task.description,
    skills: JSON.parse(task.skills_json || '[]'),
    startAt: task.start_at, endAt: task.end_at, area: task.area, address: task.address,
    rewardGrains: task.reward_grains, status: task.status, kind: task.kind ?? 'task',
    rejectCount: task.reject_count, createdAt: task.created_at,
    submittedAt: task.submitted_at, finishedAt: task.finished_at,
    paymentId: task.payment_id ?? null,
    publisher: brief(publisher),
    worker: brief(worker),
    applicationCount: apps.length,
    myApplication: viewer ? (apps.find((a) => a.applicant_id === viewer.id) ?? null) : null,
    canApply: !!viewer && task.status === 'open' && task.publisher_id !== viewer.id
      && !apps.some((a) => a.applicant_id === viewer.id),
    isPublisher: !!viewer && task.publisher_id === viewer.id,
    isWorker: !!viewer && task.accepted_by === viewer.id,
    applications: viewer && task.publisher_id === viewer.id
      ? apps.map((a) => ({
          id: a.id, status: a.status, message: a.message, createdAt: a.created_at,
          user: { ...brief(a), skills: JSON.parse(a.skills_json || '[]') },
        }))
      : undefined,
    latestSubmission: lastSub ? {
      id: lastSub.id, note: lastSub.note, photos: JSON.parse(lastSub.photos_json || '[]'),
      hash: lastSub.photo_hash, seq: lastSub.seq, createdAt: lastSub.created_at,
    } : null,
  }
}

export async function taskRoutes(app: FastifyInstance) {
  app.get('/api/tasks', async (req) => {
    const me = currentUser(req)
    const scope = String((req.query as any).scope ?? 'open')
    const base = `SELECT t.* FROM tasks t`
    let rows: any[] = []
    const kindFilter = String((req.query as any).kind ?? 'task')
    if (scope === 'mine') {
      rows = me ? db.prepare(`${base} WHERE t.accepted_by = ? ORDER BY t.created_at DESC LIMIT 50`).all(me.id) as any[] : []
    } else if (scope === 'published') {
      rows = me ? db.prepare(`${base} WHERE t.publisher_id = ? ORDER BY t.created_at DESC LIMIT 50`).all(me.id) as any[] : []
    } else {
      rows = db.prepare(`${base} WHERE t.status = 'open' AND t.kind = ? ORDER BY t.created_at DESC LIMIT 50`).all(kindFilter) as any[]
    }
    return { ok: true, data: rows.map((r) => taskView(r, me)) }
  })

  app.post('/api/tasks', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const b = (req.body ?? {}) as any
    const title = String(b.title ?? '').trim()
    const description = String(b.description ?? '').trim()
    const reward = String(b.rewardGrains ?? '')
    if (title.length < 4 || title.length > 40) return fail(reply, 422, 'INVALID_INPUT', '标题 4–40 字')
    if (description.length < 10) return fail(reply, 422, 'INVALID_INPUT', '描述至少 10 字')
    if (!isCanonicalAmount(reward)) return fail(reply, 422, 'INVALID_INPUT', '稻米必须是正整数')
    const skills = Array.isArray(b.skills) ? b.skills.filter((s: any) => typeof s === 'string').slice(0, 6) : []

    const id = uid('task')
    db.prepare(
      `INSERT INTO tasks (id, publisher_id, title, description, skills_json, start_at, end_at, area, address,
         reward_grains, kind, status, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?, 'open', ?, ?)`,
    ).run(id, me.id, title, description, JSON.stringify(skills),
      b.startAt ? String(b.startAt) : null, b.endAt ? String(b.endAt) : null,
      b.area ? String(b.area).slice(0, 40) : (me.area ?? null),
      b.address ? String(b.address).slice(0, 80) : null, reward,
      b.kind === 'service' ? 'service' : 'task', nowIso(), nowIso())
    taskEvent(id, me.id, 'created', { reward })
    return reply.code(201).send({ ok: true, data: taskView(db.prepare('SELECT * FROM tasks WHERE id = ?').get(id), me) })
  })

  app.get('/api/tasks/:id', async (req, reply) => {
    const me = currentUser(req)
    const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get((req.params as any).id) as any
    if (!row) return fail(reply, 404, 'NOT_FOUND', '任务不存在')
    return { ok: true, data: taskView(row, me) }
  })

  app.post('/api/tasks/:id/apply', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get((req.params as any).id) as any
    if (!task) return fail(reply, 404, 'NOT_FOUND', '任务不存在')
    if (task.publisher_id === me.id) return fail(reply, 403, 'SELF_APPLY', '不能接自己发布的任务')
    if (task.status !== 'open') return fail(reply, 409, 'TASK_NOT_OPEN', '该任务已不在招募中')
    if (db.prepare('SELECT id FROM applications WHERE task_id = ? AND applicant_id = ?').get(task.id, me.id)) {
      return fail(reply, 409, 'ALREADY_APPLIED', '你已经申请过了')
    }
    db.prepare('INSERT INTO applications (id, task_id, applicant_id, message, status, created_at) VALUES (?,?,?,?,?,?)')
      .run(uid('app'), task.id, me.id, String((req.body as any)?.message ?? '').slice(0, 200), 'pending', nowIso())
    taskEvent(task.id, me.id, 'applied')
    return { ok: true, data: { applied: true } }
  })

  app.post('/api/tasks/:id/select', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get((req.params as any).id) as any
    if (!task) return fail(reply, 404, 'NOT_FOUND', '任务不存在')
    if (task.publisher_id !== me.id) return fail(reply, 403, 'FORBIDDEN', '只有发布者可以选人')
    if (task.status !== 'open') return fail(reply, 409, 'TASK_NOT_OPEN', '该任务已不在招募中')
    const appId = String((req.body as any)?.applicationId ?? '')
    const application = db.prepare('SELECT * FROM applications WHERE id = ? AND task_id = ?').get(appId, task.id) as any
    if (!application) return fail(reply, 404, 'NOT_FOUND', '申请不存在')

    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare(`UPDATE applications SET status = 'selected' WHERE id = ?`).run(appId)
      db.prepare(`UPDATE applications SET status = 'rejected' WHERE task_id = ? AND id != ? AND status = 'pending'`).run(task.id, appId)
      db.prepare(`UPDATE tasks SET status = 'in_progress', accepted_by = ?, accepted_at = ?, updated_at = ? WHERE id = ?`)
        .run(application.applicant_id, nowIso(), nowIso(), task.id)
      db.exec('COMMIT')
    } catch (e) { db.exec('ROLLBACK'); throw e }
    taskEvent(task.id, me.id, 'selected', { workerId: application.applicant_id })
    return { ok: true, data: taskView(db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id), me) }
  })

  app.post('/api/tasks/:id/submit', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get((req.params as any).id) as any
    if (!task) return fail(reply, 404, 'NOT_FOUND', '任务不存在')
    if (task.accepted_by !== me.id) return fail(reply, 403, 'FORBIDDEN', '只有接单者可以提交')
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

  /** 见证通过 = 生成付款单（收款方是完成者自己的收款应用），发布者去付 */
  app.post('/api/tasks/:id/witness', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get((req.params as any).id) as any
    if (!task) return fail(reply, 404, 'NOT_FOUND', '任务不存在')
    if (task.publisher_id !== me.id) return fail(reply, 403, 'FORBIDDEN', '只有发布者可以见证')
    if (task.status !== 'submitted') return fail(reply, 409, 'TASK_NOT_SUBMITTED', '当前没有待见证的成果')

    const decision = String((req.body ?? {}).decision ?? '')
    if (decision === 'reject') {
      const reason = String((req.body ?? {}).reason ?? '').trim()
      if (reason.length < 4) return fail(reply, 422, 'INVALID_INPUT', '驳回需要填写理由')
      db.prepare(`UPDATE tasks SET status = 'in_progress', reject_count = reject_count + 1, updated_at = ? WHERE id = ?`).run(nowIso(), task.id)
      taskEvent(task.id, me.id, 'rejected', { reason })
      return { ok: true, data: taskView(db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id), me) }
    }
    if (decision !== 'pass') return fail(reply, 422, 'INVALID_INPUT', 'decision 必须是 pass 或 reject')

    const worker = db.prepare('SELECT * FROM users WHERE id = ?').get(task.accepted_by) as any
    if (!config.rice.mock && !worker?.payee_credential) {
      return fail(reply, 422, 'PAYEE_NOT_BOUND', '完成者还没有绑定收款应用，先把稻米付给自己人是不允许的')
    }

    try {
      const pay = await startPayment({
        payerId: me.id,
        payeeUserId: worker.id,
        kind: 'task',
        amount: task.reward_grains,
        payload: { taskId: task.id },
      })
      db.prepare(`UPDATE tasks SET status = 'awaiting_payment', payment_id = ?, updated_at = ? WHERE id = ?`)
        .run(pay.paymentId, nowIso(), task.id)
      taskEvent(task.id, me.id, 'witnessed', { amount: task.reward_grains, paymentId: pay.paymentId })
      return { ok: true, data: { ...taskView(db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id), me), checkoutUrl: pay.checkoutUrl } }
    } catch (e: any) {
      return fail(reply, 502, e?.code ?? 'RICE_UPSTREAM_ERROR', '无法生成付款单，请稍后重试')
    }
  })

  /** 待付款状态下重新获取收银台链接（幂等：同一支付单） */
  app.post('/api/tasks/:id/pay', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get((req.params as any).id) as any
    if (!task) return fail(reply, 404, 'NOT_FOUND', '任务不存在')
    if (task.publisher_id !== me.id) return fail(reply, 403, 'FORBIDDEN', '只有发布者需要付款')
    if (task.status !== 'awaiting_payment' || !task.payment_id) return fail(reply, 409, 'NOT_PAYABLE', '当前状态不需要付款')
    const pay = db.prepare('SELECT * FROM payments WHERE id = ?').get(task.payment_id) as any
    if (!pay || pay.status === 'paid') return fail(reply, 409, 'ALREADY_PAID', '这笔已经付过了')
    try {
      const intent = await createIntent(pay.external_order_id, pay.amount, payeeCredential(pay.payee_user_id ?? null))
      return { ok: true, data: { checkoutUrl: assertCheckoutUrl(intent.checkout_url ?? ''), amount: pay.amount } }
    } catch (e: any) {
      return fail(reply, 502, e?.code ?? 'RICE_UPSTREAM_ERROR', '支付通道暂时不可用')
    }
  })

  /** 服务类（住宿/餐饮等）：直接下单付款给提供者，无需申请与见证 */
  app.post('/api/tasks/:id/buy', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get((req.params as any).id) as any
    if (!task) return fail(reply, 404, 'NOT_FOUND', '不存在')
    if ((task.kind ?? 'task') !== 'service') return fail(reply, 409, 'NOT_A_SERVICE', '这不是可直接购买的服务')
    if (task.status !== 'open') return fail(reply, 409, 'NOT_AVAILABLE', '已经售出或不接受购买')
    if (task.publisher_id === me.id) return fail(reply, 403, 'SELF_BUY', '不能买自己发布的服务')

    const provider = db.prepare('SELECT * FROM users WHERE id = ?').get(task.publisher_id) as any
    if (!config.rice.mock && !provider?.payee_credential) {
      return fail(reply, 422, 'PAYEE_NOT_BOUND', '提供者还没有绑定收款应用')
    }
    try {
      const pay = await startPayment({
        payerId: me.id, payeeUserId: provider.id, kind: 'task',
        amount: task.reward_grains, payload: { taskId: task.id, service: true },
      })
      db.prepare(`UPDATE tasks SET status = 'awaiting_payment', accepted_by = ?, payment_id = ?, updated_at = ? WHERE id = ?`)
        .run(me.id, pay.paymentId, nowIso(), task.id)
      taskEvent(task.id, me.id, 'ordered', { amount: task.reward_grains, paymentId: pay.paymentId })
      return { ok: true, data: { checkoutUrl: pay.checkoutUrl, amount: pay.amount } }
    } catch (e: any) {
      return fail(reply, 502, e?.code ?? 'RICE_UPSTREAM_ERROR', '支付通道暂时不可用')
    }
  })

  app.post('/api/tasks/:id/cancel', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get((req.params as any).id) as any
    if (!task) return fail(reply, 404, 'NOT_FOUND', '任务不存在')
    if (task.publisher_id !== me.id) return fail(reply, 403, 'FORBIDDEN', '只有发布者可以取消')
    if (task.status !== 'open') return fail(reply, 409, 'TASK_NOT_CANCELLABLE', '只有待匹配状态可以取消')
    db.prepare(`UPDATE tasks SET status = 'cancelled', updated_at = ? WHERE id = ?`).run(nowIso(), task.id)
    taskEvent(task.id, me.id, 'cancelled')
    return { ok: true, data: taskView(db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id), me) }
  })

  app.get('/api/tasks/:id/trace', async (req, reply) => {
    const me = currentUser(req)
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get((req.params as any).id) as any
    if (!task) return fail(reply, 404, 'NOT_FOUND', '任务不存在')
    if (!me || (task.publisher_id !== me.id && task.accepted_by !== me.id)) return fail(reply, 403, 'FORBIDDEN', '无权查看')
    const events = db.prepare('SELECT * FROM task_events WHERE task_id = ? ORDER BY created_at').all(task.id) as any[]
    return { ok: true, data: { events: events.map((e) => ({ ...e, payload: e.payload_json ? JSON.parse(e.payload_json) : null })) } }
  })
}
