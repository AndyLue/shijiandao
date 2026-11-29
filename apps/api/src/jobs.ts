import { db, nowIso } from './db.ts'
import { settleRedemption, settleTask } from './ledger.ts'
import { notify } from './notify.ts'
import { event } from './routes/tasks.ts'

/** 见证超时自动通过：48 小时内发布者没动作，系统放款 */
function autoWitness(log: (m: string) => void) {
  const rows = db.prepare(
    `SELECT * FROM tasks WHERE status = 'submitted' AND witness_deadline IS NOT NULL AND witness_deadline <= ?`,
  ).all(nowIso()) as any[]
  for (const t of rows) {
    db.exec('BEGIN IMMEDIATE')
    try {
      settleTask(t.publisher_id, t.accepted_by, Number(t.reward_grains), t.id)
      db.prepare(`UPDATE tasks SET status = 'completed', finished_at = ?, updated_at = ? WHERE id = ? AND status = 'submitted'`)
        .run(nowIso(), nowIso(), t.id)
      db.prepare(`UPDATE escrows SET status = 'released', closed_at = ? WHERE task_id = ?`).run(nowIso(), t.id)
      event(t.id, null, 'auto_witnessed', { reason: 'witness_timeout' })
      db.exec('COMMIT')
      notify(t.accepted_by, 'auto_witnessed', '超时自动通过', `「${t.title}」+${t.reward_grains} 稻米`, { type: 'task', id: t.id })
      log(`[auto-witness] ${t.id}`)
    } catch (e) {
      db.exec('ROLLBACK')
      log(`[auto-witness] failed ${t.id}: ${String((e as any)?.message)}`)
    }
  }
}

/** 权益 7 天未核销视为自动核销 */
function autoRedeem(log: (m: string) => void) {
  const rows = db.prepare(
    `SELECT rd.*, r.provider_id FROM redemptions rd JOIN rights r ON r.id = rd.right_id
      WHERE rd.status = 'paid' AND rd.expires_at <= ?`,
  ).all(nowIso()) as any[]
  for (const r of rows) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const upd = db.prepare(
        `UPDATE redemptions SET status = 'redeemed', redeemed_at = ?, redeemed_by = 'auto' WHERE id = ? AND status = 'paid'`,
      ).run(nowIso(), r.id)
      if (Number(upd.changes) > 0) {
        settleRedemption(r.user_id, r.provider_id, Number(r.pay_grains), r.id)
        db.exec('COMMIT')
        log(`[auto-redeem] ${r.id}`)
      } else {
        db.exec('ROLLBACK')
      }
    } catch (e) { db.exec('ROLLBACK'); log(`auto-redeem failed ${r.id}`) }
  }
}

/** 充值查单恢复 */
async function reconcilePayments(log: (m: string) => void) {
  const rows = db.prepare(
    `SELECT id, user_id FROM payment_attempts
      WHERE status = 'pending' AND credited_at IS NULL AND rice_payment_id IS NOT NULL
        AND created_at >= datetime('now', '-1 day') LIMIT 20`,
  ).all() as any[]
  if (!rows.length) return
  const { reconcileRecharge } = await import('./routes/wallet.ts')
  for (const a of rows) {
    const r = await reconcileRecharge(a.id, a.user_id)
    if (r.state !== 'pending') log(`[reconcile] ${a.id} -> ${r.state}`)
  }
}

export function startJobs(log: (m: string) => void = () => {}) {
  const tick = async () => {
    try { autoWitness(log) } catch (e) { log(`autoWitness error ${String(e)}`) }
    try { autoRedeem(log) } catch (e) { log(`autoRedeem error ${String(e)}`) }
    try { await reconcilePayments(log) } catch (e) { log(`reconcile error ${String(e)}`) }
  }
  const timer = setInterval(tick, 60_000)
  timer.unref?.()
  void tick()
  return () => clearInterval(timer)
}
