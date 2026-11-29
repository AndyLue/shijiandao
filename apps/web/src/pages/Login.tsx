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

  const label = config?.auth?.label ?? 'xjdao'
  const isSemi = config?.auth?.provider === 'semi'
  const startPath = config?.auth?.startPath ?? '/auth/xjdao/start'
  const callback = config?.auth?.redirectUri ?? ''

  async function quick(h: string) {
    setBusy(true); setError('')
    try { await devLogin(h); nav(next, { replace: true }) }
    catch (e: any) { setError(e.message) } finally { setBusy(false) }
  }

  return (
    <div className="wrap page narrow login">
      <span className="eyebrow">登录</span>
      <h1>用 {label} 账号进来</h1>
      <p className="muted">
        {isSemi
          ? '通过 Semi 授权登录，时鉴只保存你的账号标识与昵称。'
          : '时鉴只认 xjdao 返回的身份与信任分。' }
        登录不会动你的稻米。
      </p>

      {error && <p className="error">{error}</p>}
      {user && <p className="banner-ok">已登录：{user.nickname}</p>}

      {config?.auth?.ready ? (
        <a className="btn btn-block" href={`${startPath}?redirect=${encodeURIComponent(next)}`}>
          使用 {label} 登录
        </a>
      ) : (
        <>
          <button className="btn btn-block" disabled>使用 {label} 登录（未配置）</button>
          <div className="notice">
            <p className="notice-title">还差 {config?.auth?.missing?.join(' / ') || '客户端凭证'}</p>
            {isSemi ? (
              <>
                <p className="small">
                  Semi 有<b>自助创建</b>入口，2 分钟能拿到凭证：
                </p>
                <pre className="apply-box">{`1. 打开 https://www.semi.im 并登录
2. 地址栏输入 www.semi.im/oauth/apps
3. 创建应用：
     应用名称：时鉴 DAO
     回调地址：${callback || 'https://<你的域名>/auth/semi/callback'}
     授权范围：openid profile
4. 创建成功后会显示 client_id 和 client_secret，复制到 .env：
     AUTH_PROVIDER=semi
     SEMI_CLIENT_ID=<client_id>
     SEMI_CLIENT_SECRET=<client_secret>
     SEMI_REDIRECT_URI=${callback || 'https://<你的域名>/auth/semi/callback'}
5. 重启 API`}</pre>
                <p className="small">一个应用最多登记 10 条回调，可以把线上和临时域名都填上。</p>
              </>
            ) : (
              <>
                <p className="small">
                  登录是 OAuth 授权码 + PKCE：点击后会跳到 {config?.auth?.frontendUrl || 'https://xjdao.net'}/oauth/authorize，
                  你在那边确认授权，再跳回本应用。但必须先有客户端凭证——xjdao 的客户端<b>向管理员登记</b>，没有自助页面。
                </p>
                <p className="small"><b>把这个发给 xjdao 管理员：</b></p>
                <pre className="apply-box">{`应用名称：时鉴 DAO
目标环境：生产
回调地址：${callback || 'https://117.72.30.72:8899/auth/xjdao/callback'}
申请权限：${config?.auth?.scope || 'identity profile posts:write'}
用途：用户登录 + 直接发布帖子到广场`}</pre>
                <p className="small">
                  想马上跑通登录可以走 Semi 自助（www.semi.im/oauth/apps），
                  我这边改一个环境变量就能切过去。
                </p>
              </>
            )}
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
            <button className="btn btn-ghost btn-sm" onClick={() => quick('admin')} disabled={busy}>admin（管理员）</button>
          </div>
          <p className="hint">生产环境（NODE_ENV=production）会强制关闭开发登录。</p>
        </div>
      )}
    </div>
  )
}
