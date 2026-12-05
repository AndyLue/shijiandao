import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import QRCode from 'qrcode'
import RiceScanner from '../components/RiceScanner.tsx'
import { api, type Activity, type Task, type User } from '../lib/api.ts'
import { useAuth } from '../lib/auth.tsx'
import type { RecordItem } from './Home.tsx'

const SKILLS = ['摄影', '文案', '木工', '做饭', '向导', '农活', '设计', '翻译', '带孩子', '开车', '竹编']

const KIND: Record<string, string> = { task: '任务赏金', goods: '商品购买', record: '实践存证', p2p: '扫码付款' }

const STATUS: Record<string, string> = {
  open: '待匹配', in_progress: '进行中', submitted: '已提交',
  awaiting_payment: '待付款', completed: '已完成', cancelled: '已取消', sold_out: '售罄',
}

const ACTIVE = ['open', 'in_progress', 'submitted', 'awaiting_payment']
const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日']

type Payment = {
  id: string; kind: string; amount: string; status: string; resultId: string | null
  createdAt: string; paidAt: string | null; direction?: 'in' | 'out'
  counterparty?: { nickname: string; handle: string | null }
}
type PayeeInfo = { bound: boolean; appId?: string; walletId?: string; pointId?: string }
type CalEvent = { key: string; date: string; kind: 'record' | 'task' | 'activity'; title: string; label: string; href: string }
type NextItem = { key: string; title: string; date: string; status: string; href: string; kind: 'task' | 'activity' }

const pad = (n: number) => String(n).padStart(2, '0')
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const md = (s: string) => { const d = new Date(s); return `${pad(d.getMonth() + 1)}.${pad(d.getDate())}` }
const monthKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`
const timeLabel = (s: string, withTime: boolean) => {
  const d = new Date(s)
  return `${pad(d.getMonth() + 1)}.${pad(d.getDate())}${withTime ? ` ${pad(d.getHours())}:${pad(d.getMinutes())}` : ''}`
}

export default function Me() {
  const { user, loading, refresh, logout } = useAuth()
  const [records, setRecords] = useState<RecordItem[]>([])
  const [payments, setPayments] = useState<Payment[]>([])
  const [published, setPublished] = useState<Task[]>([])
  const [claimed, setClaimed] = useState<Task[]>([])
  const [activities, setActivities] = useState<Activity[]>([])
  const [editing, setEditing] = useState(false)
  const [form, setForm] = useState({ nickname: '', bio: '', area: '', skills: [] as string[] })
  const [busy, setBusy] = useState(false)
  const [stats, setStats] = useState<any>(null)
  const [payee, setPayee] = useState<PayeeInfo | null>(null)
  const [payeeOpen, setPayeeOpen] = useState(false)
  const [payeeBusy, setPayeeBusy] = useState(false)
  const [payeeMsg, setPayeeMsg] = useState('')
  const [payeeForm, setPayeeForm] = useState({ appId: '', credential: '', walletId: '', pointId: '' })
  const [qrData, setQrData] = useState('')
  const [qrOpen, setQrOpen] = useState(false)
  const [qrCopied, setQrCopied] = useState(false)
  const [scannerOpen, setScannerOpen] = useState(false)
  const [params] = useSearchParams()
  const payState = params.get('pay') || ''

  const today = new Date()
  const todayKey = ymd(today)
  const [cursor, setCursor] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1))
  const [selected, setSelected] = useState('')

  // 从对话里改完资料回到“我的”，先取一次最新值，别拿旧缓存渲染
  useEffect(() => { void refresh() }, [refresh])

  useEffect(() => {
    if (!user) return
    setForm({ nickname: user.nickname, bio: user.bio, area: user.area, skills: user.skills })
    api.get<RecordItem[]>('/api/records?scope=mine').then(setRecords).catch(() => {})
    api.get<Payment[]>('/api/payments').then(setPayments).catch(() => {})
    api.get<Task[]>('/api/tasks?scope=published').then(setPublished).catch(() => {})
    api.get<Task[]>('/api/tasks?scope=claimed').then(setClaimed).catch(() => {})
    api.get<Activity[]>('/api/activities?active=1').then(setActivities).catch(() => {})
    api.get<PayeeInfo>('/api/me/payee').then((d) => {
      setPayee(d)
      setPayeeForm((f) => ({ ...f, appId: d.appId ?? '', walletId: d.walletId ?? '', pointId: d.pointId ?? '' }))
    }).catch(() => {})
    if (user?.isAdmin) api.get<any>('/api/admin/stats').then(setStats).catch(() => {})
  }, [user])

  const payUrl = user?.handle ? `${window.location.origin}/pay/${encodeURIComponent(user.handle)}` : ''
  useEffect(() => {
    if (!payUrl) { setQrData(''); return }
    QRCode.toDataURL(payUrl, {
      width: 360, margin: 2, errorCorrectionLevel: 'M',
      color: { dark: '#17121f', light: '#f7f3ea' },
    }).then(setQrData).catch(() => setQrData(''))
  }, [payUrl])

  const p2pIn = useMemo(
    () => payments.filter((p) => p.kind === 'p2p' && p.status === 'paid' && p.direction === 'in')
      .reduce((n, p) => n + Number(p.amount ?? 0), 0),
    [payments],
  )
  const p2pOut = useMemo(
    () => payments.filter((p) => p.kind === 'p2p' && p.status === 'paid' && p.direction !== 'in')
      .reduce((n, p) => n + Number(p.amount ?? 0), 0),
    [payments],
  )

  const earned = useMemo(
    () => records.filter((r) => r.role === 'earned').reduce((n, r) => n + Number(r.amount ?? 0), 0) + p2pIn,
    [records, p2pIn],
  )
  const spent = useMemo(
    () => records.filter((r) => r.role === 'paid').reduce((n, r) => n + Number(r.amount ?? 0), 0) + p2pOut,
    [records, p2pOut],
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
  const statItems = [
    { n: records.length, label: '条链记录' },
    { n: deals, label: '次成交' },
    { n: published.length, label: '次发布' },
    { n: claimed.length, label: '次接单' },
  ]

  /** 日历只放能落到具体日子的三类事：参与记录、已完成任务、已报名待参加的活动 */
  const events = useMemo<CalEvent[]>(() => {
    const out: CalEvent[] = []
    for (const r of records) {
      out.push({
        key: `r:${r.id}`, date: ymd(new Date(r.createdAt)), kind: 'record',
        title: r.title || r.note || '实践记录', label: '已参与', href: '/chain',
      })
    }
    const seenTask = new Set<string>()
    for (const t of [...published, ...claimed]) {
      if (t.status !== 'completed' || seenTask.has(t.id)) continue
      seenTask.add(t.id)
      out.push({
        key: `t:${t.id}`, date: ymd(new Date(t.finishedAt ?? t.createdAt)), kind: 'task',
        title: t.title, label: '已完成', href: `/tasks/${t.id}`,
      })
    }
    for (const a of activities) {
      if (!a.registration || a.registration.confirmedAt) continue
      if (Date.parse(a.endAt ?? a.startAt) <= Date.now()) continue
      out.push({
        key: `a:${a.id}`, date: ymd(new Date(a.startAt)), kind: 'activity',
        title: a.title, label: '待办', href: `/activities/${a.id}`,
      })
    }
    return out
  }, [records, published, claimed, activities])

  const eventsByDay = useMemo(() => {
    const map = new Map<string, CalEvent[]>()
    for (const e of events) {
      const list = map.get(e.date) ?? []
      list.push(e)
      map.set(e.date, list)
    }
    return map
  }, [events])

  const monthCells = useMemo(() => {
    const y = cursor.getFullYear()
    const m = cursor.getMonth()
    const lead = (new Date(y, m, 1).getDay() + 6) % 7
    const days = new Date(y, m + 1, 0).getDate()
    const total = Math.ceil((lead + days) / 7) * 7
    return Array.from({ length: total }, (_, i) => {
      const day = i - lead + 1
      return day >= 1 && day <= days ? { day, key: ymd(new Date(y, m, day)) } : null
    })
  }, [cursor])

  const monthPrefix = monthKey(cursor)
  const monthEvents = useMemo(() => events.filter((e) => e.date.startsWith(monthPrefix)), [events, monthPrefix])
  const monthCounts = useMemo(() => ({
    record: monthEvents.filter((e) => e.kind === 'record').length,
    task: monthEvents.filter((e) => e.kind === 'task').length,
    activity: monthEvents.filter((e) => e.kind === 'activity').length,
  }), [monthEvents])
  const selectedEvents = selected ? eventsByDay.get(selected) ?? [] : []

  const nextItems = useMemo<NextItem[]>(() => {
    const now = Date.now()
    const acts: NextItem[] = activities
      .filter((a) => a.registration && !a.registration.confirmedAt && Date.parse(a.endAt ?? a.startAt) > now)
      .map((a) => ({
        key: `a:${a.id}`, title: a.title, date: a.startAt, kind: 'activity',
        status: Date.parse(a.startAt) <= now ? '进行中' : '待参与',
        href: `/activities/${a.id}`,
      }))
    const tasks: NextItem[] = [...published, ...claimed]
      .filter((t) => ACTIVE.includes(t.status))
      .map((t) => ({
        key: `t:${t.id}`, title: t.title, date: t.startAt ?? t.createdAt, kind: 'task',
        status: STATUS[t.status] ?? t.status, href: `/tasks/${t.id}`,
      }))
    return [...acts, ...tasks]
      .sort((a, b) => Date.parse(a.date) - Date.parse(b.date))
      .slice(0, 3)
  }, [activities, published, claimed])

  function moveMonth(delta: number) {
    setCursor((c) => new Date(c.getFullYear(), c.getMonth() + delta, 1))
    setSelected('')
  }

  function goToday() {
    const d = new Date()
    setCursor(new Date(d.getFullYear(), d.getMonth(), 1))
    setSelected(ymd(d))
  }

  async function save() {
    setBusy(true)
    try { await api.patch<User>('/api/me', form); await refresh(); setEditing(false) }
    finally { setBusy(false) }
  }

  async function copyPayLink() {
    if (!payUrl) return
    try {
      await navigator.clipboard.writeText(payUrl)
      setQrCopied(true)
      window.setTimeout(() => setQrCopied(false), 1800)
    } catch { setQrCopied(false) }
  }

  async function savePayee() {
    setPayeeBusy(true); setPayeeMsg('')
    try {
      const d = await api.post<PayeeInfo>('/api/me/payee', payeeForm)
      setPayee({ bound: true, appId: d.appId ?? payeeForm.appId, walletId: payeeForm.walletId, pointId: payeeForm.pointId })
      setPayeeOpen(false)
      setPayeeMsg('已绑定。接任务或卖东西的稻米会直接进这个收款钱包。')
      setPayeeForm((f) => ({ ...f, credential: '' }))
    } catch (e: any) {
      setPayeeMsg(e.message)
    } finally { setPayeeBusy(false) }
  }

  async function unbindPayee() {
    if (!window.confirm('解绑后，别人无法再给你付款。确认解绑？')) return
    setPayeeBusy(true); setPayeeMsg('')
    try {
      await api.delete('/api/me/payee')
      setPayee({ bound: false })
      setPayeeOpen(false)
      setPayeeForm({ appId: '', credential: '', walletId: '', pointId: '' })
      setPayeeMsg('已解绑。')
    } catch (e: any) {
      setPayeeMsg(e.message)
    } finally { setPayeeBusy(false) }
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
      <div className="sj-me-head sj-me-with-scan">
        <div className="sj-avatar">{user.avatarUrl ? <img src={user.avatarUrl} alt="" /> : user.nickname.slice(0, 1)}</div>
        <div className="sj-me-identity">
          <div className="sj-me-name">{user.nickname}</div>
          <div className="sj-me-id">
            ID {user.handle ? `@${user.handle}` : user.id.slice(0, 8)} <i>/</i> {user.badge ?? '鉴行者'}
            {user.area ? <> <i>/</i> {user.area}</> : null}
          </div>
        </div>
        <button type="button" className="sj-me-scan" aria-label="扫一扫" title="扫一扫" onClick={() => setScannerOpen(true)}>
          <svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 9V5a1 1 0 0 1 1-1h4M15 4h4a1 1 0 0 1 1 1v4M20 15v4a1 1 0 0 1-1 1h-4M9 20H5a1 1 0 0 1-1-1v-4M4 12h16" /></svg>
        </button>
        <div className="sj-me-actions">
          <Link className="sj-btn" to="/tasks/new">＋ 发布</Link>
          <Link className="sj-btn ghost" to="/me/edit">编辑资料</Link>
        </div>
      </div>

      <p className="sj-me-quote">每一次参与，都算数。</p>

      {payState && (
        <div className={`sj-pay-notice ${payState === 'paid' ? 'ok' : 'wait'}`} role="status">
          {payState === 'paid' ? '付款已核验，钱已进入收款人的收款钱包。' : `付款状态：${payState}；若已付款，稍后会自动补单。`}
        </div>
      )}

      <div className="sj-me-stats" aria-label="我的参与概况">
        {statItems.map((s) => (
          <div key={s.label}>
            <b>{s.n}</b>
            <span>{s.label}</span>
          </div>
        ))}
      </div>

      <div className="sj-me-grid">
        <div className="sj-card sj-span-7">
          <div className="sj-card-head">
            <h3>我的勋章</h3>
            <span className="sj-mono">{lit}/3 已点亮</span>
          </div>
          <div className="sj-badges">
            {badges.map((b) => (
              <div key={b.name} className={`sj-badge${b.on ? ' on' : ''}`} title={b.on ? '已点亮' : b.need}>
                <div className="sj-seal">{b.name[0]}</div>
                <span>{b.name}</span>
              </div>
            ))}
          </div>
          <div className="sj-card-sub" style={{ marginTop: 12 }}>按真实记录判定，不设等级消费</div>
        </div>

        <div className="sj-card sj-span-5">
          <div className="sj-card-head">
            <h3>稻米往来</h3>
            <a className="sj-mono" href="#payments">明细 →</a>
          </div>
          <div className="sj-rice-main">
            <div className="sj-rice-pair">
              <div><b>{earned.toLocaleString('zh-CN')}</b><span>累计收到</span></div>
              <div><b>{spent.toLocaleString('zh-CN')}</b><span>累计付出</span></div>
            </div>
            <button type="button" className="sj-qr-thumb" onClick={() => setQrOpen(true)} aria-label="打开我的收款码">
              {qrData ? <img src={qrData} alt="我的收款码" /> : <span className="sj-qr-loading">…</span>}
              {!payee?.bound && <span className="sj-qr-warn">未绑定</span>}
            </button>
          </div>
          <p className="sj-card-sub">平台不经手、不托管、不存余额 · 成交 {deals} 笔</p>
          <button type="button" className="sj-link-btn" onClick={() => setQrOpen(true)}>
            我的收款码 · 扫码付我 →
          </button>
        </div>

        <div className="sj-card sj-span-8">
          <div className="sj-card-head sj-calendar-head">
            <h3>参与日历</h3>
            <div className="sj-month-nav">
              <button type="button" onClick={() => moveMonth(-1)} aria-label="上个月">‹</button>
              <span className="sj-mono">{cursor.getFullYear()}年{cursor.getMonth() + 1}月</span>
              <button type="button" onClick={() => moveMonth(1)} aria-label="下个月">›</button>
              <button type="button" className="sj-mini" onClick={goToday}>今天</button>
            </div>
          </div>
          <div className="sj-weekdays" aria-hidden="true">
            {WEEKDAYS.map((d) => <span key={d}>{d}</span>)}
          </div>
          <div className="sj-month-grid" aria-label={`${cursor.getFullYear()}年${cursor.getMonth() + 1}月参与日历`}>
            {monthCells.map((cell, i) => {
              if (!cell) return <span key={`e:${i}`} className="sj-day empty" aria-hidden="true" />
              const dayEvents = eventsByDay.get(cell.key) ?? []
              const kinds = [...new Set(dayEvents.map((e) => e.kind))]
              const labels = dayEvents.map((e) => e.label).join('、')
              return (
                <button
                  key={cell.key}
                  type="button"
                  className={`sj-day${cell.key === todayKey ? ' today' : ''}${cell.key === selected ? ' sel' : ''}`}
                  aria-label={`${cell.key}${labels ? `，${labels}` : '，没有记录'}`}
                  aria-pressed={cell.key === selected}
                  onClick={() => setSelected(cell.key)}
                >
                  <span>{cell.day}</span>
                  {kinds.length > 0 && <span className="sj-day-dots" aria-hidden="true">{kinds.map((k) => <i key={k} className={`kind-${k}`} />)}</span>}
                </button>
              )
            })}
          </div>
          <div className="sj-month-legend">
            <span><i className="kind-record" />已参与 {monthCounts.record}</span>
            <span><i className="kind-task" />已完成 {monthCounts.task}</span>
            <span><i className="kind-activity" />待办 {monthCounts.activity}</span>
          </div>
          {selected && (
            <div className="sj-day-panel">
              <div className="sj-day-panel-head">
                <b>{selected.slice(5).replace('-', '月')}日</b>
                <span>{selectedEvents.length ? `${selectedEvents.length} 条` : '没有记录'}</span>
              </div>
              {selectedEvents.length > 0 ? (
                <ul className="sj-day-list">
                  {selectedEvents.map((e) => (
                    <li key={e.key}>
                      <span className={`sj-day-kind kind-${e.kind}`}>{e.label}</span>
                      <Link to={e.href}>{e.title}</Link>
                    </li>
                  ))}
                </ul>
              ) : <p className="sj-empty">这一天还没有记录。</p>}
            </div>
          )}
        </div>

        <div className="sj-card sj-span-4">
          <div className="sj-card-head"><h3>接下来</h3><Link className="sj-mono" to="/tasks">全部 →</Link></div>
          {nextItems.length === 0 ? (
            <p className="sj-empty">还没有安排，<Link to="/tasks">去推荐看看</Link>。</p>
          ) : (
            <ul className="sj-list sj-next-list">
              {nextItems.map((item) => (
                <li key={item.key}>
                  <span className="sj-date">{timeLabel(item.date, item.kind === 'activity')}</span>
                  <Link className="sj-list-title" to={item.href}>{item.title}</Link>
                  <span className={`sj-state${item.status === '待参与' || item.status === '待匹配' ? ' wait' : ''}`}>{item.status}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="sj-card sj-span-12" id="payee">
          <div className="sj-card-head"><h3>收款应用</h3><span className="sj-mono">{payee?.bound ? '已绑定' : '未绑定'}</span></div>
          <p className="sj-card-sub">收款应用不是余额，也不是再开一个钱包；它把你的 Rice 钱包绑定给平台，用它的凭证建单，钱才会直达这个钱包。</p>
          <p className="sj-card-sub">B 一次开通：登录 xjdao → 我的 → 积分支付应用 → 注册收款应用（选稻米），返回地址填 <code>{`${window.location.origin}/rice/return`}</code>，再把四项填到这里。付款人 A 不需要绑定。</p>
          <p className="sj-card-sub"><a className="sj-link-btn" href="https://xjdao.net/developer/payments" target="_blank" rel="noreferrer">打开 Rice 收款应用注册 ↗</a></p>
          {!payee?.bound && !payeeOpen ? (
            <div className="sj-payee-empty">
              <p className="sj-card-sub" style={{ margin: 0, flex: 1 }}>还没绑定，接了任务或卖出东西时无法收款。</p>
              <button className="sj-btn" type="button" onClick={() => setPayeeOpen(true)}>绑定收款应用</button>
            </div>
          ) : payee?.bound && !payeeOpen ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 12 }}>
              <span className="sj-mono">应用 ID：{payee.appId}</span>
              <span className="sj-mono">钱包 ID：{payee.walletId || '未填'}</span>
              <span className="sj-mono">积分 ID：{payee.pointId || '未填'}</span>
              <div className="sj-page-actions" style={{ marginTop: 10 }}>
                <button className="sj-btn ghost" type="button" onClick={() => setPayeeOpen(true)}>更新绑定</button>
                <button className="sj-btn ghost" type="button" disabled={payeeBusy} onClick={() => void unbindPayee()}>解绑</button>
              </div>
            </div>
          ) : (
            <div className="sj-form" style={{ marginTop: 12 }}>
              <label className="sj-field"><span>应用 ID</span><input value={payeeForm.appId} onChange={(e) => setPayeeForm({ ...payeeForm, appId: e.target.value })} placeholder="Rice 收款应用 ID" /></label>
              <label className="sj-field"><span>应用密钥</span><input type="password" value={payeeForm.credential} onChange={(e) => setPayeeForm({ ...payeeForm, credential: e.target.value })} placeholder="只在绑定/更新时填写，不会回显" /></label>
              <label className="sj-field"><span>钱包 ID</span><input value={payeeForm.walletId} onChange={(e) => setPayeeForm({ ...payeeForm, walletId: e.target.value })} placeholder="收款钱包 ID" /></label>
              <label className="sj-field"><span>积分 ID</span><input value={payeeForm.pointId} onChange={(e) => setPayeeForm({ ...payeeForm, pointId: e.target.value })} placeholder="稻米积分 ID" /></label>
              <div className="sj-page-actions">
                <button className="sj-btn" type="button" disabled={payeeBusy || !payeeForm.appId.trim() || payeeForm.credential.trim().length < 16 || !payeeForm.walletId.trim() || !payeeForm.pointId.trim()}
                  onClick={() => void savePayee()}>{payeeBusy ? '保存中…' : '保存收款应用'}</button>
                {payee?.bound && <button className="sj-btn ghost" type="button" onClick={() => setPayeeOpen(false)}>取消</button>}
              </div>
            </div>
          )}
          {payeeMsg && <p className="sj-hint">{payeeMsg}</p>}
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

        <div className="sj-card sj-span-4" id="payments">
          <h3>支付流水</h3>
          <p className="sj-card-sub">支付单记录（含未完成，不是余额）</p>
          {payments.length === 0 ? (
            <p className="sj-empty">还没有支付记录。</p>
          ) : (
            <ul className="sj-list">
              {payments.slice(0, 4).map((p) => {
                const incoming = p.kind === 'p2p' && p.direction === 'in'
                const title = p.kind === 'p2p'
                  ? `${incoming ? '收到' : '付给'} ${p.counterparty?.nickname ?? '对方'}`
                  : (KIND[p.kind] ?? p.kind)
                return (
                  <li key={p.id}>
                    <span className="sj-date">{md(p.createdAt)}</span>
                    <span className="sj-list-title">{title}</span>
                    <span className={`sj-state ${p.status === 'paid' ? 'done' : 'wait'}`}>
                      {p.status === 'paid' ? (incoming ? '已收' : '已付') : p.status === 'pending' ? '待付' : '未完成'}
                      {' · '}{incoming ? '+' : '−'}{p.amount} 稻米
                    </span>
                  </li>
                )
              })}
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
          要收款（接任务、卖住宿餐饮）先在「收款应用」绑定自己的收款应用。
        </p>
        <button type="button" className="sj-quiet" onClick={() => void logout()}>退出登录</button>
      </div>

      {scannerOpen && <RiceScanner onClose={() => setScannerOpen(false)} />}
      {qrOpen && (
        <div className="sj-qr-modal" role="dialog" aria-modal="true" aria-label="我的收款码" onClick={() => setQrOpen(false)}>
          <div className="sj-qr-dialog" onClick={(e) => e.stopPropagation()}>
            <div className="sj-qr-head">
              <h3>我的收款码</h3>
              <button type="button" className="sj-quiet" onClick={() => setQrOpen(false)} aria-label="关闭">关闭</button>
            </div>
            <div className="sj-qr-frame">
              {qrData ? <img src={qrData} alt={`${user.nickname} 的收款码`} /> : <span>正在生成…</span>}
            </div>
            <div className="sj-qr-name">{user.nickname}</div>
            <div className="sj-mono">@{user.handle}</div>
            {!payee?.bound && <p className="sj-pay-warn">你还没绑定收款应用；对方扫码后会提示不能付款。先到下面「收款应用」完成绑定。</p>}
            <p className="sj-card-sub">让对方用手机相机扫这个码，输入稻米金额，再在 Rice 收银台由本人确认。也可复制链接发给对方。</p>
            <div className="sj-qr-actions">
              <button type="button" className="sj-btn ghost" onClick={() => { setQrOpen(false); setScannerOpen(true) }}>扫对方的码</button>
              <button type="button" className="sj-btn ghost" onClick={() => void copyPayLink()}>{qrCopied ? '已复制' : '复制收款链接'}</button>
              <button type="button" className="sj-btn" onClick={() => setQrOpen(false)}>完成</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
