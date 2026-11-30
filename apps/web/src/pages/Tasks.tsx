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

  useEffect(() => {
    let current = true
    const qs = new URLSearchParams({ scope: 'open', kind })
    if (q.trim()) qs.set('q', q.trim())
    if (topic) qs.set('topic', topic)
    if (view === 'map') qs.set('geo', '1')
    setLoading(true)
    setLoadError(false)
    const activityQs = new URLSearchParams({ active: '1' })
    if (q.trim()) activityQs.set('q', q.trim())
    if (view === 'map') activityQs.set('geo', '1')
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
  }, [kind, q, topic, view, geoNonce])

  // 兼容旧的“发布”入口：/tasks?new=1 直接跳到独立发布页
  const newParam = params.get('new')
  const kindParam = params.get('kind')
  useEffect(() => {
    if (newParam === '1') {
      nav(`/tasks/new${kindParam === 'goods' ? '?kind=goods' : ''}`, { replace: true })
    }
  }, [newParam, kindParam, nav])

  const visible = kind === 'goods' && cat !== '全部' ? items.filter((t) => t.category === cat) : items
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
        <div className="sj-recommend-results"><h2>此刻推荐</h2><span>FOR YOU</span></div>
        {!loading && <div className="sj-feed">
          {activities.map((a) => (
            <Link key={a.id} to={`/activities/${a.id}`} className="sj-card-link">
              <div className="sj-cover sj-cover-ph"><span className="sj-cover-ph-label">活动</span><span className="sj-card-badge">活动</span></div>
              <div className="sj-card-body"><div className="sj-card-title">{a.title}</div><p className="sj-card-desc">{a.description}</p>
                <div className="sj-card-meta"><span>{new Date(a.startAt).toLocaleString('zh-CN')}</span><span>·</span><span>{a.location}</span></div>
              </div>
            </Link>
          ))}
          {visible.map((t) => (
            <Link key={t.id} to={`/tasks/${t.id}`} className="sj-card-link">
              <div className={`sj-cover${t.coverUrl ? '' : ' sj-cover-ph'}`}>
                {t.coverUrl
                  ? <img src={t.coverUrl} alt="" loading="lazy" />
                  : <span className="sj-cover-ph-label">{t.category ?? (t.kind === 'goods' ? '物品' : '任务')}</span>}
                <span className={`sj-card-badge${t.kind === 'goods' ? ' goods' : ''}`}>
                  {t.kind === 'goods' ? (t.category ?? '物品') : '任务'}
                </span>
              </div>
              <div className="sj-card-body">
                <div className="sj-card-title">{t.title}</div>
                <p className="sj-card-desc">{t.description}</p>
                <div className="sj-card-meta">
                  <span className="sj-price">{t.rewardGrains}<small>稻米</small></span>
                  <span>·</span>
                  <span>{t.area ?? t.publisher?.nickname ?? '乡里'}</span>
                  <span className="sj-meta-side">
                    {t.kind === 'goods'
                      ? (t.remaining === 0 ? '售罄' : t.stock == null ? '不限量' : `余 ${t.remaining ?? 0}`)
                      : (t.slots && t.slots > 1 ? `${t.joined ?? 0}/${t.slots} 人 · ${STATUS_LABEL[t.status] ?? t.status}` : STATUS_LABEL[t.status] ?? t.status)}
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
