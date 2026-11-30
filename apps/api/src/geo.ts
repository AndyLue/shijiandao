import { config } from './config.ts'

export type GeoPoint = {
  lng: number
  lat: number
  level?: string | null
  formatted?: string | null
}

export const amapReady = () => Boolean(config.amap.webKey)

/** 只接受地球范围内的合法坐标，避免把发布点标到海里去 */
export function parsePoint(lng: any, lat: any) {
  const a = Number(lng)
  const b = Number(lat)
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null
  if (Math.abs(a) < 1e-6 && Math.abs(b) < 1e-6) return null
  // 只收中国境内的点：这个产品只在大理/国内使用，避免误点落到海里或国外
  if (a < 73 || a > 135.5 || b < 3 || b > 54) return null
  return { lng: Math.round(a * 1e6) / 1e6, lat: Math.round(b * 1e6) / 1e6 }
}

async function getJson(url: URL, timeoutMs = 4000): Promise<any | null> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(url, { signal: ctrl.signal })
    if (!res.ok) return null
    return await res.json()
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** 文字地点 → 坐标。解析不到就返回 null，绝不猜一个点。 */
export async function geocodeAddress(text: string, city = '大理'): Promise<GeoPoint | null> {
  const address = text.trim().slice(0, 80)
  if (!amapReady() || !address) return null
  const url = new URL('https://restapi.amap.com/v3/geocode/geo')
  url.searchParams.set('key', config.amap.webKey)
  url.searchParams.set('address', address)
  if (city) url.searchParams.set('city', city)
  const json = await getJson(url)
  const g = json?.status === '1' && Array.isArray(json.geocodes) ? json.geocodes[0] : null
  if (!g?.location) return null
  const [lng, lat] = String(g.location).split(',').map(Number)
  const p = parsePoint(lng, lat)
  if (!p) return null
  return { ...p, level: g.level ?? null, formatted: g.formatted_address ?? null }
}

export type PlaceCandidate = {
  id: string
  name: string
  address: string | null
  area: string | null
  lng: number
  lat: number
  source: 'poi' | 'geocode'
}

/**
 * 给对话/发布用的地点搜索：优先高德 POI（能显示店名/地点名），
 * 搜不到再退回地理编码。返回的每个候选都是可点选的具体坐标。
 */
export async function searchPlaces(text: string, city = '大理'): Promise<PlaceCandidate[]> {
  const q = String(text ?? '').trim().slice(0, 80)
  if (!amapReady() || q.length < 2) return []
  const url = new URL('https://restapi.amap.com/v3/place/text')
  url.searchParams.set('key', config.amap.webKey)
  url.searchParams.set('keywords', q)
  if (city) url.searchParams.set('city', city)
  url.searchParams.set('citylimit', 'false')
  url.searchParams.set('offset', '8')
  url.searchParams.set('page', '1')
  url.searchParams.set('extensions', 'base')
  const json = await getJson(url)
  const pois = json?.status === '1' && Array.isArray(json.pois) ? json.pois : []
  const out: PlaceCandidate[] = []
  const seen = new Set<string>()
  for (const poi of pois) {
    const location = String(poi?.location ?? '')
    const [lng, lat] = location.split(',').map(Number)
    const p = parsePoint(lng, lat)
    if (!p) continue
    const name = String(poi?.name ?? '').trim().slice(0, 60) || q
    const address = typeof poi?.address === 'string' && poi.address.trim() ? poi.address.trim().slice(0, 100) : null
    const area = [poi?.cityname, poi?.adname].filter((x: any) => typeof x === 'string' && x.trim()).join(' · ') || null
    const key = `${p.lng},${p.lat},${name}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      id: String(poi?.id ?? `poi-${out.length}`),
      name, address, area, lng: p.lng, lat: p.lat, source: 'poi',
    })
    if (out.length >= 6) break
  }
  if (out.length) {
    // 大理产品优先：高德的 POI 搜索会跨城返回（比如搜酒店可能给昆明），
    // 先把大理范围内的候选排前面；一个都没有时再用地理编码兜底。
    const local = out.filter((p) => p.lng >= 99.5 && p.lng <= 101.5 && p.lat >= 24.5 && p.lat <= 26.5)
    if (local.length) return local.slice(0, 6)
  }
  const g = await geocodeAddress(q, city)
  if (g) return [{ id: 'geocode', name: q, address: g.formatted ?? null, area: null, lng: g.lng, lat: g.lat, source: 'geocode' }]
  return out.slice(0, 6)
}

/** 坐标 → 文字地址（发布选点后回填地点） */
export async function reverseGeocode(lng: number, lat: number): Promise<{ formatted: string | null; area: string | null } | null> {
  const p = parsePoint(lng, lat)
  if (!amapReady() || !p) return null
  const url = new URL('https://restapi.amap.com/v3/geocode/regeo')
  url.searchParams.set('key', config.amap.webKey)
  url.searchParams.set('location', `${p.lng},${p.lat}`)
  const json = await getJson(url)
  const r = json?.status === '1' ? json.regeocode : null
  if (!r) return null
  const comp = r.addressComponent ?? {}
  const area = [comp.township, comp.district].filter((x: any) => typeof x === 'string' && x).join(' · ') || null
  return { formatted: r.formatted_address ? String(r.formatted_address) : null, area }
}
