import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, type Task, type WalletData } from '../lib/api.ts'
import { useAuth } from '../lib/auth.tsx'
import { TaskCard, Empty, Money } from '../components/Bits.tsx'

export default function Home() {
  const { user } = useAuth()
  const [tasks, setTasks] = useState<Task[]>([])
  const [wallet, setWallet] = useState<WalletData | null>(null)
  const [loading, setLoading] = useState(true)
  const [picks, setPicks] = useState<{ id: string; title: string; score: number; reason: string }[] | null>(null)
  const [aiSource, setAiSource] = useState('')
  const [aiBusy, setAiBusy] = useState(false)

  useEffect(() => {
    api.get<Task[]>('/api/tasks?scope=open').then(setTasks).catch(() => {}).finally(() => setLoading(false))
    if (user) api.get<WalletData>('/api/wallet').then(setWallet).catch(() => {})
  }, [user])

  async function aiPick() {
    setAiBusy(true)
    try {
      const r = await api.post<{ picks: any[]; source: string }>('/api/ai/recommend')
      setPicks(r.picks); setAiSource(r.source)
    } catch { /* 静默：AI 只是加分项 */ }
    finally { setAiBusy(false) }
  }

  const ordered = picks
    ? picks.map((p) => tasks.find((t) => t.id === p.id)).filter(Boolean) as Task[]
    : tasks

  return (
    <div className="wrap page">
      <section className="hero">
        <div className="hero-eyebrow">时鉴 DAO · 实践互鉴</div>
        <h1>用时间去见证，<br />用互鉴建立信任。</h1>
        <p className="lede">
          任何账户都能发布、接单、见证、兑换。认证不解锁功能，只让 xjdao 的信任分替你说话。
          稻米不可提现，只能在平台内换一份真实的权益。
        </p>
        {user && wallet ? (
          <div className="hero-wallet">
            <div><span className="muted small">可用</span><Money value={wallet.available} size="lg" /></div>
            <div><span className="muted small">冻结中</span><Money value={wallet.frozen} /></div>
            <Link className="btn btn-ghost btn-sm" to="/wallet">稻米明细</Link>
          </div>
        ) : (
          <div className="row gap">
            <Link className="btn" to="/tasks/new">发布一个任务</Link>
            <Link className="btn btn-ghost" to="/login?next=/">先登录</Link>
          </div>
        )}
      </section>

      <section className="section">
        <header className="section-head">
          <div>
            <span className="eyebrow">适合我接的</span>
            <h2>正在等人认领的任务</h2>
          </div>
          <div className="row gap">
            <button className="btn btn-ghost btn-sm" onClick={aiPick} disabled={aiBusy || !user}>
              {aiBusy ? '正在挑…' : '让时鉴帮我挑'}
            </button>
            <Link className="btn btn-ghost btn-sm" to="/tasks/new">发布</Link>
          </div>
        </header>
        {picks && picks.length > 0 && (
          <div className="ai-card">
            <div className="row between">
              <span className="eyebrow" style={{ margin: 0 }}>AI 匹配说明</span>
              <span className="muted small">{aiSource === 'rules' ? '规则排序（智能体不可用时的降级）' : 'Hermes · shijian'}</span>
            </div>
            <ol>
              {picks.slice(0, 3).map((p) => (
                <li key={p.id}><b>{p.title}</b><span className="muted small"> · {p.reason}</span></li>
              ))}
            </ol>
          </div>
        )}
        {loading && <p className="muted small">正在找活…</p>}
        {!loading && tasks.length === 0 && (
          <Empty text="还没有待匹配的任务。成为第一个发布的人。" action={<Link className="btn" to="/tasks/new">发布任务</Link>} />
        )}
        <div className="grid-2">
          {ordered.map((t) => <TaskCard key={t.id} task={t} />)}
        </div>
      </section>

      <section className="section how">
        <div className="how-item"><span className="num">01</span><h3>发布即冻结</h3><p>发布任务时冻结对应稻米，见证通过才结算给对方。取消原路退回。</p></div>
        <div className="how-item"><span className="num">02</span><h3>见证才算数</h3><p>接单者提交照片与说明，发布者 48 小时内见证；超时自动通过。</p></div>
        <div className="how-item"><span className="num">03</span><h3>稻米只能换权益</h3><p>不可提现、不可转账。每一步都记在流水里，余额永远是流水之和。</p></div>
      </section>
    </div>
  )
}
