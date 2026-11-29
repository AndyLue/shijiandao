import type { FastifyInstance } from 'fastify'
import { config } from '../config.ts'
import { db, iso, nowIso, uid } from '../db.ts'
import { balance, creditRecharge, entries, monthly } from '../ledger.ts'
import { assertCheckoutUrl, createIntent, getIntent, RiceError, verifyPayment } from '../rice.ts'
import { currentUser } from '../session.ts'
import { isCanonicalAmount, RICE_KIND_LABEL } from '../shared.ts'

const fail = (reply: any, s: number, code: string, msg: string) =>
  reply.code(s).send({ ok: false, error: { code, message: msg } })

export async function walletRoutes(app: FastifyInstance) {
  app.get('/api/wallet', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const b = balance(me.id)
    const m = monthly(me.id)
    return {
      ok: true,
      data: {
        available: String(b.available),
        frozen: String(b.frozen),
        monthly: { income: String(m.income), spend: String(m.spend), month: m.month },
        entries: entries(me.id, 60).map((e: any) => ({
          id: e.id, kind: e.kind, label: RICE_KIND_LABEL[e.kind] ?? e.kind,
          available: e.available_delta, frozen: e.frozen_delta,
          refType: e.ref_type, refId: e.ref_id, memo: e.memo, at: e.created_at,
        })),
      },
    }
  })

  /* 充值：用户把稻米付给应用钱包（真实调用 Rice payment-intents） */
  app.post('/api/wallet/recharge', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const amount = String((req.body as any)?.amount ?? '')
    if (!isCanonicalAmount(amount)) return fail(reply, 422, 'INVALID_INPUT', '数量必须是正整数')
    if (Number(amount) > 5000) return fail(reply, 422, 'INVALID_INPUT', '单次充值上限 5000')

    const attemptId = uid('pay')
    db.prepare(
      `INSERT INTO payment_attempts (id, user_id, amount, external_order_id, status, expires_at, created_at)
       VALUES (?,?,?,?, 'pending', ?, ?)`,
    ).run(attemptId, me.id, amount, attemptId, iso(Date.now() + config.rice.orderTtlMs), nowIso())

    try {
      const payment = await createIntent(attemptId, amount)
      const checkoutUrl = assertCheckoutUrl(payment.checkout_url ?? '')
      db.prepare('UPDATE payment_attempts SET rice_payment_id = ?, expires_at = ? WHERE id = ?')
        .run(payment.id, payment.expires_at ?? iso(Date.now() + config.rice.orderTtlMs), attemptId)
      return { ok: true, data: { checkoutUrl, attemptId, expiresAt: payment.expires_at ?? null } }
    } catch (e: any) {
      const code = e instanceof RiceError ? e.code : 'RICE_UPSTREAM_ERROR'
      return reply.code(502).send({ ok: false, error: { code, message: '支付通道暂时不可用，请稍后重试' } })
    }
  })

  app.post('/api/wallet/recharge/:attemptId/recheck', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const { attemptId } = req.params as { attemptId: string }
    const r = await reconcileRecharge(attemptId, me.id)
    if (r.state === 'error') return fail(reply, 502, 'RECHECK_FAILED', '查询失败，请稍后再试')
    return { ok: true, data: { state: r.state, balance: balance(me.id) } }
  })

  app.get('/rice/return', async (req, reply) => {
    const q = req.query as any
    const riceOrderId = typeof q.rice_order_id === 'string' ? q.rice_order_id : ''
    if (!riceOrderId) return reply.code(400).type('text/html').send('<p>缺少 rice_order_id</p>')
    const attempt = db.prepare('SELECT * FROM payment_attempts WHERE rice_payment_id = ?').get(riceOrderId) as any
    if (!attempt) return reply.code(404).type('text/html').send('<p>找不到对应的支付单</p>')

    const me = currentUser(req)
    if (!me) {
      return reply.code(303).header('location', `/login?next=${encodeURIComponent(`/rice/return?rice_order_id=${riceOrderId}`)}`).send()
    }
    if (attempt.user_id !== me.id) return reply.code(403).type('text/html').send('<p>无权查看该支付单</p>')

    const r = await reconcileRecharge(attempt.id, me.id)
    return reply.code(303)
      .header('location', `/wallet?state=${encodeURIComponent(String(r.state))}`)
      .header('cache-control', 'no-store')
      .send()
  })
}

/** 查单 → 五项核对 → 幂等入账 */
export async function reconcileRecharge(attemptId: string, userId: string) {
  const attempt = db.prepare('SELECT * FROM payment_attempts WHERE id = ? AND user_id = ?').get(attemptId, userId) as any
  if (!attempt) return { state: 'not_found' as const }
  if (attempt.credited_at) return { state: 'paid' as const, balance: balance(userId) }
  if (!attempt.rice_payment_id) return { state: 'pending' as const }

  try {
    const p = await getIntent(attempt.rice_payment_id)
    if (p.status === 'succeeded') {
      const check = verifyPayment(p, attempt)
      if (!check.ok) return { state: `mismatch:${check.reason}` as any }
      db.exec('BEGIN IMMEDIATE')
      try {
        db.prepare('UPDATE payment_attempts SET status = ?, rice_transaction_id = ?, credited_at = ? WHERE id = ?')
          .run('succeeded', p.transaction_id, nowIso(), attempt.id)
        creditRecharge(userId, Number(attempt.amount), attempt.id)
        db.exec('COMMIT')
      } catch (e) { db.exec('ROLLBACK'); throw e }
      return { state: 'paid' as const, balance: balance(userId) }
    }
    if (p.status === 'expired' || p.status === 'canceled') {
      db.prepare('UPDATE payment_attempts SET status = ? WHERE id = ?').run(p.status, attempt.id)
      return { state: p.status }
    }
    return { state: 'pending' as const }
  } catch {
    return { state: 'error' as const }
  }
}
