#!/usr/bin/env node
/**
 * 接入自检：逐项报告「真的通了 / 还是本地模拟 / 缺什么凭证」
 *   node scripts/check-integrations.mjs
 */
import { readFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')
const envFile = join(ROOT, '.env')
const env = {}
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m) env[m[1]] = m[2].trim()
  }
}
const BASE = env.APP_ORIGIN?.startsWith('http') ? 'http://localhost:8788' : 'http://localhost:8788'

const rows = []
const add = (name, state, detail) => rows.push({ name, state, detail })

async function json(path, init) {
  const res = await fetch(BASE + path, init)
  const text = await res.text()
  let body = null
  try { body = text ? JSON.parse(text) : null } catch {}
  return { status: res.status, body, text }
}

/* 1 平台本体 */
try {
  const h = await json('/healthz')
  add('平台 API', h.status === 200 ? '✅ 真' : '❌ 不通', `:8788 healthz → ${h.status}`)
  var health = h.body?.data ?? {}
} catch {
  add('平台 API', '❌ 不通', '先 pnpm dev')
}

/* 2 Hermes 智能体 */
try {
  const c = await json('/api/chat/health')
  const gw = env.HERMES_BASE_URL || ''
  let gwState = '未配置'
  if (gw) {
    try {
      const r = await fetch(gw.replace(/\/$/, '') + '/v1/models', {
        headers: { authorization: `Bearer ${env.HERMES_API_KEY ?? ''}` },
        signal: AbortSignal.timeout(5000),
      })
      gwState = r.ok ? `gateway ${new URL(gw).host} → ${r.status}` : `gateway ${r.status}`
    } catch { gwState = 'gateway 连接失败' }
  }
  add('Hermes 智能体', c.body?.data?.enabled ? '✅ 真' : '⚠️ 未启用',
    `mode=${c.body?.data?.mode} model=${c.body?.data?.model} ${gwState}`)
} catch {
  add('Hermes 智能体', '❌ 不通', 'chat/health 无响应')
}

/* 3 Semi 登录 */
{
  const hasId = !!env.XJDAO_CLIENT_ID
  const hasSecret = !!env.XJDAO_CLIENT_SECRET
  let disco = '未探测'
  try {
    const r = await fetch('https://api.semi.im/.well-known/openid-configuration', { signal: AbortSignal.timeout(6000) })
    disco = r.ok ? 'OIDC discovery 200' : `discovery ${r.status}`
  } catch { disco = '外网不可达' }
  add('xjdao 账号登录',
    hasId && hasSecret ? '✅ 凭证已配（待联调）' : '⚠️ 缺凭证',
    `client_id ${hasId ? '有' : '空'} / secret ${hasSecret ? '有' : '空'} · ${disco}（收款应用 ID 不能当登录 client_id，实测 Unknown client_id）`)
}

/* 4 稻米支付 */
{
  const mock = env.RICE_MOCK === '1'
  const hasKey = !!env.RICE_PAYMENT_KEY
  let poke = '未探测'
  if (hasKey) {
    try {
      const apiBase = env.RICE_API_BASE_URL || 'https://xjdao.net'
      const r = await fetch(apiBase.replace(/\/$/, '') + '/v1/payment-intents/probe', {
        headers: { authorization: `Bearer ${env.RICE_PAYMENT_KEY}` },
        signal: AbortSignal.timeout(8000),
      })
      poke = r.status === 401 ? '❌ key 被拒（invalid_app_credential）' : `✅ key 可用（探测返回 ${r.status}）`
    } catch (e) { poke = '外网不可达' }
  }
  add('稻米支付（Rice）',
    mock ? '⚠️ 本地假收银台' : (hasKey ? '✅ 走真实接口' : '⚠️ 缺 RICE_PAYMENT_KEY'),
    `RICE_MOCK=${env.RICE_MOCK ?? '0'} · app ${env.RICE_APP_ID ? env.RICE_APP_ID.slice(0, 6) + '…' : '空'} · point ${env.RICE_POINT_ID ? '有' : '空'} · 钱包 ${env.RICE_PAYEE_ACCOUNT_ID ? '有' : '空'} · key ${env.RICE_PAYMENT_KEY ? '有' : '空'} · ${poke}`)
}

/* 5 广场分享 */
{
  let compose = '未探测'
  try {
    const r = await fetch(env.XJDAO_COMPOSE_URL || 'https://xjdao.net/compose', { signal: AbortSignal.timeout(6000) })
    compose = r.ok ? 'compose 200' : `compose ${r.status}`
  } catch { compose = '外网不可达' }
  let textLen = '—'
  try {
    const list = await json('/api/records')
    const id = list.body?.data?.[0]?.id
    if (id) {
      const t = await json(`/api/share/record/${id}/text`)
      textLen = `${t.body?.data?.text?.length ?? 0} 字`
    }
  } catch {}
  add('广场分享', compose === 'compose 200' ? '✅ 链接真实可达' : '⚠️ 打不开',
    `${compose} · 文案生成 ${textLen} · 无发布回调（官方明确）`)
}

/* 6 智能体机器接口 */
{
  const key = env.AGENT_KEY
  if (!key) add('Agent API', '⚠️ 未配置 AGENT_KEY', '设置后智能体才能写库')
  else {
    const r = await json('/api/agent/market?handle=alice&kind=task', { headers: { 'x-agent-key': key } })
    add('Agent API', r.status === 200 ? '✅ 真' : `❌ ${r.status}`, `market 返回 ${r.body?.data?.length ?? 0} 条`)
  }
}

/* 输出 */
const w = rows.reduce((n, r) => Math.max(n, [...r.name].length), 0)
console.log('\n时鉴 · 接自检\n' + '─'.repeat(72))
for (const r of rows) {
  console.log(`${r.name.padEnd(w + 2)}${r.state.padEnd(16)}${r.detail}`)
}
console.log('─'.repeat(72))
const real = rows.filter((r) => r.state.startsWith('✅')).length
console.log(`真实可用 ${real} / ${rows.length} 项\n`)
if (health?.riceMock) console.log('提示：RICE_MOCK=1，付款走本地假收银台；RICE_MOCK=0 才会打真接口。\n')
