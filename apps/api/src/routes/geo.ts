import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { config } from '../config.ts'
import { currentUser } from '../session.ts'
import { amapReady, geocodeAddress, parsePoint, reverseGeocode, searchPlaces } from '../geo.ts'
import { planRoute, staticMapUrl } from '../route-planning.ts'

const unauthorized = (reply: any) => reply.code(401).send({ ok: false, error: { code: 'UNAUTHORIZED', message: '请先登录' } })

/** 刚算好的路线图缓存：只给本人、短时有效，避免把服务端 key 暴露到浏览器 */
const routeImages = new Map<string, { userId: string; points: [number, number][]; stops: { name: string; lng: number; lat: number }[]; expires: number }>()
const ROUTE_IMAGE_TTL = 15 * 60 * 1000

function rememberRoute(userId: string, points: [number, number][], stops: { name: string; lng: number; lat: number }[]) {
  const now = Date.now()
  for (const [id, item] of routeImages) if (item.expires <= now) routeImages.delete(id)
  while (routeImages.size >= 200) routeImages.delete(routeImages.keys().next().value as string)
  const id = randomUUID()
  routeImages.set(id, { userId, points, stops, expires: now + ROUTE_IMAGE_TTL })
  return `/api/geo/route-image/${id}.png`
}

export async function geoRoutes(app: FastifyInstance) {
  app.get('/api/geo/status', async () => ({
    ok: true, data: { enabled: amapReady() },
  }))

  /** 对话/发布选点：按描述搜地点，返回可点选的候选（店名、地址、坐标） */
  app.get('/api/geo/search', async (req, reply) => {
    if (!currentUser(req)) return unauthorized(reply)
    const q = String((req.query as any)?.q ?? '').trim().slice(0, 80)
    if (q.length < 2) return { ok: true, data: { query: q, candidates: [] } }
    return { ok: true, data: { query: q, candidates: await searchPlaces(q) } }
  })

  /** 路线仅接受用户确认的地点；上游失败时不画直线冒充道路。 */
  app.post('/api/geo/route', async (req, reply) => {
    if (!currentUser(req)) return unauthorized(reply)
    const body = (req.body ?? {}) as any
    if (!['driving', 'walking'].includes(body.mode) || !Array.isArray(body.stops) || body.stops.length < 2 || body.stops.length > 8) {
      return reply.code(422).send({ ok: false, error: { code: 'INVALID_INPUT', message: '请选择步行或驾车，并确认 2 至 8 个地点' } })
    }
    const stops = body.stops.map((s: any) => {
      if (typeof s?.name !== 'string' || !s.name.trim() || typeof s.lng !== 'number' || typeof s.lat !== 'number') return null
      const point = parsePoint(s.lng, s.lat)
      return point ? { name: s.name.trim().slice(0, 80), ...point } : null
    })
    if (stops.some((s: any) => !s)) return reply.code(422).send({ ok: false, error: { code: 'INVALID_INPUT', message: '地点或坐标不合法' } })
    try {
      const route = await planRoute(body.mode, stops as { name: string; lng: number; lat: number }[])
      const points = route.legs.flatMap((leg) => leg.points)
      const imageUrl = rememberRoute(currentUser(req)!.id, points, stops as { name: string; lng: number; lat: number }[])
      return { ok: true, data: { ...route, imageUrl } }
    } catch (e: any) { return reply.code(502).send({ ok: false, error: { code: 'ROUTE_UNAVAILABLE', message: e?.message || '路线规划暂不可用' } }) }
  })

  /** 路线静态图：高德 JS 地图不可用时也能看到真实道路轮廓，key 只在服务端使用 */
  app.get('/api/geo/route-image/:file', async (req, reply) => {
    const user = currentUser(req)
    if (!user) return unauthorized(reply)
    const file = String((req.params as any)?.file ?? '')
    const id = file.endsWith('.png') ? file.slice(0, -4) : ''
    const item = id ? routeImages.get(id) : null
    if (!item || item.expires <= Date.now() || item.userId !== user.id) {
      return reply.code(404).send({ ok: false, error: { code: 'NOT_FOUND', message: '路线图不存在或已过期' } })
    }
    if (!config.amap.webKey || !item.points.length) {
      return reply.code(502).send({ ok: false, error: { code: 'ROUTE_IMAGE_UNAVAILABLE', message: '路线图暂不可用' } })
    }
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 10000)
    try {
      const res = await fetch(staticMapUrl(config.amap.webKey, item.points, item.stops), { signal: ctrl.signal })
      const type = res.headers.get('content-type') || ''
      const body = res.ok && type.startsWith('image/') ? Buffer.from(await res.arrayBuffer()) : null
      if (!body || body.length < 1000) throw new Error('bad image')
      return reply.header('cache-control', 'private, max-age=600').type('image/png').send(body)
    } catch {
      return reply.code(502).send({ ok: false, error: { code: 'ROUTE_IMAGE_UNAVAILABLE', message: '路线图暂不可用' } })
    } finally { clearTimeout(timer) }
  })

  /** 发布选点时用：把用户输入的地点解析成坐标，解析不到返回 null */
  app.get('/api/geo/geocode', async (req, reply) => {
    if (!currentUser(req)) return unauthorized(reply)
    if (!amapReady()) return { ok: true, data: null }
    const text = String((req.query as any)?.text ?? '').trim()
    if (text.length < 2) return { ok: true, data: null }
    return { ok: true, data: await geocodeAddress(text) }
  })

  /** 地图点选后用：把坐标翻译成能看懂的地点文字 */
  app.get('/api/geo/regeo', async (req, reply) => {
    if (!currentUser(req)) return unauthorized(reply)
    if (!amapReady()) return { ok: true, data: null }
    const point = parsePoint((req.query as any)?.lng, (req.query as any)?.lat)
    if (!point) return reply.code(422).send({ ok: false, error: { code: 'INVALID_INPUT', message: '坐标不合法' } })
    return { ok: true, data: await reverseGeocode(point.lng, point.lat) }
  })
}
