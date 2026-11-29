import { config } from './config.ts'
import { db, iso, nowIso, uid } from './db.ts'

export type RiceStatus = 'pending' | 'succeeded' | 'expired' | 'canceled'

export interface RicePayment {
  id: string
  external_order_id: string
  status: RiceStatus
  point_id: string
  amount: string
  expires_at?: string
  transaction_id?: string
  payee_account_id?: string
  checkout_url?: string
}

const HUMAN: Record<string, string> = {
  invalid_app_credential: '收款应用凭证无效（检查 RICE_PAYMENT_KEY 是否完整、应用是否启用）',
  invalid_order: '订单参数不合法（金额或外部订单号）',
  order_not_found: '查不到这个支付单',
}
export const humanRiceError = (code?: string) => (code && HUMAN[code]) || null

export class RiceError extends Error {
  status: number
  code: string
  constructor(status: number, code: string, message?: string) {
    super(message ?? code)
    this.status = status
    this.code = code
  }
}

async function call(path: string, init?: RequestInit, credential?: string): Promise<any> {
  const res = await fetch(new URL(path, config.rice.apiBaseUrl), {
    ...init,
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
    headers: {
      authorization: `Bearer ${credential || config.rice.paymentKey}`,
      'content-type': 'application/json',
      ...(init?.headers ?? {}),
    },
  })
  const text = await res.text()
  let body: any = null
  try { body = text ? JSON.parse(text) : null } catch { body = null }
  if (!res.ok) {
    const code = body?.error ?? (res.status === 401 ? 'invalid_app_credential' : 'rice_upstream_error')
    throw new RiceError(res.status, code)
  }
  return body?.data
}

export async function createIntent(externalOrderId: string, amount: string, credential?: string): Promise<RicePayment> {
  if (config.rice.mock) return mockCreate(externalOrderId, amount)
  const data = await call('/v1/payment-intents', {
    method: 'POST',
    body: JSON.stringify({ external_order_id: externalOrderId, amount }),
  }, credential)
  if (!data?.id || !data?.checkout_url) throw new RiceError(502, 'rice_bad_response')
  return data as RicePayment
}

export async function getIntent(ricePaymentId: string, credential?: string): Promise<RicePayment> {
  if (config.rice.mock) return mockGet(ricePaymentId)
  const data = await call(`/v1/payment-intents/${encodeURIComponent(ricePaymentId)}`, undefined, credential)
  if (!data?.id) throw new RiceError(502, 'rice_bad_response')
  return data as RicePayment
}

export function assertCheckoutUrl(raw: string): string {
  if (config.rice.mock && raw.startsWith('/mock-checkout/')) return raw
  const u = new URL(raw)
  const ok = config.rice.mock
    ? u.origin === config.appOrigin && u.pathname.startsWith('/mock-checkout/')
    : u.origin === config.rice.checkoutOrigin && u.pathname.startsWith('/point-checkout/')
  if (!ok) throw new RiceError(502, 'unexpected_checkout_origin')
  return u.href
}

/** 五项核对：订单归属、金额、资产、（可选）收款钱包、交易号 */
export function verifyPayment(p: RicePayment, attempt: any): { ok: boolean; reason?: string } {
  if (p.id !== attempt.rice_payment_id) return { ok: false, reason: 'rice_payment_id_mismatch' }
  if (p.external_order_id !== attempt.external_order_id) return { ok: false, reason: 'external_order_id_mismatch' }
  if (config.rice.pointId && p.point_id !== config.rice.pointId) return { ok: false, reason: 'point_id_mismatch' }
  if (p.amount !== attempt.amount) return { ok: false, reason: 'amount_mismatch' }
  if (config.rice.payeeAccountId && p.payee_account_id !== config.rice.payeeAccountId) {
    return { ok: false, reason: 'payee_mismatch' }
  }
  if (p.status !== 'succeeded' || !p.transaction_id) return { ok: false, reason: 'not_succeeded' }
  return { ok: true }
}

/* ---------- 本地 mock 收银台 ---------- */
function mockCreate(externalOrderId: string, amount: string): RicePayment {
  const existing = db.prepare('SELECT * FROM mock_payments WHERE external_order_id = ?').get(externalOrderId) as any
  if (existing) {
    if (existing.amount !== amount) throw new RiceError(409, 'idempotency_conflict')
    return mockRow(existing)
  }
  const id = uid('mockpay')
  const exp = iso(Date.now() + config.rice.orderTtlMs)
  db.prepare('INSERT INTO mock_payments (id, external_order_id, amount, status, expires_at, created_at) VALUES (?,?,?,?,?,?)')
    .run(id, externalOrderId, amount, 'pending', exp, nowIso())
  return { id, external_order_id: externalOrderId, status: 'pending', point_id: config.rice.pointId || 'mock_point',
    payee_account_id: config.rice.payeeAccountId || 'mock_payee', amount, expires_at: exp, checkout_url: `/mock-checkout/${id}` }
}

function mockRow(row: any): RicePayment {
  const expired = row.status === 'pending' && row.expires_at <= nowIso()
  if (expired) db.prepare(`UPDATE mock_payments SET status='expired' WHERE id = ?`).run(row.id)
  return {
    id: row.id, external_order_id: row.external_order_id,
    status: expired ? 'expired' : row.status, point_id: config.rice.pointId || 'mock_point',
    payee_account_id: config.rice.payeeAccountId || 'mock_payee', amount: row.amount,
    expires_at: row.expires_at, transaction_id: row.transaction_id ?? undefined,
    checkout_url: `/mock-checkout/${row.id}`,
  }
}

function mockGet(ricePaymentId: string): RicePayment {
  const row = db.prepare('SELECT * FROM mock_payments WHERE id = ?').get(ricePaymentId) as any
  if (!row) throw new RiceError(404, 'not_found')
  return mockRow(row)
}

export function mockSettle(ricePaymentId: string) {
  const row = db.prepare('SELECT * FROM mock_payments WHERE id = ?').get(ricePaymentId) as any
  if (!row) throw new RiceError(404, 'not_found')
  if (row.status === 'succeeded') return
  if (row.expires_at <= nowIso()) {
    db.prepare(`UPDATE mock_payments SET status='expired' WHERE id = ?`).run(ricePaymentId)
    throw new RiceError(422, 'expired')
  }
  db.prepare(`UPDATE mock_payments SET status='succeeded', transaction_id=? WHERE id = ? AND status='pending'`)
    .run(uid('txn'), ricePaymentId)
}
