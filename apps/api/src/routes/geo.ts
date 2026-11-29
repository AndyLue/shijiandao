import type { FastifyInstance } from 'fastify'
import { currentUser } from '../session.ts'
import { amapReady, geocodeAddress, parsePoint, reverseGeocode } from '../geo.ts'

const unauthorized = (reply: any) => reply.code(401).send({ ok: false, error: { code: 'UNAUTHORIZED', message: '请先登录' } })

export async function geoRoutes(app: FastifyInstance) {
  app.get('/api/geo/status', async () => ({
    ok: true, data: { enabled: amapReady() },
  }))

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
