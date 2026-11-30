import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, type Task } from '../lib/api.ts'
import { useAuth } from '../lib/auth.tsx'
import { Money, CTA } from '../components/Bits.tsx'

export interface RecordItem {
  id: string; note: string; photos: string[]; media?: { url: string; mime: string | null }[]; place: string | null; tags: string[]
  hash: string; createdAt: string; isMine: boolean
  refType: string | null; refId: string | null; title: string | null; amount: string | null; role: string | null
  counterparty: string | null; source: string
  author: { nickname: string; handle: string; area: string | null }
}

export default function Home() {
  const { user } = useAuth()
  const [records, setRecords] = useState<RecordItem[]>([])
  const [tasks, setTasks] = useState<Task[]>([])

  useEffect(() => {
    api.get<RecordItem[]>('/api/records').then(setRecords).catch(() => {})
    api.get<Task[]>('/api/tasks?scope=open&kind=task').then(setTasks).catch(() => {})
  }, [user])

  return (
    <div className="wrap page">
      <section className="hero">
        <div className="hero-eyebrow">时鉴 DAO · 稻米是唯一的钱</div>
        <h1>有事找人做，<br />做完留下一条链。</h1>
        <p className="lede">
          任务是抢的，商品是买的，都用稻米结算。钱从一个人的 Rice 账户直接进另一个人的收款钱包，
          平台不经手。每成交一笔，双方的实践链自动多一条——你可以补照片。
        </p>
        <div className="row gap" style={{ marginTop: 18 }}>
          <CTA to="/tasks">去市场看看</CTA>
          <CTA to="/tasks/new" ghost>发布任务</CTA>
        </div>
      </section>

      <section className="section">
        <header className="section-head">
          <div><span className="eyebrow">任务</span><h2>谁能做，谁来抢</h2></div>
          <Link className="btn btn-ghost btn-sm" to="/tasks">全部</Link>
        </header>
        {tasks.length === 0 && <p className="muted small">还没有待抢的任务。</p>}
        <div className="grid-2">
          {tasks.slice(0, 4).map((t) => (
            <Link key={t.id} to={`/tasks/${t.id}`} className="task-card">
              <div className="task-card-top"><span className="chip chip-rice">待抢</span><Money value={t.rewardGrains} size="sm" /></div>
              <h3>{t.title}</h3>
              <p className="task-desc">{t.description.slice(0, 46)}{t.description.length > 46 ? '…' : ''}</p>
              <div className="task-card-foot"><span className="muted small">{t.publisher.nickname}</span><span className="muted small">{t.area ?? ''}</span></div>
            </Link>
          ))}
        </div>
      </section>

      <section className="section">
        <header className="section-head">
          <div><span className="eyebrow">实践链</span><h2>刚刚成交的</h2></div>
          <Link className="btn btn-ghost btn-sm" to="/chain">看全部</Link>
        </header>
        {records.length === 0 && <p className="muted small">还没有链上记录。</p>}
        <div className="grid-2">
          {records.slice(0, 4).map((r) => (
            <article key={r.id} className="record-card">
              {r.photos[0] && <img className="record-cover" src={r.photos[0]} alt="" />}
              <div className="record-body">
                {r.amount && (
                  <div className="record-deal">
                    <span className={r.role === 'earned' ? 'deal-in' : 'deal-out'}>
                      {r.role === 'earned' ? '+' : '−'}{r.amount} 稻米
                    </span>
                    <span className="muted small">{r.role === 'earned' ? `来自 ${r.counterparty}` : `付给 ${r.counterparty}`}</span>
                  </div>
                )}
                <p className="record-note">{r.note}</p>
                <div className="row between">
                  <span className="muted small">{r.author.nickname}{r.place ? ` · ${r.place}` : ''}</span>
                  <span className="muted small">{new Date(r.createdAt).toLocaleDateString('zh-CN')}</span>
                </div>
              </div>
            </article>
          ))}
        </div>
      </section>

      <section className="section how">
        <header className="section-head"><div><span className="eyebrow">怎么转</span><h2>三步</h2></div></header>
        <div className="how-grid">
          <div className="how-item"><span className="num">01</span><h3>把事说清楚</h3><p>发布任务（谁都能抢）或商品（直接买），标上稻米价。</p></div>
          <div className="how-item"><span className="num">02</span><h3>用稻米付</h3><p>跳 Rice 收银台，钱直接进对方的收款钱包，平台不碰钱、不记余额。</p></div>
          <div className="how-item"><span className="num">03</span><h3>链上留痕</h3><p>成交自动写进双方实践链，补照片补说明，AI 也能替你补。</p></div>
        </div>
      </section>
    </div>
  )
}
