import { useEffect, useState } from 'react'
import { useNavigate, Link } from 'react-router-dom'
import { api, type Task, type WalletData } from '../lib/api.ts'
import { useAuth } from '../lib/auth.tsx'
import { Money } from '../components/Bits.tsx'

export default function TaskNew() {
  const { user, loading } = useAuth()
  const nav = useNavigate()
  const [wallet, setWallet] = useState<WalletData | null>(null)
  const [form, setForm] = useState({ title: '', description: '', skills: '', area: '', startAt: '', endAt: '', rewardGrains: '10' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => { if (user) api.get<WalletData>('/api/wallet').then(setWallet).catch(() => {}) }, [user])

  if (!loading && !user) {
    return (
      <div className="wrap page narrow">
        <h1>发布任务</h1>
        <p className="muted">先登录才能发布。</p>
        <Link className="btn" to="/login?next=/tasks/new">去登录</Link>
      </div>
    )
  }

  const set = (k: string) => (e: any) => setForm({ ...form, [k]: e.target.value })
  const available = Number(wallet?.available ?? 0)
  const reward = Number(form.rewardGrains || 0)
  const insufficient = reward > available

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (insufficient) return
    setBusy(true); setError('')
    try {
      const t = await api.post<Task>('/api/tasks', {
        ...form,
        skills: form.skills.split(/[,，\s]+/).filter(Boolean).slice(0, 6),
        rewardGrains: String(reward),
      })
      nav(`/tasks/${t.id}`)
    } catch (e: any) { setError(e.message); setBusy(false) }
  }

  return (
    <div className="wrap page narrow">
      <nav className="crumb"><Link to="/">任务</Link><span>/</span><span>发布</span></nav>
      <h1>发布一个任务</h1>
      <p className="muted">任何账户都可以发布，不需要认证。发布即冻结对应稻米。</p>

      <form className="form" onSubmit={submit}>
        <label className="field">
          <span>任务标题</span>
          <input value={form.title} onChange={set('title')} placeholder="例如：帮忙拍一组村口老屋的照片" maxLength={40} />
        </label>
        <label className="field">
          <span>具体做什么</span>
          <textarea value={form.description} onChange={set('description')} rows={5}
            placeholder="写清楚交付物、数量、时间要求，减少来回沟通。" />
        </label>
        <label className="field">
          <span>所需技能（逗号分隔，最多 6 个）</span>
          <input value={form.skills} onChange={set('skills')} placeholder="摄影, 文案, 木工" />
        </label>
        <div className="field-row">
          <label className="field"><span>开始</span><input type="date" value={form.startAt} onChange={set('startAt')} /></label>
          <label className="field"><span>结束</span><input type="date" value={form.endAt} onChange={set('endAt')} /></label>
        </div>
        <label className="field">
          <span>地点</span>
          <input value={form.area} onChange={set('area')} placeholder="浙江松阳" />
        </label>
        <label className="field">
          <span>稻米奖励</span>
          <div className="reward-row">
            <input type="number" min={1} value={form.rewardGrains} onChange={set('rewardGrains')} />
            <span className="muted small">可用 <Money value={wallet?.available ?? '0'} size="sm" /></span>
          </div>
        </label>
        {insufficient && <p className="error">可用稻米不足：需要 {reward}，当前 {available}。先完成任务或等运营发放种子稻米。</p>}
        {error && <p className="error">{error}</p>}
        <button className="btn btn-block" disabled={busy || insufficient}>{busy ? '发布中…' : '发布并冻结稻米'}</button>
        <p className="hint">发布后进入「待匹配」；取消任务会把冻结的稻米原路退回。</p>
      </form>
    </div>
  )
}
