const env = process.env
const str = (v: string | undefined, d = '') => (v ?? d).trim()
const int = (v: string | undefined, d: number) => (v && /^\d+$/.test(v) ? Number(v) : d)

export const config = {
  nodeEnv: str(env.NODE_ENV, 'development'),
  port: int(env.PORT, 8787),
  host: str(env.HOST, '0.0.0.0'),
  appOrigin: str(env.APP_ORIGIN, 'http://localhost:5173').replace(/\/+$/, ''),
  sessionSecret: str(env.SESSION_SECRET, 'dev-only-secret'),
  devLogin: env.DEV_LOGIN === '1',
  devAdminHandle: str(env.DEV_ADMIN_HANDLE, 'admin'),
  cookieName: 'sj_sid',
  dataDir: new URL('../data/', import.meta.url).pathname,

  xjdao: (() => {
    const provider = str(env.AUTH_PROVIDER, 'xjdao') === 'semi' ? 'semi' : 'xjdao'
    const isSemi = provider === 'semi'
    return {
      provider,
      /** 浏览器授权页 origin */
      frontendUrl: isSemi
        ? str(env.SEMI_FRONTEND_URL, 'https://www.semi.im')
        : str(env.XJDAO_FRONTEND_ORIGIN, str(env.XJDAO_FRONTEND_URL, 'https://xjdao.net')),
      /** 换码 / UserInfo 的 origin，同时作为本地身份的命名空间 */
      issuer: str(env.XJDAO_API_ORIGIN, str(env.XJDAO_ISSUER, isSemi ? 'https://api.semi.im' : 'https://xjdao.net')),
      authorizePath: '/oauth/authorize',
      tokenPath: isSemi ? '/oauth/token' : '/api/oauth/token',
      userinfoPath: isSemi ? '/oauth/userinfo' : '/api/oauth/userinfo',
      /** xjdao 用 identity，Semi 用 openid */
      // Semi 不认 identity / posts:write，写了会授权失败
      scope: isSemi ? str(env.SEMI_SCOPE, 'openid profile') : str(env.XJDAO_SCOPE, 'identity profile posts:write'),
      // 两套凭证分开读：Semi 用 SEMI_*，xjdao 用 XJDAO_*
      clientId: isSemi ? str(env.SEMI_CLIENT_ID, str(env.XJDAO_CLIENT_ID)) : str(env.XJDAO_CLIENT_ID),
      clientSecret: isSemi ? str(env.SEMI_CLIENT_SECRET, str(env.XJDAO_CLIENT_SECRET)) : str(env.XJDAO_CLIENT_SECRET),
      redirectUri: isSemi
        ? str(env.SEMI_REDIRECT_URI, str(env.XJDAO_REDIRECT_URI, `${str(env.APP_ORIGIN, 'http://localhost:5174')}/auth/semi/callback`))
        : str(env.XJDAO_REDIRECT_URI, `${str(env.APP_ORIGIN, 'http://localhost:5174')}/auth/xjdao/callback`),
      trustField: str(env.XJDAO_TRUST_FIELD),
    }
  })(),

  rice: {
    /** 是否走本地假收银台：显式开启，或没配 key 时的安全回退 */
    mock: env.RICE_MOCK === '1' || !str(env.RICE_PAYMENT_KEY),
    /** 想走真实接口但缺 key —— 启动时要吼一声 */
    missingKey: env.RICE_MOCK !== '1' && !str(env.RICE_PAYMENT_KEY),
    apiBaseUrl: str(env.RICE_API_BASE_URL, 'https://xjdao.net'),
    checkoutOrigin: str(env.RICE_CHECKOUT_ORIGIN, 'https://xjdao.net'),
    appId: str(env.RICE_APP_ID),
    paymentKey: str(env.RICE_PAYMENT_KEY),
    pointId: str(env.RICE_POINT_ID),
    payeeAccountId: str(env.RICE_PAYEE_ACCOUNT_ID),
    returnUrl: str(env.MERCHANT_RETURN_URL, 'http://localhost:5173/rice/return'),
    orderTtlMs: 30 * 60 * 1000,
  },

  /** 本期不建设：任务体系 / 运营后台，代码保留但默认不挂载 */
  modules: {
    tasks: str(env.ENABLE_TASKS, '0') === '1',
    admin: str(env.ENABLE_ADMIN, '0') === '1',
  },

  hermes: {
    /** auto | api | cli | off */
    mode: str(env.HERMES_MODE, 'auto'),
    profile: str(env.HERMES_PROFILE, 'shijian'),
    bin: str(env.HERMES_BIN, 'hermes'),
    baseUrl: str(env.HERMES_BASE_URL),
    apiKey: str(env.HERMES_API_KEY),
    model: str(env.HERMES_MODEL, 'deepseek-v4-flash'),
    timeoutMs: Number(str(env.HERMES_TIMEOUT_MS, '60000')),
  },

  composeUrl: str(env.XJDAO_COMPOSE_URL, 'https://xjdao.net/compose'),

  /** 高德地图：JS key 给浏览器，Web key 给服务端地名解析；安全密钥可选 */
  amap: {
    jsKey: str(env.AMAP_JS_KEY, str(env.AMAP_KEY)),
    webKey: str(env.AMAP_WEB_KEY, str(env.AMAP_KEY)),
    securityCode: str(env.AMAP_SECURITY_CODE),
  },

  /** AI / 模型写链用的密钥；为空则关闭该入口 */
  agentKey: str(env.AGENT_KEY, ''),

  rules: {
    witnessWindowMs: 48 * 3600 * 1000,   // 发布者见证窗口
    redemptionWindowMs: 7 * 24 * 3600 * 1000, // 权益核销窗口
    maxRejects: 2,
    seedSingleLimit: 500,                 // 单次发放上限
    seedDailyLimit: 2000,                 // 单账户每日上限
  },
} as const

if (config.nodeEnv === 'production') {
  if (config.devLogin) throw new Error('生产环境必须关闭 DEV_LOGIN')
  if (config.rice.mock) throw new Error('生产环境必须配置 RICE_PAYMENT_KEY 并关闭 RICE_MOCK')
  if (config.sessionSecret === 'dev-only-secret') throw new Error('生产环境必须设置 SESSION_SECRET')
  if (!config.appOrigin.startsWith('https://')) throw new Error('生产环境 APP_ORIGIN 必须是 HTTPS')
}

export const xjdaoReady = Boolean(config.xjdao.clientId && config.xjdao.clientSecret)
