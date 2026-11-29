import type { FastifyInstance } from 'fastify'
import { config } from '../config.ts'
import { db, nowIso, redeemCode, uid } from '../db.ts'
import { balance, freezeForRedemption, refundRedemption, settleRedemption } from '../ledger.ts'
import { notify } from '../notify.ts'
import { currentUser } from '../session.ts'
import { isCanonicalAmount } from '../shared.ts'

const fail = (reply: any, s: number, code: string, msg: string) =>
  reply.code(s).send({ ok: false, error: { code, message: msg } })

const view = (r: any) => ({
  id: r.id, title: r.title, type: r.type, priceGrains: r.price_grains,
  validUntil: r.valid_until, usageNote: r.usage_note, location: r.location,
  status: r.status, createdAt: r.created_at,
  provider: { id: r.provider_id, nickname: r.nickname ?? r.handle, handle: r.handle, trustScore: r.trust_score ?? null },
})

const SELECT = `SELECT r.*, u.nickname, u.handle, u.trust_score FROM rights r JOIN users u ON u.id = r.provider_id`

export async function rightsRoutes(app: FastifyInstance) {
  app.get('/api/rights', async (req) => {
    const me = currentUser(req)
    const scope = String((req.query as any).scope ?? 'market')
    const rows = scope === 'mine'
      ? (me ? db.prepare(`${SELECT} WHERE r.provider_id = ? ORDER BY r.created_at DESC`).all(me.id) : [])
      : db.prepare(`${SELECT} WHERE r.status = 'available' ORDER BY r.created_at DESC LIMIT 50`).all()
    return { ok: true, data: (rows as any[]).map(view) }
  })

  app.post('/api/rights', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const b = (req.body ?? {}) as any
    const title = String(b.title ?? '').trim()
    const price = String(b.priceGrains ?? '')
    if (title.length < 2 || title.length > 40) return fail(reply, 422, 'INVALID_INPUT', '名称 2–40 字')
    if (!isCanonicalAmount(price)) return fail(reply, 422, 'INVALID_INPUT', '稻米必须是正整数')
    const id = uid('rgt')
    db.prepare(
      `INSERT INTO rights (id, provider_id, title, type, price_grains, valid_until, usage_note, location, status, created_at)
       VALUES (?,?,?,?,?,?,?,?, 'available', ?)`,
    ).run(id, me.id, title, String(b.type ?? 'other').slice(0, 12), price,
      b.validUntil ? String(b.validUntil) : null,
      String(b.usageNote ?? '').slice(0, 200), String(b.location ?? me.area ?? '').slice(0, 40), nowIso())
    const row = db.prepare(`${SELECT} WHERE r.id = ?`).get(id)
    return reply.code(201).send({ ok: true, data: view(row) })
  })

  app.post('/api/rights/:id/redeem', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const { id } = req.params as { id: string }
    const right = db.prepare('SELECT * FROM rights WHERE id = ?').get(id) as any
    if (!right) return fail(reply, 404, 'NOT_FOUND', '权益不存在')
    if (right.status !== 'available') return fail(reply, 409, 'RIGHT_UNAVAILABLE', '该权益已下架')
    if (right.provider_id === me.id) return fail(reply, 403, 'SELF_REDEEM', '不能兑换自己提供的权益')

    const amount = Number(right.price_grains)
    if (balance(me.id).available < amount) {
      return fail(reply, 422, 'INSUFFICIENT_RICE', `可用稻米不足：需要 ${amount}，当前 ${balance(me.id).available}`)
    }

    const rid = uid('rdm')
    const code = redeemCode()
    const expiresAt = new Date(Math.min(
      Date.now() + config.rules.redemptionWindowMs,
      right.valid_until ? Date.parse(right.valid_until) : Number.POSITIVE_INFINITY,
    )).toISOString()

    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare(
        `INSERT INTO redemptions (id, right_id, user_id, pay_grains, status, code, created_at, expires_at)
         VALUES (?,?,?,?,?,?,?,?)`,
      ).run(rid, right.id, me.id, right.price_grains, 'paid', code, nowIso(), expiresAt)
      freezeForRedemption(me.id, amount, rid)
      db.exec('COMMIT')
    } catch (e) { db.exec('ROLLBACK'); throw e }

    notify(right.provider_id, 'redeem', '你的权益被兑换', `${me.nickname ?? me.handle} 兑换了「${right.title}」，请在 7 天内核销`, { type: 'redemption', id: rid })
    return { ok: true, data: { id: rid, code, expiresAt, status: 'paid', title: right.title, payGrains: right.price_grains } }
  })

  app.get('/api/redemptions', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const role = String((req.query as any).role ?? 'user')
    const rows = role === 'provider'
      ? db.prepare(
          `SELECT rd.*, r.title, r.provider_id, r.usage_note, u.nickname AS user_nickname, u.handle AS user_handle
             FROM redemptions rd JOIN rights r ON r.id = rd.right_id JOIN users u ON u.id = rd.user_id
            WHERE r.provider_id = ? ORDER BY rd.created_at DESC LIMIT 50`,
        ).all(me.id)
      : db.prepare(
          `SELECT rd.*, r.title, r.usage_note, r.location, u.nickname AS provider_nickname, u.handle AS provider_handle
             FROM redemptions rd JOIN rights r ON r.id = rd.right_id JOIN users u ON u.id = r.provider_id
            WHERE rd.user_id = ? ORDER BY rd.created_at DESC LIMIT 50`,
        ).all(me.id)
    return {
      ok: true,
      data: (rows as any[]).map((r) => ({
        id: r.id, code: r.code, status: r.status, payGrains: r.pay_grains,
        title: r.title, createdAt: r.created_at, expiresAt: r.expires_at, redeemedAt: r.redeemed_at,
        usageNote: r.usage_note, location: r.location,
        counterpart: role === 'provider'
          ? { nickname: r.user_nickname, handle: r.user_handle }
          : { nickname: r.provider_nickname, handle: r.provider_handle },
      })),
    }
  })

  app.post('/api/redemptions/:code/verify', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const code = String((req.params as any).code ?? '').trim().toUpperCase()
    const rd = db.prepare(
      `SELECT rd.*, r.provider_id, r.title FROM redemptions rd JOIN rights r ON r.id = rd.right_id WHERE rd.code = ?`,
    ).get(code) as any
    if (!rd) return fail(reply, 404, 'NOT_FOUND', '核销码无效')
    if (rd.provider_id !== me.id) return fail(reply, 403, 'FORBIDDEN', '只有权益提供方可以核销')
    if (rd.status === 'redeemed') return fail(reply, 409, 'ALREADY_REDEEMED', '该核销码已使用')
    if (rd.status !== 'paid') return fail(reply, 409, 'NOT_REDEEMABLE', '当前状态不能核销')

    const upd = db.prepare(`UPDATE redemptions SET status = 'redeemed', redeemed_at = ?, redeemed_by = ? WHERE id = ? AND status = 'paid'`)
      .run(nowIso(), me.id, rd.id)
    if (Number(upd.changes) > 0) {
      settleRedemption(rd.user_id, rd.provider_id, Number(rd.pay_grains), rd.id)
    }
    notify(rd.user_id, 'redeemed', '权益已核销', `「${rd.title}」已由提供方确认使用`, { type: 'redemption', id: rd.id })
    return { ok: true, data: { status: 'redeemed', title: rd.title, code } }
  })

  app.post('/api/redemptions/:id/reject', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const { id } = req.params as { id: string }
    const rd = db.prepare(
      `SELECT rd.*, r.provider_id, r.title FROM redemptions rd JOIN rights r ON r.id = rd.right_id WHERE rd.id = ?`,
    ).get(id) as any
    if (!rd) return fail(reply, 404, 'NOT_FOUND', '兑换记录不存在')
    if (rd.provider_id !== me.id) return fail(reply, 403, 'FORBIDDEN', '只有权益提供方可以拒绝')
    if (rd.status !== 'paid') return fail(reply, 409, 'NOT_REJECTABLE', '当前状态不能拒绝')
    const reason = String((req.body as any)?.reason ?? '').trim()
    if (reason.length < 4) return fail(reply, 422, 'INVALID_INPUT', '请填写拒绝理由')

    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare(`UPDATE redemptions SET status = 'rejected', reject_reason = ? WHERE id = ?`).run(reason, rd.id)
      refundRedemption(rd.user_id, Number(rd.pay_grains), rd.id)
      db.exec('COMMIT')
    } catch (e) { db.exec('ROLLBACK'); throw e }
    notify(rd.user_id, 'refunded', '权益被拒绝，稻米已退回', reason, { type: 'redemption', id: rd.id })
    return { ok: true, data: { status: 'rejected', refunded: rd.pay_grains } }
  })
}
