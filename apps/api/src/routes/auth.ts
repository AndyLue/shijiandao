import { createHash, randomBytes } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { config, xjdaoReady } from '../config.ts'
import { db, iso, nowIso } from '../db.ts'
import {
  clearSessionCookie, createSession, currentUser, safeRedirect, setSessionCookie, upsertUser,
} from '../session.ts'

export function displayName(nickname: string | null | undefined, handle: string | null | undefined): string {
  const n = String(nickname ?? '').trim()
  const h = String(handle ?? '').trim()
  if (n && n !== h) return n
  if (h) {
    const first = h.split('.')[0].trim()
    if (first) return first
  }
  return n || h || '新朋友'
}

export function publicUser(u: any) {
  return {
    id: u.id, handle: u.handle ?? null, nickname: displayName(u.nickname, u.handle),
    bio: u.bio ?? '', avatarUrl: u.avatar_url ?? null, skillsText: u.skills_text ?? '',
    skills: JSON.parse(u.skills_json || '[]'),
    slots: JSON.parse(u.slots_json || '[]'), area: u.area ?? '',
    trustScore: u.trust_score ?? null, trustLevel: u.trust_level ?? null,
    badge: u.badge ?? null, isAdmin: !!u.is_admin,
    onboarded: !!u.onboarded_at,
  }
}

export async function authRoutes(app: FastifyInstance) {
  app.get('/api/config', async () => ({
    ok: true,
    data: {
      appOrigin: config.appOrigin,
      devLogin: config.devLogin,
      riceMock: config.rice.mock,
      xjdaoReady,
      auth: {
        provider: config.xjdao.provider,
        label: config.xjdao.provider === 'semi' ? 'Semi' : 'xjdao',
        startPath: `/auth/${config.xjdao.provider}/start`,
        ready: xjdaoReady,
        frontendUrl: config.xjdao.frontendUrl,
        scope: config.xjdao.scope,
        redirectUri: config.xjdao.redirectUri,
        missing: [
          !config.xjdao.clientId && (config.xjdao.provider === 'semi' ? 'SEMI_CLIENT_ID' : 'XJDAO_CLIENT_ID'),
          !config.xjdao.clientSecret && (config.xjdao.provider === 'semi' ? 'SEMI_CLIENT_SECRET' : 'XJDAO_CLIENT_SECRET'),
        ].filter(Boolean),
      },
      composeUrl: config.composeUrl,
      trustAvailable: !!config.xjdao.trustField,
      amap: {
        enabled: Boolean(config.amap.jsKey),
        key: config.amap.jsKey || null,
        securityCode: config.amap.securityCode || null,
      },
      rules: config.rules,
    },
  }))

  app.get('/api/me', async (req) => {
    const u = currentUser(req)
    return { ok: true, data: { user: u ? publicUser(u) : null } }
  })

  app.patch('/api/me', async (req, reply) => {
    const u = currentUser(req)
    if (!u) return reply.code(401).send({ ok: false, error: { code: 'UNAUTHORIZED', message: '请先登录' } })
    const b = (req.body ?? {}) as any
    const str = (v: any, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : undefined)
    const skills = Array.isArray(b.skills)
      ? [...new Set(b.skills.filter((x: any) => typeof x === 'string').map((x: string) => x.trim().slice(0, 20)).filter(Boolean))].slice(0, 8)
      : undefined
    const slots = Array.isArray(b.slots) ? b.slots.filter((x: any) => typeof x === 'string').slice(0, 6) : undefined
    const skillsText = typeof b.skillsText === 'string' ? b.skillsText.trim().slice(0, 500) : undefined
    let avatarUrl: string | null | undefined
    if (b.avatarUrl !== undefined) {
      if (b.avatarUrl === null || b.avatarUrl === '') avatarUrl = ''
      else {
        const url = typeof b.avatarUrl === 'string' ? b.avatarUrl.trim() : ''
        if (!/^\/uploads\/[\w.-]+$/.test(url) || !db.prepare('SELECT 1 FROM uploads WHERE url = ? AND user_id = ?').get(url, u.id)) {
          return reply.code(422).send({ ok: false, error: { code: 'INVALID_AVATAR', message: '头像必须是本人上传的图片' } })
        }
        avatarUrl = url
      }
    }
    db.prepare(
      `UPDATE users SET nickname = COALESCE(?, nickname), bio = COALESCE(?, bio),
         area = COALESCE(?, area), skills_json = COALESCE(?, skills_json),
         slots_json = COALESCE(?, slots_json), skills_text = COALESCE(?, skills_text),
         avatar_url = CASE WHEN ? IS NULL THEN avatar_url ELSE ? END,
         onboarded_at = COALESCE(onboarded_at, ?) WHERE id = ?`,
    ).run(str(b.nickname, 24) ?? null, str(b.bio, 120) ?? null, str(b.area, 40) ?? null,
      skills ? JSON.stringify(skills) : null, slots ? JSON.stringify(slots) : null,
      skillsText ?? null, avatarUrl === undefined ? null : avatarUrl, avatarUrl === undefined ? null : avatarUrl,
      nowIso(), u.id)
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(u.id) as any
    return { ok: true, data: publicUser(row) }
  })

  app.get('/auth/xjdao/start', async (req, reply) => {
    const redirectTo = safeRedirect((req.query as any)?.redirect)
    if (!xjdaoReady) {
      return reply.code(303).header('location', `/login?error=${encodeURIComponent('xjdao 应用凭证未配置')}`).send()
    }
    const state = randomBytes(32).toString('base64url')
    const verifier = randomBytes(32).toString('base64url')
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    db.prepare('INSERT INTO login_attempts (state, verifier, redirect_to, expires_at) VALUES (?,?,?,?)')
      .run(state, verifier, redirectTo, iso(Date.now() + 10 * 60 * 1000))
    const url = new URL(config.xjdao.authorizePath, config.xjdao.frontendUrl)
    url.search = new URLSearchParams({
      client_id: config.xjdao.clientId,
      redirect_uri: config.xjdao.redirectUri,
      response_type: 'code',
      scope: config.xjdao.scope,
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    }).toString()
    return reply.code(303).header('location', url.href).send()
  })

  app.get('/auth/xjdao/callback', async (req, reply) => {
    const q = req.query as Record<string, string | undefined>
    const fail = (msg: string) => reply.code(303).header('location', `/login?error=${encodeURIComponent(msg)}`).send()

    const state = typeof q.state === 'string' ? q.state : ''
    if (!state) return fail('缺少 state')
    const attempt = db.prepare('SELECT * FROM login_attempts WHERE state = ?').get(state) as any
    const consumed = db.prepare('UPDATE login_attempts SET consumed_at = ? WHERE state = ? AND consumed_at IS NULL')
      .run(nowIso(), state)
    if (!attempt) return fail('登录状态无效，请重新登录')
    if (!consumed.changes) return fail('该登录请求已被处理，请重新登录')
    if (attempt.expires_at <= nowIso()) return fail('登录已超时，请重新登录')
    if (q.error) return fail(q.error === 'access_denied' ? '你拒绝了授权' : `授权失败：${q.error}`)
    if (!q.code) return fail('缺少授权码')

    try {
      const tokenRes = await fetch(new URL(config.xjdao.tokenPath, config.xjdao.issuer), {
        method: 'POST',
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: config.xjdao.clientId,
          client_secret: config.xjdao.clientSecret,
          code: q.code,
          redirect_uri: config.xjdao.redirectUri,
          code_verifier: attempt.verifier,
        }),
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      })
      if (!tokenRes.ok) return fail('授权已失效或换码失败，请重试')
      const token = (await tokenRes.json()) as any
      if (token.token_type !== 'Bearer' || !token.access_token) return fail('xjdao 返回的 token 无效')

      const infoRes = await fetch(new URL(config.xjdao.userinfoPath, config.xjdao.issuer), {
        headers: { authorization: `Bearer ${token.access_token}` },
        redirect: 'error', signal: AbortSignal.timeout(8000),
      })
      if (!infoRes.ok) return fail('无法读取 xjdao 用户信息')
      const info = (await infoRes.json()) as any
      const sub = typeof info.sub === 'string' ? info.sub.trim()
        : Number.isSafeInteger(info.sub) ? String(info.sub) : ''
      if (!sub) return fail('xjdao 用户标识缺失')

      // 信任分：只在配置了字段且平台真的返回时才存，本地不计算
      const tf = config.xjdao.trustField
      const trustScore = tf && info[tf] != null ? String(info[tf]) : null
      const trustLevel = (info.trust_level ?? info.level ?? null) as string | null

      const uid = upsertUser({
        issuer: config.xjdao.issuer, sub,
        handle: info.handle ?? null,
        nickname: displayName(info.nickname ?? info.name ?? null, info.handle ?? null),
        trustScore, trustLevel, badge: info.badge ?? info.verified_type ?? null,
      })
      // 存下访问令牌，供「直接发帖」使用（scope 必须含 posts:write）
      const scope = String(token.scope ?? '')
      const expiresIn = Number(token.expires_in ?? 900)
      db.prepare(
        `INSERT INTO oauth_tokens (user_id, access_token, scope, expires_at, updated_at) VALUES (?,?,?,?,?)
         ON CONFLICT(user_id) DO UPDATE SET access_token=excluded.access_token, scope=excluded.scope,
           expires_at=excluded.expires_at, updated_at=excluded.updated_at`,
      ).run(uid, token.access_token, scope, iso(Date.now() + expiresIn * 1000), nowIso())

      const sessionToken = createSession(uid)
      setSessionCookie(reply, sessionToken, req)
      const row = db.prepare('SELECT onboarded_at FROM users WHERE id = ?').get(uid) as any
      const next = row?.onboarded_at ? safeRedirect(attempt.redirect_to) : `/onboarding?next=${encodeURIComponent(attempt.redirect_to ?? '/')}`
      return reply.code(303).header('location', next).send()
    } catch {
      return fail('登录过程中出现网络异常，请重试')
    }
  })

  // Semi 模式的别名：Semi 应用登记的是 /auth/semi/callback，这里转到同一套实现
  for (const [alias, target] of [['/auth/semi/start', '/auth/xjdao/start'], ['/auth/semi/callback', '/auth/xjdao/callback']]) {
    app.get(alias, async (req, reply) => {
      const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : ''
      return reply.code(303).header('location', target + qs).send()
    })
  }

  app.post('/api/auth/dev-login', async (req, reply) => {
    if (!config.devLogin) return reply.code(404).send({ ok: false, error: { code: 'NOT_FOUND', message: '未开放' } })
    const body = (req.body ?? {}) as any
    const handle = String(body.handle ?? 'viewer').replace(/[^\w-]/g, '').slice(0, 24) || 'viewer'
    const uid = upsertUser({
      issuer: 'dev', sub: `dev:${handle}`, handle,
      nickname: handle === config.devAdminHandle ? '运营' : `时鉴 ${handle}`,
    })
    if (handle === config.devAdminHandle) db.prepare('UPDATE users SET is_admin = 1 WHERE id = ?').run(uid)
    const token = createSession(uid)
    setSessionCookie(reply, token, req)
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(uid) as any
    return { ok: true, data: { token, user: publicUser(row) } }
  })

  app.post('/api/auth/logout', async (req, reply) => {
    const tok = String(req.headers.authorization ?? '').replace('Bearer ', '')
    if (tok) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(createHash('sha256').update(tok).digest('hex'))
    clearSessionCookie(reply)
    return { ok: true, data: { loggedOut: true } }
  })
}
