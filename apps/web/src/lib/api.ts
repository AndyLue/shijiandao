export class ApiError extends Error {
  code: string
  status: number
  constructor(code: string, message: string, status = 0) {
    super(message); this.code = code; this.status = status
  }
}

async function parse(res: Response) {
  const text = await res.text()
  let body: any = null
  try { body = text ? JSON.parse(text) : null } catch { body = { raw: text } }
  if (!res.ok || body?.ok === false) {
    const err = body?.error ?? {}
    throw new ApiError(err.code ?? `HTTP_${res.status}`, err.message ?? '请求失败', res.status)
  }
  return body?.data
}

export const api = {
  get: <T,>(p: string) => fetch(p, { credentials: 'include' }).then(parse) as Promise<T>,
  post: <T,>(p: string, body?: any) => fetch(p, {
    method: 'POST', credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  }).then(parse) as Promise<T>,
  delete: <T,>(p: string) => fetch(p, { method: 'DELETE', credentials: 'include' }).then(parse) as Promise<T>,
  patch: <T,>(p: string, body?: any) => fetch(p, {
    method: 'PATCH', credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  }).then(parse) as Promise<T>,
}

export interface AppConfig {
  appOrigin: string; devLogin: boolean; riceMock: boolean; xjdaoReady: boolean
  auth?: { provider: string; label: string; startPath: string; ready: boolean; frontendUrl: string; scope: string; redirectUri: string; missing: string[] }
  composeUrl: string; trustAvailable: boolean
  amap?: { enabled: boolean; key: string | null; securityCode: string | null }
  rules: { redemptionWindowMs: number; maxRejects: number; seedSingleLimit: number; seedDailyLimit: number }
}

export interface User {
  id: string; handle: string | null; nickname: string; bio: string
  avatarUrl: string | null; skillsText: string
  skills: string[]; slots: string[]; area: string
  trustScore: string | null; trustLevel: string | null; badge: string | null
  isAdmin: boolean; onboarded: boolean
}

export interface Task {
  id: string; title: string; description: string; skills: string[]
  category: string | null
  startAt: string | null; endAt: string | null; area: string | null; address: string | null
  lng?: number | null; lat?: number | null; geoSource?: 'map' | 'text' | 'failed' | null
  rewardGrains: string
  kind: 'task' | 'goods'
  stock: number | null
  soldCount: number
  remaining: number | null
  status: 'open' | 'in_progress' | 'submitted' | 'awaiting_payment' | 'completed' | 'cancelled' | 'sold_out'
  coverUrl?: string | null
  photos?: string[]
  rejectCount: number; createdAt: string; submittedAt: string | null; finishedAt: string | null
  paymentId: string | null
  slots?: number
  joined?: number
  perShare?: string | null
  workers?: { id?: string; handle: string; nickname: string; avatarUrl?: string | null; share: string | null; joinedAt: string; submitted: boolean; accepted: boolean }[]
  payments?: { id: string; amount: string; status: string; workerId: string; handle: string; nickname: string }[]
  publisher: { id: string; nickname: string; handle: string; area: string | null; avatarUrl?: string | null; payeeReady: boolean }
  worker: null | { id: string; nickname: string; handle: string; area: string | null; avatarUrl?: string | null; payeeReady: boolean }
  canClaim: boolean
  canBuy: boolean
  isPublisher: boolean
  isWorker: boolean
  latestSubmission: null | { id: string; note: string; photos: string[]; hash: string; seq: number; createdAt: string }
  mySubmission: null | { id: string; note: string; photos: string[]; hash: string; seq: number; createdAt: string }
  canSubmit: boolean
  checkoutUrl?: string
  share?: { text: string; composeUrl: string; url: string }
}

export interface PlaceCandidate {
  id: string
  name: string
  address: string | null
  area: string | null
  lng: number
  lat: number
  source: 'poi' | 'geocode'
}

export interface Activity {
  id: string; title: string; description: string; startAt: string; endAt: string | null; location: string; createdAt: string
  lng?: number | null; lat?: number | null; geoSource?: 'map' | 'text' | 'failed' | null
  photos?: string[]
  ended?: boolean
  organizer: { id: string; nickname: string }; isOrganizer: boolean
  registration: null | { id: string; confirmedAt: string | null; recordId?: string | null }
}

export interface ActivityRegistration {
  id: string; userId: string; handle: string | null; nickname: string; createdAt: string; confirmedAt: string | null; recordId?: string | null
}

export interface Order {
  id: string; goodsId: string; title: string; category: string | null; area: string | null
  amount: string; status: 'pending' | 'paid' | 'failed'; createdAt: string; paidAt: string | null
}

export interface PayeeInfo {
  bound: boolean
  appId?: string
  walletId?: string
  pointId?: string
}

export interface Right {
  id: string; title: string; type: string; priceGrains: string
  validUntil: string | null; usageNote: string | null; location: string | null
  status: string; createdAt: string
  provider: { id: string; nickname: string; handle: string; trustScore: string | null }
}

export interface Redemption {
  id: string; code: string; status: 'paid'|'redeemed'|'rejected'
  payGrains: string; title: string; createdAt: string; expiresAt: string
  redeemedAt: string | null; usageNote: string | null; location: string | null
  counterpart: { nickname: string; handle: string }
}

export interface WalletData {
  available: string; frozen: string
  monthly: { income: string; spend: string; month: string }
  entries: { id: string; kind: string; label: string; available: string; frozen: string; memo: string | null; at: string; refType: string | null; refId: string | null }[]
}
