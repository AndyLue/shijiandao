import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '../lib/auth.tsx'

export default function Login() {
  const { config, devLogin, user } = useAuth()
  const [params] = useSearchParams()
  const nav = useNavigate()
  const [handle, setHandle] = useState('alice')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(params.get('error') ?? '')
  const next = params.get('next') || '/'

  async function quick(h: string) {
    setBusy(true); setError('')
    try { await devLogin(h); nav(next, { replace: true }) }
    catch (e: any) { setError(e.message) } finally { setBusy(false) }
  }

  return (
    <div className="wrap page narrow login">
      <span className="eyebrow">登录</span>
      <h1>用 xjdao 账号进来</h1>
      <p className="muted">时鉴只认 xjdao 返回的身份与信任分。你的稻米余额始终在平台账本里，登录不会动钱。</p>

      {error && <p className="error">{error}</p>}
      {user && <p className="banner-ok">已登录：{user.nickname}</p>}

      <a className="btn btn-block" href={config?.xjdaoReady ? `/auth/xjdao/start?redirect=${encodeURIComponent(next)}` : '#'}
         onClick={(e) => { if (!config?.xjdaoReady) { e.preventDefault(); setError('xjdao 应用凭证未配置（XJDAO_CLIENT_ID / SECRET）') } }}>
        使用 xjdao 登录
      </a>
      {!config?.xjdaoReady && <p className="hint">未配置凭证时，用下面的开发登录体验全链路。</p>}

      {config?.devLogin && (
        <div className="dev">
          <div className="divider"><span>开发登录</span></div>
          <div className="row gap">
            <input value={handle} onChange={(e) => setHandle(e.target.value)} placeholder="handle" />
            <button className="btn btn-ghost" onClick={() => quick(handle || 'alice')} disabled={busy}>进入</button>
          </div>
          <div className="row gap">
            <button className="btn btn-ghost btn-sm" onClick={() => quick('alice')} disabled={busy}>alice（发布者）</button>
            <button className="btn btn-ghost btn-sm" onClick={() => quick('bob')} disabled={busy}>bob（接单者）</button>
            <button className="btn btn-ghost btn-sm" onClick={() => quick('admin')} disabled={busy}>admin（运营）</button>
          </div>
          <p className="hint">生产环境（NODE_ENV=production）会强制关闭开发登录。</p>
        </div>
      )}
      <p className="hint"><Link to="/onboarding">想先看看引导页？</Link></p>
    </div>
  )
}
