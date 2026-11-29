type AmapConfig = { enabled: boolean; key: string | null; securityCode: string | null }

declare global {
  interface Window {
    AMap?: any
    _AMapSecurityConfig?: { securityJsCode?: string }
  }
}

const OFF: AmapConfig = { enabled: false, key: null, securityCode: null }
let configPromise: Promise<AmapConfig> | null = null
let loadPromise: Promise<any | null> | null = null

/** 从逆地理编码的地址里取一个短地名，做卡片上的地点标签，例如「大理市海东镇」 */
export function shortArea(address: string): string {
  const s = String(address ?? '').replace(/^.*?(省|自治区)/, '').replace(/^.*?自治州/, '')
  const m = s.match(/^(.{1,10}?(?:市|县|区))(.*)$/)
  if (!m) return s.slice(0, 16)
  const tail = m[2].match(/^(.{1,10}?(?:镇|乡|街道|古城|村|社区))/)
  return (m[1] + (tail ? tail[1] : '')).slice(0, 16)
}

export function amapConfig(): Promise<AmapConfig> {
  configPromise ??= fetch('/api/config', { credentials: 'include' })
    .then((r) => r.json())
    .then((j) => (j?.data?.amap as AmapConfig) ?? OFF)
    .catch(() => OFF)
  return configPromise
}

/** 按需加载高德 JS API；没配置 key 或网络失败返回 null，页面自行降级 */
export function loadAmap(): Promise<any | null> {
  loadPromise ??= (async () => {
    const cfg = await amapConfig()
    if (!cfg.enabled || !cfg.key) return null
    if (window.AMap) return window.AMap
    if (cfg.securityCode) window._AMapSecurityConfig = { securityJsCode: cfg.securityCode }
    const ok = await new Promise<boolean>((resolve) => {
      const s = document.createElement('script')
      s.src = `https://webapi.amap.com/maps?v=2.0&key=${encodeURIComponent(cfg.key!)}`
      s.async = true
      s.onload = () => resolve(true)
      s.onerror = () => resolve(false)
      document.head.appendChild(s)
    })
    return ok ? window.AMap ?? null : null
  })()
  return loadPromise
}
