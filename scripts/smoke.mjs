#!/usr/bin/env node
/**
 * 时鉴 DAO · 端到端冒烟（本期范围：登录 / 稻米 / 权益 / 实践链 / 分享）
 *   node scripts/smoke.mjs
 */
const BASE = process.env.BASE || 'http://localhost:8788'
let pass = 0, fail = 0
const check = (n, ok, extra = '') => {
  if (ok) { pass++; console.log(`  ✓ ${n}`) } else { fail++; console.log(`  ✗ ${n}${extra ? ' — ' + extra : ''}`) }
}

function client() {
  const jar = new Map()
  return {
    async call(method, path, body) {
      const res = await fetch(BASE + path, {
        method,
        headers: { 'content-type': 'application/json', ...(jar.size ? { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'manual',
      })
      for (const raw of res.headers.getSetCookie?.() ?? []) {
        const [pair] = raw.split(';'); const i = pair.indexOf('=')
        if (i > 0) jar.set(pair.slice(0, i), pair.slice(i + 1))
      }
      const text = await res.text()
      let json = null
      try { json = text ? JSON.parse(text) : null } catch {}
      return { status: res.status, json, text }
    },
  }
}
const login = async (h) => {
  const c = client()
  const r = await c.call('POST', '/api/auth/dev-login', { handle: h })
  return { c, ok: r.status === 200 }
}
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
const HERE = dirname(fileURLToPath(import.meta.url))
const PHOTO = 'data:image/jpeg;base64,' + readFileSync(join(HERE, 'demo-assets', 'p6.jpg')).toString('base64')

console.log(`\n时鉴 DAO 冒烟测试 → ${BASE}\n`)
const stamp = Date.now().toString(36)
const A = `sa_${stamp}`
const B = `sb_${stamp}`

const health = await client().call('GET', '/healthz')
check('服务在线', health.status === 200)
console.log(`  收银台：${health.json?.data?.riceMock ? 'mock（本地）' : '真实 Rice'}  模块：${JSON.stringify(health.json?.data?.modules)}\n`)

const { c: a } = await login(A)
const { c: b } = await login(B)
check('两个账户登录成功', true)

const seedA = await a.call('POST', '/api/dev/seed', { handle: A, amount: 100 })
check('开发发米 100', seedA.status === 200 && seedA.json?.data?.balance === '100', seedA.text.slice(0, 120))

const right = await a.call('POST', '/api/rights', {
  title: `冒烟权益 ${stamp}`, type: 'stay', priceGrains: '60',
  validUntil: '2027-01-31', usageNote: '一晚，需提前预约。', location: '松阳',
})
check('提供权益', right.status === 201)
const rightId = right.json?.data?.id

const selfRedeem = await a.call('POST', `/api/rights/${rightId}/redeem`)
check('不能兑换自己的权益（403）', selfRedeem.status === 403 && selfRedeem.json?.error?.code === 'SELF_REDEEM')

const poorRedeem = await b.call('POST', `/api/rights/${rightId}/redeem`)
check('余额不足兑换被拒（422）', poorRedeem.status === 422 && poorRedeem.json?.error?.code === 'INSUFFICIENT_RICE', poorRedeem.text.slice(0, 100))

await b.call('POST', '/api/dev/seed', { handle: B, amount: 60 })
const redeem = await b.call('POST', `/api/rights/${rightId}/redeem`)
check('兑换成功并出核销码', redeem.status === 200 && /^SJ-/.test(redeem.json?.data?.code ?? ''), redeem.text.slice(0, 120))
const code = redeem.json?.data?.code

const wb = await b.call('GET', '/api/wallet')
check('兑换后进入托管（可用 0 / 冻结 60）', wb.json?.data?.available === '0' && wb.json?.data?.frozen === '60', JSON.stringify(wb.json?.data))

const stolen = await b.call('POST', `/api/redemptions/${code}/verify`)
check('非提供方不能核销（403）', stolen.status === 403)

const verify = await a.call('POST', `/api/redemptions/${code}/verify`)
check('提供方核销', verify.status === 200)

const wa = await a.call('GET', '/api/wallet')
check('核销后提供方到账 60（100 + 60 = 160）', wa.json?.data?.available === '160', JSON.stringify(wa.json?.data))

const verifyAgain = await a.call('POST', `/api/redemptions/${code}/verify`)
check('重复核销被拒（409）', verifyAgain.status === 409)

const up = await a.call('POST', '/api/uploads', { dataUrl: PHOTO })
const rec = await a.call('POST', '/api/records', { note: '冒烟测试记录：在村里刷了一遍竹匾，晾在屋檐下。', photos: [up.json?.data?.url], place: '松阳', tags: ['手艺'] })
check('写一条实践记录（带存证哈希）', rec.status === 201 && /^[0-9a-f]{64}$/.test(rec.json?.data?.hash ?? ''), rec.text.slice(0, 120))
const recId = rec.json?.data?.id

const selfWit = await a.call('POST', `/api/records/${recId}/witness`)
check('不能互鉴自己的记录（403）', selfWit.status === 403)

const wit = await b.call('POST', `/api/records/${recId}/witness`)
check('他人互鉴成功', wit.status === 200 && wit.json?.data?.witnessCount === 1)

const witAgain = await b.call('POST', `/api/records/${recId}/witness`)
check('重复互鉴被拒（409）', witAgain.status === 409)

const chain = await a.call('GET', '/api/chain')
check('实践链按人聚合（含统计）', chain.json?.data?.stats?.count >= 1 && chain.json?.data?.stats?.witnesses >= 1, JSON.stringify(chain.json?.data?.stats))

const share = await a.call('GET', `/api/share/right/${rightId}/text`)
const text = share.json?.data?.text ?? ''
check('分享文本 ≤300 且含链接', text.length > 0 && text.length <= 300 && text.includes('/share/right/'), `len=${text.length}`)

const recharge = await b.call('POST', '/api/wallet/recharge', { amount: '50' })
check('发起充值（建单成功）', recharge.status === 200 && !!recharge.json?.data?.checkoutUrl)

const ai = await client().call('GET', '/api/ai/health')
check('智能体探活可用', ai.status === 200 && ai.json?.data?.enabled === true, ai.text.slice(0, 120))

const unauth = await client().call('GET', '/api/wallet')
check('未登录访问钱包被拒（401）', unauth.status === 401)

console.log(`\n结果：${pass} 通过 / ${fail} 失败\n`)
process.exit(fail === 0 ? 0 : 1)
