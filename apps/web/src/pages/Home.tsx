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

  useEffect(() => {
    api.get<Task[]>('/api/tasks?scope=open').then(setTasks).catch(() => {}).finally(() => setLoading(false))
    if (user) api.get<WalletData>('/api/wallet').then(setWallet).catch(() => {})
  }, [user])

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
          <Link className="btn btn-ghost btn-sm" to="/tasks/new">发布</Link>
        </header>
        {loading && <p className="muted small">正在找活…</p>}
        {!loading && tasks.length === 0 && (
          <Empty text="还没有待匹配的任务。成为第一个发布的人。" action={<Link className="btn" to="/tasks/new">发布任务</Link>} />
        )}
        <div className="grid-2">
          {tasks.map((t) => <TaskCard key={t.id} task={t} />)}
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
