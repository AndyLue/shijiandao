import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, type Task } from '../lib/api.ts'
import { useAuth } from '../lib/auth.tsx'
import { Money, CTA } from '../components/Bits.tsx'

export interface RecordItem {
  id: string; note: string; photos: string[]; place: string | null; tags: string[]
  hash: string; createdAt: string; isMine: boolean
  author: { id: string; nickname: string; handle: string; area: string | null; skills: string[] }
}

export default function Home() {
  const { user } = useAuth()
  const [records, setRecords] = useState<RecordItem[]>([])
  const [tasks, setTasks] = useState<Task[]>([])

  useEffect(() => {
    api.get<RecordItem[]>('/api/records').then(setRecords).catch(() => {})
    api.get<Task[]>('/api/tasks?scope=open').then(setTasks).catch(() => {})
  }, [user])

  return (
    <div className="wrap page">
      <section className="hero">
        <div className="hero-eyebrow">时鉴 DAO · 实践与互鉴</div>
        <h1>做过的事，<br />留成一条链。</h1>
        <p className="lede">
          你拍下、写下、盖上时间戳——三段就成链。每写一条付 10 稻米，收款走乡建 DAO 的 Rice 收银台，
          付完才落链。稻米不可提现，它的用途只有一个：把你的实践钉在时间里。
        </p>
        <div className="row gap" style={{ marginTop: 18 }}>
          <CTA to="/chain?write=1">记一笔实践</CTA>
          {!user && <CTA to="/login" ghost>先登录</CTA>}
        </div>
      </section>

      <section className="section">
        <header className="section-head">
          <div><span className="eyebrow">任务</span><h2>用稻米换一次帮忙</h2></div>
          <Link className="btn btn-ghost btn-sm" to="/tasks">全部</Link>
        </header>
        {tasks.length === 0 && <p className="muted small">还没有待匹配的任务。</p>}
        <div className="grid-2">
          {tasks.slice(0, 4).map((t) => (
            <Link key={t.id} to={`/tasks/${t.id}`} className="task-card">
              <div className="task-card-top"><span className="chip chip-rice">待匹配</span><Money value={t.rewardGrains} size="sm" /></div>
              <h3>{t.title}</h3>
              <p className="task-desc">{t.description.slice(0, 46)}…</p>
              <div className="task-card-foot"><span className="muted small">{t.publisher.nickname}</span><span className="muted small">{t.applicationCount} 人申请</span></div>
            </Link>
          ))}
        </div>
      </section>

      <section className="section">
        <header className="section-head">
          <div><span className="eyebrow">实践链</span><h2>最近被记下来的</h2></div>
          <Link className="btn btn-ghost btn-sm" to="/chain">看全部</Link>
        </header>
        {records.length === 0 && <p className="muted small">还没有记录。第一条链，从你开始。</p>}
        <div className="grid-2">
          {records.slice(0, 4).map((r) => (
            <article key={r.id} className="record-mini">
              <div className="record-mini-photo">
                {r.photos[0] ? <img src={r.photos[0]} alt="" /> : <div className="photo-fallback" />}
              </div>
              <div>
                <div className="row between">
                  <span className="muted small">{r.author.nickname}{r.place ? ` · ${r.place}` : ''}</span>
                  <span className="muted small">{new Date(r.createdAt).toLocaleDateString('zh-CN')}</span>
                </div>
                <p className="record-note">{r.note.slice(0, 68)}{r.note.length > 68 ? '…' : ''}</p>
              </div>
            </article>
          ))}
        </div>
      </section>

      <section className="section how">
        <div className="how-item"><span className="num">01</span><h3>记一笔</h3><p>照片 + 一段话，服务端打时间戳并对照片做 sha256，写进不可编辑的链。</p></div>
        <div className="how-item"><span className="num">02</span><h3>存证</h3><p>照片与正文一起做 sha256，时间戳由服务端给。写进去就改不了，删不掉。</p></div>
        <div className="how-item"><span className="num">03</span><h3>付一次稻米</h3><p>收款走 Rice payment-intents：建单 → 收银台 → 回跳查单 → 五项核对，付完才写进链里。</p></div>
      </section>
    </div>
  )
}
