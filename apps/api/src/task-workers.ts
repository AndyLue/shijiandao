import { db, nowIso, tx, uid } from './db.ts'
import { createRecord } from './routes/records.ts'

/**
 * 多人任务：一个任务可以有多个人一起做，赏金在人数满时锁定并平均分配。
 * 平台不经手稻米：每个人仍然用自己的收款应用收款，所以每个参与者都要绑定收款应用。
 */

export type WorkerRow = {
  task_id: string
  user_id: string
  share: string | null
  joined_at: string
  submitted_at: string | null
  accepted_at: string | null
}

export class WorkError extends Error {
  status: number
  code: string
  constructor(status: number, code: string, message?: string) {
    super(message ?? code)
    this.status = status
    this.code = code
  }
}

/** 老任务没有 task_workers 行时，用 accepted_by 合成一个单人参与者，保证旧数据可用 */
export function workersOf(task: any): WorkerRow[] {
  const rows = db.prepare('SELECT * FROM task_workers WHERE task_id = ? ORDER BY joined_at, user_id').all(task.id) as WorkerRow[]
  if (rows.length) return rows
  if (task.accepted_by) {
    return [{
      task_id: task.id, user_id: task.accepted_by, share: task.reward_grains,
      joined_at: task.accepted_at ?? task.created_at, submitted_at: task.submitted_at ?? null, accepted_at: null,
    }]
  }
  return []
}

/** 平均分配：整数稻米，余数给先接单的人（10 人 3 份 = 4/3/3） */
export function splitShares(total: string, n: number): string[] {
  if (!Number.isInteger(n) || n < 1) throw new WorkError(422, 'INVALID_SLOTS', '人数不合法')
  const amount = Number(total)
  if (!Number.isFinite(amount) || amount < 1) throw new WorkError(422, 'INVALID_AMOUNT', '赏金不合法')
  const base = Math.floor(amount / n)
  const remainder = amount - base * n
  return Array.from({ length: n }, (_, i) => String(base + (i < remainder ? 1 : 0)))
}

function lockShares(task: any) {
  const ordered = db.prepare('SELECT user_id FROM task_workers WHERE task_id = ? ORDER BY joined_at, user_id').all(task.id) as { user_id: string }[]
  if (!ordered.length) return
  const shares = splitShares(task.reward_grains, ordered.length)
  ordered.forEach((row, i) => {
    db.prepare('UPDATE task_workers SET share = ? WHERE task_id = ? AND user_id = ?').run(shares[i], task.id, row.user_id)
  })
}

export function joinTask(taskId: string, userId: string) {
  return tx(() => {
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as any
    if (!task) throw new WorkError(404, 'NOT_FOUND', '不存在')
    if ((task.kind ?? 'task') !== 'task') throw new WorkError(409, 'NOT_A_TASK', '这不是任务')
    if (task.publisher_id === userId) throw new WorkError(403, 'SELF_CLAIM', '不能接自己发布的任务')
    if (!['open', 'in_progress'].includes(task.status)) throw new WorkError(409, 'ALREADY_TAKEN', '这个任务已经不能接了')
    const existing = db.prepare('SELECT 1 FROM task_workers WHERE task_id = ? AND user_id = ?').get(taskId, userId)
    if (existing) throw new WorkError(409, 'ALREADY_JOINED', '你已经在做这个任务')
    const slots = Math.max(1, Number(task.slots) || 1)
    const count = (db.prepare('SELECT COUNT(*) AS n FROM task_workers WHERE task_id = ?').get(taskId) as any).n ?? 0
    if (count >= slots) throw new WorkError(409, 'TASK_FULL', '名额已满')
    const stamp = nowIso()
    db.prepare('INSERT INTO task_workers (task_id, user_id, joined_at) VALUES (?,?,?)').run(taskId, userId, stamp)
    const joined = count + 1
    if (joined >= slots) {
      lockShares(task)
      const first = db.prepare('SELECT user_id FROM task_workers WHERE task_id = ? ORDER BY joined_at, user_id LIMIT 1').get(taskId) as any
      db.prepare(`UPDATE tasks SET status='in_progress', accepted_by=COALESCE(accepted_by, ?), accepted_at=COALESCE(accepted_at, ?), updated_at=?
        WHERE id=? AND status IN ('open','in_progress')`).run(first?.user_id ?? userId, stamp, stamp, taskId)
    }
    return { joined, slots, full: joined >= slots }
  })
}

export function leaveTask(taskId: string, userId: string) {
  return tx(() => {
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as any
    if (!task) throw new WorkError(404, 'NOT_FOUND', '不存在')
    const worker = db.prepare('SELECT * FROM task_workers WHERE task_id = ? AND user_id = ?').get(taskId, userId) as any
    if (!worker) throw new WorkError(403, 'NOT_WORKER', '你没有接这个任务')
    if (task.status === 'submitted' || task.status === 'awaiting_payment' || task.status === 'completed') {
      throw new WorkError(409, 'TOO_LATE', '已经提交或结算，不能退出')
    }
    db.prepare('DELETE FROM task_workers WHERE task_id = ? AND user_id = ?').run(taskId, userId)
    const left = (db.prepare('SELECT COUNT(*) AS n FROM task_workers WHERE task_id = ?').get(taskId) as any).n ?? 0
    const stamp = nowIso()
    if (!left) {
      db.prepare(`UPDATE tasks SET status='open', accepted_by=NULL, accepted_at=NULL, updated_at=? WHERE id=? AND status IN ('open','in_progress')`).run(stamp, taskId)
    } else {
      db.prepare('UPDATE task_workers SET share = NULL WHERE task_id = ?').run(taskId)
      db.prepare(`UPDATE tasks SET status='in_progress', updated_at=? WHERE id=? AND status IN ('open','in_progress')`).run(stamp, taskId)
    }
    return { left }
  })
}

export function removeWorker(taskId: string, actorId: string, userId: string) {
  return tx(() => {
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as any
    if (!task) throw new WorkError(404, 'NOT_FOUND', '不存在')
    if (task.publisher_id !== actorId) throw new WorkError(403, 'FORBIDDEN', '只有发布者可以移出')
    if (!['open', 'in_progress', 'submitted'].includes(task.status)) throw new WorkError(409, 'TOO_LATE', '已经进入结算，不能移出')
    const worker = db.prepare('SELECT * FROM task_workers WHERE task_id = ? AND user_id = ?').get(taskId, userId) as any
    if (!worker) throw new WorkError(404, 'NOT_WORKER', '这个人不在任务里')
    if (worker.submitted_at && task.status === 'submitted') throw new WorkError(409, 'TOO_LATE', '对方已提交，请先驳回再移出')
    db.prepare('DELETE FROM task_workers WHERE task_id = ? AND user_id = ?').run(taskId, userId)
    const left = (db.prepare('SELECT COUNT(*) AS n FROM task_workers WHERE task_id = ?').get(taskId) as any).n ?? 0
    const stamp = nowIso()
    db.prepare('UPDATE task_workers SET share = NULL WHERE task_id = ?').run(taskId)
    if (!left) db.prepare(`UPDATE tasks SET status='open', accepted_by=NULL, accepted_at=NULL, submitted_at=NULL, updated_at=? WHERE id=?`).run(stamp, taskId)
    else db.prepare(`UPDATE tasks SET status='in_progress', submitted_at=NULL, updated_at=? WHERE id=?`).run(stamp, taskId)
    return { left }
  })
}

export function submitWork(taskId: string, userId: string, input: { note: string; photos: string[]; hashes: string }) {
  return tx(() => {
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as any
    if (!task) throw new WorkError(404, 'NOT_FOUND', '不存在')
    if (!['in_progress', 'submitted'].includes(task.status)) throw new WorkError(409, 'TASK_NOT_SUBMITTABLE', '当前状态不能提交')
    let worker = db.prepare('SELECT * FROM task_workers WHERE task_id = ? AND user_id = ?').get(taskId, userId) as any
    // 老任务只有 accepted_by、没有 task_workers 行：先补一行，避免老数据无法提交
    if (!worker && task.accepted_by === userId) {
      db.prepare('INSERT INTO task_workers (task_id, user_id, joined_at) VALUES (?,?,?)').run(taskId, userId, task.accepted_at ?? nowIso())
      worker = db.prepare('SELECT * FROM task_workers WHERE task_id = ? AND user_id = ?').get(taskId, userId) as any
    }
    if (!worker) throw new WorkError(403, 'NOT_WORKER', '只有参与的人能提交')
    if (worker.submitted_at) throw new WorkError(409, 'ALREADY_SUBMITTED', '你已经提交过了')
    const seq = ((db.prepare('SELECT COUNT(*) AS n FROM submissions WHERE task_id = ?').get(taskId) as any).n ?? 0) + 1
    db.prepare('INSERT INTO submissions (id, task_id, user_id, note, photos_json, photo_hash, seq, created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(uid('sub'), taskId, userId, input.note, JSON.stringify(input.photos), input.hashes, seq, nowIso())
    const stamp = nowIso()
    db.prepare('UPDATE task_workers SET submitted_at = ? WHERE task_id = ? AND user_id = ?').run(stamp, taskId, userId)
    const pending = (db.prepare('SELECT COUNT(*) AS n FROM task_workers WHERE task_id = ? AND submitted_at IS NULL').get(taskId) as any).n ?? 0
    if (pending === 0) db.prepare(`UPDATE tasks SET status='submitted', submitted_at=?, updated_at=? WHERE id=?`).run(stamp, stamp, taskId)
    return { seq, pending, allSubmitted: pending === 0 }
  })
}

/** 验收通过：每个参与者各生成一笔待付款，收款人是本人；金额是已锁定的份额 */
export function acceptTaskMulti(taskId: string, actorId: string, via?: string) {
  return tx(() => {
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as any
    if (!task || task.publisher_id !== actorId || task.status !== 'submitted' || (task.kind ?? 'task') !== 'task') return null
    // 老任务只有 accepted_by：补一条参与者记录再走多人流程
    if (task.accepted_by && !db.prepare('SELECT 1 FROM task_workers WHERE task_id = ?').get(taskId)) {
      db.prepare('INSERT INTO task_workers (task_id, user_id, share, joined_at, submitted_at) VALUES (?,?,?,?,?)')
        .run(taskId, task.accepted_by, task.reward_grains, task.accepted_at ?? task.created_at, task.submitted_at ?? nowIso())
    }
    const workers = db.prepare('SELECT * FROM task_workers WHERE task_id = ? ORDER BY joined_at, user_id').all(taskId) as any[]
    if (!workers.length) return null
    if (workers.some((w) => !w.submitted_at)) return null
    if (workers.some((w) => !w.share)) lockShares(task)
    const fresh = db.prepare('SELECT * FROM task_workers WHERE task_id = ? ORDER BY joined_at, user_id').all(taskId) as any[]
    const total = fresh.reduce((n, w) => n + Number(w.share || 0), 0)
    if (String(total) !== String(Number(task.reward_grains))) throw new Error('share total mismatch')

    const stamp = nowIso()
    const paymentIds: string[] = []
    for (const worker of fresh) {
      const pid = uid('pay')
      db.prepare(`INSERT INTO payments (id,user_id,kind,payee_user_id,amount,payload_json,external_order_id,status,expires_at,created_at)
        VALUES (?,?,'task',?,?,?,?,'pending',?,?)`).run(pid, actorId, worker.user_id, worker.share,
          JSON.stringify({ taskId, workerId: worker.user_id, share: worker.share, credentialLock: true }),
          pid, new Date(Date.now() + 30 * 60 * 1000).toISOString(), stamp)
      paymentIds.push(pid)
    }
    const changed = db.prepare(`UPDATE tasks SET status='awaiting_payment', payment_id=?, updated_at=? WHERE id=? AND status='submitted'`)
      .run(paymentIds[0], stamp, taskId)
    if (!Number(changed.changes)) throw new Error('task acceptance conflict')

    ensureTaskRecords(task, fresh.map((w) => w.user_id))
    db.prepare('INSERT INTO task_events (id,task_id,actor_id,kind,payload_json,created_at) VALUES (?,?,?,?,?,?)')
      .run(uid('tev'), taskId, actorId, 'witnessed', JSON.stringify({ paymentIds, workers: fresh.length, ...(via ? { via } : {}) }), stamp)
    return { paymentIds, total: task.reward_grains, workers: fresh.length }
  })
}

/** 实践记录：每个参与者一条，发布者一条；金额等真实到账后再补 */
export function ensureTaskRecords(task: any, workerIds: string[]) {
  for (const userId of workerIds) {
    const existing = db.prepare(`SELECT id FROM records WHERE ref_type='task' AND ref_id=? AND user_id=? AND source='system' LIMIT 1`).get(task.id, userId)
    if (!existing) createRecord({
      userId,
      counterpartyId: task.publisher_id,
      note: `完成了「${task.title}」，成果已通过验收。`,
      place: task.area ?? null,
      refType: 'task', refId: task.id, title: task.title, source: 'system',
    })
  }
  const existing = db.prepare(`SELECT id FROM records WHERE ref_type='task' AND ref_id=? AND user_id=? AND source='system' LIMIT 1`).get(task.id, task.publisher_id)
  if (!existing) createRecord({
    userId: task.publisher_id,
    counterpartyId: workerIds[0] ?? null,
    note: `验收通过了「${task.title}」的成果。`,
    place: task.area ?? null,
    refType: 'task', refId: task.id, title: task.title, source: 'system',
  })
}

/** 发布者驳回：所有人重新提交 */
export function rejectWorkers(taskId: string) {
  const stamp = nowIso()
  db.prepare('UPDATE task_workers SET submitted_at = NULL WHERE task_id = ?').run(taskId)
  db.prepare('UPDATE tasks SET status = ? WHERE id = ?').run('in_progress', taskId)
  return stamp
}

/** 单个参与者付款到账：标记本人已结算；全部到账才算任务完成 */
export function settleWorkerPayment(taskId: string, workerId: string, amount: string, paymentId: string) {
  const stamp = nowIso()
  const worker = db.prepare('SELECT * FROM task_workers WHERE task_id = ? AND user_id = ?').get(taskId, workerId) as any
  if (worker) {
    if (worker.share && worker.share !== amount) throw new Error('share mismatch')
    db.prepare('UPDATE task_workers SET accepted_at = COALESCE(accepted_at, ?), share = COALESCE(share, ?) WHERE task_id = ? AND user_id = ?')
      .run(stamp, amount, taskId, workerId)
  } else {
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as any
    if (!task || task.accepted_by !== workerId || task.reward_grains !== amount) throw new Error('worker mismatch')
  }
  const left = (db.prepare('SELECT COUNT(*) AS n FROM task_workers WHERE task_id = ? AND accepted_at IS NULL').get(taskId) as any).n ?? 0
  db.prepare('INSERT INTO task_events (id, task_id, actor_id, kind, payload_json, created_at) VALUES (?,?,?,?,?,?)')
    .run(uid('tev'), taskId, null, 'worker_paid', JSON.stringify({ workerId, amount, paymentId }), stamp)
  return { remaining: left, allPaid: left === 0 }
}
