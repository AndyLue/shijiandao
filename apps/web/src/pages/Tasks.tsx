import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { api, type Task } from '../lib/api.ts'
import { useAuth } from '../lib/auth.tsx'
import { Money } from '../components/Bits.tsx'

export const STATUS_LABEL: Record<string, string> = {
  open: '待匹配', in_progress: '进行中', submitted: '已提交',
  awaiting_payment: '待付款', completed: '已完成', cancelled: '已取消',
}

export default function Tasks() {
  const { user } = useAuth()
  const [params] = useSearchParams()
  const nav = useNavigate()
  const [tasks, setTasks] = useState<Task[]>([])
  const [kind, setKind] = useState<'task' | 'service'>((params.get('kind') as any) === 'service' ? 'service' : 'task')
  const [open, setOpen] = useState(params.get('new') === '1')
  const [form, setForm] = useState({ title: '', description: '', skills: '', area: '', rewardGrains: '20' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(() => {
    api.get<Task[]>(`/api/tasks?scope=open&kind=${kind}`).then(setTasks).catch(() => {})
  }, [kind])
  useEffect(() => { load() }, [load])

  async function publish() {
    setBusy(true); setError('')
    try {
      const t = await api.post<Task>('/api/tasks', {
        ...form, kind, skills: form.skills.split(/[,，\s]+/).filter(Boolean).slice(0, 6),
      })
      nav(`/tasks/${t.id}`)
    } catch (e: any) { setError(e.message) } finally { setBusy(false) }
  }

  return (
    <div className="wrap page">
      <header className="section-head">
        <div><span className="eyebrow">市场</span><h1>{kind === 'task' ? '用稻米换一次帮忙' : '用稻米买一晚、一餐、一门手艺'}</h1></div>
        <button className="btn btn-sm" onClick={() => setOpen((v) => !v)}>{open ? '收起' : '发布任务'}</button>
      </header>
      <div className="tabs">
        <button className={kind === 'task' ? 'on' : ''} onClick={() => setKind('task')}>任务</button>
        <button className={kind === 'service' ? 'on' : ''} onClick={() => setKind('service')}>住宿 · 餐饮 · 服务</button>
      </div>
      <p className="muted small">
        {kind === 'task'
          ? '发布免费。完成后你见证通过，再用稻米付给完成者——钱直接进他的收款钱包，平台不经手。'
          : '提供者标价，你直接付稻米给他。稻米进他的收款钱包，平台不经手、不托管。'}
      </p>

      {open && (
        <section className="write-box">
          {!user ? <p className="muted">登录后才能发布。<Link to="/login?next=/tasks">去登录</Link></p> : (
            <div className="form">
              <label className="field"><span>标题</span><input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} maxLength={40} placeholder="帮忙拍一组村口老屋的照片" /></label>
              <label className="field"><span>要做什么</span><textarea rows={4} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="交付物、数量、时间要求" /></label>
              <label className="field"><span>技能（逗号分隔）</span><input value={form.skills} onChange={(e) => setForm({ ...form, skills: e.target.value })} placeholder="摄影, 文案" /></label>
              <label className="field"><span>地点</span><input value={form.area} onChange={(e) => setForm({ ...form, area: e.target.value })} placeholder="浙江松阳" /></label>
              <label className="field"><span>稻米奖励</span><input type="number" min={1} value={form.rewardGrains} onChange={(e) => setForm({ ...form, rewardGrains: e.target.value })} /></label>
              {error && <p className="error">{error}</p>}
              <button className="btn" onClick={publish} disabled={busy}>{busy ? '发布中…' : '发布'}</button>
            </div>
          )}
        </section>
      )}

      {tasks.length === 0 && <p className="muted small">还没有待匹配的任务。</p>}
      <div className="grid-2">
        {tasks.map((t) => (
          <Link key={t.id} to={`/tasks/${t.id}`} className="task-card">
            <div className="task-card-top">
              <span className="chip chip-rice">{STATUS_LABEL[t.status] ?? t.status}</span>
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
              <span className="muted small">{t.kind === 'service' ? '可直接购买' : `${t.applicationCount} 人申请`}</span>
            </div>
          </Link>
        ))}
      </div>
    </div>
  )
}
