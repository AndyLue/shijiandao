import type { FastifyInstance } from 'fastify'
import { createHash } from 'node:crypto'
import { config } from '../config.ts'
import { db, iso, nowIso, tx, uid } from '../db.ts'
import { assertCheckoutUrl, createIntent, getIntent, humanRiceError, RiceError, verifyPayment } from '../rice.ts'
import { isCanonicalAmount } from '../shared.ts'
import { currentUser } from '../session.ts'
import { createRecord } from './records.ts'
import { acceptTaskMulti, ensureTaskRecords, settleWorkerPayment } from '../task-workers.ts'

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
  kind: 'task' | 'goods' | 'record' | 'order' | 'p2p'
  amount: string
  payload: any
  note?: string
}) {
  const credential = payeeCredential(input.payeeUserId)
  const payee = input.payeeUserId
    ? (db.prepare('SELECT payee_wallet_id, payee_point_id FROM users WHERE id = ?').get(input.payeeUserId) as any)
    : null
  if (!config.rice.mock && input.payeeUserId && (!credential || !payee?.payee_wallet_id || !payee?.payee_point_id)) {
    throw new RiceError(422, 'PAYEE_NOT_BOUND')
  }
  // 非任务付款（商品等）也要把收款钱包/积分固化下来，回跳时核对到卖家，而不是平台账户。
  const credentialHash = credential ? createHash('sha256').update(credential).digest('hex') : null
  const payload = input.payeeUserId
    ? {
        ...input.payload,
        payeeWallet: payee?.payee_wallet_id ?? (config.rice.mock ? (config.rice.payeeAccountId || 'mock_payee') : null),
        payeePoint: payee?.payee_point_id ?? (config.rice.mock ? (config.rice.pointId || 'mock_point') : null),
        ...(credentialHash ? { credentialHash } : {}),
      }
    : input.payload
  const pid = uid('pay')
  db.prepare(
    `INSERT INTO payments (id, user_id, kind, payee_user_id, amount, payload_json, external_order_id, status, expires_at, created_at)
     VALUES (?,?,?,?,?,?,?, 'pending', ?, ?)`,
  ).run(pid, input.payerId, input.kind, input.payeeUserId, input.amount,
    JSON.stringify(payload), pid, iso(Date.now() + config.rice.orderTtlMs), nowIso())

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
/** 老任务（没有 task_workers 行）补一条参与者记录，保证历史接单人也能结算 */
function ensureLegacyWorker(task: any) {
  if (!task?.accepted_by) return
  const row = db.prepare('SELECT 1 FROM task_workers WHERE task_id = ? AND user_id = ?').get(task.id, task.accepted_by)
  if (row) return
  db.prepare('INSERT INTO task_workers (task_id, user_id, share, joined_at, submitted_at) VALUES (?,?,?,?,?)')
    .run(task.id, task.accepted_by, task.reward_grains, task.accepted_at ?? task.created_at, task.submitted_at ?? nowIso())
}

export function acceptTask(taskId: string, actorId: string, via?: string) {
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as any
  if (task) ensureLegacyWorker(task)
  const result = acceptTaskMulti(taskId, actorId, via)
  return result?.paymentIds?.[0] ?? null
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
        intent.point_id !== snapshot.payload.payeePoint || (!!intent.payee_account_id && intent.payee_account_id !== snapshot.payload.payeeWallet)) throw new RiceError(409, 'MANUAL_REVIEW')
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
  if (row.kind === 'p2p') {
    if (!payload.payeeWallet || !payload.payeePoint) return { state: 'manual_review' as const }
    if (!config.rice.mock && (!credential || !payload.credentialHash ||
      payload.credentialHash !== createHash('sha256').update(credential).digest('hex'))) return { state: 'payee_changed' as const }
  }
  const p = await getIntent(row.rice_payment_id, credential)
  if (p.id !== row.rice_payment_id) return { state: 'mismatch:id' as const }
  if (p.external_order_id !== row.external_order_id) return { state: 'mismatch:external' as const }
  if (row.kind === 'task' || row.kind === 'p2p') {
    if (p.point_id !== payload.payeePoint) return { state: 'mismatch:point' as const }
    if (p.payee_account_id && p.payee_account_id !== payload.payeeWallet) return { state: 'mismatch:payee' as const }
  } else if (row.kind !== 'goods' && config.rice.pointId && p.point_id !== config.rice.pointId) return { state: 'mismatch:point' as const }
  if (p.amount !== row.amount) return { state: 'mismatch:amount' as const }
  if (p.status !== 'succeeded') {
    if (row.kind === 'task' && (p.status === 'expired' || p.status === 'canceled')) {
      db.prepare(`UPDATE payments SET status=? WHERE id=? AND status='pending' AND rice_payment_id=?`).run(p.status, row.id, row.rice_payment_id)
    }
    return { state: p.status as string }
  }
  if (!p.transaction_id) return { state: 'mismatch:txn' as const }
  if (row.kind === 'goods') {
    if (!config.rice.mock) {
      if (!payload.payeeWallet || !payload.payeePoint) return { state: 'manual_review' as const }
      if (p.point_id !== payload.payeePoint) return { state: 'mismatch:point' as const }
      if (p.payee_account_id && p.payee_account_id !== payload.payeeWallet) return { state: 'mismatch:payee' as const }
    }
  } else if (row.kind !== 'task' && row.kind !== 'p2p') {
    const guard = verifyPayment(p, { rice_payment_id: row.rice_payment_id, external_order_id: row.external_order_id, amount: row.amount })
    if (!guard.ok) return { state: `mismatch:${guard.reason}` as string }
  }

  db.exec('BEGIN IMMEDIATE')
  try {
    if (row.kind === 'goods') {
      const goodsOrder = db.prepare('SELECT * FROM orders WHERE id = ?').get(payload.orderId) as any
      const goodsRow = db.prepare('SELECT * FROM tasks WHERE id = ?').get(payload.taskId) as any
      const guard = !goodsOrder || goodsOrder.status !== 'pending' ? 'order_closed'
        : !goodsRow || (goodsRow.kind ?? 'task') !== 'goods' || goodsRow.status === 'cancelled' ? 'goods_unavailable'
          : goodsRow.stock != null && (goodsRow.sold_count ?? 0) >= goodsRow.stock ? 'sold_out'
            : null
      if (guard) { db.exec('ROLLBACK'); return { state: guard as string } }
    }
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
        const workers = task
          ? (db.prepare('SELECT * FROM task_workers WHERE task_id = ?').all(task.id) as any[]) : []
        const workerRow = workers.find((w) => w.user_id === row.payee_user_id)
        // 老单人任务没有参与者行，按 accepted_by + 全额比对兼容
        const legacySingle = !workers.length && task?.accepted_by === row.payee_user_id && task?.reward_grains === row.amount
        const shareOk = !!workerRow && (!workerRow.share || workerRow.share === row.amount)
        if (!task || (task.kind ?? 'task') !== 'task' || task.status !== 'awaiting_payment' ||
            task.publisher_id !== row.user_id || !(legacySingle || shareOk)) {
          throw new Error('task payment does not match acceptance')
        }
        const paid = settleWorkerPayment(task.id, row.payee_user_id, row.amount, row.id)
        if (paid.allPaid) {
          db.prepare(`UPDATE tasks SET status = 'completed', finished_at = ?, payment_id = ? WHERE id = ? AND status = 'awaiting_payment'`)
            .run(nowIso(), row.id, payload.taskId)
          db.prepare(`UPDATE records SET amount=?, role='paid' WHERE ref_type='task' AND ref_id=? AND user_id=? AND source='system' AND role IS NULL`)
            .run(task.reward_grains, task.id, task.publisher_id)
        }
        db.prepare(`UPDATE records SET amount=?, role='earned' WHERE ref_type='task' AND ref_id=? AND user_id=? AND source='system' AND role IS NULL AND amount IS NULL`)
          .run(row.amount, task.id, row.payee_user_id)
        resultId = payload.taskId
      } else if (row.kind === 'p2p') {
        // 点对点扫码付款：钱已进收款人钱包，不再生成实践记录，只在双方支付流水里留痕。
        resultId = row.payee_user_id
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
      data: row?.payee_credential && row?.payee_wallet_id && row?.payee_point_id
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
    const walletId = String(b.walletId ?? '').trim().slice(0, 64)
    const pointId = String(b.pointId ?? '').trim().slice(0, 64)
    if (!appId || credential.length < 16 || !walletId || !pointId) {
      return reply.code(422).send({ ok: false, error: { code: 'INVALID_INPUT', message: '请填完整：应用 ID、应用密钥、钱包 ID、积分 ID' } })
    }
    // 用不存在的订单探一下 key：404 = 应用凭证有效但订单不存在；401 = 无效。
    // 不创建真实支付单，避免绑定一次就留下 pending。
    try {
      await getIntent('__payee_bind_probe__', credential)
    } catch (e) {
      if (!(e instanceof RiceError && e.status === 404)) {
        return reply.code(422).send({ ok: false, error: {
          code: 'PAYEE_CREDENTIAL_INVALID',
          message: '收款应用密钥无效或应用未启用，请到 xjdao 应用卡片重新复制密钥',
        } })
      }
    }
    db.prepare('UPDATE users SET payee_app_id = ?, payee_credential = ?, payee_wallet_id = ?, payee_point_id = ? WHERE id = ?')
      .run(appId, credential, walletId, pointId, me.id)
    return { ok: true, data: { bound: true, appId } }
  })

  app.delete('/api/me/payee', async (req) => {
    const me = currentUser(req)
    if (me) db.prepare('UPDATE users SET payee_app_id = NULL, payee_credential = NULL, payee_wallet_id = NULL, payee_point_id = NULL WHERE id = ?').run(me.id)
    return { ok: true, data: { bound: false } }
  })

  /* ---------- 扫码付款：收款码只带 handle，金额由付款人输入；真实收款仍走收款人自己的应用 ---------- */
  app.get('/api/pay/:handle', async (req, reply) => {
    const handle = String((req.params as any).handle ?? '').trim()
    const row = db.prepare('SELECT id, handle, nickname, area, payee_credential, payee_wallet_id, payee_point_id FROM users WHERE handle = ?').get(handle) as any
    if (!row) return reply.code(404).send({ ok: false, error: { code: 'NOT_FOUND', message: '找不到这个收款人' } })
    return {
      ok: true,
      data: {
        handle: row.handle, nickname: row.nickname ?? row.handle, area: row.area ?? null,
        payeeReady: !!(row.payee_credential && row.payee_wallet_id && row.payee_point_id),
      },
    }
  })

  app.post('/api/pay/:handle', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return reply.code(401).send({ ok: false, error: { code: 'UNAUTHORIZED', message: '请先登录' } })
    const handle = String((req.params as any).handle ?? '').trim()
    const payee = db.prepare('SELECT * FROM users WHERE handle = ?').get(handle) as any
    if (!payee) return reply.code(404).send({ ok: false, error: { code: 'NOT_FOUND', message: '找不到这个收款人' } })
    if (payee.id === me.id) return reply.code(403).send({ ok: false, error: { code: 'SELF_PAY', message: '不能给自己付款' } })
    const b = (req.body ?? {}) as any
    const amount = String(b.amount ?? '').trim()
    if (!isCanonicalAmount(amount)) return reply.code(422).send({ ok: false, error: { code: 'INVALID_AMOUNT', message: '稻米金额必须是正整数' } })
    const note = String(b.note ?? '').trim().slice(0, 80)
    if (!config.rice.mock && (!payee.payee_credential || !payee.payee_wallet_id || !payee.payee_point_id)) {
      return reply.code(422).send({ ok: false, error: { code: 'PAYEE_NOT_BOUND', message: '对方还没有绑定完整的收款应用，暂时不能付款' } })
    }
    try {
      const pay = await startPayment({
        payerId: me.id, payeeUserId: payee.id, kind: 'p2p', amount,
        payload: { handle: payee.handle, note },
      })
      return {
        ok: true,
        data: {
          paymentId: pay.paymentId, checkoutUrl: pay.checkoutUrl, amount: pay.amount,
          payee: { handle: payee.handle, nickname: payee.nickname ?? payee.handle },
        },
      }
    } catch (e: any) {
      const code = e?.code ?? 'RICE_UPSTREAM_ERROR'
      const message = code === 'PAYEE_NOT_BOUND' ? '对方还没有绑定完整的收款应用'
        : code === 'PAYEE_CHANGED' || code === 'MANUAL_REVIEW' ? '收款信息需要人工核对，暂时不能付款'
        : code === 'PAYEE_CONFIG_REQUIRED' ? '对方的收款应用缺少钱包或积分 ID'
        : humanRiceError(code) ?? '支付通道暂时不可用'
      return reply.code(e?.status === 422 ? 422 : e?.status === 409 ? 409 : 502).send({ ok: false, error: { code, message } })
    }
  })

  app.get('/api/payments', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return reply.code(401).send({ ok: false, error: { code: 'UNAUTHORIZED', message: '请先登录' } })
    const rows = db.prepare(`
      SELECT p.*, payer.nickname AS payer_nickname, payer.handle AS payer_handle,
        payee.nickname AS payee_nickname, payee.handle AS payee_handle
      FROM payments p
      LEFT JOIN users payer ON payer.id = p.user_id
      LEFT JOIN users payee ON payee.id = p.payee_user_id
      WHERE p.user_id = ? OR (p.kind = 'p2p' AND p.payee_user_id = ?)
      ORDER BY p.created_at DESC LIMIT 50
    `).all(me.id, me.id) as any[]
    return {
      ok: true,
      data: rows.map((r) => {
        const incoming = r.kind === 'p2p' && r.user_id !== me.id
        return {
          id: r.id, kind: r.kind, amount: r.amount, status: r.status,
          resultId: r.result_id, createdAt: r.created_at, paidAt: r.paid_at, payeeUserId: r.payee_user_id,
          direction: incoming ? 'in' : 'out',
          counterparty: {
            nickname: incoming ? (r.payer_nickname ?? '对方') : (r.payee_nickname ?? '对方'),
            handle: incoming ? (r.payer_handle ?? null) : (r.payee_handle ?? null),
          },
        }
      }),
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
    const to = row.kind === 'task' ? `/tasks/${JSON.parse(row.payload_json).taskId}?state=${r.state}`
      : row.kind === 'p2p' ? `/me?pay=${encodeURIComponent(r.state)}`
        : `/chain?state=${r.state}`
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
