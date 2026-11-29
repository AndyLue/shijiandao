import type { FastifyInstance } from 'fastify'
import { config } from '../config.ts'
import { db, nowIso, uid } from '../db.ts'
import { currentUser, safeRedirect } from '../session.ts'

/**
 * 直接发布到 xjdao 广场：POST https://xjdao.net/v1/posts
 * 需要用户令牌含 posts:write。令牌过期/没授权时返回 needAuth，
 * 前端必须去重新授权后自动重试；不再回退到 compose 页面。
 */

const fail = (reply: any, s: number, code: string, msg: string) =>
  reply.code(s).send({ ok: false, error: { code, message: msg } })

/** 按码点截断，避免把 emoji 截成半个；xjdao 的 text 上限是 300 字素 */
function clamp(value: unknown, max: number) {
  const s = typeof value === 'string' ? value.trim() : ''
  const chars = Array.from(s)
  return chars.length > max ? chars.slice(0, max).join('') : s
}

function buildPost(refType: string, refId: string) {
  if (refType === 'task' || refType === 'goods') {
    const t = db.prepare('SELECT * FROM tasks WHERE id = ?').get(refId) as any
    if (!t) return null
    const isGoods = (t.kind ?? 'task') === 'goods'
    const url = `${config.appOrigin}/share/${isGoods ? 'goods' : 'task'}/${t.id}`
    const title = clamp(t.title, 120) || '时鉴 DAO'
    const description = clamp(t.description, 120)
    const head = isGoods
      ? `${t.category ?? '好物'} · ${t.reward_grains} 稻米`
      : `用稻米找人 · ${t.reward_grains} 稻米`
    return {
      text: clamp(`【时鉴】${title}\n${head}${t.area ? ` · ${t.area}` : ''}\n${description}`, 300),
      article: { url, title, description },
    }
  }
  if (refType === 'record') {
    const r = db.prepare('SELECT * FROM records WHERE id = ?').get(refId) as any
    if (!r) return null
    const url = `${config.appOrigin}/share/record/${r.id}`
    const title = clamp(r.title, 120) || '一条实践记录'
    const description = clamp(r.note, 120)
    return {
      text: clamp(r.note, 300) || title,
      article: { url, title, description },
    }
  }
  return null
}

function activeToken(userId: string) {
  const row = db.prepare('SELECT * FROM oauth_tokens WHERE user_id = ?').get(userId) as any
  if (!row) return null
  if (row.expires_at <= nowIso()) return null
  if (!String(row.scope).split(/\s+/).includes('posts:write')) return null
  return row
}

function existingPost(userId: string, refType: string, refId: string) {
  return db.prepare(
    'SELECT * FROM posts WHERE user_id = ? AND ref_type = ? AND ref_id = ? ORDER BY created_at DESC LIMIT 1',
  ).get(userId, refType, refId) as any
}

function authorizeUrl(redirect: string) {
  return `/auth/${config.xjdao.provider}/start?scope=posts&redirect=${encodeURIComponent(redirect)}`
}

function needAuth(redirect: string, message: string) {
  return {
    ok: true,
    data: {
      needAuth: true,
      scope: 'posts:write',
      authorizeUrl: authorizeUrl(redirect),
      message,
    },
  }
}

export function postUrlFor(refType: string, refId: string, userId?: string): string | null {
  if (!userId) return null
  const row = db.prepare(
    'SELECT post_url FROM posts WHERE ref_type = ? AND ref_id = ? AND user_id = ? AND post_url IS NOT NULL ORDER BY created_at DESC LIMIT 1',
  ).get(refType, refId, userId) as any
  return row?.post_url ?? null
}

export async function publishRoutes(app: FastifyInstance) {
  app.post('/api/share/publish', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')

    const b = (req.body ?? {}) as any
    const refType = String(b.refType ?? '')
    const refId = String(b.refId ?? '')
    const redirect = safeRedirect(b.redirect)
    const payload = buildPost(refType, refId)
    if (!payload) return fail(reply, 404, 'NOT_FOUND', '要分享的内容不存在')

    // 同一用户对同一对象只发一帖；已发过直接返回原帖，避免重复。
    const prev = existingPost(me.id, refType, refId)
    if (prev?.post_url) {
      return { ok: true, data: { posted: true, already: true, postUrl: prev.post_url, uri: prev.uri, cid: prev.cid } }
    }

    const tok = activeToken(me.id)
    if (!tok) {
      return needAuth(redirect, '发帖令牌已过期或没有「发布公开帖子」权限，需要重新授权后自动发布')
    }

    // 沿用上次的超时/失败记录：同一次发布的重试必须用同一个幂等键和同一份内容。
    let idem = prev?.idem_key as string | undefined
    if (!idem) {
      idem = uid('pub')
      db.prepare(
        'INSERT INTO posts (id, user_id, ref_type, ref_id, idem_key, created_at) VALUES (?,?,?,?,?,?)',
      ).run(idem, me.id, refType, refId, idem, nowIso())
    }

    try {
      const res = await fetch(new URL('/v1/posts', config.xjdao.issuer.replace(/\/$/, '')), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${tok.access_token}`,
          'idempotency-key': idem,
        },
        body: JSON.stringify(payload),
        redirect: 'error',
        signal: AbortSignal.timeout(12_000),
      })
      const raw = await res.text()
      let body: any = null
      try { body = JSON.parse(raw) } catch { /* 非 JSON 错误 */ }

      if (res.status === 201 && body?.post_url) {
        db.prepare('UPDATE posts SET uri = ?, cid = ?, post_url = ? WHERE id = ?')
          .run(body.uri ?? null, body.cid ?? null, body.post_url, idem)
        return { ok: true, data: { posted: true, postUrl: body.post_url, uri: body.uri, cid: body.cid } }
      }

      if (res.status === 401 || res.status === 403) {
        // 保留 posts 行和幂等键；重新授权后用同一键重试。
        return needAuth(redirect, res.status === 403 ? '令牌没有发帖权限，需要重新授权' : '发帖令牌失效，需要重新授权')
      }

      if (res.status === 409) {
        db.prepare('DELETE FROM posts WHERE id = ?').run(idem)
        return fail(reply, 409, 'IDEMPOTENCY_CONFLICT', '这次分享内容和上次不同，请再点一次发布')
      }

      if (res.status === 400 || res.status === 422) {
        db.prepare('DELETE FROM posts WHERE id = ?').run(idem)
        const detail = typeof body?.error === 'string' ? body.error : (body?.message ?? raw.slice(0, 160))
        return fail(reply, res.status, 'POST_REJECTED', `xjdao 拒绝这次发布：${detail}`)
      }

      if (res.status === 429 || res.status === 503) {
        // 可能只是限流/上游忙，保留幂等键，过一会重试不会重复发帖。
        return fail(reply, res.status, 'UPSTREAM_BUSY', 'xjdao 暂时忙，过一会再点发布重试')
      }

      return fail(reply, 502, 'POST_FAILED', `xjdao 发帖失败（${res.status}）：${raw.slice(0, 160)}`)
    } catch {
      // 超时也可能已经写入 PDS；保留幂等键，重试用同一键可拿回原帖。
      return fail(reply, 504, 'POST_TIMEOUT', 'xjdao 发帖超时，可能已写入；稍后重试不会重复发帖')
    }
  })

  app.get('/api/share/post', async (req) => {
    const q = req.query as any
    const me = currentUser(req)
    return { ok: true, data: { postUrl: me ? postUrlFor(String(q.refType ?? ''), String(q.refId ?? ''), me.id) : null } }
  })
}
