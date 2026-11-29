import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api, type Right } from '../lib/api.ts'
import { useAuth } from '../lib/auth.tsx'

const TYPES = [['stay', '住宿'], ['meal', '餐食'], ['skill', '技能'], ['goods', '物品'], ['other', '其他']]

export default function RightNew() {
  const { user, loading } = useAuth()
  const nav = useNavigate()
  const [form, setForm] = useState({ title: '', type: 'stay', priceGrains: '20', validUntil: '', usageNote: '', location: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  if (!loading && !user) {
    return <div className="wrap page narrow"><h1>提供权益</h1><p className="muted">先登录。</p><Link className="btn" to="/login?next=/rights/new">去登录</Link></div>
  }

  const set = (k: string) => (e: any) => setForm({ ...form, [k]: e.target.value })

  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError('')
    try {
      await api.post<Right>('/api/rights', form)
      nav('/rights')
    } catch (e: any) { setError(e.message); setBusy(false) }
  }

  return (
    <div className="wrap page narrow">
      <nav className="crumb"><Link to="/rights">权益</Link><span>/</span><span>提供</span></nav>
      <h1>提供一份权益</h1>
      <p className="muted">任何账户都可以提供。稻米不可提现，所以你能给出的最好东西是真实的一晚、一餐、一门手艺。</p>
      <form className="form" onSubmit={submit}>
        <label className="field"><span>名称</span><input value={form.title} onChange={set('title')} placeholder="陈家铺老屋住宿抵扣券" maxLength={40} /></label>
        <label className="field"><span>类型</span>
          <select value={form.type} onChange={set('type')}>
            {TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </label>
        <label className="field"><span>所需稻米</span><input type="number" min={1} value={form.priceGrains} onChange={set('priceGrains')} /></label>
        <label className="field"><span>有效期至</span><input type="date" value={form.validUntil} onChange={set('validUntil')} /></label>
        <label className="field"><span>使用说明</span><textarea rows={3} value={form.usageNote} onChange={set('usageNote')} placeholder="怎么用、要提前多久约、有什么限制" /></label>
        <label className="field"><span>地点</span><input value={form.location} onChange={set('location')} placeholder="浙江松阳" /></label>
        {error && <p className="error">{error}</p>}
        <button className="btn btn-block" disabled={busy}>{busy ? '发布中…' : '发布权益'}</button>
      </form>
    </div>
  )
}
