import { useCallback, useEffect, useState } from 'react'
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom'
import { api, type Activity, type ActivityRegistration } from '../lib/api.ts'
import { useAuth } from '../lib/auth.tsx'
import { LocationPicker } from '../components/AmapMap.tsx'

export function CreateActivity() {
  const { user, loading } = useAuth()
  const nav = useNavigate()
  const [form, setForm] = useState({ title: '', description: '', startAt: '', endAt: '', location: '' })
  const [pos, setPos] = useState<{ lng: number; lat: number } | null>(null)
  const [showMap, setShowMap] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function publish(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true); setError('')
    try {
      const start = new Date(form.startAt)
      if (!form.startAt || !Number.isFinite(start.getTime())) throw new Error('请填写有效的活动时间')
      const end = new Date(form.endAt)
      if (!form.endAt || !Number.isFinite(end.getTime()) || end <= start) throw new Error('结束时间必须晚于开始时间')
      if (start.getTime() <= Date.now()) throw new Error('开始时间必须在将来')
      if (!pos) throw new Error('请先在地图上选择活动地点')
      const activity = await api.post<Activity>('/api/activities', { ...form, startAt: start.toISOString(), endAt: end.toISOString(), lng: pos.lng, lat: pos.lat })
      nav(`/activities/${activity.id}`)
    } catch (err: any) { setError(err.message) } finally { setBusy(false) }
  }
  if (loading) return <div className="sj-page"><div className="sj-empty-block">加载中…</div></div>
  if (!user) return <Navigate to={`/login?next=${encodeURIComponent('/activities/new')}`} replace />
  return <div className="sj-page sj-create-page">
    <button type="button" className="sj-back" onClick={() => nav('/tasks')}>← 返回推荐</button>
    <header className="sj-page-head"><div><div className="sj-kicker">发布 / CREATE</div><h1>发布活动</h1><p className="sj-page-sub">一起见面，一起实践。</p></div></header>
    <section className="sj-publish sj-create-card"><form className="sj-form" onSubmit={publish}>
      <div className="sj-field"><span>发布类型</span><div className="sj-choice">
        <button type="button" onClick={() => nav('/tasks/new')}>找人</button><button type="button" onClick={() => nav('/tasks/new?kind=goods')}>好物</button><button type="button" className="on">活动</button>
      </div></div>
      <label className="sj-field"><span>活动名称</span><input required minLength={2} maxLength={40} value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} /></label>
      <label className="sj-field"><span>活动介绍</span><textarea required minLength={4} maxLength={2000} rows={4} value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} /></label>
      <label className="sj-field"><span>开始时间</span><input required type="datetime-local" value={form.startAt} onChange={e => setForm({ ...form, startAt: e.target.value })} /></label>
      <label className="sj-field"><span>结束时间</span><input required type="datetime-local" value={form.endAt} onChange={e => setForm({ ...form, endAt: e.target.value })} /></label>
      <div className="sj-field">
        <span>活动地点（在地图上选点，必填）</span>
        {pos ? (
          <div className="sj-place-card">
            <div className="sj-place-text">
              <input className="sj-place-input" value={form.location} maxLength={120}
                onChange={e => setForm({ ...form, location: e.target.value })}
                placeholder="补充门牌 / 集合点（可选）" />
              <small>{pos.lng.toFixed(5)}, {pos.lat.toFixed(5)}</small>
            </div>
            <button type="button" className="sj-mini" onClick={() => setShowMap(true)}>重选</button>
            <button type="button" className="sj-mini" onClick={() => { setPos(null); setForm(f => ({ ...f, location: '' })) }}>清除</button>
          </div>
        ) : (
          <button type="button" className="sj-place-pick" onClick={() => setShowMap(true)}>
            <span aria-hidden="true">📍</span> 在地图上选择地点
          </button>
        )}
        {showMap && (
          <>
            <LocationPicker value={pos} onChange={setPos}
              onAddress={(text) => { setForm(f => ({ ...f, location: text.slice(0, 120) })); setShowMap(false) }} />
            <div className="sj-picker-actions">
              <button type="button" className="sj-mini" onClick={() => setShowMap(false)}>收起地图</button>
            </div>
          </>
        )}
      </div>
      <p className="sj-hint">报名无需支付稻米；主办方确认到场后，才会写入参加者的个人实践链，仅参加者本人可见。</p>
      {error && <p className="sj-error" role="alert">{error}</p>}
      <div className="sj-page-actions"><button className="sj-btn" disabled={busy}>{busy ? '发布中…' : '发布活动'}</button><button type="button" className="sj-btn ghost" onClick={() => nav('/tasks')}>取消</button></div>
    </form></section>
  </div>
}

export function ActivityDetail() {
  const { id } = useParams()
  const { user } = useAuth()
  const [activity, setActivity] = useState<Activity | null>(null)
  const [registrations, setRegistrations] = useState<ActivityRegistration[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const load = useCallback(async () => {
    const a = await api.get<Activity>(`/api/activities/${id}`)
    setActivity(a)
    if (a.isOrganizer) setRegistrations(await api.get<ActivityRegistration[]>(`/api/activities/${id}/registrations`))
    else setRegistrations([])
  }, [id])
  useEffect(() => { void load().catch((err: any) => setError(err.message)) }, [load, user?.id])
  async function act(path: string) {
    setBusy(true); setError('')
    try { await api.post(path); await load() } catch (err: any) { setError(err.message) } finally { setBusy(false) }
  }
  if (!activity) return <div className="sj-page"><div className="sj-empty-block">{error || '正在打开…'}</div></div>
  const a = activity
  const ended = !a.endAt || new Date(a.endAt).getTime() <= Date.now()
  return <div className="sj-page">
    <nav className="crumb"><Link to="/tasks">推荐</Link><span>/</span><span>活动</span><span>/</span><span>{a.title}</span></nav>
    <div className="sj-detail"><div className="sj-detail-main">
      <div className="sj-entry-head"><span className="sj-state">活动</span></div>
      <h1 className="sj-detail-title">{a.title}</h1><p className="sj-detail-desc">{a.description}</p>
      <dl className="sj-meta"><div><dt>活动时间</dt><dd>{new Date(a.startAt).toLocaleString('zh-CN')} — {a.endAt ? new Date(a.endAt).toLocaleString('zh-CN') : '结束时间未设置'}</dd></div>
        <div><dt>地点</dt><dd>{a.location}</dd></div><div><dt>主办方</dt><dd>{a.organizer.nickname}</dd></div></dl>
    </div><aside className="sj-detail-side"><section className="sj-action-card">
      <h3>{a.isOrganizer ? '报名管理' : '参加活动'}</h3>
      {!user && <Link className="sj-btn" to={`/login?next=${encodeURIComponent(`/activities/${a.id}`)}`}>登录后报名</Link>}
      {user && !a.isOrganizer && !a.registration && !ended && <button className="sj-btn" disabled={busy} onClick={() => void act(`/api/activities/${a.id}/register`)}>报名参加</button>}
      {!a.isOrganizer && !a.registration && ended && <p className="sj-hint">活动已结束或缺少结束时间，不能报名。</p>}
      {a.registration && <p className="sj-hint">{a.registration.confirmedAt ? '主办方已确认到场，已写入你的实践链。' : '已报名，等待主办方确认到场。'}</p>}
      {a.isOrganizer && <><p className="sj-hint">请在参加者实际到场后逐人确认，确认后写入其个人实践链。</p>
        {!registrations.length && <p className="sj-hint">暂时没有报名。</p>}
        {registrations.map(r => <div key={r.id} className="sj-activity-registration"><span>{r.nickname}<br /><small>{r.handle ? `@${r.handle}` : r.userId}</small></span>{r.confirmedAt ? <span>已确认到场</span> : <button type="button" className="sj-mini" disabled={busy} onClick={() => { if (window.confirm(`确认 ${r.nickname}（${r.handle || r.userId}）已实际到场？`)) void act(`/api/activities/${a.id}/registrations/${r.id}/confirm`) }}>确认到场</button>}</div>)}
      </>}
      {!a.isOrganizer && <p className="sj-hint">报名无需支付稻米。主办方确认到场后，活动名称、时间和地点将写入你的个人实践链，仅你本人可见。</p>}
      {error && <p className="sj-error" role="alert">{error}</p>}
    </section></aside></div>
  </div>
}
