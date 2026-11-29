import type { FastifyInstance } from 'fastify'
import { config } from '../config.ts'
import { db, iso, nowIso, uid } from '../db.ts'
import { currentUser } from '../session.ts'

/**
 * 直接发布到 xjdao 广场：POST https://xjdao.net/v1/posts
 * 需要用户令牌含 posts:write；没有令牌时返回 needAuth，前端回退到「复制文案 + 打开 compose」。
 */

const fail = (reply: any, s: number, code: string, msg: string) =>
  reply.code(s).send({ ok: false, error: { code, message: msg } })

function buildPost(refType: string, refId: string) {
  if (refType === 'task' || refType === 'goods') {
    const t = db.prepare('SELECT * FROM tasks WHERE id = ?').get(refId) as any
    if (!t) return null
    const isGoods = (t.kind ?? 'task') === 'goods'
    const url = `${config.appOrigin}/share/${isGoods ? 'goods' : 'task'}/${t.id}`
    const head = isGoods
      ? `${t.category ?? '好物'} · ${t.reward_grains} 稻米`
      : `用稻米找人 · ${t.reward_grains} 稻米`
    return {
      text: `【时鉴】${t.title}\n${head}${t.area ? ` · ${t.area}` : ''}\n${String(t.description).slice(0, 90)}`,
      article: { url, title: t.title, description: String(t.description).slice(0, 120) },
    }
  }
  if (refType === 'record') {
    const r = db.prepare('SELECT * FROM records WHERE id = ?').get(refId) as any
    if (!r) return null
    const url = `${config.appOrigin}/share/record/${r.id}`
    return {
      text: String(r.note).slice(0, 200),
      article: { url, title: r.title ?? '一条实践记录' },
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

export function postUrlFor(refType: string, refId: string): string | null {
  const row = db.prepare(
    'SELECT post_url FROM posts WHERE ref_type = ? AND ref_id = ? ORDER BY created_at DESC LIMIT 1',
  ).get(refType, refId) as any
  return row?.post_url ?? null
}

export async function publishRoutes(app: FastifyInstance) {
  app.post('/api/share/publish', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')

    const b = (req.body ?? {}) as any
    const refType = String(b.refType ?? '')
    const refId = String(b.refId ?? '')
    const payload = buildPost(refType, refId)
    if (!payload) return fail(reply, 404, 'NOT_FOUND', '要分享的内容不存在')

    const tok = activeToken(me.id)
    if (!tok) {
      return {
        ok: true,
        data: {
          needAuth: true,
          scope: 'posts:write',
          authorizeUrl: `/auth/xjdao/start?scope=posts&redirect=${encodeURIComponent(b.redirect ?? '/')}`,
          message: '需要一次性授权「发布公开帖子」，本地开发账号无法发帖',
        },
      }
    }

    const idem = uid('pub')
    db.prepare(
      `INSERT INTO posts (id, user_id, ref_type, ref_id, idem_key, created_at) VALUES (?,?,?,?,?,?)`,
    ).run(idem, me.id, refType, refId, idem, nowIso())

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
      const text = await res.text()
      let body: any = null
      try { body = JSON.parse(text) } catch {}

      if (res.status === 201 && body?.post_url) {
        db.prepare('UPDATE posts SET uri = ?, cid = ?, post_url = ? WHERE id = ?')
          .run(body.uri ?? null, body.cid ?? null, body.post_url, idem)
        return { ok: true, data: { posted: true, postUrl: body.post_url, uri: body.uri, cid: body.cid } }
      }
      if (res.status === 401 || res.status === 403) {
        db.prepare('DELETE FROM posts WHERE id = ?').run(idem)
        return {
          ok: true,
          data: {
            needAuth: true, scope: 'posts:write',
            authorizeUrl: `/auth/xjdao/start?scope=posts`,
            message: res.status === 403 ? '令牌没有发帖权限，需要重新授权' : '发帖令牌失效，需要重新登录',
          },
        }
      }
      db.prepare('DELETE FROM posts WHERE id = ?').run(idem)
      return fail(reply, 502, body?.error ?? 'POST_FAILED', `xjdao 发帖失败（${res.status}）：${text.slice(0, 160)}`)
    } catch (e: any) {
      return fail(reply, 504, 'POST_TIMEOUT', 'xjdao 发帖超时，可能已写入，稍后重试同一操作')
    }
  })

  app.get('/api/share/post', async (req) => {
    const q = req.query as any
    return { ok: true, data: { postUrl: postUrlFor(String(q.refType ?? ''), String(q.refId ?? '')) } }
  })
}
