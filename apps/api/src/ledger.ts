import { db, nowIso, uid } from './db.ts'
import { config } from './config.ts'

/**
 * 稻米账本：余额 = 所有流水之和。
 * 每条流水同时给出 available / frozen 两个增量，冻结不改变总额，只改可用性。
 */

export type Entry = {
  userId: string
  kind: string
  available?: string
  frozen?: string
  refType?: string
  refId?: string
  idemKey: string
  memo?: string
}

const asNum = (v: string) => Number(v)

export function addEntry(e: Entry): boolean {
  const res = db.prepare(
    `INSERT OR IGNORE INTO rice_entries
       (id, user_id, kind, available_delta, frozen_delta, ref_type, ref_id, idem_key, memo, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
  ).run(uid('re'), e.userId, e.kind, e.available ?? '0', e.frozen ?? '0',
    e.refType ?? null, e.refId ?? null, e.idemKey, e.memo ?? null, nowIso())
  return Number(res.changes) > 0
}

export function balance(userId: string): { available: number; frozen: number } {
  const row = db.prepare(
    `SELECT COALESCE(SUM(CAST(available_delta AS INTEGER)), 0) AS a,
            COALESCE(SUM(CAST(frozen_delta AS INTEGER)), 0) AS f
       FROM rice_entries WHERE user_id = ?`,
  ).get(userId) as any
  return { available: Number(row?.a ?? 0), frozen: Number(row?.f ?? 0) }
}

export function assertBalance(userId: string, need: number) {
  const b = balance(userId)
  if (b.available < need) {
    const err: any = new Error(`可用稻米不足：需要 ${need}，当前 ${b.available}`)
    err.code = 'INSUFFICIENT_RICE'
    err.statusCode = 422
    throw err
  }
}

/** 运营发放种子稻米（站内记账，不动真实稻米） */
export function seedRice(userId: string, amount: number, operatorId: string) {
  if (amount <= 0) throw Object.assign(new Error('数量必须大于 0'), { code: 'INVALID_INPUT', statusCode: 422 })
  if (amount > config.rules.seedSingleLimit) {
    throw Object.assign(new Error(`单次发放上限 ${config.rules.seedSingleLimit}`), { code: 'LIMIT_EXCEEDED', statusCode: 422 })
  }
  const today = new Date().toISOString().slice(0, 10)
  const issued = db.prepare(
    `SELECT COALESCE(SUM(CAST(amount AS INTEGER)), 0) AS n FROM seed_grants
      WHERE user_id = ? AND substr(created_at, 1, 10) = ?`,
  ).get(userId, today) as any
  if (Number(issued.n) + amount > config.rules.seedDailyLimit) {
    throw Object.assign(
      new Error(`该账户今日已达发放上限（${config.rules.seedDailyLimit}）`),
      { code: 'LIMIT_EXCEEDED', statusCode: 422 },
    )
  }
  const idem = `seed:${userId}:${Date.now()}`
  addEntry({ userId, kind: 'seed', available: String(amount), refType: 'seed', refId: operatorId, idemKey: idem, memo: '运营发放' })
  db.prepare('INSERT INTO seed_grants (id, user_id, amount, operator_id, idem_key, created_at) VALUES (?,?,?,?,?,?)')
    .run(uid('sg'), userId, String(amount), operatorId, idem, nowIso())
  return balance(userId)
}

/** 发布任务冻结 */
export function freezeForTask(userId: string, amount: number, taskId: string) {
  assertBalance(userId, amount)
  addEntry({ userId, kind: 'freeze', available: String(-amount), frozen: String(amount), refType: 'task', refId: taskId, idemKey: `task:${taskId}:freeze`, memo: '发布冻结' })
}

/** 见证通过：发布者冻结扣减，接单者可用增加 */
export function settleTask(publisherId: string, workerId: string, amount: number, taskId: string) {
  addEntry({ userId: publisherId, kind: 'settle_out', frozen: String(-amount), refType: 'task', refId: taskId, idemKey: `task:${taskId}:settle:out`, memo: '任务结算' })
  addEntry({ userId: workerId, kind: 'settle_in', available: String(amount), refType: 'task', refId: taskId, idemKey: `task:${taskId}:settle:in`, memo: '任务完成' })
}

/** 任务取消 / 纠纷退回：解冻回可用 */
export function refundTask(publisherId: string, amount: number, taskId: string) {
  addEntry({ userId: publisherId, kind: 'unfreeze', available: String(amount), frozen: String(-amount), refType: 'task', refId: taskId, idemKey: `task:${taskId}:refund`, memo: '冻结退回' })
}

/**
 * 兑换权益：从可用转到冻结（托管），核销后才付给提供方。
 * 未核销 / 被拒 → 退回用户；核销或 7 天自动核销 → 提供方到账。
 */
export function freezeForRedemption(userId: string, amount: number, redemptionId: string) {
  assertBalance(userId, amount)
  addEntry({
    userId, kind: 'redeem', available: String(-amount), frozen: String(amount),
    refType: 'redemption', refId: redemptionId, idemKey: `redeem:${redemptionId}:freeze`, memo: '兑换权益（托管）',
  })
}

/** 核销：用户冻结扣除，提供方可用增加 */
export function settleRedemption(userId: string, providerId: string, amount: number, redemptionId: string) {
  addEntry({
    userId, kind: 'redeem_out', frozen: String(-amount),
    refType: 'redemption', refId: redemptionId, idemKey: `redeem:${redemptionId}:settle:out`, memo: '权益核销',
  })
  addEntry({
    userId: providerId, kind: 'redeem_in', available: String(amount),
    refType: 'redemption', refId: redemptionId, idemKey: `redeem:${redemptionId}:settle:in`, memo: '权益被核销',
  })
}

/** 退回：解冻回用户可用 */
export function refundRedemption(userId: string, amount: number, redemptionId: string) {
  addEntry({
    userId, kind: 'redeem_refund', available: String(amount), frozen: String(-amount),
    refType: 'redemption', refId: redemptionId, idemKey: `redeem:${redemptionId}:refund`, memo: '权益退回',
  })
}

/** 充值入池：用户付稻米到应用钱包，站内记入 */
export function creditRecharge(userId: string, amount: number, attemptId: string) {
  return addEntry({
    userId, kind: 'recharge', available: String(amount),
    refType: 'payment_attempt', refId: attemptId, idemKey: `pay:${attemptId}:credit`, memo: '充值入池',
  })
}

export function entries(userId: string, limit = 100) {
  return db.prepare('SELECT * FROM rice_entries WHERE user_id = ? ORDER BY created_at DESC LIMIT ?')
    .all(userId, limit) as any[]
}

/** 本月收支 */
export function monthly(userId: string) {
  const month = new Date().toISOString().slice(0, 7)
  const rows = db.prepare(
    `SELECT kind, CAST(available_delta AS INTEGER) AS d FROM rice_entries
      WHERE user_id = ? AND substr(created_at, 1, 7) = ?`,
  ).all(userId, month) as any[]
  let income = 0, spend = 0
  for (const r of rows) { if (r.d > 0) income += r.d; else spend += -r.d }
  const frozen = balance(userId).frozen
  return { income, spend, frozen, month }
}
