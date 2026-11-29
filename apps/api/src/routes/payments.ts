import type { FastifyInstance } from 'fastify'
import { config } from '../config.ts'
import { db, iso, nowIso, uid } from '../db.ts'
import { assertCheckoutUrl, createIntent, getIntent, RiceError, verifyPayment } from '../rice.ts'
import { currentUser } from '../session.ts'
import { createRecord } from './records.ts'

/**
 * 本应用不做资金池：每一次收款都是「付款人 → 某个收款应用的钱包」。
 * 收款方可以是平台（默认），也可以是某个绑定了收款应用的用户（任务的完成者、住宿餐饮的提供者）。
 */

export function payeeCredential(payeeUserId: string | null): string | undefined {
  if (!payeeUserId) return undefined // 平台自己的应用凭证
  const u = db.prepare('SELECT payee_credential FROM users WHERE id = ?').get(payeeUserId) as any
  if (!u?.payee_credential) {
    if (config.rice.mock) return undefined // 模拟环境不校验凭证
    throw Object.assign(new Error('收款方还没有绑定收款应用'), { code: 'PAYEE_NOT_BOUND', statusCode: 422 })
  }
  return u.payee_credential
}

export async function startPayment(input: {
  payerId: string
  payeeUserId: string | null
  kind: 'task' | 'goods' | 'record' | 'order'
  amount: string
  payload: any
  note?: string
}) {
  const credential = payeeCredential(input.payeeUserId)
  const pid = uid('pay')
  db.prepare(
    `INSERT INTO payments (id, user_id, kind, payee_user_id, amount, payload_json, external_order_id, status, expires_at, created_at)
     VALUES (?,?,?,?,?,?,?, 'pending', ?, ?)`,
  ).run(pid, input.payerId, input.kind, input.payeeUserId, input.amount,
    JSON.stringify(input.payload), pid, iso(Date.now() + config.rice.orderTtlMs), nowIso())

  try {
    const payment = await createIntent(pid, input.amount, credential)
    const checkoutUrl = assertCheckoutUrl(payment.checkout_url ?? '')
    db.prepare('UPDATE payments SET rice_payment_id = ?, expires_at = ? WHERE id = ?')
      .run(payment.id, payment.expires_at ?? iso(Date.now() + config.rice.orderTtlMs), pid)
    return { paymentId: pid, checkoutUrl, expiresAt: payment.expires_at ?? null, amount: input.amount }
  } catch (e) {
    db.prepare(`UPDATE payments SET status = 'failed' WHERE id = ?`).run(pid)
    throw e
  }
}

/** 回跳查单 → 五项核对 → 幂等落库 → 触发业务动作 */
export async function settlePayment(paymentId: string, payerId: string) {
  const row = db.prepare('SELECT * FROM payments WHERE id = ? AND user_id = ?').get(paymentId, payerId) as any
  if (!row) return { state: 'not_found' as const }
  if (row.status === 'paid') return { state: 'paid' as const, resultId: row.result_id }

  const credential = payeeCredential(row.payee_user_id ?? null)
  const p = await getIntent(row.rice_payment_id, credential)
  if (p.status !== 'succeeded') return { state: p.status as string }

  if (p.id !== row.rice_payment_id) return { state: 'mismatch:id' as const }
  if (p.external_order_id !== row.external_order_id) return { state: 'mismatch:external' as const }
  if (config.rice.pointId && p.point_id !== config.rice.pointId) return { state: 'mismatch:point' as const }
  if (p.amount !== row.amount) return { state: 'mismatch:amount' as const }
  if (!p.transaction_id) return { state: 'mismatch:txn' as const }
  const guard = verifyPayment(p, { rice_payment_id: row.rice_payment_id, external_order_id: row.external_order_id, amount: row.amount })
  if (!guard.ok) return { state: `mismatch:${guard.reason}` as string }

  db.exec('BEGIN IMMEDIATE')
  try {
    const upd = db.prepare(
      `UPDATE payments SET status = 'paid', rice_transaction_id = ?, paid_at = ? WHERE id = ? AND status = 'pending'`,
    ).run(p.transaction_id, nowIso(), row.id)

    let resultId = row.result_id
    if (Number(upd.changes) > 0) {
      const payload = JSON.parse(row.payload_json || '{}')
      if (row.kind === 'goods') {
        const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(payload.orderId) as any
        const goods = db.prepare('SELECT * FROM tasks WHERE id = ?').get(payload.taskId) as any
        db.prepare(`UPDATE orders SET status = 'paid', payment_id = ?, paid_at = ? WHERE id = ? AND status = 'pending'`)
          .run(row.id, nowIso(), payload.orderId)
        if (goods) {
          db.prepare('UPDATE tasks SET sold_count = sold_count + 1 WHERE id = ?').run(goods.id)
          const fresh = db.prepare('SELECT * FROM tasks WHERE id = ?').get(goods.id) as any
          if (fresh.stock != null && fresh.sold_count >= fresh.stock) {
            db.prepare(`UPDATE tasks SET status = 'sold_out', updated_at = ? WHERE id = ?`).run(nowIso(), goods.id)
          }
          if (order) {
            createRecord({
              userId: goods.publisher_id,
              note: `卖出「${goods.title}」，收下 ${row.amount} 稻米。`,
              place: goods.area ?? null, tags: [],
              refType: 'goods', refId: goods.id, title: goods.title,
              amount: row.amount, counterpartyId: order.buyer_id, role: 'earned', source: 'system',
            })
            createRecord({
              userId: order.buyer_id,
              note: `买下「${goods.title}」，付出 ${row.amount} 稻米。`,
              place: goods.area ?? null, tags: [],
              refType: 'goods', refId: goods.id, title: goods.title,
              amount: row.amount, counterpartyId: goods.publisher_id, role: 'paid', source: 'system',
            })
          }
        }
        resultId = payload.orderId
      } else if (row.kind === 'task') {
        const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(payload.taskId) as any
        db.prepare(`UPDATE tasks SET status = 'completed', finished_at = ?, payment_id = ? WHERE id = ? AND status = 'awaiting_payment'`)
          .run(nowIso(), row.id, payload.taskId)
        db.prepare('INSERT INTO task_events (id, task_id, actor_id, kind, payload_json, created_at) VALUES (?,?,?,?,?,?)')
          .run(uid('tev'), payload.taskId, row.user_id, 'paid', JSON.stringify({ amount: row.amount, paymentId: row.id }), nowIso())

        if (task && task.kind !== 'goods') {
          const isGoods = false
          const earner = task.accepted_by
          const payer = task.publisher_id
          const place = task.area ?? null
          // 收款方：得到稻米
          createRecord({
            userId: earner,
            note: isGoods
              ? `卖出「${task.title}」，收下 ${row.amount} 稻米。`
              : `完成了「${task.title}」，收下 ${row.amount} 稻米。`,
            place, tags: JSON.parse(task.skills_json || '[]'),
            refType: isGoods ? 'goods' : 'task', refId: task.id, title: task.title,
            amount: row.amount, counterpartyId: payer, role: 'earned', source: 'system',
          })
          // 付款方：付出稻米
          createRecord({
            userId: payer,
            note: isGoods
              ? `买下「${task.title}」，付出 ${row.amount} 稻米。`
              : `为「${task.title}」付了 ${row.amount} 稻米。`,
            place, tags: [],
            refType: isGoods ? 'goods' : 'task', refId: task.id, title: task.title,
            amount: row.amount, counterpartyId: earner, role: 'paid', source: 'system',
          })
        }
        resultId = payload.taskId
      }
      db.prepare('UPDATE payments SET result_id = ? WHERE id = ?').run(resultId, row.id)
    }
    db.exec('COMMIT')
    return { state: 'paid' as const, resultId }
  } catch (e) {
    db.exec('ROLLBACK'); throw e
  }
}

export async function paymentRoutes(app: FastifyInstance) {
  /* 收款应用绑定：用户把自己注册的 Rice 收款应用交给平台，用于接收任务的稻米 */
  app.get('/api/me/payee', async (req) => {
    const me = currentUser(req)
    if (!me) return { ok: true, data: null }
    const row = db.prepare('SELECT payee_app_id, payee_wallet_id, payee_point_id, payee_credential FROM users WHERE id = ?').get(me.id) as any
    return {
      ok: true,
      data: row?.payee_credential
        ? { bound: true, appId: row.payee_app_id, walletId: row.payee_wallet_id, pointId: row.payee_point_id }
        : { bound: false },
    }
  })

  app.post('/api/me/payee', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return reply.code(401).send({ ok: false, error: { code: 'UNAUTHORIZED', message: '请先登录' } })
    const b = (req.body ?? {}) as any
    const appId = String(b.appId ?? '').trim()
    const credential = String(b.credential ?? '').trim()
    if (!appId || credential.length < 16) {
      return reply.code(422).send({ ok: false, error: { code: 'INVALID_INPUT', message: '请填写应用 ID 与完整密钥' } })
    }
    db.prepare('UPDATE users SET payee_app_id = ?, payee_credential = ?, payee_wallet_id = ?, payee_point_id = ? WHERE id = ?')
      .run(appId, credential, String(b.walletId ?? '').slice(0, 64) || null, String(b.pointId ?? '').slice(0, 64) || null, me.id)
    return { ok: true, data: { bound: true, appId } }
  })

  app.delete('/api/me/payee', async (req) => {
    const me = currentUser(req)
    if (me) db.prepare('UPDATE users SET payee_app_id = NULL, payee_credential = NULL, payee_wallet_id = NULL, payee_point_id = NULL WHERE id = ?').run(me.id)
    return { ok: true, data: { bound: false } }
  })

  app.get('/api/payments', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return reply.code(401).send({ ok: false, error: { code: 'UNAUTHORIZED', message: '请先登录' } })
    const rows = db.prepare('SELECT * FROM payments WHERE user_id = ? ORDER BY created_at DESC LIMIT 50').all(me.id) as any[]
    return {
      ok: true,
      data: rows.map((r) => ({
        id: r.id, kind: r.kind, amount: r.amount, status: r.status,
        resultId: r.result_id, createdAt: r.created_at, paidAt: r.paid_at, payeeUserId: r.payee_user_id,
      })),
    }
  })

  app.post('/api/payments/:id/recheck', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return reply.code(401).send({ ok: false, error: { code: 'UNAUTHORIZED', message: '请先登录' } })
    return { ok: true, data: await settlePayment((req.params as any).id, me.id) }
  })

  app.get('/rice/return', async (req, reply) => {
    const q = req.query as any
    const riceOrderId = typeof q.rice_order_id === 'string' ? q.rice_order_id : ''
    if (!riceOrderId) return reply.code(400).type('text/html').send('<p>缺少 rice_order_id</p>')
    const row = db.prepare('SELECT * FROM payments WHERE rice_payment_id = ?').get(riceOrderId) as any
    if (!row) return reply.code(404).type('text/html').send('<p>找不到对应的支付单</p>')

    const me = currentUser(req)
    if (!me) {
      return reply.code(303).header('location', `/login?next=${encodeURIComponent(`/rice/return?rice_order_id=${riceOrderId}`)}`).send()
    }
    if (row.user_id !== me.id) return reply.code(403).type('text/html').send('<p>无权查看该支付单</p>')

    const r = await settlePayment(row.id, me.id)
    const to = row.kind === 'task' ? `/tasks/${JSON.parse(row.payload_json).taskId}?state=${r.state}` : `/chain?state=${r.state}`
    return reply.code(303).header('location', to).header('cache-control', 'no-store').send()
  })
}

/** 有界轮询：用户关页面 / 网络抖动时补入账 */
export function startPaymentReconcile(log: (m: string) => void = () => {}) {
  const timer = setInterval(async () => {
    const rows = db.prepare(
      `SELECT id, user_id FROM payments
        WHERE status = 'pending' AND rice_payment_id IS NOT NULL AND created_at >= ? LIMIT 20`,
    ).all(iso(Date.now() - 26 * 3600 * 1000)) as any[]
    for (const r of rows) {
      try {
        const res = await settlePayment(r.id, r.user_id)
        if (res.state !== 'pending') log(`[pay] ${r.id} -> ${res.state}`)
      } catch { log(`[pay] ${r.id} error`) }
    }
  }, 60_000)
  timer.unref?.()
  return () => clearInterval(timer)
}
