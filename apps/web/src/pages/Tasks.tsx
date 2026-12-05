import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { api, type Activity, type Task } from '../lib/api.ts'
import { useAuth } from '../lib/auth.tsx'
import { MapView, type MapPoint } from '../components/AmapMap.tsx'

export const STATUS_LABEL: Record<string, string> = {
  open: '待匹配', in_progress: '进行中', submitted: '已提交',
  awaiting_payment: '待付款', completed: '已完成', cancelled: '已取消', sold_out: '售罄',
}
const TOPICS = ['住宿', '美食', '活动', '任务', '物品'] as const
type SortMode = 'new' | 'near'
const DALI_CENTER = { lng: 100.164, lat: 25.693 }

function distanceM(a: { lng: number; lat: number }, b: { lng: number; lat: number }) {
  const R = 6371000
  const rad = (x: number) => (x * Math.PI) / 180
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)))
}
function kmText(m: number) {
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`
}

function TopicIcon({ topic }: { topic: typeof TOPICS[number] }) {
  const icons = {
    住宿: <><path d="M3 19V8m0 7h18v4M3 12h17v3M8 12V9h8a4 4 0 0 1 4 3" /><circle cx="6" cy="10" r="1" /></>,
    美食: <><path d="M5 3v6a3 3 0 0 0 6 0V3M8 3v18M16 3v9h4M20 3v18" /></>,
    活动: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M7 3v4m10-4v4M3 10h18M8 14h3m-3 3h6" /></>,
    任务: <><rect x="4" y="4" width="16" height="16" rx="2" /><path d="M8 12l2.5 2.5L16 9" /></>,
    物品: <><path d="M4 8l8-4 8 4v8l-8 4-8-4V8Z" /><path d="M4 8l8 4 8-4M12 12v8" /></>,
  }
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{icons[topic]}</svg>
}

type Kind = 'all' | 'task' | 'goods' | 'activity'

export default function Tasks() {
  const { user } = useAuth()
  const [params] = useSearchParams()
  const nav = useNavigate()
  const [items, setItems] = useState<Task[]>([])
  const [activities, setActivities] = useState<Activity[]>([])
  const [kind, setKind] = useState<Kind>('all')
  const [cat, setCat] = useState('全部')
  const [topic, setTopic] = useState<typeof TOPICS[number] | null>(null)
  const [q, setQ] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const [loading, setLoading] = useState(true)
  const [view, setView] = useState<'list' | 'map'>(params.get('view') === 'map' ? 'map' : 'list')
  const [geoNonce, setGeoNonce] = useState(0)
  const geoRetried = useRef(false)
  const [sort, setSort] = useState<SortMode>('new')
  const [origin, setOrigin] = useState<{ lng: number; lat: number; label: string } | null>(null)
  const [locating, setLocating] = useState(false)
  const [geoHint, setGeoHint] = useState('')

  useEffect(() => {
    let current = true
    const qs = new URLSearchParams({ scope: 'open', kind })
    if (q.trim()) qs.set('q', q.trim())
    if (topic) qs.set('topic', topic)
    if (view === 'map') qs.set('geo', '1')
    if (sort === 'near' && origin) { qs.set('sort', 'near'); qs.set('lng', String(origin.lng)); qs.set('lat', String(origin.lat)) }
    setLoading(true)
    setLoadError(false)
    const activityQs = new URLSearchParams({ active: '1' })
    if (q.trim()) activityQs.set('q', q.trim())
    if (view === 'map') activityQs.set('geo', '1')
    if (sort === 'near' && origin) { activityQs.set('sort', 'near'); activityQs.set('lng', String(origin.lng)); activityQs.set('lat', String(origin.lat)) }
    const includeActivities = (kind === 'all' || kind === 'activity') && (!topic || topic === '活动')
    Promise.allSettled([
      kind === 'activity' ? Promise.resolve([] as Task[]) : api.get<Task[]>(`/api/tasks?${qs}`),
      includeActivities ? api.get<Activity[]>(`/api/activities?${activityQs}`) : Promise.resolve([] as Activity[]),
    ]).then(([tasks, events]) => {
      if (current) {
        const nextTasks = tasks.status === 'fulfilled' ? tasks.value : []
        const nextEvents = events.status === 'fulfilled' ? events.value : []
        setItems(nextTasks)
        setActivities(nextEvents)
        setLoadError(tasks.status === 'rejected' || events.status === 'rejected')
        // 首次进地图：后台还在把文字地点解析成坐标，稍后再取一次
        const waiting = [...nextTasks, ...nextEvents].some((x) => x.lng == null && x.geoSource !== 'failed')
        if (view === 'map' && waiting && !geoRetried.current) {
          geoRetried.current = true
          setTimeout(() => { if (current) setGeoNonce((n) => n + 1) }, 2600)
        }
      }
    }).finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [kind, q, topic, view, geoNonce, sort, origin])

  // 兼容旧的“发布”入口：/tasks?new=1 直接跳到独立发布页
  const newParam = params.get('new')
  const kindParam = params.get('kind')
  useEffect(() => {
    if (newParam === '1') {
      nav(`/tasks/new${kindParam === 'goods' ? '?kind=goods' : ''}`, { replace: true })
    }
  }, [newParam, kindParam, nav])

  const visible = kind === 'goods' && cat !== '全部' ? items.filter((t) => t.category === cat) : items

  async function chooseNear() {
    setSort('near')
    setGeoHint('')
    if (origin) return
    setLocating(true)
    try {
      if (navigator.geolocation) {
        const pos = await new Promise<GeolocationPosition>((resolve, reject) =>
          navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: false, timeout: 6000, maximumAge: 300000 }))
        setOrigin({ lng: pos.coords.longitude, lat: pos.coords.latitude, label: '当前位置' })
        setLocating(false)
        return
      }
    } catch { /* 用户拒绝或超时，退回按地区 */ }
    try {
      const area = user?.area?.trim()
      if (area) {
        const r = await api.get<{ candidates: { name: string; lng: number; lat: number }[] }>(`/api/geo/search?q=${encodeURIComponent(area)}`)
        const c = r.candidates?.[0]
        if (c) { setOrigin({ lng: Number(c.lng), lat: Number(c.lat), label: `你的地区（${area}）` }); setLocating(false); return }
      }
    } catch { /* 继续兜底 */ }
    setOrigin(DALI_CENTER)
    setGeoHint('没拿到定位，先按大理古城算距离')
    setLocating(false)
  }

  const feed = [
    ...activities.map((a) => ({ kind: 'activity' as const, createdAt: a.createdAt || a.startAt, activity: a, lng: a.lng, lat: a.lat })),
    ...visible.map((t) => ({ kind: 'task' as const, createdAt: t.createdAt, task: t, lng: t.lng, lat: t.lat })),
  ].map((x) => ({
    ...x,
    dist: sort === 'near' && origin && x.lng != null && x.lat != null
      ? distanceM(origin, { lng: Number(x.lng), lat: Number(x.lat) })
      : null,
  }))
  const feedSorted = [...feed].sort((a, b) => {
    if (sort === 'near' && origin) {
      if (a.dist == null && b.dist == null) return Date.parse(b.createdAt) - Date.parse(a.createdAt)
      if (a.dist == null) return 1
      if (b.dist == null) return -1
      if (a.dist !== b.dist) return a.dist - b.dist
    }
    return Date.parse(b.createdAt) - Date.parse(a.createdAt)
  })
  const points: MapPoint[] = [
    ...activities.flatMap((a) => (a.lng != null && a.lat != null ? [{
      id: a.id, kind: 'activity' as const, title: a.title,
      meta: `${new Date(a.startAt).toLocaleString('zh-CN')} · ${a.location}`,
      href: `/activities/${a.id}`, lng: Number(a.lng), lat: Number(a.lat), approx: a.geoSource === 'text',
    }] : [])),
    ...visible.flatMap((t) => (t.lng != null && t.lat != null ? [{
      id: t.id, kind: (t.kind === 'goods' ? 'goods' : 'task') as 'goods' | 'task', title: t.title,
      label: t.kind === 'goods' ? (['住宿', '美食', '物品'].includes(t.category ?? '') ? t.category! : '物品') : undefined,
      meta: `${t.rewardGrains} 稻米 · ${t.area ?? '乡里'}`,
      href: `/tasks/${t.id}`, lng: Number(t.lng), lat: Number(t.lat), approx: t.geoSource === 'text',
    }] : [])),
  ]
  const unplaced = visible.length + activities.length - points.length
  const createHref = topic === '活动' || kind === 'activity'
    ? '/activities/new'
    : topic
      ? `/tasks/new?type=${encodeURIComponent(topic)}`
      : `/tasks/new${kind === 'goods' ? '?kind=goods' : ''}`
  const searchVisible = searchOpen || q.length > 0

  return (
    <div className="sj-page">
      <header className="sj-page-head sj-recommend-head">
        <div className="sj-recommend-heading">
          <div className="sj-kicker">推荐 / RECOMMEND</div>
          <h1>在大理，一起生活</h1>
          <p className="sj-page-sub">附近的好去处，正在发生的新连接。</p>
        </div>
        <div className="sj-page-actions">
          <button type="button" className={`sj-icon-btn${searchVisible ? ' on' : ''}`} aria-label="搜索" aria-pressed={searchVisible}
            onClick={() => { if (searchVisible) { setQ(''); setSearchOpen(false) } else setSearchOpen(true) }}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 4 4" /></svg>
          </button>
          <button type="button" className={`sj-btn ghost sj-view-toggle${view === 'map' ? ' on' : ''}`} aria-pressed={view === 'map'}
            onClick={() => setView(view === 'map' ? 'list' : 'map')}>
            {view === 'map' ? '列表' : '地图'}
          </button>
          {user
            ? <button type="button" className="sj-btn" onClick={() => nav(createHref)}>＋ 发布</button>
            : <Link className="sj-btn ghost" to={`/login?next=${encodeURIComponent(createHref)}`}>＋ 发布</Link>}
        </div>
      </header>

      <div className="sj-topic-grid" aria-label="热门搜索">
        {TOPICS.map((item) => (
          <button key={item} type="button" className={`sj-topic${topic === item ? ' on' : ''}`}
            aria-pressed={topic === item} onClick={() => { const next = topic === item ? null : item; setTopic(next); setCat('全部'); if (next === '活动') setKind('activity'); else if (kind === 'activity') setKind('all') }}>
            <TopicIcon topic={item} /><span>{item}</span>
          </button>
        ))}
      </div>
      {searchVisible && (
        <div className="sj-search-row">
          <label className="sj-search-bar">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 4 4" /></svg>
            <input className="sj-search" aria-label="搜索推荐" placeholder="搜标题、说明、地点" value={q} autoFocus
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Escape') { setQ(''); setSearchOpen(false) } }} />
            {q && <button type="button" onClick={() => setQ('')} aria-label="清除搜索">×</button>}
          </label>
          <button type="button" className="sj-search-cancel" onClick={() => { setQ(''); setSearchOpen(false) }}>取消</button>
        </div>
      )}

      {view === 'map' ? (
        <section className="sj-map-block">
          <MapView points={points} />
          <div className="sj-map-meta">
            <span>已标位置 {points.length} 条</span>
            {unplaced > 0 && <span>· {unplaced} 条只有文字地点，暂不上图</span>}
            <Link className="sj-map-meta-link" to={createHref}>发布时选位置 →</Link>
          </div>
        </section>
      ) : (<>
        <div className="sj-recommend-results">
          <h2>此刻推荐</h2>
          <div className="sj-sort" role="group" aria-label="排序方式">
            <button type="button" className={sort === 'new' ? 'on' : ''} aria-pressed={sort === 'new'} onClick={() => setSort('new')}>最新</button>
            <button type="button" className={sort === 'near' ? 'on' : ''} aria-pressed={sort === 'near'} onClick={() => void chooseNear()}>{locating ? '定位中…' : '距离'}</button>
          </div>
        </div>
        {sort === 'near' && <p className="sj-near-hint">{locating ? '正在获取位置…' : origin ? `按${origin.label}排序${geoHint ? ` · ${geoHint}` : ''}` : '正在获取位置…'}</p>}
        {!loading && <div className="sj-feed">
          {feedSorted.map((item) => item.kind === 'activity' ? (
            <Link key={item.activity.id} to={`/activities/${item.activity.id}`} className="sj-card-link">
              <div className="sj-cover sj-cover-ph"><span className="sj-cover-ph-label">活动</span><span className="sj-card-badge">活动</span></div>
              <div className="sj-card-body"><div className="sj-card-title">{item.activity.title}</div><p className="sj-card-desc">{item.activity.description}</p>
                <div className="sj-card-meta"><span>{new Date(item.activity.startAt).toLocaleString('zh-CN')}</span><span>·</span><span>{item.activity.location}</span>{item.dist != null && <><span>·</span><span>{kmText(item.dist)}</span></>}</div>
              </div>
            </Link>
          ) : (
            <Link key={item.task.id} to={`/tasks/${item.task.id}`} className="sj-card-link">
              <div className={`sj-cover${item.task.coverUrl ? '' : ' sj-cover-ph'}`}>
                {item.task.coverUrl
                  ? <img src={item.task.coverUrl} alt="" loading="lazy" />
                  : <span className="sj-cover-ph-label">{item.task.category ?? (item.task.kind === 'goods' ? '物品' : '任务')}</span>}
                <span className={`sj-card-badge${item.task.kind === 'goods' ? ' goods' : ''}`}>
                  {item.task.kind === 'goods' ? (item.task.category ?? '物品') : '任务'}
                </span>
              </div>
              <div className="sj-card-body">
                <div className="sj-card-title">{item.task.title}</div>
                <p className="sj-card-desc">{item.task.description}</p>
                <div className="sj-card-meta">
                  <span className="sj-price">{item.task.rewardGrains}<small>稻米</small></span>
                  <span>·</span>
                  <span>{item.task.area ?? item.task.publisher?.nickname ?? '乡里'}</span>
                  {item.dist != null && <><span>·</span><span>{kmText(item.dist)}</span></>}
                  <span className="sj-meta-side">
                    {item.task.kind === 'goods'
                      ? (item.task.remaining === 0 ? '售罄' : item.task.stock == null ? '不限量' : `余 ${item.task.remaining ?? 0}`)
                      : (item.task.slots && item.task.slots > 1 ? `${item.task.joined ?? 0}/${item.task.slots} 人 · ${STATUS_LABEL[item.task.status] ?? item.task.status}` : STATUS_LABEL[item.task.status] ?? item.task.status)}
                  </span>
                </div>
              </div>
            </Link>
          ))}
        </div>}

        {loading && <div className="sj-empty-block">正在加载…</div>}
        {loadError && <div className="sj-empty-block" role="alert">部分内容加载失败，请检查网络后重试。</div>}
        {!loading && !loadError && !visible.length && !activities.length && (
          <div className="sj-empty-block">
            {topic || q ? '没有找到匹配的内容，换个条件试试。' : <>这里还空着。{user ? '发第一条，让它长起来。' : <Link to="/login?next=/tasks">登录后发第一条</Link>}</>}
          </div>
        )}
      </>)}
    </div>
  )
}
