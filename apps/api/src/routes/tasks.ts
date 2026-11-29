import type { FastifyInstance } from 'fastify'
import { config } from '../config.ts'
import { db, nowIso, uid } from '../db.ts'
import { isCanonicalAmount } from '../shared.ts'
import { balance, freezeForTask, refundTask, settleTask } from '../ledger.ts'
import { notify } from '../notify.ts'
import { currentUser, type SessionUser } from '../session.ts'

const fail = (reply: any, status: number, code: string, message: string) =>
  reply.code(status).send({ ok: false, error: { code, message } })

const briefUser = (r: any) => r && ({
  id: r.id, handle: r.handle, nickname: r.nickname ?? r.handle,
  trustScore: r.trust_score ?? null, trustLevel: r.trust_level ?? null,
  badge: r.badge ?? null, area: r.area ?? null,
})

export function event(taskId: string, actorId: string | null, kind: string, payload?: any) {
  db.prepare('INSERT INTO task_events (id, task_id, actor_id, kind, payload_json, created_at) VALUES (?,?,?,?,?,?)')
    .run(uid('tev'), taskId, actorId, kind, payload ? JSON.stringify(payload) : null, nowIso())
}

export function taskView(task: any, viewer: SessionUser | null) {
  const publisher = db.prepare('SELECT * FROM users WHERE id = ?').get(task.publisher_id) as any
  const worker = task.accepted_by
    ? (db.prepare('SELECT * FROM users WHERE id = ?').get(task.accepted_by) as any) : null
  const apps = db.prepare(
    `SELECT a.*, u.handle, u.nickname, u.trust_score, u.trust_level, u.badge, u.area, u.skills_json
       FROM applications a JOIN users u ON u.id = a.applicant_id
      WHERE a.task_id = ? ORDER BY a.created_at`,
  ).all(task.id) as any[]
  const lastSub = db.prepare('SELECT * FROM submissions WHERE task_id = ? ORDER BY seq DESC LIMIT 1')
    .get(task.id) as any
  const escrow = db.prepare('SELECT * FROM escrows WHERE task_id = ?').get(task.id) as any

  return {
    id: task.id,
    title: task.title,
    description: task.description,
    skills: JSON.parse(task.skills_json || '[]'),
    startAt: task.start_at, endAt: task.end_at,
    area: task.area, address: task.address,
    rewardGrains: task.reward_grains,
    status: task.status,
    rejectCount: task.reject_count,
    createdAt: task.created_at,
    submittedAt: task.submitted_at,
    witnessDeadline: task.witness_deadline,
    finishedAt: task.finished_at,
    publisher: briefUser(publisher),
    worker: briefUser(worker),
    escrowStatus: escrow?.status ?? null,
    applicationCount: apps.length,
    myApplication: viewer ? (apps.find((a) => a.applicant_id === viewer.id) ?? null) : null,
    canApply: !!viewer && task.status === 'open' && task.publisher_id !== viewer.id
      && !apps.some((a) => a.applicant_id === viewer.id),
    isPublisher: !!viewer && task.publisher_id === viewer.id,
    isWorker: !!viewer && task.accepted_by === viewer.id,
    applications: viewer && task.publisher_id === viewer.id
      ? apps.map((a) => ({
          id: a.id, status: a.status, message: a.message, createdAt: a.created_at,
          user: {
            ...briefUser(a), skills: JSON.parse(a.skills_json || '[]'),
            skillHit: hitRate(JSON.parse(task.skills_json || '[]'), JSON.parse(a.skills_json || '[]')),
          },
        }))
      : undefined,
    latestSubmission: lastSub ? {
      id: lastSub.id, note: lastSub.note, photos: JSON.parse(lastSub.photos_json || '[]'),
      photoHash: lastSub.photo_hash, seq: lastSub.seq, createdAt: lastSub.created_at,
    } : null,
  }
}

function hitRate(need: string[], have: string[]) {
  if (!need.length) return 1
  return need.filter((s) => have.includes(s)).length / need.length
}

function recommendScore(task: any, me: any) {
  const need = JSON.parse(task.skills_json || '[]') as string[]
  const mine = JSON.parse(me?.skills_json || '[]') as string[]
  const skill = hitRate(need, mine)
  const area = !task.area ? 0.6 : (me?.area && task.area === me.area ? 1 : 0.25)
  const time = task.start_at && task.end_at ? 1 : 0.5
  const trust = task.publisher_trust ? Math.min(1, Number(task.publisher_trust) / 100) : 0.5
  return Number((0.4 * area + 0.3 * skill + 0.2 * time + 0.1 * trust).toFixed(4))
}

export async function taskRoutes(app: FastifyInstance) {
  /* 列表 / 推荐 */
  app.get('/api/tasks', async (req) => {
    const me = currentUser(req)
    const q = req.query as any
    const scope = String(q.scope ?? 'open')
    let rows: any[] = []

    const base = `SELECT t.*, u.trust_score AS publisher_trust FROM tasks t
                    JOIN users u ON u.id = t.publisher_id`

    if (scope === 'open') {
      rows = db.prepare(`${base} WHERE t.status = 'open' ORDER BY t.created_at DESC LIMIT 200`).all() as any[]
    } else if (scope === 'mine') {
      if (!me) return { ok: true, data: [] }
      rows = db.prepare(`${base} WHERE t.accepted_by = ? ORDER BY t.created_at DESC LIMIT 100`).all(me.id) as any[]
    } else if (scope === 'published') {
      if (!me) return { ok: true, data: [] }
      rows = db.prepare(`${base} WHERE t.publisher_id = ? ORDER BY t.created_at DESC LIMIT 100`).all(me.id) as any[]
    } else {
      rows = db.prepare(`${base} ORDER BY t.created_at DESC LIMIT 100`).all() as any[]
    }

    if (q.status) rows = rows.filter((r) => r.status === String(q.status))
    if (q.skill) rows = rows.filter((r) => JSON.parse(r.skills_json || '[]').includes(String(q.skill)))

    const ranked = rows
      .map((r) => ({ ...taskView(r, me), matchScore: recommendScore(r, me) }))
      .sort((a, b) => b.matchScore - a.matchScore)
      .slice(0, 20)

    return { ok: true, data: ranked }
  })

  /* 发布 */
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
    const amount = Number(reward)
    if (amount <= 0) return fail(reply, 422, 'INVALID_INPUT', '稻米必须大于 0')
    if (balance(me.id).available < amount) {
      return fail(reply, 422, 'INSUFFICIENT_RICE', `可用稻米不足：需要 ${amount}，当前 ${balance(me.id).available}`)
    }

    const skills = Array.isArray(b.skills) ? b.skills.filter((s: any) => typeof s === 'string').slice(0, 6) : []
    const tid = uid('task')
    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare(
        `INSERT INTO tasks (id, publisher_id, title, description, skills_json, start_at, end_at,
           area, address, reward_grains, status, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?, 'open', ?, ?)`,
      ).run(tid, me.id, title, description, JSON.stringify(skills),
        b.startAt ? String(b.startAt) : null, b.endAt ? String(b.endAt) : null,
        b.area ? String(b.area).slice(0, 40) : (me.area ?? null),
        b.address ? String(b.address).slice(0, 80) : null,
        reward, nowIso(), nowIso())
      freezeForTask(me.id, amount, tid)
      db.prepare('INSERT INTO escrows (id, task_id, payer_id, amount, status, created_at) VALUES (?,?,?,?,?,?)')
        .run(uid('esc'), tid, me.id, reward, 'held', nowIso())
      event(tid, me.id, 'created', { reward })
      db.exec('COMMIT')
    } catch (e) {
      db.exec('ROLLBACK'); throw e
    }
    const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(tid)
    return reply.code(201).send({ ok: true, data: taskView(row, me) })
  })

  /* 详情 */
  app.get('/api/tasks/:id', async (req, reply) => {
    const me = currentUser(req)
    const { id } = req.params as { id: string }
    const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as any
    if (!row) return fail(reply, 404, 'NOT_FOUND', '任务不存在')
    return { ok: true, data: taskView(row, me) }
  })

  /* 申请接单 */
  app.post('/api/tasks/:id/apply', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const { id } = req.params as { id: string }
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as any
    if (!task) return fail(reply, 404, 'NOT_FOUND', '任务不存在')
    if (task.publisher_id === me.id) return fail(reply, 403, 'SELF_APPLY', '不能接自己发布的任务')
    if (task.status !== 'open') return fail(reply, 409, 'TASK_NOT_OPEN', '该任务已不在招募中')
    const exists = db.prepare('SELECT id FROM applications WHERE task_id = ? AND applicant_id = ?').get(id, me.id)
    if (exists) return fail(reply, 409, 'ALREADY_APPLIED', '你已经申请过了')

    db.prepare('INSERT INTO applications (id, task_id, applicant_id, message, status, created_at) VALUES (?,?,?,?,?,?)')
      .run(uid('app'), id, me.id, String((req.body as any)?.message ?? '').slice(0, 200), 'pending', nowIso())
    event(id, me.id, 'applied')
    notify(task.publisher_id, 'application', '有人申请你的任务', `${me.nickname ?? me.handle} 申请了「${task.title}」`, { type: 'task', id })
    return { ok: true, data: { applied: true } }
  })

  /* 确认接单人 */
  app.post('/api/tasks/:id/select', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const { id } = req.params as { id: string }
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as any
    if (!task) return fail(reply, 404, 'NOT_FOUND', '任务不存在')
    if (task.publisher_id !== me.id) return fail(reply, 403, 'FORBIDDEN', '只有发布者可以选人')
    if (task.status !== 'open') return fail(reply, 409, 'TASK_NOT_OPEN', '该任务已不在招募中')

    const appId = String((req.body as any)?.applicationId ?? '')
    const application = db.prepare('SELECT * FROM applications WHERE id = ? AND task_id = ?').get(appId, id) as any
    if (!application) return fail(reply, 404, 'NOT_FOUND', '申请不存在')
    if (application.applicant_id === task.publisher_id) return fail(reply, 403, 'SELF_APPLY', '不能接自己的任务')

    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare(`UPDATE applications SET status = 'selected' WHERE id = ?`).run(appId)
      db.prepare(`UPDATE applications SET status = 'rejected' WHERE task_id = ? AND id != ? AND status = 'pending'`)
        .run(id, appId)
      db.prepare(`UPDATE tasks SET status = 'in_progress', accepted_by = ?, accepted_at = ?, updated_at = ? WHERE id = ?`)
        .run(application.applicant_id, nowIso(), nowIso(), id)
      event(id, me.id, 'selected', { workerId: application.applicant_id })
      db.exec('COMMIT')
    } catch (e) { db.exec('ROLLBACK'); throw e }

    notify(application.applicant_id, 'selected', '你被选中了', `「${task.title}」由你接单，请在截止前提交成果`, { type: 'task', id })
    const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id)
    return { ok: true, data: taskView(row, me) }
  })

  /* 提交成果 */
  app.post('/api/tasks/:id/submit', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const { id } = req.params as { id: string }
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as any
    if (!task) return fail(reply, 404, 'NOT_FOUND', '任务不存在')
    if (task.accepted_by !== me.id) return fail(reply, 403, 'FORBIDDEN', '只有接单者可以提交')
    if (!['in_progress', 'submitted'].includes(task.status)) return fail(reply, 409, 'TASK_NOT_SUBMITTABLE', '当前状态不能提交')

    const b = (req.body ?? {}) as any
    const note = String(b.note ?? '').trim()
    const photos = Array.isArray(b.photos) ? b.photos.filter((p: any) => typeof p === 'string').slice(0, 9) : []
    if (note.length < 10) return fail(reply, 422, 'INVALID_INPUT', '说明至少 10 字')
    if (photos.length < 1) return fail(reply, 422, 'INVALID_INPUT', '至少上传 1 张照片')

    const seq = ((db.prepare('SELECT COUNT(*) AS n FROM submissions WHERE task_id = ?').get(id) as any).n ?? 0) + 1
    const hashes = photos.map((p) => db.prepare('SELECT sha256 FROM uploads WHERE url = ?').get(p) as any)
    const missing = hashes.findIndex((h) => !h?.sha256 ?? false)
    const fileHashes = photos.map((p, i) => (hashes[i]?.sha256 as string) ?? `unhashed:${p}`)

    const deadline = new Date(Date.now() + config.rules.witnessWindowMs).toISOString()
    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare(
        `INSERT INTO submissions (id, task_id, user_id, note, photos_json, photo_hash, seq, created_at)
         VALUES (?,?,?,?,?,?,?,?)`,
      ).run(uid('sub'), id, me.id, note, JSON.stringify(photos), fileHashes.join(','), seq, nowIso())
      db.prepare(`UPDATE tasks SET status = 'submitted', submitted_at = ?, witness_deadline = ?, updated_at = ? WHERE id = ?`)
        .run(nowIso(), deadline, nowIso(), id)
      event(id, me.id, 'submitted', { seq, photos: photos.length })
      db.exec('COMMIT')
    } catch (e) { db.exec('ROLLBACK'); throw e }

    void missing
    notify(task.publisher_id, 'submitted', '收到成果，请见证', `「${task.title}」已提交，48 小时内见证`, { type: 'task', id })
    const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id)
    return { ok: true, data: taskView(row, me) }
  })

  /* 见证 */
  app.post('/api/tasks/:id/witness', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const { id } = req.params as { id: string }
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as any
    if (!task) return fail(reply, 404, 'NOT_FOUND', '任务不存在')
    if (task.publisher_id !== me.id) return fail(reply, 403, 'FORBIDDEN', '只有发布者可以见证')
    if (task.status !== 'submitted') return fail(reply, 409, 'TASK_NOT_SUBMITTED', '当前没有待见证的成果')

    const b = (req.body ?? {}) as any
    const decision = String(b.decision ?? '')
    const amount = Number(task.reward_grains)

    if (decision === 'pass') {
      db.exec('BEGIN IMMEDIATE')
      try {
        settleTask(me.id, task.accepted_by, amount, id)
        db.prepare(`UPDATE tasks SET status = 'completed', finished_at = ?, updated_at = ? WHERE id = ?`)
          .run(nowIso(), nowIso(), id)
        db.prepare(`UPDATE escrows SET status = 'released', closed_at = ? WHERE task_id = ?`).run(nowIso(), id)
        event(id, me.id, 'witnessed', { amount })
        db.exec('COMMIT')
      } catch (e) { db.exec('ROLLBACK'); throw e }
      notify(task.accepted_by, 'witnessed', '见证通过，稻米到账', `「${task.title}」+${amount} 稻米`, { type: 'task', id })
    } else if (decision === 'reject') {
      const reason = String(b.reason ?? '').trim()
      if (reason.length < 4) return fail(reply, 422, 'INVALID_INPUT', '驳回需要填写理由')
      db.exec('BEGIN IMMEDIATE')
      try {
        db.prepare(`UPDATE tasks SET status = 'in_progress', reject_count = reject_count + 1, updated_at = ? WHERE id = ?`)
          .run(nowIso(), id)
        event(id, me.id, 'rejected', { reason, count: task.reject_count + 1 })
        db.exec('COMMIT')
      } catch (e) { db.exec('ROLLBACK'); throw e }
      notify(task.accepted_by, 'rejected', '成果被驳回', reason, { type: 'task', id })
    } else {
      return fail(reply, 422, 'INVALID_INPUT', 'decision 必须是 pass 或 reject')
    }

    const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id)
    return { ok: true, data: taskView(row, me) }
  })

  /* 取消（仅待匹配） */
  app.post('/api/tasks/:id/cancel', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const { id } = req.params as { id: string }
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as any
    if (!task) return fail(reply, 404, 'NOT_FOUND', '任务不存在')
    if (task.publisher_id !== me.id) return fail(reply, 403, 'FORBIDDEN', '只有发布者可以取消')
    if (task.status !== 'open') return fail(reply, 409, 'TASK_NOT_CANCELLABLE', '只有待匹配状态可以取消')

    db.exec('BEGIN IMMEDIATE')
    try {
      refundTask(me.id, Number(task.reward_grains), id)
      db.prepare(`UPDATE tasks SET status = 'cancelled', updated_at = ? WHERE id = ?`).run(nowIso(), id)
      db.prepare(`UPDATE escrows SET status = 'refunded', closed_at = ? WHERE task_id = ?`).run(nowIso(), id)
      event(id, me.id, 'cancelled')
      db.exec('COMMIT')
    } catch (e) { db.exec('ROLLBACK'); throw e }
    const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id)
    return { ok: true, data: taskView(row, me) }
  })

  /* 发起纠纷（被驳回 2 次后） */
  app.post('/api/tasks/:id/dispute', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const { id } = req.params as { id: string }
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as any
    if (!task) return fail(reply, 404, 'NOT_FOUND', '任务不存在')
    if (task.accepted_by !== me.id) return fail(reply, 403, 'FORBIDDEN', '只有接单者可以发起纠纷')
    if (task.reject_count < config.rules.maxRejects) {
      return fail(reply, 409, 'NOT_ENOUGH_REJECTS', `被驳回 ${config.rules.maxRejects} 次后才能发起纠纷`)
    }
    const reason = String((req.body as any)?.reason ?? '').trim()
    if (reason.length < 10) return fail(reply, 422, 'INVALID_INPUT', '请说明纠纷理由（至少 10 字）')

    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare('INSERT INTO disputes (id, task_id, opener_id, reason, status, created_at) VALUES (?,?,?,?,?,?)')
        .run(uid('dsp'), id, me.id, reason, 'open', nowIso())
      db.prepare(`UPDATE tasks SET status = 'disputed', updated_at = ? WHERE id = ?`).run(nowIso(), id)
      event(id, me.id, 'disputed', { reason })
      db.exec('COMMIT')
    } catch (e) { db.exec('ROLLBACK'); throw e }
    notify(task.publisher_id, 'disputed', '任务进入纠纷', '平台会在 3 个工作日内裁定', { type: 'task', id })
    const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id)
    return { ok: true, data: taskView(row, me) }
  })

  /* 全链路追踪 */
  app.get('/api/tasks/:id/trace', async (req, reply) => {
    const me = currentUser(req)
    const { id } = req.params as { id: string }
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as any
    if (!task) return fail(reply, 404, 'NOT_FOUND', '任务不存在')
    const isParty = me && (task.publisher_id === me.id || task.accepted_by === me.id)
    if (!isParty && !me?.is_admin) return fail(reply, 403, 'FORBIDDEN', '无权查看')
    const events = db.prepare('SELECT * FROM task_events WHERE task_id = ? ORDER BY created_at').all(id) as any[]
    const entries = db.prepare(`SELECT * FROM rice_entries WHERE ref_type = 'task' AND ref_id = ? ORDER BY created_at`).all(id) as any[]
    const submissions = db.prepare('SELECT * FROM submissions WHERE task_id = ? ORDER BY seq').all(id) as any[]
    return {
      ok: true,
      data: {
        events: events.map((e) => ({ ...e, payload: e.payload_json ? JSON.parse(e.payload_json) : null })),
        entries: entries.map((e) => ({
          kind: e.kind, userId: e.user_id, available: e.available_delta, frozen: e.frozen_delta, at: e.created_at,
        })),
        submissions: submissions.map((s) => ({
          seq: s.seq, note: s.note, photos: JSON.parse(s.photos_json || '[]'), hash: s.photo_hash, at: s.created_at,
        })),
      },
    }
  })
}
