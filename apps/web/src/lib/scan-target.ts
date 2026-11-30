export type ScanTarget = { kind: 'shijian' | 'xjdao'; url: string; identifier: string }

/** QR input is untrusted: only our pay routes or the observed xjdao receive-code shape. */
export function parseScanTarget(raw: string, ownOrigin: string): ScanTarget | null {
  if (typeof raw !== 'string' || raw.length > 2048) return null
  let url: URL
  try { url = new URL(raw.trim()) } catch { return null }
  if (url.username || url.password || url.hash) return null
  const own = url.origin === ownOrigin && url.search === '' && /^\/pay\/([^/]+)$/.exec(url.pathname)
  const external = url.origin === 'https://xjdao.net' && url.search === '?send=1' && /^\/profile\/([^/]+)$/.exec(url.pathname)
  const found = own || external
  if (!found) return null
  let identifier: string
  try { identifier = decodeURIComponent(found[1]) } catch { return null }
  if (!identifier || identifier.length > 256 || /[\x00-\x1f\x7f/\\\u202a-\u202e\u2066-\u2069]/.test(identifier) || identifier === '.' || identifier === '..') return null
  return { kind: own ? 'shijian' : 'xjdao', url: url.href, identifier }
}
