import { api } from './api.ts'

export type PublishResult = {
  posted?: boolean
  already?: boolean
  postUrl?: string
  uri?: string
  cid?: string
  needAuth?: boolean
  scope?: string
  authorizeUrl?: string
  message?: string
}

export type RefType = 'task' | 'goods' | 'record'

type Pending = {
  refType: RefType
  refId: string
  returnTo: string
  at: number
}

const PENDING_KEY = 'sj.pending-publish'
const PENDING_TTL = 15 * 60 * 1000

export function publishRef(refType: RefType, refId: string, returnTo: string) {
  return api.post<PublishResult>('/api/share/publish', { refType, refId, redirect: returnTo })
}

export function savePending(refType: RefType, refId: string, returnTo: string) {
  try {
    const value: Pending = { refType, refId, returnTo, at: Date.now() }
    localStorage.setItem(PENDING_KEY, JSON.stringify(value))
  } catch { /* 隐私模式没有 storage 时忽略 */ }
}

export function clearPending() {
  try { localStorage.removeItem(PENDING_KEY) } catch { /* ignore */ }
}

/**
 * 只在 OAuth 回跳后的目标页消费一次；普通页面刷新不会误触发发布。
 * match 不命中时保留，交给真正对应的页面消费。
 */
export function takePending(match: (p: Pending) => boolean): Pending | null {
  try {
    const raw = localStorage.getItem(PENDING_KEY)
    if (!raw) return null
    const p = JSON.parse(raw) as Pending
    if (!p || !p.refType || !p.refId || Date.now() - p.at > PENDING_TTL) {
      localStorage.removeItem(PENDING_KEY)
      return null
    }
    if (!match(p)) return null
    localStorage.removeItem(PENDING_KEY)
    return p
  } catch {
    return null
  }
}
