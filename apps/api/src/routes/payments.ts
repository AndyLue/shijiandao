import type { FastifyInstance } from 'fastify'
import { createHash } from 'node:crypto'
import { config } from '../config.ts'
import { db, iso, nowIso, tx, uid } from '../db.ts'
import { assertCheckoutUrl, createIntent, getIntent, RiceError, verifyPayment } from '../rice.ts'
import { currentUser } from '../session.ts'
import { createRecord } from './records.ts'

/**
 * 本应用不做资金池：每一次收款都是「付款人 → 某个收款应用的钱包」。
 * 用户收款必须使用该用户绑定的收款应用；缺失时禁止回退平台钱包。
 */

export function payeeCredential(payeeUserId: string | null): string | undefined {
  if (!payeeUserId) return undefined // 平台自己的应用凭证
  const u = db.prepare('SELECT payee_credential FROM users WHERE id = ?').get(payeeUserId) as any
  // undefined is never used as a fallback for a user payment.
  if (!u?.payee_credential) return undefined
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
  if (!config.rice.mock && input.payeeUserId && !credential) throw new RiceError(422, 'PAYEE_NOT_BOUND')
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

// Acceptance is durable even if the payee is not ready or Rice is unavailable.
// Records are public: do not publish a worker's submission text/photos without consent.
function ensureTaskRecords(task: any) {
  for (const [userId, counterpartyId, note] of [
    [task.accepted_by, task.publisher_id, `完成了「${task.title}」，成果已通过验收。`],
    [task.publisher_id, task.accepted_by, `验收通过了「${task.title}」的成果。`],
  ]) {
    const existing = db.prepare(`SELECT id FROM records WHERE ref_type='task' AND ref_id=? AND user_id=? AND source='system' LIMIT 1`).get(task.id, userId)
    if (!existing) createRecord({ userId, counterpartyId, note, place: task.area ?? null,
      refType: 'task', refId: task.id, title: task.title, source: 'system' })
  }
}

export function acceptTask(taskId: string, actorId: string, via?: string) {
  return tx(() => {
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as any
    if (!task || task.publisher_id !== actorId || task.status !== 'submitted' || !task.accepted_by || task.accepted_by === actorId || (task.kind ?? 'task') !== 'task') return null
    const sub = db.prepare('SELECT id FROM submissions WHERE task_id=? AND user_id=? ORDER BY seq DESC LIMIT 1').get(task.id, task.accepted_by)
    if (!sub) return null
    const pid = uid('pay')
    const stamp = nowIso()
    db.prepare(`INSERT INTO payments (id,user_id,kind,payee_user_id,amount,payload_json,external_order_id,status,expires_at,created_at)
      VALUES (?,?,'task',?,?,?,?,'pending',?,?)`).run(pid, actorId, task.accepted_by, task.reward_grains,
        JSON.stringify({ taskId, credentialLock: true }), pid, iso(Date.now() + config.rice.orderTtlMs), stamp)
    const changed = db.prepare(`UPDATE tasks SET status='awaiting_payment', payment_id=?, updated_at=? WHERE id=? AND status='submitted'`)
      .run(pid, stamp, taskId)
    if (!Number(changed.changes)) throw new Error('task acceptance conflict')
    ensureTaskRecords(task)
    db.prepare('INSERT INTO task_events (id,task_id,actor_id,kind,payload_json,created_at) VALUES (?,?,?,?,?,?)')
      .run(uid('tev'), taskId, actorId, 'witnessed', JSON.stringify({ paymentId: pid, ...(via ? { via } : {}) }), stamp)
    return pid
  })
}

// Reuse the same external order after timeouts; never fall back to the platform wallet.
export async function taskCheckout(paymentId: string) {
  const pay = db.prepare('SELECT * FROM payments WHERE id=?').get(paymentId) as any
  if (!pay || pay.kind !== 'task' || pay.status !== 'pending') throw new RiceError(409, 'NOT_PAYABLE')
  const credential = payeeCredential(pay.payee_user_id)
  if (!config.rice.mock && !credential) throw new RiceError(422, 'PAYEE_NOT_BOUND')
  const fingerprint = createHash('sha256').update(config.rice.mock ? 'mock' : credential!).digest('hex')
  const account = db.prepare('SELECT payee_wallet_id, payee_point_id FROM users WHERE id=?').get(pay.payee_user_id) as any
  const wallet = config.rice.mock ? (config.rice.payeeAccountId || 'mock_payee') : account?.payee_wallet_id
  const point = config.rice.mock ? (config.rice.pointId || 'mock_point') : account?.payee_point_id
  const snapshot = tx(() => {
    const latest = db.prepare('SELECT payload_json, status, rice_payment_id FROM payments WHERE id=?').get(pay.id) as any
    if (!latest || latest.status !== 'pending') throw new RiceError(409, 'NOT_PAYABLE')
    const payload = JSON.parse(latest.payload_json || '{}')
    // A historical order without a persisted identity cannot be safely replayed.
    if (!payload.credentialLock || (latest.rice_payment_id && (!payload.credentialHash || !payload.payeeWallet || !payload.payeePoint))) throw new RiceError(409, 'MANUAL_REVIEW')
    if (payload.credentialHash && payload.credentialHash !== fingerprint) throw new RiceError(409, 'PAYEE_CHANGED')
    if (!wallet || !point || (!config.rice.mock && (!config.rice.pointId || point !== config.rice.pointId))) throw new RiceError(422, 'PAYEE_CONFIG_REQUIRED')
    if ((payload.payeeWallet && payload.payeeWallet !== wallet) || (payload.payeePoint && payload.payeePoint !== point)) throw new RiceError(409, 'PAYEE_CHANGED')
    payload.credentialHash = fingerprint
    payload.payeeWallet = wallet
    payload.payeePoint = point
    db.prepare('UPDATE payments SET payload_json=? WHERE id=?').run(JSON.stringify(payload), pay.id)
    return { payload, riceId: latest.rice_payment_id as string | null }
  })
  const check = (intent: any, expectedId?: string) => {
    if ((expectedId && intent.id !== expectedId) || intent.external_order_id !== pay.external_order_id || intent.amount !== pay.amount ||
        intent.point_id !== snapshot.payload.payeePoint || intent.payee_account_id !== snapshot.payload.payeeWallet) throw new RiceError(409, 'MANUAL_REVIEW')
    if (intent.status === 'expired' || intent.status === 'canceled') {
      db.prepare(`UPDATE payments SET status=? WHERE id=? AND status='pending' AND rice_payment_id=?`).run(intent.status, pay.id, intent.id)
      throw new RiceError(409, 'PAYMENT_CLOSED')
    }
    if (intent.status !== 'pending') throw new RiceError(409, intent.status === 'succeeded' ? 'ALREADY_PAID' : 'MANUAL_REVIEW')
  }
  if (snapshot.riceId) {
    const existing = await getIntent(snapshot.riceId, credential)
    check(existing, snapshot.riceId)
  }
  const intent = await createIntent(pay.external_order_id, pay.amount, credential)
  // Persist the upstream ID before any response validation. Never replace an ID.
  const saved = db.prepare(`UPDATE payments SET rice_payment_id=COALESCE(rice_payment_id, ?), expires_at=? WHERE id=? AND status='pending' AND (rice_payment_id IS NULL OR rice_payment_id=?)`)
    .run(intent.id, intent.expires_at ?? pay.expires_at, pay.id, intent.id)
  if (!Number(saved.changes)) throw new RiceError(409, 'MANUAL_REVIEW')
  check(intent, snapshot.riceId ?? undefined)
  const checkoutUrl = assertCheckoutUrl(intent.checkout_url ?? '')
  return { checkoutUrl, amount: pay.amount }
}

/** 回跳查单 → 五项核对 → 幂等落库 → 触发业务动作 */
export async function settlePayment(paymentId: string, payerId: string) {
  const row = db.prepare('SELECT * FROM payments WHERE id = ? AND user_id = ?').get(paymentId, payerId) as any
  if (!row) return { state: 'not_found' as const }
  if (row.status === 'paid') return { state: 'paid' as const, resultId: row.result_id }
  if (row.status !== 'pending' || !row.rice_payment_id) return { state: row.status as string }

  const credential = payeeCredential(row.payee_user_id ?? null)
  if (row.payee_user_id && !config.rice.mock && !credential) return { state: 'payee_unavailable' as const }
  const payload = JSON.parse(row.payload_json || '{}')
  if (row.kind === 'task') {
    if (!payload.credentialLock || !payload.credentialHash || !payload.payeeWallet || !payload.payeePoint) return { state: 'manual_review' as const }
    if (payload.credentialHash !== createHash('sha256').update(config.rice.mock ? 'mock' : credential!).digest('hex')) return { state: 'payee_changed' as const }
  }
  const p = await getIntent(row.rice_payment_id, credential)
  if (p.id !== row.rice_payment_id) return { state: 'mismatch:id' as const }
  if (p.external_order_id !== row.external_order_id) return { state: 'mismatch:external' as const }
  if (row.kind === 'task') {
    if (p.point_id !== payload.payeePoint) return { state: 'mismatch:point' as const }
    if (p.payee_account_id !== payload.payeeWallet) return { state: 'mismatch:payee' as const }
  } else if (config.rice.pointId && p.point_id !== config.rice.pointId) return { state: 'mismatch:point' as const }
  if (p.amount !== row.amount) return { state: 'mismatch:amount' as const }
  if (p.status !== 'succeeded') {
    if (row.kind === 'task' && (p.status === 'expired' || p.status === 'canceled')) {
      db.prepare(`UPDATE payments SET status=? WHERE id=? AND status='pending' AND rice_payment_id=?`).run(p.status, row.id, row.rice_payment_id)
    }
    return { state: p.status as string }
  }
  if (!p.transaction_id) return { state: 'mismatch:txn' as const }
  if (row.kind !== 'task') {
    const guard = verifyPayment(p, { rice_payment_id: row.rice_payment_id, external_order_id: row.external_order_id, amount: row.amount })
    if (!guard.ok) return { state: `mismatch:${guard.reason}` as string }
  }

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
        if (!task || (task.kind ?? 'task') !== 'task' || task.status !== 'awaiting_payment' ||
            task.payment_id !== row.id || task.publisher_id !== row.user_id ||
            task.accepted_by !== row.payee_user_id || task.reward_grains !== row.amount) {
          throw new Error('task payment does not match acceptance')
        }
        db.prepare(`UPDATE tasks SET status = 'completed', finished_at = ?, payment_id = ? WHERE id = ? AND status = 'awaiting_payment'`)
          .run(nowIso(), row.id, payload.taskId)
        db.prepare('INSERT INTO task_events (id, task_id, actor_id, kind, payload_json, created_at) VALUES (?,?,?,?,?,?)')
          .run(uid('tev'), payload.taskId, row.user_id, 'paid', JSON.stringify({ amount: row.amount, paymentId: row.id }), nowIso())

        ensureTaskRecords(task)
        const update = db.prepare(`UPDATE records SET amount=?, role=? WHERE ref_type='task' AND ref_id=? AND user_id=? AND source='system' AND role IS NULL AND amount IS NULL`)
        update.run(row.amount, 'earned', task.id, task.accepted_by)
        update.run(row.amount, 'paid', task.id, task.publisher_id)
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

/** Bounded round-robin: errors cannot starve later rows; no expiry cutoff. */
export function paymentReconciler(log: (m: string) => void = () => {}) {
  let cursor = 0
  let running = false
  return async () => {
    if (running) return
    running = true
    try {
      let rows = db.prepare(`SELECT rowid AS seq, id, user_id FROM payments WHERE status='pending' AND rice_payment_id IS NOT NULL AND rowid>? ORDER BY rowid LIMIT 20`).all(cursor) as any[]
      if (!rows.length && cursor) {
        cursor = 0
        rows = db.prepare(`SELECT rowid AS seq, id, user_id FROM payments WHERE status='pending' AND rice_payment_id IS NOT NULL AND rowid>? ORDER BY rowid LIMIT 20`).all(cursor) as any[]
      }
      for (const r of rows) {
        cursor = r.seq
        try {
          const res = await settlePayment(r.id, r.user_id)
          if (res.state !== 'pending') log(`[pay] ${r.id} -> ${res.state}`)
        } catch { log(`[pay] ${r.id} error`) }
      }
    } finally { running = false }
  }
}

export function startPaymentReconcile(log: (m: string) => void = () => {}) {
  const timer = setInterval(paymentReconciler(log), 60_000)
  timer.unref?.()
  return () => clearInterval(timer)
}
