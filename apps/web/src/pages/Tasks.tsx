import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { api, type Task } from '../lib/api.ts'
import { useAuth } from '../lib/auth.tsx'
import { Money } from '../components/Bits.tsx'

export const STATUS_LABEL: Record<string, string> = {
  open: '待匹配', in_progress: '进行中', submitted: '已提交',
  awaiting_payment: '待付款', completed: '已完成', cancelled: '已取消',
}
const CATEGORIES = ['住宿', '餐饮', '手艺', '物品', '其他']

export default function Tasks() {
  const { user } = useAuth()
  const [params] = useSearchParams()
  const nav = useNavigate()
  const [tasks, setTasks] = useState<Task[]>([])
  const [kind, setKind] = useState<'task' | 'goods'>(params.get('kind') === 'goods' ? 'goods' : 'task')
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(params.get('new') === '1')
  const [form, setForm] = useState({ title: '', description: '', skills: '', area: '', rewardGrains: '20', category: '住宿', stock: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(() => {
    const qs = new URLSearchParams({ scope: 'open', kind })
    if (q.trim()) qs.set('q', q.trim())
    api.get<Task[]>(`/api/tasks?${qs}`).then(setTasks).catch(() => {})
  }, [kind, q])
  useEffect(() => { load() }, [load])

  async function publish() {
    // 同步开窗，避免 await 之后被拦截
    const tab = window.open('', '_blank')
    setBusy(true); setError('')
    try {
      const t = await api.post<Task>('/api/tasks', {
        ...form, kind,
        skills: form.skills.split(/[,，\s]+/).filter(Boolean).slice(0, 6),
      })
      // 发布即关联乡建广场：复制文案 + 打开 /compose
      if (t.share) {
        try { await navigator.clipboard.writeText(t.share.text) } catch { /* 复制失败不阻断 */ }
        if (tab) tab.location.href = t.share.composeUrl
        else window.open(t.share.composeUrl, '_blank')
      } else if (tab) tab.close()
      nav(`/tasks/${t.id}?share=1`)
    } catch (e: any) { tab?.close(); setError(e.message) } finally { setBusy(false) }
  }

  return (
    <div className="wrap page">
      <header className="section-head">
        <div><span className="eyebrow">市场</span><h1>{kind === 'task' ? '有事，用稻米找人做' : '有货，用稻米卖给邻居'}</h1></div>
        <button className="btn btn-sm" onClick={() => setOpen((v) => !v)}>{open ? '收起' : kind === 'task' ? '发布任务' : '发布商品'}</button>
      </header>

      <div className="tabs">
        <button className={kind === 'task' ? 'on' : ''} onClick={() => setKind('task')}>任务 · 谁都能抢</button>
        <button className={kind === 'goods' ? 'on' : ''} onClick={() => setKind('goods')}>商品 · 直接买</button>
      </div>
      <div className="row gap" style={{ marginBottom: 8 }}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={kind === 'task' ? '搜任务：拍照、文案…' : '搜商品：住宿、土鸡…'} style={{ flex: 1 }} />
        <button className="btn btn-sm btn-ghost" onClick={() => load()}>搜索</button>
      </div>

      <p className="muted small">
        {kind === 'task'
          ? '发布免费。任务被抢走后，对方交付，你见证通过，再用稻米付给他——钱直接进他的收款钱包，平台不经手。'
          : '自己标价，别人用稻米直接买，钱进你的收款钱包。平台不经手、不托管。'}
      </p>

      {open && (
        <section className="write-box">
          {!user ? <p className="muted">登录后才能发布。<Link to="/login?next=/tasks">去登录</Link></p> : (
            <div className="form">
              <label className="field"><span>{kind === 'task' ? '要做什么' : '卖什么'}</span>
                <input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} maxLength={40}
                  placeholder={kind === 'task' ? '帮忙拍一组村口老屋的照片' : '陈家铺老屋 · 住一晚'} /></label>
              <label className="field"><span>说明</span>
                <textarea rows={4} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })}
                  placeholder={kind === 'task' ? '交付物、数量、时间要求' : '含什么、怎么用、注意事项'} /></label>
              {kind === 'goods' && (
                <div className="field">
                  <span>分类</span>
                  <div className="chips">
                    {CATEGORIES.map((c) => (
                      <button type="button" key={c} className={`chip-btn ${form.category === c ? 'on' : ''}`} onClick={() => setForm({ ...form, category: c })}>{c}</button>
                    ))}
                  </div>
                </div>
              )}
              {kind === 'task' && (
                <label className="field"><span>技能（逗号分隔）</span><input value={form.skills} onChange={(e) => setForm({ ...form, skills: e.target.value })} placeholder="摄影, 文案" /></label>
              )}
              <label className="field"><span>地点</span><input value={form.area} onChange={(e) => setForm({ ...form, area: e.target.value })} placeholder="浙江松阳" /></label>
              <label className="field"><span>{kind === 'task' ? '稻米赏金' : '售价（稻米）'}</span>
                <input type="number" min={1} value={form.rewardGrains} onChange={(e) => setForm({ ...form, rewardGrains: e.target.value })} /></label>
              {kind === 'goods' && (
                <label className="field"><span>库存（留空 = 不限量）</span>
                  <input type="number" min={0} value={form.stock} onChange={(e) => setForm({ ...form, stock: e.target.value })} placeholder="例如 10，住宿可不填" /></label>
              )}
              {error && <p className="error">{error}</p>}
              <button className="btn" onClick={publish} disabled={busy}>{busy ? '发布中…' : '发布'}</button>
            </div>
          )}
        </section>
      )}

      {tasks.length === 0 && <p className="muted small">{kind === 'task' ? '还没有待抢的任务。' : '还没有在售的商品。'}</p>}
      <div className="grid-2">
        {tasks.map((t) => (
          <Link key={t.id} to={`/tasks/${t.id}`} className="task-card">
            <div className="task-card-top">
              <span className="chip chip-rice">{t.category ?? STATUS_LABEL[t.status]}</span>
              <Money value={t.rewardGrains} size="sm" />
            </div>
            <h3>{t.title}</h3>
            <p className="task-desc">{t.description.slice(0, 52)}{t.description.length > 52 ? '…' : ''}</p>
            <div className="task-tags">
              {t.skills.slice(0, 3).map((s) => <span key={s} className="tag">{s}</span>)}
              {t.area && <span className="tag tag-area">{t.area}</span>}
            </div>
            <div className="task-card-foot">
              <span className="muted small">{t.publisher.nickname}</span>
              <span className="muted small">{t.kind === 'goods' ? '直接购买' : '可抢单'}</span>
            </div>
          </Link>
        ))}
      </div>
    </div>
  )
}
