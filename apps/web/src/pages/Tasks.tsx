import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { api, type Task } from '../lib/api.ts'
import { publishRef, savePending } from '../lib/publish.ts'
import { useAuth } from '../lib/auth.tsx'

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
  const [cat, setCat] = useState('全部')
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
    setBusy(true); setError('')
    try {
      const t = await api.post<Task>('/api/tasks', {
        ...form, kind,
        skills: form.skills.split(/[,，\s]+/).filter(Boolean).slice(0, 6),
      })
      const refType = t.kind === 'goods' ? 'goods' : 'task'
      const returnTo = `/tasks/${t.id}?publish=1`
      try {
        const r = await publishRef(refType, t.id, returnTo)
        if (r.needAuth && r.authorizeUrl) {
          savePending(refType, t.id, returnTo)
          window.location.assign(r.authorizeUrl)
          return
        }
        if (r.posted) {
          nav(`/tasks/${t.id}?shared=1`)
          return
        }
      } catch { /* 主体已创建，发帖失败不阻塞；详情页可以重试 */ }
      nav(`/tasks/${t.id}`)
    } catch (e: any) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  const publishKind = kind === 'goods' ? 'goods' : 'task'
  const visible = kind === 'goods' && cat !== '全部' ? items.filter((t) => t.category === cat) : items
  const pickKind = (k: Kind) => { setKind(k); setCat('全部') }

  return (
    <div className="sj-page">
      <header className="sj-page-head">
        <div>
          <div className="sj-kicker">推荐 / RECOMMEND</div>
          <h1>在大理，一起生活</h1>
          <p className="sj-page-sub">有温度的地方，有回应的相遇。有事找人，有货可买，都用稻米结算。</p>
        </div>
        <div className="sj-page-actions">
          {user && <button type="button" className="sj-btn" onClick={() => setOpen((v) => !v)}>{open ? '收起' : '＋ 发布'}</button>}
        </div>
      </header>

      <div className="sj-filters">
        {([['all', '全部'], ['task', '有事找人'], ['goods', '有货可买']] as [Kind, string][]).map(([k, label]) => (
          <button key={k} className={`sj-tab${kind === k ? ' on' : ''}`} onClick={() => pickKind(k)}>{label}</button>
        ))}
        <input className="sj-search" placeholder="搜标题、说明、地点" value={q}
          onChange={(e) => setQ(e.target.value)} />
      </div>

      {kind === 'goods' && (
        <div className="sj-cat-row">
          {['全部', ...CATEGORIES].map((c) => (
            <button key={c} className={`sj-cat${cat === c ? ' on' : ''}`} onClick={() => setCat(c)}>{c}</button>
          ))}
        </div>
      )}

      {open && user && (
        <section className="sj-publish">
          <div className="sj-publish-grid">
            <button type="button" className="sj-cover-pick" onClick={() => fileRef.current?.click()}>
              {form.coverUrl ? <img src={form.coverUrl} alt="" /> : <span>＋ 加一张封面<br />4:3，可选</span>}
            </button>
            <input ref={fileRef} type="file" accept="image/*" hidden
              onChange={(e) => void pickCover(e.target.files?.[0] ?? undefined)} />
            <div className="sj-form">
              <label className="sj-field">
                <span>标题</span>
                <input value={form.title} maxLength={40} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="一句话说清楚" />
              </label>
              <div className="sj-row2">
                <label className="sj-field">
                  <span>{publishKind === 'goods' ? '价格（稻米）' : '赏金（稻米）'}</span>
                  <input inputMode="numeric" value={form.rewardGrains} onChange={(e) => setForm({ ...form, rewardGrains: e.target.value })} />
                </label>
                <label className="sj-field">
                  <span>地点</span>
                  <input value={form.area} onChange={(e) => setForm({ ...form, area: e.target.value })} placeholder="沙溪 · 寺登街" />
                </label>
              </div>
            </div>
          </div>

          <div className="sj-form" style={{ marginTop: 14 }}>
            <label className="sj-field">
              <span>说明</span>
              <textarea rows={3} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })}
                placeholder="做什么、什么时候、有什么要求" />
            </label>
            <div className="sj-row2">
              {publishKind === 'goods' ? (
                <div className="sj-field">
                  <span>品类</span>
                  <div className="sj-choice">
                    {CATEGORIES.map((c) => (
                      <button type="button" key={c} className={form.category === c ? 'on' : ''} onClick={() => setForm({ ...form, category: c })}>{c}</button>
                    ))}
                  </div>
                </div>
              ) : (
                <label className="sj-field">
                  <span>技能</span>
                  <input value={form.skills} onChange={(e) => setForm({ ...form, skills: e.target.value })} placeholder="摄影, 向导" />
                </label>
              )}
              {publishKind === 'goods' && (
                <label className="sj-field">
                  <span>库存（空=不限）</span>
                  <input inputMode="numeric" value={form.stock} onChange={(e) => setForm({ ...form, stock: e.target.value })} placeholder="不限" />
                </label>
              )}
            </div>
            {error && <p className="sj-error">{error}</p>}
            <div className="sj-page-actions">
              <button className="sj-btn" disabled={busy || !form.title.trim()} onClick={() => void publish()}>
                {busy ? '发布中…' : publishKind === 'goods' ? '发布商品' : '发布任务'}
              </button>
              <button type="button" className="sj-btn ghost" onClick={() => setOpen(false)}>取消</button>
            </div>
            <p className="sj-hint">发布后会通过 xjdao 接口自动发到广场；需要发帖权限时会先带你授权一次，回来自动补发。</p>
          </div>
        </section>
      )}

      <div className="sj-feed">
        {visible.map((t) => (
          <Link key={t.id} to={`/tasks/${t.id}`} className="sj-card-link">
            <div className={`sj-cover${t.coverUrl ? '' : ' sj-cover-ph'}`}>
              {t.coverUrl
                ? <img src={t.coverUrl} alt="" loading="lazy" />
                : <span>{t.category ?? (t.kind === 'goods' ? '好物' : '任务')}</span>}
              <span className={`sj-badge${t.kind === 'goods' ? ' goods' : ''}`}>{t.kind === 'goods' ? '好物' : '找人'}</span>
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
                    : STATUS_LABEL[t.status] ?? t.status}
                </span>
              </div>
            </div>
          </Link>
        ))}
      </div>

      {!visible.length && (
        <div className="sj-empty-block">
          这里还空着。{user ? '发第一条，让它长起来。' : <Link to="/login?next=/tasks">登录后发第一条</Link>}
        </div>
      )}
    </div>
  )
}
