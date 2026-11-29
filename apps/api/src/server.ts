import Fastify from 'fastify'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { extname, join, normalize } from 'node:path'
import { config } from './config.ts'
import { db } from './db.ts'
import { mockSettle, RiceError } from './rice.ts'
import { authRoutes } from './routes/auth.ts'
import { shareRoutes } from './routes/share.ts'
import { publishRoutes } from './routes/publish.ts'
import { adminRoutes } from './routes/admin.ts'
import { uploadRoutes } from './routes/uploads.ts'
import { aiRoutes } from './ai.ts'
import { agentRoutes } from './routes/agent.ts'
import { chatRoutes } from './routes/chat.ts'
import { taskRoutes } from './routes/tasks.ts'
import { activityRoutes } from './routes/activities.ts'
import { geoRoutes } from './routes/geo.ts'
import { recordRoutes, privateActivityShareGuard } from './routes/records.ts'
import { paymentRoutes, startPaymentReconcile } from './routes/payments.ts'
import { buildShareText } from './shared.ts'

if (config.rice.missingKey) {
  console.warn('[rice] RICE_MOCK 未开启，但没有 RICE_PAYMENT_KEY —— 已回退到本地假收银台，钱不会动')
}
const app = Fastify({
  bodyLimit: 32 * 1024 * 1024, // 20MB 图片的 base64 JSON 约 27MB
  logger: {
    level: config.nodeEnv === 'production' ? 'info' : 'warn',
    redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
  },
  trustProxy: true,
})

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string))

const PAGE = (title: string, body: string) => `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${esc(title)}</title>
<style>
 :root{--paper:#f5f0e6;--ink:#1b2b26;--brass:#b08a4f;--seal:#9c3d30;--line:#d9cdb4}
 *{box-sizing:border-box}
 body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.7 -apple-system,"PingFang SC",serif;
   display:flex;align-items:center;justify-content:center;min-height:100vh;padding:24px}
 .card{background:#fffdf7;border:1px solid var(--line);max-width:440px;width:100%;padding:30px 26px;box-shadow:0 18px 40px -32px rgba(27,43,38,.5)}
 .tag{display:inline-block;font-size:11px;letter-spacing:.18em;color:var(--brass);border:1px solid var(--brass);padding:2px 8px;margin-bottom:14px}
 h1{font-size:22px;margin:0 0 8px}
 .amount{font-family:ui-monospace,Menlo,monospace;font-size:38px;margin:16px 0 4px}
 .muted{color:#6c7a72;font-size:13px}
 button{width:100%;margin-top:18px;padding:14px;border:0;background:#1b2b26;color:#f5f0e6;font-size:16px;letter-spacing:.06em;cursor:pointer}
 a{color:#1b2b26}
</style></head><body><div class="card">${body}</div></body></html>`

app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
  const raw = typeof body === 'string' ? body.trim() : ''
  if (!raw) return done(null, {})
  try { done(null, JSON.parse(raw)) } catch (e) { done(e as Error, undefined) }
})

app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, body, done) => {
  done(null, Object.fromEntries(new URLSearchParams(String(body ?? ''))))
})

app.setErrorHandler((err, req, reply) => {
  req.log.error({ msg: err?.message, code: (err as any)?.code }, 'request failed')
  if (reply.sent) return
  const status = (err as any)?.statusCode ?? (err instanceof RiceError ? 502 : 500)
  reply.code(status).send({
    ok: false,
    error: {
      code: (err as any)?.code ?? 'INTERNAL_ERROR',
      message: status >= 500 ? '服务暂时不可用，请稍后重试' : err.message,
    },
  })
})

app.get('/healthz', async () => ({
  ok: true,
  data: {
    up: true, riceMock: config.rice.mock,
    xjdaoReady: Boolean(config.xjdao.clientId),
    trustField: config.xjdao.trustField || null,
    appOrigin: config.appOrigin,
    time: new Date().toISOString(),
  },
}))

// 收款应用登记的返回地址是站点根（如 https://117.72.30.72:8899），
// 平台会在后面追加 ?rice_order_id=…，这里统一转到真正的回跳页
// rice_return_compat
app.addHook('onRequest', async (req, reply) => {
  if (req.method !== 'GET') return
  const q = req.query as any
  if (!q || typeof q.rice_order_id !== 'string' || !q.rice_order_id) return
  const path = req.url.split('?')[0]
  if (path === '/rice/return') return
  return reply.code(303).header('location', `/rice/return?rice_order_id=${encodeURIComponent(q.rice_order_id)}`).send()
})

await privateActivityShareGuard(app)
await app.register(authRoutes)
await app.register(shareRoutes)
await app.register(publishRoutes)
await app.register(adminRoutes)
await app.register(taskRoutes)
await app.register(activityRoutes)
await app.register(geoRoutes)
await app.register(agentRoutes)
await app.register(chatRoutes)
await app.register(recordRoutes)
await app.register(paymentRoutes)
await app.register(uploadRoutes)
await app.register(aiRoutes)

/* ---------- mock 收银台 ---------- */
app.get('/mock-checkout/:id', async (req, reply) => {
  const { id } = req.params as { id: string }
  const row = db.prepare('SELECT * FROM mock_payments WHERE id = ?').get(id) as any
  if (!row) return reply.code(404).type('text/html').send(PAGE('找不到订单', '<h1>找不到这笔支付单</h1>'))
  if (row.status === 'succeeded') {
    return reply.type('text/html').send(PAGE('已支付', `
      <span class="tag">模拟收银台</span><h1>这笔已经付过了</h1>
      <p class="muted">${esc(row.amount)} 稻米 · 交易 ${esc(row.transaction_id ?? '')}</p>
      <form method="post" action="/mock-checkout/${esc(id)}/back"><button>返回时鉴</button></form>`))
  }
  if (row.expires_at <= new Date().toISOString()) {
    return reply.type('text/html').send(PAGE('已过期', '<span class="tag">模拟收银台</span><h1>订单已过期</h1><p class="muted">请回时鉴重新发起。</p>'))
  }
  return reply.type('text/html').send(PAGE('确认付款', `
    <span class="tag">模拟收银台 · 无凭证模式</span>
    <h1>确认把稻米存入时鉴</h1>
    <p class="muted">这是本地假收银台。配置 RICE_PAYMENT_KEY 后会跳到 xjdao.net 的真实 Rice 收银台。</p>
    <div class="amount">${esc(row.amount)} <span style="font-size:15px">稻米</span></div>
    <form method="post" action="/mock-checkout/${esc(id)}/pay"><button>确认付款（模拟）</button></form>`))
})

app.post('/mock-checkout/:id/pay', async (req, reply) => {
  const { id } = req.params as { id: string }
  try { mockSettle(id) } catch (e: any) {
    return reply.code(422).type('text/html').send(PAGE('付款失败', `<h1>付款失败</h1><p class="muted">${esc(e.message)}</p>`))
  }
  // 本地 mock：回跳用相对地址，跟着当前访问的 host 走（手机/桌面都能用）
  const loc = config.rice.mock
    ? `/rice/return?rice_order_id=${encodeURIComponent(id)}`
    : (() => { const u = new URL(config.rice.returnUrl); u.searchParams.set('rice_order_id', id); return u.href })()
  return reply.code(303).header('location', loc).send()
})
app.post('/mock-checkout/:id/back', async (req, reply) => {
  const back = new URL(config.rice.returnUrl)
  back.searchParams.set('rice_order_id', (req.params as any).id)
  return reply.code(303).header('location', back.href).send()
})

/* ---------- 分享落地页 ---------- */
app.get('/share/:type/:id', async (req, reply) => {
  const { type, id } = req.params as { type: string; id: string }
  let title = '', summary = '', amount = '', target = `${config.appOrigin}/`
  if (type === 'task' || type === 'goods') {
    const t = db.prepare(
      `SELECT t.*, u.nickname FROM tasks t JOIN users u ON u.id = t.publisher_id WHERE t.id = ?`,
    ).get(id) as any
    if (!t) return reply.code(404).type('text/html').send(PAGE('找不到', '<h1>页面不存在</h1>'))
    const isGoods = (t.kind ?? 'task') === 'goods'
    title = isGoods ? `[时鉴] ${t.title}` : `[时鉴] 用稻米找人：${t.title}`
    summary = isGoods
      ? `${t.category ?? '商品'} · ${t.reward_grains} 稻米 · ${t.area ?? ''} · ${String(t.description).slice(0, 30)}`
      : `${t.reward_grains} 稻米 · ${t.area ?? '乡野'} · ${String(t.description).slice(0, 30)}`
    amount = `${t.reward_grains} 稻米`
    target = `${config.appOrigin}/share/${isGoods ? 'goods' : 'task'}/${t.id}`
  } else if (type === 'record') {
    const r = db.prepare(
      `SELECT r.*, u.nickname FROM records r JOIN users u ON u.id = r.user_id WHERE r.id = ?`,
    ).get(id) as any
    if (!r) return reply.code(404).type('text/html').send(PAGE('找不到', '<h1>页面不存在</h1>'))
    title = `[时鉴] ${r.nickname} 的实践记录`
    summary = String(r.note).slice(0, 60)
    amount = ''
    target = `${config.appOrigin}/share/record/${r.id}`
  } else {
    return reply.code(404).type('text/html').send(PAGE('找不到', '<h1>页面不存在</h1>'))
  }
  const text = buildShareText({ title, summary, url: target })
  return reply.type('text/html').send(`<!doctype html><html lang="zh-CN"><head>
<meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${esc(title)} · 时鉴</title>
<meta property="og:title" content="${esc(title)}"/>
<meta property="og:description" content="${esc(summary)}"/>
<meta property="og:url" content="${esc(target)}"/>
<meta name="description" content="${esc(text)}"/>
<style>
 body{margin:0;background:#f5f0e6;color:#1b2b26;font:16px/1.7 -apple-system,"PingFang SC",serif;
  display:flex;align-items:center;justify-content:center;min-height:100vh;padding:24px}
 .card{max-width:420px;width:100%;background:#fffdf7;border:1px solid #d9cdb4;padding:26px}
 h1{font-size:22px;margin:8px 0}
 .amount{font-family:ui-monospace,Menlo,monospace;font-size:34px;margin:14px 0}
 a.btn{display:block;text-align:center;padding:14px;background:#1b2b26;color:#f5f0e6;text-decoration:none;margin-top:16px}
</style></head><body><div class="card">
<span style="font-size:11px;letter-spacing:.18em;color:#b08a4f">时鉴 DAO</span>
<h1>${esc(title)}</h1>
<p style="color:#6c7a72;font-size:14px;margin:0">${esc(summary)}</p>
<div class="amount">${esc(amount)} <span style="font-size:14px">稻米</span></div>
<a class="btn" href="${esc(target)}">打开时鉴</a>
</div></body></html>`)
})

/* ---------- 静态 ---------- */
const uploadsDir = new URL('../data/uploads/', import.meta.url).pathname
const distDir = new URL('../../web/dist/', import.meta.url).pathname
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.ogv': 'video/ogg',
  '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2',
}

app.get('/uploads/*', async (req, reply) => {
  const p = decodeURIComponent((req.url ?? '').split('?')[0]).replace(/^\/uploads\//, '')
  const file = join(uploadsDir, normalize(p).replace(/^(\.\.[/\\])+/, ''))
  if (!existsSync(file)) return reply.code(404).send('not found')
  const mime = MIME[extname(file).toLowerCase()] ?? 'application/octet-stream'
  reply.type(mime)
  if (mime.startsWith('video/')) {
    const size = statSync(file).size
    reply.header('accept-ranges', 'bytes')
    const range = req.headers.range
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range)
      if (!match || (!match[1] && !match[2])) return reply.code(416).header('content-range', `bytes */${size}`).send()
      const suffix = !match[1] ? Number(match[2]) : null
      const start = suffix !== null ? Math.max(0, size - suffix) : Number(match[1])
      const end = suffix !== null || !match[2] ? size - 1 : Math.min(Number(match[2]), size - 1)
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) {
        return reply.code(416).header('content-range', `bytes */${size}`).send()
      }
      reply.code(206).header('content-range', `bytes ${start}-${end}/${size}`).header('content-length', end - start + 1)
      return reply.send(createReadStream(file, { start, end }))
    }
    reply.header('content-length', size)
  }
  return reply.send(createReadStream(file))
})

// root OAuth 兼容：若 xjdao 注册的返回地址是裸域名，回调会落在 /
app.get('/', async (req, reply) => {
  const q = req.query as any
  if (q?.state && (q.code || q.error)) {
    return reply.redirect(`/auth/xjdao/callback?${new URLSearchParams(q as Record<string, string>)}`)
  }
  if (!existsSync(distDir)) return reply.code(404).type('text/html').send(PAGE('时鉴', '<h1>前端还没构建</h1>'))
  reply.header('cache-control', 'no-store')
  return reply.type('text/html').send(createReadStream(join(distDir, 'index.html')))
})

app.get('/*', async (req, reply) => {
  if (!existsSync(distDir)) {
    return reply.code(404).type('text/html').send(PAGE('时鉴', '<h1>前端还没构建</h1><p class="muted">开发时请访问 vite 地址，或执行 pnpm build。</p>'))
  }
  const urlPath = decodeURIComponent((req.url ?? '/').split('?')[0])
  const safe = normalize(urlPath).replace(/^(\.\.[/\\])+/, '')
  let file = join(distDir, safe)
  if (!existsSync(file) || statSync(file).isDirectory()) file = join(distDir, 'index.html')
  reply.type(MIME[extname(file)] ?? 'application/octet-stream')
  if (file.endsWith('index.html')) reply.header('cache-control', 'no-store')
  return reply.send(createReadStream(file))
})

startPaymentReconcile((m) => app.log.info(m))

await app.listen({ port: config.port, host: config.host })
app.log.warn(`时鉴 API 已启动 http://localhost:${config.port} | riceMock=${config.rice.mock} xjdaoReady=${Boolean(config.xjdao.clientId)}`)
