import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, type Order, type Task, type User } from '../lib/api.ts'
import { useAuth } from '../lib/auth.tsx'
import type { RecordItem } from './Home.tsx'

const SKILLS = ['摄影', '文案', '木工', '做饭', '向导', '农活', '设计', '翻译', '带孩子', '开车', '竹编']

const KIND: Record<string, string> = { task: '任务赏金', goods: '商品购买', record: '实践存证' }

const STATUS: Record<string, string> = {
  open: '待匹配', in_progress: '进行中', submitted: '已提交',
  awaiting_payment: '待付款', completed: '已完成', cancelled: '已取消', sold_out: '售罄',
}

const ACTIVE = ['open', 'in_progress', 'submitted', 'awaiting_payment']

type Payment = { id: string; kind: string; amount: string; status: string; resultId: string | null; createdAt: string; paidAt: string | null }

const pad = (n: number) => String(n).padStart(2, '0')
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const md = (s: string) => { const d = new Date(s); return `${pad(d.getMonth() + 1)}.${pad(d.getDate())}` }

export default function Me() {
  const { user, loading, refresh, logout } = useAuth()
  const [records, setRecords] = useState<RecordItem[]>([])
  const [payments, setPayments] = useState<Payment[]>([])
  const [published, setPublished] = useState<Task[]>([])
  const [claimed, setClaimed] = useState<Task[]>([])
  const [orders, setOrders] = useState<Order[]>([])
  const [editing, setEditing] = useState(false)
  const [form, setForm] = useState({ nickname: '', bio: '', area: '', skills: [] as string[] })
  const [busy, setBusy] = useState(false)
  const [stats, setStats] = useState<any>(null)

  useEffect(() => {
    if (!user) return
    setForm({ nickname: user.nickname, bio: user.bio, area: user.area, skills: user.skills })
    api.get<RecordItem[]>('/api/records?scope=mine').then(setRecords).catch(() => {})
    api.get<Payment[]>('/api/payments').then(setPayments).catch(() => {})
    api.get<Task[]>('/api/tasks?scope=published').then(setPublished).catch(() => {})
    api.get<Task[]>('/api/tasks?scope=claimed').then(setClaimed).catch(() => {})
    api.get<Order[]>('/api/orders?role=buyer').then(setOrders).catch(() => {})
    if (user?.isAdmin) api.get<any>('/api/admin/stats').then(setStats).catch(() => {})
  }, [user])

  const earned = useMemo(
    () => records.filter((r) => r.role === 'earned').reduce((n, r) => n + Number(r.amount ?? 0), 0),
    [records],
  )
  const spent = useMemo(
    () => records.filter((r) => r.role === 'paid').reduce((n, r) => n + Number(r.amount ?? 0), 0),
    [records],
  )
  const deals = records.filter((r) => r.amount).length

  const doneClaims = claimed.filter((t) => t.status === 'completed').length
  const donePubs = published.filter((t) => t.status === 'completed').length
  const badges = [
    { name: '共耕者', on: records.length > 0, need: '完成 1 条实践链' },
    { name: '同行者', on: doneClaims > 0, need: '完成 1 次接单' },
    { name: '守护者', on: donePubs > 0, need: '完成 1 次发布' },
  ]
  const lit = badges.filter((b) => b.on).length

  const upcoming = useMemo(() => {
    const seen = new Set<string>()
    return [...published, ...claimed]
      .filter((t) => ACTIVE.includes(t.status) && !seen.has(t.id) && seen.add(t.id))
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
      .slice(0, 3)
  }, [published, claimed])

  const calendar = useMemo(() => {
    const counts = new Map<string, number>()
    for (const r of records) {
      const k = ymd(new Date(r.createdAt))
      counts.set(k, (counts.get(k) ?? 0) + 1)
    }
    const today = new Date(); today.setHours(0, 0, 0, 0)
    const end = new Date(today); end.setDate(end.getDate() + (6 - end.getDay()))
    const start = new Date(end); start.setDate(start.getDate() - 20 * 7 + 1)
    const days: { key: string; count: number }[] = []
    for (let i = 0; i < 20 * 7; i++) {
      const d = new Date(start); d.setDate(start.getDate() + i)
      const k = ymd(d)
      days.push({ key: k, count: counts.get(k) ?? 0 })
    }
    const months: { col: number; label: string }[] = []
    let lastMonth = -1
    for (let w = 0; w < 20; w++) {
      const a = new Date(start); a.setDate(start.getDate() + w * 7)
      if (a.getMonth() !== lastMonth) {
        months.push({ col: w, label: `${a.getMonth() + 1}月` })
        lastMonth = a.getMonth()
      }
    }
    return { days, months, from: start, to: end }
  }, [records])

  const level = (n: number) => (n >= 4 ? 4 : n)

  async function save() {
    setBusy(true)
    try { await api.patch<User>('/api/me', form); await refresh(); setEditing(false) }
    finally { setBusy(false) }
  }
  const toggle = (s: string) =>
    setForm((f) => ({ ...f, skills: f.skills.includes(s) ? f.skills.filter((x) => x !== s) : [...f.skills, s].slice(0, 8) }))

  if (!loading && !user) {
    return (
      <div className="sj-me">
        <div className="sj-me-head">
          <div className="sj-avatar">鉴</div>
          <div>
            <div className="sj-me-name">还没登录</div>
            <div className="sj-me-id">登录后看你的实践链、稻米往来和参与日历</div>
          </div>
        </div>
        <p className="sj-me-quote">每一次参与，都算数。</p>
        <div className="sj-me-grid">
          <div className="sj-card sj-span-12">
            <h3>用 xjdao 账号进来</h3>
            <p className="sj-card-sub">时鉴只保存账号标识与昵称，不动你的稻米。</p>
            <div style={{ marginTop: 16 }}>
              <Link className="sj-btn" to="/login?next=/me">去登录</Link>
            </div>
          </div>
        </div>
      </div>
    )
  }
  if (!user) return <div className="sj-me"><p className="sj-card-sub">…</p></div>

  return (
    <div className="sj-me">
      <div className="sj-me-head">
        <div className="sj-avatar">{user.nickname.slice(0, 1)}</div>
        <div>
          <div className="sj-me-name">{user.nickname}</div>
          <div className="sj-me-id">
            ID {user.handle ? `@${user.handle}` : user.id.slice(0, 8)} <i>/</i> {user.badge ?? '鉴行者'}
            {user.area ? <> <i>/</i> {user.area}</> : null}
          </div>
        </div>
        <div className="sj-me-actions">
          <Link className="sj-btn" to="/tasks?new=1&kind=task">＋ 创建任务</Link>
          <button className="sj-btn ghost" type="button" onClick={() => setEditing((v) => !v)}>
            {editing ? '收起' : '编辑资料'}
          </button>
        </div>
      </div>

      <p className="sj-me-quote">每一次参与，都算数。</p>

      <div className="sj-me-grid">
        <div className="sj-card sj-span-3">
          <h3>我的勋章</h3>
          <div className="sj-badges">
            {badges.map((b) => (
              <div key={b.name} className={`sj-badge${b.on ? ' on' : ''}`} title={b.on ? '已点亮' : b.need}>
                <div className="sj-seal">{b.name[0]}</div>
                <span>{b.name}</span>
              </div>
            ))}
          </div>
          <div className="sj-card-sub" style={{ marginTop: 12 }}>{lit}/3 已点亮 · 按真实记录判定</div>
        </div>

        <div className="sj-card sj-span-4">
          <h3>累计稻米</h3>
          <div className="sj-num sj-big sj-rice">{earned.toLocaleString('zh-CN')}</div>
          <div className="sj-card-sub">链上累计收到 · 平台不经手、不存余额</div>
          <div className="sj-mono" style={{ marginTop: 10 }}>累计付出 {spent.toLocaleString('zh-CN')} · 成交 {deals} 笔</div>
        </div>

        <div className="sj-card sj-span-5">
          <h3>我的实践</h3>
          <div className="sj-stats">
            <div><b>{records.length}</b><span>条链记录</span></div>
            <div><b>{deals}</b><span>次成交</span></div>
            <div><b>{orders.length}</b><span>笔购买</span></div>
          </div>
          <div className="sj-card-sub" style={{ marginTop: 12 }}>
            发布 {published.length} · 接单 {claimed.length} · 成交后自动写链
          </div>
        </div>

        <div className="sj-card sj-span-8">
          <div className="sj-card-head">
            <h3>参与日历</h3>
            <span className="sj-mono">{md(calendar.from.toISOString())} — {md(calendar.to.toISOString())}</span>
          </div>
          <div className="sj-cal-months">
            {Array.from({ length: 20 }, (_, w) => {
              const m = calendar.months.find((x) => x.col === w)
              return <span key={w}>{m?.label ?? ''}</span>
            })}
          </div>
          <div className="sj-cal" role="img" aria-label="参与日历，颜色越亮记录越多">
            {calendar.days.map((d) => (
              <i key={d.key} data-l={level(d.count)} title={`${d.key} · ${d.count} 条`} />
            ))}
          </div>
          <div className="sj-cal-legend">
            少 <i /><i /><i /><i /><i /> 多
            <span style={{ marginLeft: 'auto' }}>共 {records.length} 条记录</span>
          </div>
        </div>

        <div className="sj-card sj-span-4">
          <div className="sj-card-head"><h3>接下来</h3><Link className="sj-mono" to="/tasks">市场 →</Link></div>
          {upcoming.length === 0 ? (
            <p className="sj-empty">还没有进行中的事，<Link to="/tasks?new=1&kind=task">发一个</Link>。</p>
          ) : (
            <ul className="sj-list">
              {upcoming.map((t) => (
                <li key={t.id}>
                  <span className="sj-date">{md(t.createdAt)}</span>
                  <Link className="sj-list-title" to={`/tasks/${t.id}`}>{t.title}</Link>
                  <span className={`sj-state ${t.status === 'open' ? 'wait' : ''}`}>{STATUS[t.status] ?? t.status}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        {editing && (
          <div className="sj-card sj-span-12">
            <h3>编辑资料</h3>
            <div className="form">
              <label className="field"><span>昵称</span><input value={form.nickname} onChange={(e) => setForm({ ...form, nickname: e.target.value })} maxLength={24} /></label>
              <label className="field"><span>一句话介绍</span><textarea rows={2} value={form.bio} onChange={(e) => setForm({ ...form, bio: e.target.value })} maxLength={120} /></label>
              <label className="field"><span>活动范围</span><input value={form.area} onChange={(e) => setForm({ ...form, area: e.target.value })} placeholder="大理 · 喜洲" /></label>
              <div className="field">
                <span>技能</span>
                <div className="chips">
                  {SKILLS.map((s) => (
                    <button type="button" key={s} className={`chip-btn ${form.skills.includes(s) ? 'on' : ''}`} onClick={() => toggle(s)}>{s}</button>
                  ))}
                </div>
              </div>
              <div>
                <button className="sj-btn" type="button" onClick={save} disabled={busy}>{busy ? '保存中…' : '保存'}</button>
              </div>
            </div>
          </div>
        )}

        <div className="sj-card sj-span-8">
          <div className="sj-card-head">
            <h3>最近实践链</h3>
            <Link className="sj-mono" to="/chain">全部 →</Link>
          </div>
          {records.length === 0 ? (
            <p className="sj-empty">还没有记录，<Link to="/chain?write=1">记一笔</Link>。</p>
          ) : records.slice(0, 3).map((r) => (
            <div className="sj-record" key={r.id}>
              {r.photos?.[0] ? <img src={r.photos[0]} alt="" /> : <div className="sj-ph" />}
              <div className="sj-record-body">
                <div className="sj-record-note">{r.note || r.title || '（没有文字）'}</div>
                <div className="sj-record-meta">
                  <span>{md(r.createdAt)}</span>
                  {r.title && <span>{r.title}</span>}
                  {r.counterparty && <span>与 {r.counterparty}</span>}
                  {r.amount && (
                    <span className={`sj-amount ${r.role === 'paid' ? 'out' : 'in'}`}>
                      {r.role === 'paid' ? '−' : '+'}{r.amount} 稻米
                    </span>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>

        <div className="sj-card sj-span-4">
          <h3>稻米往来</h3>
          <p className="sj-card-sub">只显示已发生的支付，不是余额</p>
          {payments.length === 0 ? (
            <p className="sj-empty">还没有支付记录。</p>
          ) : (
            <ul className="sj-list">
              {payments.slice(0, 4).map((p) => (
                <li key={p.id}>
                  <span className="sj-date">{md(p.createdAt)}</span>
                  <span className="sj-list-title">{KIND[p.kind] ?? p.kind}</span>
                  <span className={`sj-state ${p.status === 'paid' ? 'done' : 'wait'}`}>{p.amount} 稻米</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        {user.isAdmin && stats && (
          <div className="sj-card sj-span-12">
            <div className="sj-card-head">
              <h3>管理员概况</h3>
              <span className="sj-mono">只读 · 核对数据是否跑通</span>
            </div>
            <div className="admin-grid" style={{ marginTop: 14 }}>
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
          </div>
        )}
      </div>

      <div className="sj-me-foot">
        <p className="sj-card-sub" style={{ margin: 0 }}>
          稻米从付款人的 Rice 账户直接进入收款人的收款钱包，平台不经手、不托管、不存余额。
          要收款（接任务、卖住宿餐饮）先绑定自己的收款应用。
        </p>
        <button type="button" className="sj-quiet" onClick={() => void logout()}>退出登录</button>
      </div>
    </div>
  )
}
