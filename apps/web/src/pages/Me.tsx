import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, type Task, type WalletData } from '../lib/api.ts'
import { useAuth } from '../lib/auth.tsx'
import { Money, StatusChip, Trust } from '../components/Bits.tsx'

const BADGES = [
  { id: 'first_task', label: '初次实践', cond: '完成 1 个任务' },
  { id: 'on_time', label: '准时之星', cond: '准时提交 3 次' },
  { id: 'mutual', label: '互鉴达人', cond: '见证通过 5 次' },
  { id: 'first_publish', label: '首次发布', cond: '发布 1 个任务' },
  { id: 'ten_witness', label: '见证十次', cond: '累计见证 10 次' },
]

export default function Me() {
  const { user, loading, config } = useAuth()
  const [wallet, setWallet] = useState<WalletData | null>(null)
  const [mine, setMine] = useState<Task[]>([])
  const [published, setPublished] = useState<Task[]>([])
  const [tab, setTab] = useState<'mine' | 'published' | 'done'>('mine')

  useEffect(() => {
    if (!user) return
    api.get<WalletData>('/api/wallet').then(setWallet).catch(() => {})
    api.get<Task[]>('/api/tasks?scope=mine').then(setMine).catch(() => {})
    api.get<Task[]>('/api/tasks?scope=published').then(setPublished).catch(() => {})
  }, [user])

  if (!loading && !user) {
    return <div className="wrap page narrow"><h1>我的</h1><p className="muted">登录后管理你的任务与稻米。</p><Link className="btn" to="/login?next=/me">去登录</Link></div>
  }
  if (!user) return <div className="wrap page"><p className="muted">…</p></div>

  const completed = [...mine, ...published].filter((t) => t.status === 'completed').length
  const list = tab === 'mine' ? mine : tab === 'published' ? published : [...mine, ...published].filter((t) => t.status === 'completed')

  return (
    <div className="wrap page">
      <section className="profile">
        <div className="avatar">{user.nickname.slice(0, 1)}</div>
        <div className="profile-main">
          <h1>{user.nickname}</h1>
          <div className="row gap center wrap">
            <span className="muted small">@{user.handle ?? '—'}</span>
            <Trust score={user.trustScore} badge={user.badge} />
          </div>
          <p className="muted small">{user.bio || '还没有一句话介绍。'}</p>
          <div className="task-tags">
            {user.skills.map((s) => <span key={s} className="tag">{s}</span>)}
            {user.area && <span className="tag tag-area">{user.area}</span>}
          </div>
        </div>
        <Link className="btn btn-ghost btn-sm" to="/onboarding">编辑资料</Link>
      </section>

      {!config?.trustAvailable && (
        <p className="hint">
          信任分由 xjdao 提供。当前未确认返回字段，所以显示「未开放」——本地绝不自己算一个数糊弄你。
        </p>
      )}

      <section className="wallet-grid">
        <Link className="wallet-card" to="/wallet"><span className="muted small">可用稻米</span><Money value={wallet?.available ?? '0'} size="lg" /></Link>
        <div className="wallet-card"><span className="muted small">冻结中</span><Money value={wallet?.frozen ?? '0'} /></div>
        <div className="wallet-card"><span className="muted small">完成任务</span><div className="big-num">{completed}</div></div>
      </section>

      <section className="section">
        <div className="tabs">
          <button className={tab === 'mine' ? 'on' : ''} onClick={() => setTab('mine')}>我接的（{mine.length}）</button>
          <button className={tab === 'published' ? 'on' : ''} onClick={() => setTab('published')}>我发的（{published.length}）</button>
          <button className={tab === 'done' ? 'on' : ''} onClick={() => setTab('done')}>已完成</button>
        </div>
        {list.length === 0 && <p className="muted small">这里还是空的。</p>}
        <ul className="list">
          {list.map((t) => (
            <li key={t.id}>
              <Link className="row between" to={`/tasks/${t.id}`}>
                <div>
                  <div>{t.title}</div>
                  <div className="muted small">{t.publisher.nickname} · {new Date(t.createdAt).toLocaleDateString('zh-CN')}</div>
                </div>
                <div className="row gap center">
                  <Money value={t.rewardGrains} size="sm" />
                  <StatusChip status={t.status} />
                </div>
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <section className="section">
        <header className="section-head"><div><span className="eyebrow">荣誉墙</span><h2>做过的事会留下痕迹</h2></div></header>
        <div className="badge-grid">
          {BADGES.map((b) => (
            <div key={b.id} className={`badge-card ${completed > 0 && b.id === 'first_task' ? 'on' : ''} ${published.length > 0 && b.id === 'first_publish' ? 'on' : ''}`}>
              <div className="badge-seal">{b.label.slice(0, 2)}</div>
              <div>
                <div className="badge-name">{b.label}</div>
                <div className="muted small">{b.cond}</div>
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="section">
        <div className="panel">
          <span className="eyebrow">规则</span>
          <ul className="rules">
            <li>稻米不可提现、不可转账、不可交易，只能在平台内兑换权益。</li>
            <li>发布任务即冻结对应稻米；取消或纠纷裁定退回。</li>
            <li>见证通过才结算；发布者 48 小时未见证，系统自动通过。</li>
            <li>余额 = 所有流水之和；任何变动先记流水再改余额。</li>
          </ul>
        </div>
      </section>
    </div>
  )
}
