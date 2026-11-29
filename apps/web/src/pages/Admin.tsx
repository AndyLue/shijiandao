import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../lib/api.ts'
import { useAuth } from '../lib/auth.tsx'
import { Money, StatusChip } from '../components/Bits.tsx'

type Overview = {
  tasks: Record<string, number>
  rice: { issued: string; spent: string; frozen: string; ratio: number }
  pendingDisputes: number
  alerts: { level: string; text: string }[]
}
type Dispute = {
  id: string; taskId: string; title: string; reason: string; status: string
  ruling: string | null; createdAt: string; rewardGrains: string
  opener: { id: string; nickname: string }
}

export default function Admin() {
  const { user, loading } = useAuth()
  const [ov, setOv] = useState<Overview | null>(null)
  const [disputes, setDisputes] = useState<Dispute[]>([])
  const [tasks, setTasks] = useState<any[]>([])
  const [handle, setHandle] = useState('')
  const [amount, setAmount] = useState('50')
  const [msg, setMsg] = useState('')
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    try {
      const [o, d, t] = await Promise.all([
        api.get<Overview>('/api/admin/overview'),
        api.get<Dispute[]>('/api/admin/disputes'),
        api.get<any[]>('/api/admin/tasks'),
      ])
      setOv(o); setDisputes(d); setTasks(t)
    } catch (e: any) { setError(e.message) }
  }, [])
  useEffect(() => { if (user?.isAdmin) void load() }, [user, load])

  if (!loading && !user?.isAdmin) {
    return <div className="wrap page narrow"><h1>运营后台</h1><p className="muted">仅运营可见。</p></div>
  }
  if (!ov) return <div className="wrap page"><p className="muted">正在加载看板…</p></div>

  async function seed() {
    setMsg(''); setError('')
    try {
      const r = await api.post<any>('/api/admin/seed', { handle, amount: Number(amount) })
      setMsg(`已给 @${r.handle} 发放 ${r.amount}，余额 ${r.balance}`)
      await load()
    } catch (e: any) { setError(e.message) }
  }

  async function rule(id: string, ruling: 'pay' | 'refund') {
    setError('')
    try { await api.post(`/api/admin/disputes/${id}/rule`, { ruling }); await load() }
    catch (e: any) { setError(e.message) }
  }

  return (
    <div className="wrap page">
      <header className="section-head">
        <div><span className="eyebrow">运营</span><h1>今天的盘</h1></div>
        <button className="btn btn-ghost btn-sm" onClick={() => void load()}>刷新</button>
      </header>

      <section className="stat-grid">
        <div className="stat"><span>待匹配</span><b>{ov.tasks.open}</b></div>
        <div className="stat"><span>进行中</span><b>{ov.tasks.in_progress}</b></div>
        <div className="stat"><span>待见证</span><b>{ov.tasks.submitted}</b></div>
        <div className="stat"><span>超时未见证</span><b className="warn">{ov.tasks.overdueWitness}</b></div>
        <div className="stat"><span>纠纷</span><b className="warn">{ov.tasks.disputed}</b></div>
        <div className="stat"><span>已完成</span><b>{ov.tasks.completed}</b></div>
      </section>

      <section className="stat-grid">
        <div className="stat"><span>累计发放</span><b>{ov.rice.issued}</b></div>
        <div className="stat"><span>累计消耗</span><b>{ov.rice.spent}</b></div>
        <div className="stat"><span>冻结中</span><b>{ov.rice.frozen}</b></div>
        <div className="stat"><span>消耗/发放</span><b>{ov.rice.ratio}</b></div>
      </section>

      <section className="panel">
        <span className="eyebrow">种子稻米发放</span>
        <div className="row gap wrap">
          <input value={handle} onChange={(e) => setHandle(e.target.value)} placeholder="账户 handle" />
          <input type="number" value={amount} onChange={(e) => setAmount(e.target.value)} style={{ maxWidth: 120 }} />
          <button className="btn" onClick={seed}>发放</button>
        </div>
        {msg && <p className="banner-ok">{msg}</p>}
        {error && <p className="error">{error}</p>}
      </section>

      <section className="section">
        <h2>纠纷队列</h2>
        {disputes.length === 0 && <p className="muted small">没有待处理纠纷。</p>}
        <ul className="list">
          {disputes.map((d) => (
            <li key={d.id}>
              <div className="row between wrap gap">
                <div>
                  <Link to={`/tasks/${d.taskId}`} className="strong">{d.title}</Link>
                  <div className="muted small">{d.opener.nickname} · {new Date(d.createdAt).toLocaleString('zh-CN')} · <Money value={d.rewardGrains} size="sm" /></div>
                  <p className="small">{d.reason}</p>
                </div>
                {d.status === 'open' ? (
                  <div className="row gap">
                    <button className="btn btn-sm" onClick={() => rule(d.id, 'pay')}>判给接单者</button>
                    <button className="btn btn-ghost btn-sm" onClick={() => rule(d.id, 'refund')}>退回发布者</button>
                  </div>
                ) : <span className="chip chip-ok">已裁定：{d.ruling === 'pay' ? '发放' : '退回'}</span>}
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="section">
        <h2>任务看板</h2>
        <ul className="list">
          {tasks.slice(0, 20).map((t) => (
            <li key={t.id}>
              <Link className="row between" to={`/tasks/${t.id}`}>
                <div><div>{t.title}</div><div className="muted small">{t.publisher.nickname} · {t.createdAt.slice(0, 10)}</div></div>
                <div className="row gap center"><Money value={t.rewardGrains} size="sm" /><StatusChip status={t.status} /></div>
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <section className="section">
        <div className="panel">
          <span className="eyebrow">异常预警</span>
          {ov.alerts.length === 0 ? <p className="muted small">暂无异常。</p> : (
            <ul className="rules">
              {ov.alerts.map((a, i) => <li key={i} className={a.level === 'warn' ? 'warn' : ''}>{a.text}</li>)}
            </ul>
          )}
        </div>
      </section>
    </div>
  )
}
