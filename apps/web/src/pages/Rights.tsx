import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, type Redemption, type Right } from '../lib/api.ts'
import { useAuth } from '../lib/auth.tsx'
import { Empty, Money, Trust } from '../components/Bits.tsx'

const TYPE: Record<string, string> = { stay: '住宿', meal: '餐食', skill: '技能', goods: '物品', other: '其他' }
const RSTATUS: Record<string, string> = { paid: '待核销', redeemed: '已核销', rejected: '已退回' }

export default function Rights() {
  const { user } = useAuth()
  const [tab, setTab] = useState<'market' | 'provided' | 'mine'>('market')
  const [rights, setRights] = useState<Right[]>([])
  const [mine, setMine] = useState<Right[]>([])
  const [redeems, setRedeems] = useState<Redemption[]>([])
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [msg, setMsg] = useState('')

  const load = useCallback(async () => {
    setError('')
    try {
      if (tab === 'market') setRights(await api.get<Right[]>('/api/rights?scope=market'))
      if (tab === 'provided') {
        setMine(await api.get<Right[]>('/api/rights?scope=mine'))
        setRedeems(await api.get<Redemption[]>('/api/redemptions?role=provider'))
      }
      if (tab === 'mine') setRedeems(await api.get<Redemption[]>('/api/redemptions?role=user'))
    } catch (e: any) { setError(e.message) }
  }, [tab])

  useEffect(() => { void load() }, [load])

  async function redeem(r: Right) {
    if (!user) return
    setMsg(''); setError('')
    try {
      const x = await api.post<{ code: string }>(`/api/rights/${r.id}/redeem`)
      setMsg(`兑换成功，核销码 ${x.code}。有效期 7 天，到店出示即可。`)
      setTab('mine')
    } catch (e: any) { setError(e.message) }
  }

  async function verify() {
    setError(''); setMsg('')
    try {
      await api.post(`/api/redemptions/${code.trim().toUpperCase()}/verify`)
      setMsg('核销成功，稻米已到账。')
      setCode(''); await load()
    } catch (e: any) { setError(e.message) }
  }

  return (
    <div className="wrap page">
      <header className="section-head">
        <div><span className="eyebrow">权益</span><h1>稻米能换什么</h1></div>
        <Link className="btn btn-ghost btn-sm" to="/rights/new">提供权益</Link>
      </header>
      <p className="muted small">稻米不可提现、不可转账。兑换后 7 天内未核销视为自动核销，稻米结算给提供方。</p>

      <div className="tabs">
        <button className={tab === 'market' ? 'on' : ''} onClick={() => setTab('market')}>市场</button>
        <button className={tab === 'provided' ? 'on' : ''} onClick={() => setTab('provided')}>我提供的</button>
        <button className={tab === 'mine' ? 'on' : ''} onClick={() => setTab('mine')}>我的兑换</button>
      </div>

      {msg && <p className="banner-ok">{msg}</p>}
      {error && <p className="error">{error}</p>}

      {tab === 'market' && (
        <>
          {rights.length === 0 && <Empty text="还没有可兑换的权益。先有消耗出口，稻米才不是空转。" />}
          <div className="grid-2">
            {rights.map((r) => (
              <article key={r.id} className="right-card">
                <div className="row between">
                  <span className="tag">{TYPE[r.type] ?? r.type}</span>
                  <Money value={r.priceGrains} />
                </div>
                <h3>{r.title}</h3>
                <p className="muted small">{r.usageNote || '提供方未填写使用说明'}</p>
                <div className="row between right-foot">
                  <span className="muted small">{r.provider.nickname} <Trust score={r.provider.trustScore} /></span>
                  <button className="btn btn-sm" onClick={() => redeem(r)} disabled={!user || r.provider.id === user?.id}>
                    {r.provider.id === user?.id ? '自己的权益' : user ? '兑换' : '登录后兑换'}
                  </button>
                </div>
              </article>
            ))}
          </div>
        </>
      )}

      {tab === 'provided' && (
        <>
          <section className="panel">
            <span className="eyebrow">核销一枚</span>
            <div className="row gap">
              <input className="code-input" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="SJ-XXXX-XX" />
              <button className="btn" onClick={verify} disabled={code.trim().length < 6}>核销</button>
            </div>
            <p className="hint">只有权益提供方本人可以核销；一码一次。</p>
          </section>
          <h3 className="subhead">我提供的权益</h3>
          {mine.length === 0 && <Empty text="你还没有提供权益。" action={<Link className="btn btn-sm" to="/rights/new">去提供</Link>} />}
          <ul className="list">
            {mine.map((r) => (
              <li key={r.id} className="row between">
                <div><div>{r.title}</div><div className="muted small">{TYPE[r.type]} · {r.status === 'available' ? '可兑换' : '已下架'}</div></div>
                <Money value={r.priceGrains} size="sm" />
              </li>
            ))}
          </ul>
          <h3 className="subhead">待核销 / 已核销</h3>
          <ul className="list">
            {redeems.map((d) => (
              <li key={d.id} className="row between">
                <div>
                  <div>{d.title}</div>
                  <div className="muted small">{d.counterpart.nickname} · {RSTATUS[d.status]} · {new Date(d.createdAt).toLocaleDateString('zh-CN')}</div>
                </div>
                <span className="mono small">{d.code}</span>
              </li>
            ))}
          </ul>
        </>
      )}

      {tab === 'mine' && (
        <>
          {redeems.length === 0 && <Empty text="还没有兑换过。去看看市场。" />}
          <div className="grid-2">
            {redeems.map((d) => (
              <article key={d.id} className="ticket-card">
                <div className="row between"><span className="eyebrow">{RSTATUS[d.status]}</span><Money value={d.payGrains} size="sm" /></div>
                <h3>{d.title}</h3>
                <div className="voucher-code">{d.code}</div>
                <p className="muted small">{d.counterpart.nickname} · 有效至 {new Date(d.expiresAt).toLocaleString('zh-CN')}</p>
                {d.usageNote && <p className="small">{d.usageNote}</p>}
              </article>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
