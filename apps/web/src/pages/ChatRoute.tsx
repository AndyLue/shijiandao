import { useEffect, useRef, useState } from 'react'
import { api, type PlaceCandidate } from '../lib/api.ts'
import './ChatRoute.css'

export type RoutePlan = { mode: 'driving' | 'walking' | null; stops: { name: string; time: string }[] }
type RouteResult = { mode: 'driving' | 'walking'; distance: number; duration: number; imageUrl?: string; legs: { from: string; to: string; distance: number; duration: number; points: [number, number][] }[] }

/** Invalid model output never becomes coordinates or a fabricated route. */
export function splitRouteMarker(raw: string): { text: string; plan: RoutePlan | null; invalid: boolean } {
  const re = /<sj-route>\s*([\s\S]*?)\s*<\/sj-route>/i
  const found = raw.match(re)
  if (!found) {
    const start = raw.search(/<sj-route(?:>|$)/i)
    return start < 0 ? { text: raw, plan: null, invalid: false } : { text: raw.slice(0, start).trim(), plan: null, invalid: true }
  }
  const text = raw.replace(re, '').trim()
  try {
    const v = JSON.parse(found[1])
    if (!Array.isArray(v.stops) || v.stops.length < 2 || v.stops.length > 8 || !v.stops.every((s: any) => typeof s.name === 'string' && s.name.trim().length >= 2 && s.name.trim().length <= 80 && (s.time == null || typeof s.time === 'string'))) throw new Error('invalid')
    return { text, plan: { mode: v.mode === 'walking' || v.mode === 'driving' ? v.mode : null, stops: v.stops.map((s: any) => ({ name: s.name.trim(), time: String(s.time ?? '').slice(0, 80) })) }, invalid: false }
  } catch { return { text, plan: null, invalid: true } }
}

function RouteMap({ result }: { result: RouteResult }) {
  const imageUrl = result.imageUrl
  if (!imageUrl) return <p className="sj-route-error" role="alert">路线已规划，但静态地图暂时没生成，请稍后重试。</p>
  return <div className="sj-route-map-wrap">
    <a className="sj-route-img-link" href={imageUrl} target="_blank" rel="noreferrer">
      <img className="sj-route-img" src={imageUrl} alt="行程路线地图" loading="lazy" />
    </a>
    <p className="sj-route-img-hint">高德真实道路轮廓 · 点图看大图</p>
  </div>
}

const distance = (m: number) => m < 1000 ? `${Math.round(m)} 米` : `${(m / 1000).toFixed(1)} 公里`
const duration = (s: number) => `${Math.max(1, Math.ceil(s / 60))} 分钟`

/** Compare only unambiguous same-day HH:mm values; never invent dates or stop durations. */
function scheduleWarning(a: string, b: string, seconds: number): string | null {
  const clock = /^(\d{1,2}):(\d{2})$/
  const from = a.trim().match(clock), to = b.trim().match(clock)
  if (!from || !to) return null
  const aHour = Number(from[1]), aMinute = Number(from[2]), bHour = Number(to[1]), bMinute = Number(to[2])
  if (aHour > 23 || bHour > 23 || aMinute > 59 || bMinute > 59) return null
  const gap = bHour * 60 + bMinute - aHour * 60 - aMinute
  if (gap < 0) return '时间先后或跨日情况请核对'
  return seconds > gap * 60 ? `两站间隔 ${gap} 分钟，短于预计路程 ${duration(seconds)}，请调整时间` : null
}

export default function ChatRoute({ plan }: { plan: RoutePlan }) {
  const [terms, setTerms] = useState(() => plan.stops.map((s) => s.name))
  const [candidates, setCandidates] = useState<PlaceCandidate[][]>(() => plan.stops.map(() => []))
  const [chosen, setChosen] = useState<(PlaceCandidate | null)[]>(() => plan.stops.map(() => null))
  const [mode, setMode] = useState<'driving' | 'walking' | null>(plan.mode)
  const [searching, setSearching] = useState<number | null>(null)
  const [matching, setMatching] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<RouteResult | null>(null)
  const autoRun = useRef(false)

  async function planRoute(useMode: 'driving' | 'walking', useChosen: PlaceCandidate[]) {
    if (useChosen.length < 2) return
    setBusy(true); setError(''); setResult(null)
    try {
      setResult(await api.post<RouteResult>('/api/geo/route', { mode: useMode, stops: useChosen.map((s) => ({ name: s.name, lng: s.lng, lat: s.lat })) }))
    } catch (e: any) { setError(e?.message || '路线规划失败，请重试') }
    finally { setBusy(false) }
  }

  // 进卡片先按站名各搜一次，默认选第一条；都匹配上就直接出路线，不让用户逐站点
  useEffect(() => {
    if (autoRun.current) return
    autoRun.current = true
    void (async () => {
      const found = await Promise.all(plan.stops.map(async (stop) => {
        try {
          const r = await api.get<{ candidates: PlaceCandidate[] }>(`/api/geo/search?q=${encodeURIComponent(stop.name.trim())}`)
          return { candidates: r.candidates, picked: r.candidates[0] ?? null }
        } catch { return { candidates: [] as PlaceCandidate[], picked: null } }
      }))
      setCandidates((old) => old.map((v, i) => found[i]?.candidates ?? v))
      const picked = found.map((f) => f.picked)
      setChosen(picked)
      setMatching(false)
      const missing = plan.stops.filter((_, i) => !picked[i]).map((s) => s.name)
      if (missing.length) {
        setError(`没搜到：${missing.join('、')}，点“更换”手动搜一下`)
        return
      }
      const autoMode = mode ?? 'driving'
      if (!mode) setMode(autoMode)
      await planRoute(autoMode, picked as PlaceCandidate[])
    })()
  }, [plan, mode])

  async function search(index: number) {
    const term = terms[index].trim()
    if (term.length < 2) { setError('地点至少输入两个字'); return }
    setSearching(index); setError('')
    try {
      const r = await api.get<{ candidates: PlaceCandidate[] }>(`/api/geo/search?q=${encodeURIComponent(term)}`)
      setCandidates((old) => old.map((v, i) => i === index ? r.candidates : v))
      if (!r.candidates.length) setError(`没有找到“${term}”，请补充城市或详细地址后重试`)
    } catch (e: any) { setError(e?.message || '地点搜索失败') }
    finally { setSearching(null) }
  }

  function generate() {
    if (!mode || chosen.some((s) => !s)) return
    void planRoute(mode, chosen as PlaceCandidate[])
  }

  return <div className="sj-route-card">
    <div className="sj-route-head"><div><b>行程路线</b><span>{matching ? '正在匹配地点…' : '已按搜索首条自动填入，可直接换站'}</span></div></div>
    <div className="sj-route-stops">
      {plan.stops.map((stop, i) => <div className="sj-route-stop" key={i}>
        <span className="sj-route-step">{i + 1}</span><div className="sj-route-stop-body">
          <div className="sj-route-stop-title"><b>{chosen[i]?.name || stop.name}</b><span>{stop.time || '未指定时间'}</span></div>
          {chosen[i] ? <div className="sj-route-selected"><span>{chosen[i]!.address || chosen[i]!.area || '已确认地点'}</span><button type="button" onClick={() => { setChosen((old) => old.map((v, k) => k === i ? null : v)); setResult(null) }}>更换</button></div> : <>
            <div className="sj-route-search"><input aria-label={`搜索第${i + 1}站`} disabled={searching === i} value={terms[i]} onChange={(e) => { const value = e.target.value; setTerms((old) => old.map((v, k) => k === i ? value : v)); setCandidates((old) => old.map((v, k) => k === i ? [] : v)) }} /><button type="button" disabled={searching !== null} onClick={() => void search(i)}>{searching === i ? '搜索中' : '搜索地点'}</button></div>
            {candidates[i].length > 0 && <div className="sj-route-candidates">{candidates[i].map((p, j) => <button type="button" key={`${p.id}-${j}`} onClick={() => { const next = chosen.map((v, k) => k === i ? p : v); setChosen(next); setCandidates((old) => old.map((v, k) => k === i ? [] : v)); setResult(null); setError(''); if (next.every((x) => x) && mode) void planRoute(mode, next as PlaceCandidate[]) }}><b>{p.name}</b><span>{[p.area, p.address].filter(Boolean).join(' · ') || '请确认地点'}</span></button>)}</div>}
          </>}
        </div>
      </div>)}
    </div>
    <div className="sj-route-controls"><span>出行方式</span>{(['driving', 'walking'] as const).map((m) => <button type="button" key={m} className={mode === m ? 'on' : ''} aria-pressed={mode === m} onClick={() => { setMode(m); setResult(null); if (chosen.every((x) => x)) void planRoute(m, chosen as PlaceCandidate[]) }}>{m === 'driving' ? '驾车' : '步行'}</button>)}<button type="button" className="sj-route-generate" disabled={!mode || chosen.some((s) => !s) || busy} onClick={() => void generate()}>{busy ? '规划中…' : '生成路线'}</button></div>
    {error && <p className="sj-route-error" role="alert">{error}</p>}
    {result && <><RouteMap result={result} /><div className="sj-route-summary"><b>约 {distance(result.distance)} · {duration(result.duration)}</b><span>高德预估，不含停留时间；实际以路况为准。时间需自行核对。</span>{result.legs.map((leg, i) => <div key={i}>{i + 1} → {i + 2} · {distance(leg.distance)} · {duration(leg.duration)}{scheduleWarning(plan.stops[i].time, plan.stops[i + 1].time, leg.duration) && <p className="sj-route-warning">{scheduleWarning(plan.stops[i].time, plan.stops[i + 1].time, leg.duration)}（按同一天估算）</p>}</div>)}</div></>}
  </div>
}
