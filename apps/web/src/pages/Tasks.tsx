import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { api, type Task } from '../lib/api.ts'
import { useAuth } from '../lib/auth.tsx'
import { Money } from '../components/Bits.tsx'

export const STATUS_LABEL: Record<string, string> = {
  open: '待匹配', in_progress: '进行中', submitted: '已提交',
  awaiting_payment: '待付款', completed: '已完成', cancelled: '已取消',
}
const CATEGORIES = ['住宿', '餐饮', '手艺', '物品', '其他']

type Kind = 'all' | 'task' | 'goods'

export default function Tasks() {
  const { user } = useAuth()
  const [params] = useSearchParams()
  const nav = useNavigate()
  const [items, setItems] = useState<Task[]>([])
  const [kind, setKind] = useState<Kind>('all')
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(params.get('new') === '1')
  const [form, setForm] = useState({
    title: '', description: '', skills: '', area: '', rewardGrains: '20',
    category: '住宿', stock: '', coverUrl: '',
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  const load = useCallback(() => {
    const qs = new URLSearchParams({ scope: 'open', kind })
    if (q.trim()) qs.set('q', q.trim())
    api.get<Task[]>(`/api/tasks?${qs}`).then(setItems).catch(() => {})
  }, [kind, q])
  useEffect(() => { load() }, [load])

  async function pickCover(file: File | undefined) {
    if (!file) return
    if (file.size > 3 * 1024 * 1024) { setError('图片不能超过 3MB'); return }
    const dataUrl = await new Promise<string>((res, rej) => {
      const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = rej; r.readAsDataURL(file)
    })
    try {
      const up = await api.post<{ url: string }>('/api/uploads', { dataUrl })
      setForm((f) => ({ ...f, coverUrl: up.url }))
      setError('')
    } catch (e: any) { setError(e.message) }
  }

  async function publish() {
    const tab = window.open('', '_blank')
    setBusy(true); setError('')
    try {
      const t = await api.post<Task>('/api/tasks', {
        ...form, kind,
        skills: form.skills.split(/[,，\s]+/).filter(Boolean).slice(0, 6),
      })
      if (t.share) {
        try { await navigator.clipboard.writeText(t.share.text) } catch { /* ignore */ }
        if (tab) tab.location.href = t.share.composeUrl
        else window.open(t.share.composeUrl, '_blank')
      } else if (tab) tab.close()
      nav(`/tasks/${t.id}?share=1`)
    } catch (e: any) { tab?.close(); setError(e.message) } finally { setBusy(false) }
  }

  const publishKind = kind === 'goods' ? 'goods' : 'task'

  return (
    <div className="wrap page">
      <header className="section-head">
        <div>
          <span className="eyebrow">推荐</span>
          <h1>乡里正在发生的事</h1>
        </div>
        <button className="btn btn-sm" onClick={() => setOpen((v) => !v)}>
          {open ? '收起' : '发布'}
        </button>
      </header>

      <div className="feed-tabs">
        {([['all', '全部'], ['task', '有事找人'], ['goods', '有货可买']] as [Kind, string][]).map(([k, label]) => (
          <button key={k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>{label}</button>
        ))}
        <input className="feed-search" placeholder="搜标题、说明、地点" value={q}
          onChange={(e) => setQ(e.target.value)} />
      </div>

      {open && (
        <section className="panel publish-panel">
          <div className="publish-cover">
            <button type="button" className="cover-pick" onClick={() => fileRef.current?.click()}>
              {form.coverUrl ? <img src={form.coverUrl} alt="" /> : <span>＋ 加一张图<br /><em>封面，可选</em></span>}
            </button>
            <input ref={fileRef} type="file" accept="image/*" hidden
              onChange={(e) => void pickCover(e.target.files?.[0] ?? undefined)} />
            <div className="publish-fields">
              <label>标题<input value={form.title} maxLength={40} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="一句话说清楚" /></label>
              <div className="row2">
                <label>{publishKind === 'goods' ? '价格' : '赏金'}（稻米）
                  <input inputMode="numeric" value={form.rewardGrains} onChange={(e) => setForm({ ...form, rewardGrains: e.target.value })} />
                </label>
                <label>地点<input value={form.area} onChange={(e) => setForm({ ...form, area: e.target.value })} placeholder="沙溪 · 寺登街" /></label>
              </div>
            </div>
          </div>
          <label>说明<textarea rows={3} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="做什么、什么时候、有什么要求" /></label>
          <div className="row2">
            <label>{publishKind === 'goods' ? '品类' : '技能'} 
              {publishKind === 'goods' ? (
                <select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
                  {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              ) : (
                <input value={form.skills} onChange={(e) => setForm({ ...form, skills: e.target.value })} placeholder="摄影, 向导" />
              )}
            </label>
            {publishKind === 'goods' && (
              <label>库存（空=不限）
                <input inputMode="numeric" value={form.stock} onChange={(e) => setForm({ ...form, stock: e.target.value })} placeholder="不限" />
              </label>
            )}
          </div>
          {error && <p className="error">{error}</p>}
          <button className="btn" disabled={busy} onClick={() => void publish()}>
            {busy ? '发布中…' : publishKind === 'goods' ? '发布商品' : '发布任务'}
          </button>
        </section>
      )}

      <div className="feed">
        {items.map((t) => (
          <Link key={t.id} to={`/tasks/${t.id}`} className="feed-card">
            <div className={`feed-cover${t.coverUrl ? '' : ' feed-cover-ph'}`}>
              {t.coverUrl
                ? <img src={t.coverUrl} alt="" loading="lazy" />
                : <span className="ph-text">{t.category ?? (t.kind === 'goods' ? '好物' : '任务')}</span>}
              <span className={`feed-badge ${t.kind === 'goods' ? 'goods' : 'task'}`}>
                {t.kind === 'goods' ? '好物' : '找人'}
              </span>
            </div>
            <div className="feed-body">
              <h3>{t.title}</h3>
              <p className="feed-desc">{t.description}</p>
              <div className="feed-meta">
                <Money value={t.rewardGrains} size="sm" />
                <span className="dot">·</span>
                <span>{t.area ?? t.publisher?.nickname ?? '乡里'}</span>
                {t.kind === 'goods'
                  ? <span className="feed-side">已售 {t.soldCount}</span>
                  : <span className="feed-side">{STATUS_LABEL[t.status] ?? t.status}</span>}
              </div>
            </div>
          </Link>
        ))}
        {!items.length && <p className="muted">这里还空着。发第一条，让它长起来。</p>}
      </div>
    </div>
  )
}
