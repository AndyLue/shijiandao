import type { FastifyInstance } from 'fastify'
import { config } from '../config.ts'
import { db, iso, nowIso, uid } from '../db.ts'
import { assertCheckoutUrl, createIntent, getIntent, verifyPayment } from '../rice.ts'
import { currentUser } from '../session.ts'
import { isCanonicalAmount } from '../shared.ts'
import { createRecord } from './records.ts'

/**
 * 本应用唯一的交易形态：用户把稻米付给应用（Rice payment-intents）。
 * 没有站内余额、没有转账、没有权益核销 —— 收款完成即触发对应业务动作（当前只有「存证一条实践记录」）。
 */

export async function startRecordPayment(userId: string, amount: string, payload: any) {
  const pid = uid('pay')
  db.prepare(
    `INSERT INTO payments (id, user_id, kind, amount, payload_json, external_order_id, status, expires_at, created_at)
     VALUES (?,?, 'record', ?, ?, ?, 'pending', ?, ?)`,
  ).run(pid, userId, amount, JSON.stringify(payload), pid, iso(Date.now() + config.rice.orderTtlMs), nowIso())

  const payment = await createIntent(pid, amount)
  const checkoutUrl = assertCheckoutUrl(payment.checkout_url ?? '')
  db.prepare('UPDATE payments SET rice_payment_id = ?, expires_at = ? WHERE id = ?')
    .run(payment.id, payment.expires_at ?? iso(Date.now() + config.rice.orderTtlMs), pid)
  return { paymentId: pid, checkoutUrl, expiresAt: payment.expires_at ?? null }
}

/** 回跳查单：五项核对 → 幂等落库 → 触发业务动作 */
export async function settlePayment(paymentId: string, userId: string) {
  const row = db.prepare('SELECT * FROM payments WHERE id = ? AND user_id = ?').get(paymentId, userId) as any
  if (!row) return { state: 'not_found' as const }
  if (row.status === 'paid') return { state: 'paid' as const, resultId: row.result_id }

  const p = await getIntent(row.rice_payment_id)
  if (p.status !== 'succeeded') return { state: p.status as string }

  // 五项核对（文档 §4）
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
      if (row.kind === 'record') {
        const payload = JSON.parse(row.payload_json)
        const record = createRecord({ userId: row.user_id, ...payload })
        resultId = record.id
        db.prepare('UPDATE payments SET result_id = ? WHERE id = ?').run(resultId, row.id)
      }
    }
    db.exec('COMMIT')
    return { state: 'paid' as const, resultId }
  } catch (e) {
    db.exec('ROLLBACK'); throw e
  }
}

export async function paymentRoutes(app: FastifyInstance) {
  app.get('/api/payments', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return reply.code(401).send({ ok: false, error: { code: 'UNAUTHORIZED', message: '请先登录' } })
    const rows = db.prepare('SELECT * FROM payments WHERE user_id = ? ORDER BY created_at DESC LIMIT 50').all(me.id) as any[]
    return {
      ok: true,
      data: rows.map((r) => ({
        id: r.id, kind: r.kind, amount: r.amount, status: r.status,
        resultId: r.result_id, createdAt: r.created_at, paidAt: r.paid_at,
      })),
    }
  })

  app.post('/api/payments/:id/recheck', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return reply.code(401).send({ ok: false, error: { code: 'UNAUTHORIZED', message: '请先登录' } })
    const r = await settlePayment((req.params as any).id, me.id)
    return { ok: true, data: r }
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
    return reply.code(303)
      .header('location', `/chain?state=${encodeURIComponent(r.state)}`)
      .header('cache-control', 'no-store')
      .send()
  })
}


/** 有界轮询：用户关页面 / 网络抖动时补入账 */
export function startPaymentReconcile(log: (m: string) => void = () => {}) {
  const timer = setInterval(async () => {
    const rows = db.prepare(
      `SELECT id, user_id FROM payments
        WHERE status = 'pending' AND rice_payment_id IS NOT NULL
          AND created_at >= ? LIMIT 20`,
    ).all(iso(Date.now() - 26 * 3600 * 1000)) as any[]
    for (const r of rows) {
      try {
        const res = await settlePayment(r.id, r.user_id)
        if (res.state !== 'pending') log(`[pay] ${r.id} -> ${res.state}`)
      } catch (e) { log(`[pay] ${r.id} error`) }
    }
  }, 60_000)
  timer.unref?.()
  return () => clearInterval(timer)
}
