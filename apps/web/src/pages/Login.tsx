import { useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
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

      {config?.xjdaoReady ? (
        <a className="btn btn-block" href={`/auth/xjdao/start?redirect=${encodeURIComponent(next)}`}>使用 xjdao 登录</a>
      ) : (
        <>
          <button className="btn btn-block" disabled>使用 xjdao 登录（未配置）</button>
          <div className="notice">
            <p className="notice-title">还差 {config?.auth?.missing?.join(' / ') || '客户端凭证'}</p>
            <p className="small">
              登录是 OAuth 授权码 + PKCE：点击后会跳到 {config?.auth?.frontendUrl || 'https://xjdao.net'}/oauth/authorize，
              你在那边登录并同意授权，再跳回本应用。但必须先有客户端凭证，xjdao 的客户端要<b>向管理员登记</b>，没有自助页面。
            </p>
            <p className="small"><b>把这个发给 xjdao 管理员：</b></p>
            <pre className="apply-box">{`应用名称：时鉴 DAO
目标环境：生产
回调地址：${config?.auth?.redirectUri || 'https://117.72.30.72:8899/auth/xjdao/callback'}
申请权限：${config?.auth?.scope || 'identity profile posts:write'}
用途：用户登录 + 直接发布帖子到广场`}</pre>
            <p className="small">
              Semi 那边有自助入口（{config?.auth?.provider === 'semi' ? '当前已是 Semi 模式' : 'www.semi.im/oauth/apps'}）；
              如果你先拿 Semi 的 client_id 测通，我再把 AUTH_PROVIDER 切过去即可，代码已支持两种。
            </p>
          </div>
        </>
      )}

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
          </div>
          <p className="hint">生产环境（NODE_ENV=production）会强制关闭开发登录。</p>
        </div>
      )}
    </div>
  )
}
