import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, type Redemption, type User, type WalletData } from '../lib/api.ts'
import { useAuth } from '../lib/auth.tsx'
import { Money } from '../components/Bits.tsx'
import type { RecordItem } from './Home.tsx'

const SKILLS = ['摄影', '文案', '木工', '做饭', '向导', '农活', '设计', '翻译', '带孩子', '开车', '竹编']

export default function Me() {
  const { user, loading, refresh } = useAuth()
  const [wallet, setWallet] = useState<WalletData | null>(null)
  const [records, setRecords] = useState<RecordItem[]>([])
  const [redeems, setRedeems] = useState<Redemption[]>([])
  const [editing, setEditing] = useState(false)
  const [form, setForm] = useState({ nickname: '', bio: '', area: '', skills: [] as string[] })
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!user) return
    setForm({ nickname: user.nickname, bio: user.bio, area: user.area, skills: user.skills })
    api.get<WalletData>('/api/wallet').then(setWallet).catch(() => {})
    api.get<RecordItem[]>('/api/records?scope=mine').then(setRecords).catch(() => {})
    api.get<Redemption[]>('/api/redemptions?role=user').then(setRedeems).catch(() => {})
  }, [user])

  if (!loading && !user) {
    return <div className="wrap page narrow"><h1>我的</h1><p className="muted">登录后管理资料与稻米。</p><Link className="btn" to="/login?next=/me">去登录</Link></div>
  }
  if (!user) return <div className="wrap page"><p className="muted">…</p></div>

  async function save() {
    setBusy(true)
    try {
      await api.patch<User>('/api/me', form)
      await refresh()
      setEditing(false)
    } finally { setBusy(false) }
  }

  const toggle = (s: string) =>
    setForm((f) => ({ ...f, skills: f.skills.includes(s) ? f.skills.filter((x) => x !== s) : [...f.skills, s].slice(0, 8) }))

  return (
    <div className="wrap page">
      <section className="profile">
        <div className="avatar">{user.nickname.slice(0, 1)}</div>
        <div className="profile-main">
          <h1>{user.nickname}</h1>
          <div className="row gap center wrap">
            <span className="muted small">@{user.handle ?? '—'}</span>
            {user.area && <span className="tag tag-area">{user.area}</span>}
          </div>
          <p className="muted small">{user.bio || '还没有一句话介绍。'}</p>
          <div className="task-tags">{user.skills.map((s) => <span key={s} className="tag">{s}</span>)}</div>
        </div>
        <button className="btn btn-ghost btn-sm" onClick={() => setEditing((v) => !v)}>{editing ? '取消' : '编辑'}</button>
      </section>

      {editing && (
        <section className="write-box">
          <div className="form">
            <label className="field"><span>昵称</span><input value={form.nickname} onChange={(e) => setForm({ ...form, nickname: e.target.value })} maxLength={24} /></label>
            <label className="field"><span>一句话介绍</span><textarea rows={2} value={form.bio} onChange={(e) => setForm({ ...form, bio: e.target.value })} maxLength={120} /></label>
            <label className="field"><span>活动范围</span><input value={form.area} onChange={(e) => setForm({ ...form, area: e.target.value })} placeholder="浙江松阳" /></label>
            <div className="field">
              <span>技能</span>
              <div className="chips">{SKILLS.map((s) => (
                <button type="button" key={s} className={`chip-btn ${form.skills.includes(s) ? 'on' : ''}`} onClick={() => toggle(s)}>{s}</button>
              ))}</div>
            </div>
            <button className="btn" onClick={save} disabled={busy}>{busy ? '保存中…' : '保存'}</button>
          </div>
        </section>
      )}

      <section className="wallet-grid">
        <Link className="wallet-card" to="/wallet"><span className="muted small">可用稻米</span><Money value={wallet?.available ?? '0'} size="lg" /></Link>
        <div className="wallet-card"><span className="muted small">托管中</span><Money value={wallet?.frozen ?? '0'} /></div>
        <div className="wallet-card"><span className="muted small">实践记录</span><div className="big-num">{records.length}</div></div>
      </section>

      <section className="section">
        <header className="section-head">
          <div><span className="eyebrow">我的实践链</span><h2>最近记下的</h2></div>
          <Link className="btn btn-ghost btn-sm" to="/chain?write=1">记一笔</Link>
        </header>
        {records.length === 0 && <p className="muted small">还没有记录。</p>}
        <ul className="list">
          {records.slice(0, 5).map((r) => (
            <li key={r.id}>
              <div className="row between">
                <div>{r.note.slice(0, 40)}{r.note.length > 40 ? '…' : ''}</div>
                <span className="muted small">{new Date(r.createdAt).toLocaleDateString('zh-CN')}</span>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="section">
        <header className="section-head"><div><span className="eyebrow">我的兑换</span><h2>票根</h2></div></header>
        {redeems.length === 0 && <p className="muted small">还没兑换过。<Link to="/rights">去看看</Link></p>}
        <div className="grid-2">
          {redeems.map((d) => (
            <article key={d.id} className="ticket-card">
              <div className="row between">
                <span className="eyebrow" style={{ margin: 0 }}>
                  {d.status === 'paid' ? '待核销' : d.status === 'redeemed' ? '已核销' : '已退回'}
                </span>
                <Money value={d.payGrains} size="sm" />
              </div>
              <h3>{d.title}</h3>
              <div className="voucher-code">{d.code}</div>
              <p className="muted small">{d.counterpart.nickname} · 有效至 {new Date(d.expiresAt).toLocaleDateString('zh-CN')}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="section">
        <div className="panel">
          <span className="eyebrow">规则</span>
          <ul className="rules">
            <li>稻米不可提现、不可转账、不可交易，只能在平台内兑换权益。</li>
            <li>实践记录写入后不可编辑；照片与时间戳一起做 sha256 存证。</li>
            <li>兑换时稻米进入托管，提供方核销后到账；7 天未核销自动核销。</li>
            <li>余额 = 所有流水之和，任何变动先记流水再改余额。</li>
          </ul>
        </div>
      </section>
    </div>
  )
}
