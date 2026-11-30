import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../lib/api.ts'
import { loadAmap } from '../lib/amap.ts'

export type MapPoint = {
  id: string
  kind: 'task' | 'goods' | 'activity'
  title: string
  meta: string
  href: string
  lng: number
  lat: number
  /** 由文字地点解析来的坐标，位置是近似的 */
  approx: boolean
  /** 图钉文字，默认按 kind 推导；选点时用「位置」 */
  label?: string
}

const DALI: [number, number] = [100.267, 25.606]
/** 地图只标这五种发布类型，不再出现「找人 / 找事」这类旧说法 */
export const MAP_LABELS = ['住宿', '美食', '活动', '任务', '物品'] as const
const pinText = (kind: MapPoint['kind']) => (kind === 'activity' ? '活动' : kind === 'goods' ? '物品' : '任务')
const pinLabel = (p: MapPoint) => (p.label === '位置' ? '位置' : p.label && (MAP_LABELS as readonly string[]).includes(p.label) ? p.label : pinText(p.kind))

function markerContent(p: MapPoint, onPick: (p: MapPoint) => void) {
  const el = document.createElement('button')
  el.type = 'button'
  el.className = `sj-map-pin ${p.kind}${p.approx ? ' approx' : ''}`
  el.title = p.title
  el.innerHTML = `<i aria-hidden="true"></i><span>${pinLabel(p)}</span>`
  el.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); onPick(p) })
  return el
}

export function MapView({ points }: { points: MapPoint[] }) {
  const box = useRef<HTMLDivElement>(null)
  const mapRef = useRef<any>(null)
  const markersRef = useRef<any[]>([])
  const [active, setActive] = useState<MapPoint | null>(null)
  const [error, setError] = useState('')
  const [ready, setReady] = useState(false)

  useEffect(() => {
    let alive = true
    void (async () => {
      const AMap = await loadAmap()
      if (!alive) return
      if (!AMap || !box.current) { setError('地图未配置或加载失败'); return }
      const map = new AMap.Map(box.current, { zoom: 10.5, center: DALI, viewMode: '2D' })
      mapRef.current = map
      setReady(true)
    })()
    return () => { alive = false; try { mapRef.current?.destroy?.() } catch { /* noop */ } mapRef.current = null }
  }, [])

  useEffect(() => {
    const AMap = window.AMap
    const map = mapRef.current
    if (!ready || !AMap || !map) return
    map.remove(markersRef.current)
    markersRef.current = points.map((p) => {
      const marker = new AMap.Marker({ position: [p.lng, p.lat], content: markerContent(p, setActive), anchor: 'bottom-center', title: p.title })
      return marker
    })
    if (markersRef.current.length) map.add(markersRef.current)
    if (points.length) map.setFitView(markersRef.current, false, [48, 48, 48, 48], 14)
    else map.setZoomAndCenter(10.5, DALI)
  }, [points, ready])

  return (
    <div className="sj-map-shell">
      <div className="sj-map" ref={box} role="application" aria-label="发布地图" />
      {!points.length && !error && <div className="sj-map-msg">这里还没有带位置的发布。</div>}
      {error && <div className="sj-map-msg" role="alert">{error}</div>}
      {active && (
        <div className="sj-map-card">
          <div>
            <b>{active.title}</b>
            <span>{active.meta}{active.approx ? ' · 文字地点，位置近似' : ''}</span>
          </div>
          <Link to={active.href}>查看 →</Link>
          <button type="button" className="sj-map-close" aria-label="关闭" onClick={() => setActive(null)}>×</button>
        </div>
      )}
    </div>
  )
}

/** 发布会话里的地图选点：点一下或拖动图钉，坐标随之上报 */
export function LocationPicker({ value, onChange, onAddress }: {
  value: { lng: number; lat: number } | null
  onChange: (v: { lng: number; lat: number } | null) => void
  onAddress?: (text: string) => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const mapRef = useRef<any>(null)
  const markerRef = useRef<any>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [label, setLabel] = useState('')

  useEffect(() => {
    let alive = true
    void (async () => {
      const AMap = await loadAmap()
      if (!alive) return
      if (!AMap || !box.current) { setError('地图未配置或加载失败，可只填文字地点'); return }
      const start = value ? [value.lng, value.lat] : DALI
      const map = new AMap.Map(box.current, { zoom: value ? 15 : 11, center: start, viewMode: '2D' })
      mapRef.current = map
      const emptyPoint: MapPoint = { id: 'pick', kind: 'task', title: '位置', meta: '', href: '', lng: DALI[0], lat: DALI[1], approx: false, label: '位置' }
      const apply = (lng: number, lat: number) => {
        const point = { lng: Math.round(lng * 1e6) / 1e6, lat: Math.round(lat * 1e6) / 1e6 }
        onChange(point)
        setBusy(true)
        void api.get<{ formatted: string | null; area: string | null } | null>(`/api/geo/regeo?lng=${point.lng}&lat=${point.lat}`)
          .then((r) => {
            const text = r?.formatted || r?.area || ''
            setLabel(text)
            if (text) onAddress?.(text)
          })
          .catch(() => {})
          .finally(() => setBusy(false))
      }
      const ensureMarker = (lng: number, lat: number) => {
        if (markerRef.current) { markerRef.current.setPosition([lng, lat]); return markerRef.current }
        const marker = new AMap.Marker({
          position: [lng, lat], anchor: 'bottom-center', draggable: true,
          content: markerContent({ ...emptyPoint, lng, lat }, () => {}),
        })
        marker.on('dragend', () => {
          const pos = marker.getPosition()
          if (pos) apply(pos.getLng(), pos.getLat())
        })
        map.add(marker)
        markerRef.current = marker
        return marker
      }
      if (value) { ensureMarker(value.lng, value.lat); setLabel('已选位置') }
      map.on('click', (e: any) => {
        const lng = e.lnglat.getLng()
        const lat = e.lnglat.getLat()
        ensureMarker(lng, lat)
        apply(lng, lat)
      })
    })()
    return () => { alive = false; try { mapRef.current?.destroy?.() } catch { /* noop */ } mapRef.current = null; markerRef.current = null }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div className="sj-picker">
      <div className="sj-picker-map" ref={box} role="application" aria-label="选择发布位置" />
      {error && <p className="sj-picker-hint" role="alert">{error}</p>}
      {!error && <p className="sj-picker-hint">{busy ? '正在解析地点…' : label || (value ? '已选位置' : '点地图放图钉，位置会随发布一起存下')}</p>}
      {value && <button type="button" className="sj-mini" onClick={() => { onChange(null); markerRef.current?.setMap?.(null); markerRef.current = null; setLabel('') }}>清除位置</button>}
    </div>
  )
}
