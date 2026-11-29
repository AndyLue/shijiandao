import { useCallback, useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api, type WalletData } from '../lib/api.ts'
import { useAuth } from '../lib/auth.tsx'
import { Money } from '../components/Bits.tsx'

export default function Wallet() {
  const { user, loading, config } = useAuth()
  const [data, setData] = useState<WalletData | null>(null)
  const [amount, setAmount] = useState('100')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [params] = useSearchParams()
  const state = params.get('state')

  const load = useCallback(async () => {
    try { setData(await api.get<WalletData>('/api/wallet')) } catch (e: any) { setError(e.message) }
  }, [])
  useEffect(() => { if (user) void load() }, [user, load])

  if (!loading && !user) {
    return <div className="wrap page narrow"><h1>稻米</h1><p className="muted">登录后查看余额与流水。</p><Link className="btn" to="/login?next=/wallet">去登录</Link></div>
  }
  if (!data) return <div className="wrap page"><p className="muted">正在翻账本…</p></div>

  async function recharge() {
    setBusy(true); setError('')
    try {
      const r = await api.post<{ checkoutUrl: string }>('/api/wallet/recharge', { amount })
      window.location.assign(r.checkoutUrl)
    } catch (e: any) { setError(e.message); setBusy(false) }
  }

  return (
    <div className="wrap page">
      <header className="section-head">
        <div><span className="eyebrow">稻米</span><h1>每一粒都记得来路</h1></div>
      </header>

      {state === 'paid' && <p className="banner-ok">充值已到账。</p>}
      {state === 'pending' && <p className="banner-wait">还没查到到账，点下面「刷新」由服务端再查一次。</p>}

      <section className="wallet-grid">
        <div className="wallet-card">
          <span className="muted small">可用</span>
          <Money value={data.available} size="lg" />
        </div>
        <div className="wallet-card">
          <span className="muted small">冻结中</span>
          <Money value={data.frozen} />
        </div>
        <div className="wallet-card">
          <span className="muted small">本月获得 / 消耗</span>
          <div className="small mono">+{data.monthly.income} / -{data.monthly.spend}</div>
        </div>
      </section>

      <section className="panel">
        <span className="eyebrow">充值入池</span>
        <p className="muted small">把你的稻米存进时鉴，用于发布任务与兑换权益。稻米不可提现，只在本平台内流转。</p>
        <div className="row gap">
          <input type="number" min={1} value={amount} onChange={(e) => setAmount(e.target.value)} className="code-input" />
          <button className="btn" onClick={recharge} disabled={busy}>{busy ? '正在前往…' : '去收银台'}</button>
          <button className="btn btn-ghost" onClick={() => void load()}>刷新</button>
        </div>
        {config?.riceMock && <p className="hint">当前是本地模拟收银台（RICE_MOCK=1）；配置真实凭证后会跳到 xjdao.net 的 Rice 收银台。</p>}
        {error && <p className="error">{error}</p>}
      </section>

      <section className="section">
        <header className="section-head"><div><span className="eyebrow">流水</span><h2>全部变动</h2></div></header>
        <ul className="ledger">
          {data.entries.length === 0 && <li className="muted small">还没有流水。</li>}
          {data.entries.map((e) => {
            const d = Number(e.available)
            return (
              <li key={e.id}>
                <div>
                  <div className="ledger-label">{e.label}</div>
                  <div className="muted small">{new Date(e.at).toLocaleString('zh-CN')}{e.memo ? ` · ${e.memo}` : ''}</div>
                </div>
                <div className={`ledger-amount ${d > 0 ? 'in' : d < 0 ? 'out' : 'zero'}`}>
                  {d > 0 ? '+' : ''}{d !== 0 ? d : (Number(e.frozen) > 0 ? `冻${e.frozen}` : '0')}
                </div>
              </li>
            )
          })}
        </ul>
      </section>
    </div>
  )
}
