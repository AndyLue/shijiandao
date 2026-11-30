import { createHash, randomBytes } from 'node:crypto'
import type { FastifyReply, FastifyRequest, FastifyRequest } from 'fastify'
import { db, iso, nowIso, uid } from './db.ts'
import { config } from './config.ts'

export const hashToken = (t: string) => createHash('sha256').update(t).digest('hex')

export function createSession(userId: string) {
  const token = randomBytes(32).toString('base64url')
  db.prepare('INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES (?,?,?,?,?)')
    .run(uid('sess'), userId, hashToken(token), iso(Date.now() + 30 * 24 * 3600 * 1000), nowIso())
  return token
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  if (!header) return out
  for (const part of header.split(';')) {
    const i = part.indexOf('=')
    if (i < 0) continue
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim())
  }
  return out
}

export function requestToken(req: FastifyRequest): string | null {
  const auth = req.headers.authorization
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
    const t = auth.slice(7).trim()
    if (t) return t
  }
  return parseCookies(req.headers.cookie as string | undefined)[config.cookieName] ?? null
}

export type SessionUser = {
  id: string; handle: string | null; nickname: string | null; xjdao_sub: string | null
  trust_score: string | null; trust_level: string | null; badge: string | null
  skills_json: string; slots_json: string; area: string | null; bio: string | null
  avatar_url?: string | null; skills_text?: string | null
  is_admin: number; onboarded_at: string | null
}

export function currentUser(req: FastifyRequest): SessionUser | null {
  const token = requestToken(req)
  if (!token) return null
  const row = db.prepare(
    `SELECT u.*, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`,
  ).get(hashToken(token)) as any
  if (!row) return null
  if (row.expires_at <= nowIso()) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token))
    return null
  }
  return row
}

function attrs(maxAge: number, req?: FastifyRequest) {
  // Secure 跟随实际请求协议：隧道/生产是 https，局域网 http 调试则不能带 Secure，
  // 否则浏览器会丢弃 cookie，出现"登录成功但仍是未登录"
  const proto = req ? String(req.headers['x-forwarded-proto'] ?? req.protocol).split(',')[0].trim() : ''
  const secure = req ? proto === 'https' : config.appOrigin.startsWith('https://')
  return `; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`
}
export function setSessionCookie(reply: FastifyReply, token: string, req?: FastifyRequest) {
  reply.header('set-cookie', `${config.cookieName}=${token}${attrs(30 * 24 * 3600, req)}`)
}
export function clearSessionCookie(reply: FastifyReply) {
  reply.header('set-cookie', `${config.cookieName}=${attrs(0)}`)
}

export function upsertUser(input: {
  issuer: string; sub: string; handle?: string | null; nickname?: string | null
  trustScore?: string | null; trustLevel?: string | null; badge?: string | null
}): string {
  const existing = db.prepare('SELECT id FROM users WHERE xjdao_issuer = ? AND xjdao_sub = ?')
    .get(input.issuer, input.sub) as { id: string } | undefined
  if (existing) {
    db.prepare(
      `UPDATE users SET handle = COALESCE(?, handle), nickname = COALESCE(nickname, ?),
        trust_score = COALESCE(?, trust_score), trust_level = COALESCE(?, trust_level),
        badge = COALESCE(?, badge) WHERE id = ?`,
    ).run(input.handle ?? null, input.nickname ?? null, input.trustScore ?? null,
      input.trustLevel ?? null, input.badge ?? null, existing.id)
    return existing.id
  }
  const id = uid('u')
  db.prepare(
    `INSERT INTO users (id, xjdao_issuer, xjdao_sub, handle, nickname, trust_score, trust_level, badge, created_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
  ).run(id, input.issuer, input.sub, input.handle ?? null, input.nickname ?? null,
    input.trustScore ?? null, input.trustLevel ?? null, input.badge ?? null, nowIso())
  return id
}

export function safeRedirect(to: unknown): string {
  if (typeof to !== 'string' || !to.startsWith('/') || to.startsWith('//')) return '/'
  return to
}
