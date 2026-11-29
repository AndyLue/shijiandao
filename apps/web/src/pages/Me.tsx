import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, type Order, type PayeeInfo, type Task, type User } from '../lib/api.ts'
import { useAuth } from '../lib/auth.tsx'
import type { RecordItem } from './Home.tsx'

const SKILLS = ['摄影', '文案', '木工', '做饭', '向导', '农活', '设计', '翻译', '带孩子', '开车', '竹编']

const KIND: Record<string, string> = { task: '任务赏金', goods: '商品购买', record: '实践存证' }

const STATUS: Record<string, string> = {
  open: '待匹配', in_progress: '进行中', submitted: '已提交',
  awaiting_payment: '待付款', completed: '已完成', cancelled: '已取消', sold_out: '售罄',
}

type Payment = { id: string; kind: string; amount: string; status: string; resultId: string | null; createdAt: string; paidAt: string | null }

export default function Me() {
  const { user, loading, refresh } = useAuth()
  const [records, setRecords] = useState<RecordItem[]>([])
  const [payments, setPayments] = useState<Payment[]>([])
  const [published, setPublished] = useState<Task[]>([])
  const [claimed, setClaimed] = useState<Task[]>([])
  const [orders, setOrders] = useState<Order[]>([])
  const [editing, setEditing] = useState(false)
  const [form, setForm] = useState({ nickname: '', bio: '', area: '', skills: [] as string[] })
  const [busy, setBusy] = useState(false)
  const [payee, setPayee] = useState<PayeeInfo | null>(null)
  const [payeeForm, setPayeeForm] = useState({ appId: '', credential: '', walletId: '', pointId: '' })
  const [payeeMsg, setPayeeMsg] = useState('')
  const [stats, setStats] = useState<any>(null)

  useEffect(() => {
    if (!user) return
    setForm({ nickname: user.nickname, bio: user.bio, area: user.area, skills: user.skills })
    api.get<RecordItem[]>('/api/records?scope=mine').then(setRecords).catch(() => {})
    api.get<Payment[]>('/api/payments').then(setPayments).catch(() => {})
    api.get<PayeeInfo>('/api/me/payee').then(setPayee).catch(() => {})
    api.get<Task[]>('/api/tasks?scope=published').then(setPublished).catch(() => {})
    api.get<Task[]>('/api/tasks?scope=claimed').then(setClaimed).catch(() => {})
    api.get<Order[]>('/api/orders?role=buyer').then(setOrders).catch(() => {})
    if (user?.isAdmin) api.get<any>('/api/admin/stats').then(setStats).catch(() => {})
  }, [user])

  if (!loading && !user) {
    return <div className="wrap page narrow"><h1>我的</h1><p className="muted">登录后管理资料与实践链。</p><Link className="btn" to="/login?next=/me">去登录</Link></div>
  }
  if (!user) return <div className="wrap page"><p className="muted">…</p></div>

  async function bindPayee() {
    setPayeeMsg('')
    try {
      const r = await api.post<PayeeInfo>('/api/me/payee', payeeForm)
      setPayee(r); setPayeeMsg('已绑定。以后完成别人的任务，稻米会直接进这个收款钱包。')
    } catch (e: any) { setPayeeMsg(e.message) }
  }

  async function unbindPayee() {
    await api.delete?.('/api/me/payee').catch(() => {})
    setPayee({ bound: false })
  }

  async function save() {
    setBusy(true)
    try { await api.patch<User>('/api/me', form); await refresh(); setEditing(false) }
    finally { setBusy(false) }
  }
  const toggle = (s: string) =>
    setForm((f) => ({ ...f, skills: f.skills.includes(s) ? f.skills.filter((x) => x !== s) : [...f.skills, s].slice(0, 8) }))

  const paidCount = payments.filter((p) => p.status === 'paid').length
  const spent = payments.filter((p) => p.status === 'paid').reduce((n, p) => n + Number(p.amount), 0)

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

      {user.isAdmin && stats && (
        <section className="admin-box">
          <div className="admin-head">
            <span className="chip chip-brand">管理员</span>
            <span className="muted small">只读概况，用于核对数据有没有跑通</span>
          </div>
          <div className="admin-grid">
            {([
              ['用户', stats.users],
              ['待接任务', stats.tasks.open],
              ['进行中', stats.tasks.running],
              ['已完成', stats.tasks.completed],
              ['在售商品', stats.goods.onSale],
              ['成交单', stats.orders],
              ['链上记录', stats.records],
              ['待付/已付', `${stats.payments.pending}/${stats.payments.paid}`],
              ['稻米流水', stats.payments.volume],
            ] as [string, number | string][]).map(([k, v]) => (
              <div key={k} className="admin-stat">
                <b>{v}</b>
                <span>{k}</span>
              </div>
            ))}
          </div>
        </section>
      )}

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

      <section className="stat-row">
        <div><b>{records.length}</b><span>条实践</span></div>
        <div><b>{paidCount}</b><span>次付稻米</span></div>
        <div><b>{spent}</b><span>累计稻米</span></div>
      </section>

      <section className="section">
        <header className="section-head"><div><span className="eyebrow">我做过的</span><h2>发布 / 抢单 / 订单</h2></div></header>
        <div className="grid-3">
          <div className="mini-col">
            <h3>我发布的（{published.length}）</h3>
            {published.length === 0 && <p className="muted small">还没有发布。</p>}
            {published.slice(0, 5).map((t) => (
              <Link key={t.id} to={`/tasks/${t.id}`} className="mini-row">
                <span>{t.title}</span>
                <span className="muted small">{t.kind === 'goods' ? (t.stock == null ? '不限量' : `余 ${t.remaining}`) : STATUS[t.status]}</span>
              </Link>
            ))}
          </div>
          <div className="mini-col">
            <h3>我抢的（{claimed.length}）</h3>
            {claimed.length === 0 && <p className="muted small">还没抢过任务。</p>}
            {claimed.slice(0, 5).map((t) => (
              <Link key={t.id} to={`/tasks/${t.id}`} className="mini-row">
                <span>{t.title}</span>
                <span className="muted small">{STATUS[t.status]}</span>
              </Link>
            ))}
          </div>
          <div className="mini-col">
            <h3>我买的（{orders.length}）</h3>
            {orders.length === 0 && <p className="muted small">还没买过东西。</p>}
            {orders.slice(0, 5).map((o) => (
              <div key={o.id} className="mini-row">
                <span>{o.title}</span>
                <span className="muted small">{o.status === 'paid' ? '已支付' : '待支付'} · {o.amount}</span>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="section">
        <header className="section-head">
          <div><span className="eyebrow">我的实践链</span><h2>最近记下的</h2></div>
          <Link className="btn btn-ghost btn-sm" to="/chain?write=1">记一笔</Link>
        </header>
        {records.length === 0 && <p className="muted small">还没有记录。</p>}
        <ul className="list">
          {records.slice(0, 6).map((r) => (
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
        <header className="section-head"><div><span className="eyebrow">收款</span><h2>我的收款应用</h2></div></header>
        {payee?.bound ? (
          <div className="panel">
            <p className="small">已绑定：{payee.appId}{payee.walletId ? ` · 钱包 ${payee.walletId}` : ''}</p>
            <p className="hint">完成别人的任务后，稻米会直接付进这个应用绑定的收款钱包，平台不经手。</p>
            <button className="btn btn-ghost btn-sm" onClick={unbindPayee}>解绑</button>
          </div>
        ) : (
          <div className="write-box">
            <p className="muted small">
              要接任务拿稻米，需要先绑定一个你自己的 Rice 收款应用（乡建 DAO → 我的 → 积分支付应用）。
              稻米会直接进这个应用的钱包，平台不碰钱。
            </p>
            <div className="form">
              <label className="field"><span>应用 ID</span><input value={payeeForm.appId} onChange={(e) => setPayeeForm({ ...payeeForm, appId: e.target.value })} /></label>
              <label className="field"><span>RICE_PAYMENT_KEY</span><input value={payeeForm.credential} onChange={(e) => setPayeeForm({ ...payeeForm, credential: e.target.value })} placeholder="应用密钥，只存在服务端" /></label>
              <div className="field-row">
                <label className="field"><span>收款钱包 ID（可选）</span><input value={payeeForm.walletId} onChange={(e) => setPayeeForm({ ...payeeForm, walletId: e.target.value })} /></label>
                <label className="field"><span>积分 ID（可选）</span><input value={payeeForm.pointId} onChange={(e) => setPayeeForm({ ...payeeForm, pointId: e.target.value })} /></label>
              </div>
              <button className="btn" onClick={bindPayee}>绑定收款应用</button>
              {payeeMsg && <p className="hint">{payeeMsg}</p>}
            </div>
          </div>
        )}
      </section>

      <section className="section">
        <header className="section-head"><div><span className="eyebrow">稻米</span><h2>支付记录</h2></div></header>
        {payments.length === 0 && <p className="muted small">还没有支付记录。</p>}
        <ul className="list">
          {payments.map((p) => (
            <li key={p.id}>
              <div className="row between">
                <div>
                  <div>{KIND[p.kind] ?? p.kind}</div>
                  <div className="muted small">{new Date(p.createdAt).toLocaleString('zh-CN')} · {p.status === 'paid' ? '已支付' : p.status === 'pending' ? '待支付' : p.status}</div>
                </div>
                <span className="mono">{p.amount} 稻米</span>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="section">
        <div className="panel">
          <span className="eyebrow">规则</span>
          <ul className="rules">
            <li>稻米直接从付款人的 Rice 账户付给收款人的收款钱包，平台不经手、不托管、不存余额。</li>
            <li>要收钱（接任务、卖住宿餐饮）先绑定自己的收款应用；没绑定就没法收款。</li>
            <li>每笔成交自动写进双方实践链；照片和说明可以补，时间戳与哈希不可改。</li>
          </ul>
        </div>
      </section>
    </div>
  )
}
