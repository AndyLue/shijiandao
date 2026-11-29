import type { FastifyInstance } from 'fastify'
import { db, nowIso, uid } from '../db.ts'
import { balance, refundTask, seedRice, settleTask } from '../ledger.ts'
import { notify } from '../notify.ts'
import { currentUser } from '../session.ts'
import { event, taskView } from './tasks.ts'

const fail = (reply: any, s: number, code: string, msg: string) =>
  reply.code(s).send({ ok: false, error: { code, message: msg } })

function requireAdmin(req: any, reply: any) {
  const me = currentUser(req)
  if (!me) { fail(reply, 401, 'UNAUTHORIZED', '请先登录'); return null }
  if (!me.is_admin) { fail(reply, 403, 'FORBIDDEN', '仅运营可见'); return null }
  return me
}

export async function adminRoutes(app: FastifyInstance) {
  app.get('/api/admin/overview', async (req, reply) => {
    const me = requireAdmin(req, reply); if (!me) return
    const counts = db.prepare(`SELECT status, COUNT(*) AS n FROM tasks GROUP BY status`).all() as any[]
    const byStatus = Object.fromEntries(counts.map((c) => [c.status, c.n]))

    const sum = (sql: string, ...args: any[]) => {
      const r = db.prepare(sql).get(...args) as any
      return Number(r?.n ?? 0)
    }
    // 发行 = 从外部进入平台的稻米（种子 + 充值）；结算与兑换是内部流转，不算发行
    const issued = sum(`SELECT COALESCE(SUM(CAST(available_delta AS INTEGER)),0) AS n FROM rice_entries
                         WHERE kind IN ('seed','recharge')`)
    // 消耗 = 权益核销后实际付给提供方的稻米（冻结/转账不计）
    const spent = sum(`SELECT COALESCE(SUM(CAST(available_delta AS INTEGER)),0) AS n FROM rice_entries
                        WHERE kind = 'redeem_in'`)
    const frozen = sum(`SELECT COALESCE(SUM(CAST(frozen_delta AS INTEGER)),0) AS n FROM rice_entries`)

    const overdue = db.prepare(
      `SELECT COUNT(*) AS n FROM tasks WHERE status = 'submitted' AND witness_deadline <= ?`,
    ).get(nowIso()) as any
    const disputes = db.prepare(`SELECT COUNT(*) AS n FROM disputes WHERE status = 'open'`).get() as any

    const alerts: { level: string; text: string }[] = []
    const highReject = db.prepare(`SELECT id, title, reject_count FROM tasks WHERE reject_count >= 2 LIMIT 5`).all() as any[]
    for (const t of highReject) alerts.push({ level: 'warn', text: `「${t.title}」被驳回 ${t.reject_count} 次` })
    const bigFlow = db.prepare(
      `SELECT user_id, CAST(available_delta AS INTEGER) AS d, kind FROM rice_entries
        WHERE ABS(CAST(available_delta AS INTEGER)) >= 300 AND created_at >= ? LIMIT 5`,
    ).all(new Date(Date.now() - 24 * 3600 * 1000).toISOString()) as any[]
    for (const f of bigFlow) alerts.push({ level: 'warn', text: `大额流水 ${f.d}（${f.kind}）用户 ${f.user_id}` })
    const hotApply = db.prepare(
      `SELECT applicant_id, COUNT(*) AS n FROM applications
        WHERE created_at >= ? GROUP BY applicant_id HAVING n >= 8 LIMIT 5`,
    ).all(new Date(Date.now() - 24 * 3600 * 1000).toISOString()) as any[]
    for (const h of hotApply) alerts.push({ level: 'info', text: `用户 ${h.applicant_id} 24 小时内申请 ${h.n} 次` })

    return {
      ok: true,
      data: {
        tasks: {
          open: byStatus.open ?? 0, in_progress: byStatus.in_progress ?? 0,
          submitted: byStatus.submitted ?? 0, completed: byStatus.completed ?? 0,
          disputed: byStatus.disputed ?? 0, cancelled: byStatus.cancelled ?? 0,
          overdueWitness: Number(overdue.n ?? 0),
        },
        rice: { issued: String(issued), spent: String(spent), frozen: String(frozen), ratio: issued ? Number((spent / issued).toFixed(3)) : 0 },
        pendingDisputes: Number(disputes.n ?? 0),
        alerts,
      },
    }
  })

  app.get('/api/admin/tasks', async (req, reply) => {
    const me = requireAdmin(req, reply); if (!me) return
    const status = String((req.query as any).status ?? '')
    const rows = status
      ? db.prepare('SELECT * FROM tasks WHERE status = ? ORDER BY updated_at DESC LIMIT 100').all(status)
      : db.prepare('SELECT * FROM tasks ORDER BY updated_at DESC LIMIT 100').all()
    return { ok: true, data: (rows as any[]).map((r) => taskView(r, me)) }
  })

  app.post('/api/admin/seed', async (req, reply) => {
    const me = requireAdmin(req, reply); if (!me) return
    const b = (req.body ?? {}) as any
    const handle = String(b.handle ?? '').replace(/^@/, '').trim()
    const amount = Number(b.amount)
    if (!handle) return fail(reply, 422, 'INVALID_INPUT', '请填写账户 handle')
    if (!Number.isInteger(amount) || amount <= 0) return fail(reply, 422, 'INVALID_INPUT', '数量必须是正整数')
    const user = db.prepare('SELECT * FROM users WHERE handle = ? OR nickname = ?').get(handle, handle) as any
    if (!user) return fail(reply, 404, 'NOT_FOUND', '账户不存在（需先登录过一次）')
    const bal = seedRice(user.id, amount, me.id)
    notify(user.id, 'seed', '收到种子稻米', `+${amount} 稻米`, { type: 'user', id: user.id })
    return { ok: true, data: { handle: user.handle, amount: String(amount), balance: String(bal.available) } }
  })

  app.get('/api/admin/disputes', async (req, reply) => {
    const me = requireAdmin(req, reply); if (!me) return
    const rows = db.prepare(
      `SELECT d.*, t.title, t.reward_grains, t.publisher_id, t.accepted_by, u.nickname AS opener_name
         FROM disputes d JOIN tasks t ON t.id = d.task_id JOIN users u ON u.id = d.opener_id
        ORDER BY d.created_at DESC LIMIT 50`,
    ).all() as any[]
    return {
      ok: true,
      data: rows.map((d) => ({
        id: d.id, taskId: d.task_id, title: d.title, reason: d.reason, status: d.status,
        ruling: d.ruling, createdAt: d.created_at, rewardGrains: d.reward_grains,
        opener: { id: d.opener_id, nickname: d.opener_name },
        publisherId: d.publisher_id, workerId: d.accepted_by,
      })),
    }
  })

  app.post('/api/admin/disputes/:id/rule', async (req, reply) => {
    const me = requireAdmin(req, reply); if (!me) return
    const { id } = req.params as { id: string }
    const ruling = String((req.body as any)?.ruling ?? '')
    if (!['pay', 'refund'].includes(ruling)) return fail(reply, 422, 'INVALID_INPUT', 'ruling 只能是 pay 或 refund')

    const d = db.prepare('SELECT * FROM disputes WHERE id = ?').get(id) as any
    if (!d) return fail(reply, 404, 'NOT_FOUND', '纠纷不存在')
    if (d.status !== 'open') return fail(reply, 409, 'ALREADY_RULED', '该纠纷已裁定')
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(d.task_id) as any
    if (!task) return fail(reply, 404, 'NOT_FOUND', '任务不存在')

    const amount = Number(task.reward_grains)
    db.exec('BEGIN IMMEDIATE')
    try {
      if (ruling === 'pay') {
        settleTask(task.publisher_id, task.accepted_by, amount, task.id)
        db.prepare(`UPDATE tasks SET status = 'completed', finished_at = ?, updated_at = ? WHERE id = ?`)
          .run(nowIso(), nowIso(), task.id)
        db.prepare(`UPDATE escrows SET status = 'released', closed_at = ? WHERE task_id = ?`).run(nowIso(), task.id)
      } else {
        refundTask(task.publisher_id, amount, task.id)
        db.prepare(`UPDATE tasks SET status = 'cancelled', finished_at = ?, updated_at = ? WHERE id = ?`)
          .run(nowIso(), nowIso(), task.id)
        db.prepare(`UPDATE escrows SET status = 'refunded', closed_at = ? WHERE task_id = ?`).run(nowIso(), task.id)
      }
      db.prepare(`UPDATE disputes SET status = 'resolved', ruling = ?, ruled_by = ?, ruled_at = ? WHERE id = ?`)
        .run(ruling, me.id, nowIso(), id)
      event(task.id, me.id, 'ruled', { ruling })
      db.exec('COMMIT')
    } catch (e) { db.exec('ROLLBACK'); throw e }

    notify(task.publisher_id, 'ruled', '纠纷已裁定', ruling === 'pay' ? '稻米已发给接单者' : '稻米已退回给你', { type: 'task', id: task.id })
    if (task.accepted_by) {
      notify(task.accepted_by, 'ruled', '纠纷已裁定', ruling === 'pay' ? '稻米已发放给你' : '稻米已退回发布者', { type: 'task', id: task.id })
    }
    return { ok: true, data: { ruling, taskStatus: ruling === 'pay' ? 'completed' : 'cancelled' } }
  })

  app.get('/api/admin/users/:handle', async (req, reply) => {
    const me = requireAdmin(req, reply); if (!me) return
    const { handle } = req.params as { handle: string }
    const u = db.prepare('SELECT * FROM users WHERE handle = ?').get(handle) as any
    if (!u) return fail(reply, 404, 'NOT_FOUND', '用户不存在')
    return { ok: true, data: { id: u.id, handle: u.handle, nickname: u.nickname, balance: balance(u.id) } }
  })
}
