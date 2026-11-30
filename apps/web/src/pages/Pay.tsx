import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { api } from '../lib/api.ts'
import { useAuth } from '../lib/auth.tsx'

type Payee = { handle: string; nickname: string; area: string | null; payeeReady: boolean }
type PayResult = { paymentId: string; checkoutUrl: string; amount: string }

const QUICK = ['1', '5', '10', '20']

export default function Pay() {
  const { handle = '' } = useParams()
  const { user, loading } = useAuth()
  const [payee, setPayee] = useState<Payee | null>(null)
  const [notFound, setNotFound] = useState('')
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!handle) return
    api.get<Payee>(`/api/pay/${encodeURIComponent(handle)}`)
      .then(setPayee)
      .catch((e: any) => setNotFound(e?.message || '找不到这个收款人'))
  }, [handle])

  const self = !!user && !!payee && (user.handle === payee.handle || user.id === payee.handle)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    if (!/^[1-9][0-9]*$/.test(amount)) {
      setError('请输入正整数稻米金额')
      return
    }
    if (!payee?.payeeReady) {
      setError('对方还没有绑定收款应用，暂时不能付款')
      return
    }
    setBusy(true)
    try {
      const r = await api.post<PayResult>(`/api/pay/${encodeURIComponent(handle)}`, { amount, note: note.trim() })
      window.location.assign(r.checkoutUrl)
    } catch (e: any) {
      setError(e?.message || '创建支付单失败')
      setBusy(false)
    }
  }

  if (loading) return <div className="sj-page"><div className="sj-empty-block">加载中…</div></div>
  if (notFound) {
    return (
      <div className="sj-page">
        <div className="sj-pay-card">
          <div className="sj-kicker">时鉴 DAO · 扫码付款</div>
          <h1>找不到收款人</h1>
          <p className="sj-card-sub">{notFound}</p>
          <Link className="sj-btn ghost" to="/me">回我的</Link>
        </div>
      </div>
    )
  }
  if (!payee) return <div className="sj-page"><div className="sj-empty-block">正在打开收款码…</div></div>

  const next = `/pay/${encodeURIComponent(handle)}`
  return (
    <div className="sj-page sj-pay-page">
      <div className="sj-pay-card">
        <div className="sj-kicker">时鉴 DAO · 扫码付款</div>
        <h1>付给 {payee.nickname}</h1>
        <p className="sj-pay-handle">@{payee.handle}{payee.area ? ` · ${payee.area}` : ''}</p>

        {!payee.payeeReady && (
          <div className="sj-pay-warn">对方还没有绑定 Rice 收款应用，暂时不能收款。让对方到「我的 → 收款应用」绑定后再扫。</div>
        )}
        {self && (
          <div className="sj-pay-warn">这是你自己的收款码，不能给自己付款。</div>
        )}

        {!user ? (
          <div className="sj-pay-login">
            <p className="sj-card-sub">付款前先用 xjdao 登录；付款会跳到 Rice 收银台由你本人确认。</p>
            <Link className="sj-btn" to={`/login?next=${encodeURIComponent(next)}`}>登录后付款</Link>
          </div>
        ) : (
          <form className="sj-pay-form" onSubmit={submit}>
            <label className="sj-field">
              <span>付多少稻米</span>
              <input
                value={amount}
                onChange={(e) => setAmount(e.target.value.replace(/[^\d]/g, '').replace(/^0+/, ''))}
                inputMode="numeric"
                placeholder="例如 10"
                aria-label="稻米金额"
              />
            </label>
            <div className="sj-pay-quick" aria-label="快速金额">
              {QUICK.map((n) => (
                <button type="button" key={n} className={amount === n ? 'on' : ''} onClick={() => setAmount(n)}>
                  {n} 稻米
                </button>
              ))}
            </div>
            <label className="sj-field">
              <span>备注（可选）</span>
              <input value={note} onChange={(e) => setNote(e.target.value.slice(0, 80))} placeholder="比如：午饭、车费、材料" />
            </label>
            {error && <p className="sj-form-error" role="alert">{error}</p>}
            <button className="sj-btn sj-pay-submit" type="submit" disabled={busy || self || !payee.payeeReady}>
              {busy ? '正在创建支付单…' : '去 Rice 收银台付款'}
            </button>
            <p className="sj-card-sub">稻米从你的 Rice 账户直接进入对方收款钱包；平台不经手、不托管、不存余额。</p>
          </form>
        )}
      </div>
    </div>
  )
}
