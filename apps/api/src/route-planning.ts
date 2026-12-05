import { config } from './config.ts'
import { parsePoint } from './geo.ts'

export type RouteStop = { name: string; lng: number; lat: number }
export type TravelMode = 'driving' | 'walking'

/** A road geometry is returned only when AMap actually returns a route. */
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const isQpsLimit = (json: any) => /CUQPS|QPS|LIMIT/i.test(String(json?.info ?? '')) || String(json?.infocode ?? '') === '10021'

export async function planRoute(mode: TravelMode, stops: RouteStop[]) {
  if (!config.amap.webKey) throw new Error('地图路线服务未配置')
  const legs: { from: string; to: string; distance: number; duration: number; points: [number, number][] }[] = []
  let lastRequest = 0
  for (let i = 1; i < stops.length; i++) {
    const from = stops[i - 1], to = stops[i]
    const url = new URL(`https://restapi.amap.com/v3/direction/${mode}`)
    url.searchParams.set('key', config.amap.webKey)
    url.searchParams.set('origin', `${from.lng},${from.lat}`)
    url.searchParams.set('destination', `${to.lng},${to.lat}`)
    url.searchParams.set('extensions', 'base')
    let json: any = null
    for (let attempt = 0; attempt < 4; attempt++) {
      // 高德 Web 服务默认 3 次/秒；8 个点连续请求会在第 4 段被限流，先控速再重试
      const wait = Math.max(0, 380 - (Date.now() - lastRequest))
      if (wait > 0) await sleep(wait)
      lastRequest = Date.now()
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(10000) })
        if (!response.ok) throw new Error('upstream')
        json = await response.json()
      } catch {
        if (attempt === 3) throw new Error(`第 ${i} 段路线服务暂不可用，请稍后重试`)
        await sleep(700)
        continue
      }
      if (json?.status === '1') break
      if (!isQpsLimit(json)) break
      if (attempt === 3) throw new Error(`第 ${i} 段路线请求过于频繁，请稍后重试`)
      await sleep(1200)
    }
    const path = json?.status === '1' && Array.isArray(json.route?.paths) ? json.route.paths[0] : null
    const numeric = (v: unknown) => typeof v === 'number' || (typeof v === 'string' && /^\d+(?:\.\d+)?$/.test(v))
    const distance = Number(path?.distance), duration = Number(path?.duration)
    if (!path || !numeric(path.distance) || !numeric(path.duration) || !Array.isArray(path.steps) || !Number.isFinite(distance) || !Number.isFinite(duration) || distance < 0 || duration < 0) {
      throw new Error(`第 ${i} 段无法规划，请检查地点或更换出行方式`)
    }
    const points: [number, number][] = []
    for (const step of path.steps) {
      if (typeof step?.polyline !== 'string') continue
      for (const pair of step.polyline.split(';')) {
        const parts = pair.split(',')
        if (parts.length !== 2 || !parts[0].trim() || !parts[1].trim()) continue
        const p = parsePoint(parts[0], parts[1])
        if (p && (!points.length || points[points.length - 1][0] !== p.lng || points[points.length - 1][1] !== p.lat)) points.push([p.lng, p.lat])
      }
    }
    if (points.length < 2) throw new Error(`第 ${i} 段未返回可显示的道路路线`)
    legs.push({ from: from.name, to: to.name, distance, duration, points })
  }
  return { mode, legs, distance: legs.reduce((n, x) => n + x.distance, 0), duration: legs.reduce((n, x) => n + x.duration, 0) }
}

/**
 * 静态路线图 URL：同一个高德 Web 服务 key 直接出真实道路轮廓。
 * JS 地图需要额外安全密钥，缺它时地图会白屏；静态图是稳定的兜底。
 */
export function staticMapUrl(key: string, points: [number, number][], stops: { name: string; lng: number; lat: number }[]) {
  const clean = points.filter(([lng, lat]) => Number.isFinite(lng) && Number.isFinite(lat) && Math.abs(lng) <= 180 && Math.abs(lat) <= 90)
  if (!clean.length) throw new Error('没有可显示的道路点')
  const lngs = clean.map((p) => p[0])
  const lats = clean.map((p) => p[1])
  const span = Math.max(Math.max(...lngs) - Math.min(...lngs), Math.max(...lats) - Math.min(...lats), 0.002)
  const zoom = Math.min(15, Math.max(4, Math.round(Math.log2(180 / span))))
  const markers = stops.map((s, i) => `mid,0x9a68e6,${String.fromCharCode(65 + Math.min(25, i))}:${s.lng.toFixed(6)},${s.lat.toFixed(6)}`).join('|')
  const build = (limit: number) => {
    const step = Math.max(1, Math.ceil(clean.length / limit))
    const sampled = clean.filter((_, i) => i % step === 0 || i === clean.length - 1)
    const url = new URL('https://restapi.amap.com/v3/staticmap')
    url.searchParams.set('key', key)
    url.searchParams.set('zoom', String(zoom))
    url.searchParams.set('size', '750*420')
    url.searchParams.set('scale', '2')
    url.searchParams.set('paths', `6,0x9a68e6,1,,:${sampled.map(([lng, lat]) => `${lng.toFixed(6)},${lat.toFixed(6)}`).join(';')}`)
    if (markers) url.searchParams.set('markers', markers)
    return url
  }
  let url = build(60)
  for (const limit of [40, 26, 16]) {
    if (url.href.length <= 1800) break
    url = build(limit)
  }
  if (url.href.length > 3800) throw new Error('路线点过多，无法生成静态图')
  return url
}
