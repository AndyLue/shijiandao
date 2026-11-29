#!/usr/bin/env node
/**
 * 时鉴 DAO · 端到端冒烟（当前唯一交易形态：付费存证）
 *   node scripts/smoke.mjs
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const BASE = process.env.BASE || 'http://localhost:8788'
const HERE = dirname(fileURLToPath(import.meta.url))
const PHOTO = 'data:image/jpeg;base64,' + readFileSync(join(HERE, 'demo-assets', 'p5.jpg')).toString('base64')

let pass = 0, fail = 0
const check = (n, ok, extra = '') => {
  if (ok) { pass++; console.log(`  ✓ ${n}`) } else { fail++; console.log(`  ✗ ${n}${extra ? ' — ' + extra : ''}`) }
}

function client() {
  const jar = new Map()
  return {
    async call(method, path, body, redirect) {
      const res = await fetch(BASE + path, {
        method,
        headers: { 'content-type': 'application/json', ...(jar.size ? { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: redirect ?? 'manual',
      })
      for (const raw of res.headers.getSetCookie?.() ?? []) {
        const [pair] = raw.split(';'); const i = pair.indexOf('=')
        if (i > 0) jar.set(pair.slice(0, i), pair.slice(i + 1))
      }
      const text = await res.text()
      let json = null
      try { json = text ? JSON.parse(text) : null } catch {}
      return { status: res.status, json, text, location: res.headers.get('location') }
    },
  }
}

console.log(`\n时鉴 DAO 冒烟测试 → ${BASE}\n`)
const stamp = Date.now().toString(36)
const U = `su_${stamp}`

const health = await client().call('GET', '/healthz')
check('服务在线', health.status === 200)
console.log(`  收银台：${health.json?.data?.riceMock ? 'mock（本地）' : '真实 Rice'}\n`)

const c = client()
const login = await c.call('POST', '/api/auth/dev-login', { handle: U })
check('登录成功', login.status === 200)

const unauth = await client().call('GET', '/api/payments')
check('未登录访问支付记录被拒（401）', unauth.status === 401)

const up = await c.call('POST', '/api/uploads', { dataUrl: PHOTO })
check('上传照片（得到 sha256）', up.status === 200 && /^[0-9a-f]{64}$/.test(up.json?.data?.sha256 ?? ''), up.text.slice(0, 100))
const photoUrl = up.json?.data?.url

const note = `冒烟测试记录 ${stamp}：在村里刷了一遍竹匾，晾在屋檐下。`
const draft = await c.call('POST', '/api/records', { note, photos: [photoUrl], place: '松阳', tags: ['手艺'] })
check('写记录先建支付单（202 + checkoutUrl）', draft.status === 202 && draft.json?.data?.needsPayment === true && !!draft.json?.data?.checkoutUrl, draft.text.slice(0, 140))
const checkout = draft.json?.data?.checkoutUrl ?? ''
const mockId = checkout.split('/').pop()
check('收款金额来自服务端配置', draft.json?.data?.amount === '10', String(draft.json?.data?.amount))

const settle = await c.call('POST', `/mock-checkout/${mockId}/pay`)
check('模拟收银台付款并回跳', settle.status === 303 && String(settle.location).includes('rice/return'), `status=${settle.status}`)

const back = await c.call('GET', `/rice/return?rice_order_id=${mockId}`)
check('回跳查单通过', back.status === 303 && String(back.location).includes('state=paid'), `status=${back.status} ${back.location}`)

const list = await c.call('GET', '/api/records')
const rec = (list.json?.data ?? []).find((r) => r.note === note)
check('付款后才落链（hash 64 位）', !!rec && /^[0-9a-f]{64}$/.test(rec.hash), rec ? 'ok' : 'not found')

// 幂等：再回跳两次
await c.call('GET', `/rice/return?rice_order_id=${mockId}`)
await c.call('GET', `/rice/return?rice_order_id=${mockId}`)
const list2 = await c.call('GET', '/api/records')
check('重复回跳不重复落链', list2.json?.data?.filter((r) => r.note === note).length === 1)

const pays = await c.call('GET', '/api/payments')
const pay = (pays.json?.data ?? [])[0]
check('支付记录已支付且挂到记录上', pay?.status === 'paid' && pay?.resultId === rec?.id, JSON.stringify(pay))

const share = await c.call('GET', `/api/share/record/${rec?.id}/text`)
const text = share.json?.data?.text ?? ''
check('分享文本 ≤300 且含落地页链接', text.length > 0 && text.length <= 300 && text.includes('/share/record/'), `len=${text.length}`)

const landing = await c.call('GET', `/share/record/${rec?.id}`)
check('分享落地页可打开', landing.status === 200 && landing.text.includes('时鉴'))

const ai = await client().call('GET', '/api/ai/health')
check('智能体探活可用', ai.status === 200 && ai.json?.data?.enabled === true, ai.text.slice(0, 120))

const chain = await c.call('GET', '/api/chain')
check('实践链按人聚合', chain.json?.data?.stats?.count >= 1, JSON.stringify(chain.json?.data?.stats))

console.log(`\n结果：${pass} 通过 / ${fail} 失败\n`)
process.exit(fail === 0 ? 0 : 1)
