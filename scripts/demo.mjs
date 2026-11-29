#!/usr/bin/env node
/**
 * 演示数据：账户 + 权益 + 实践记录 + 互鉴。
 *   node scripts/demo.mjs
 * 需要 API 已启动（DEV_LOGIN=1）。
 */
const BASE = process.env.BASE || 'http://localhost:8788'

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
  if (r.status !== 200) throw new Error(`登录失败 ${h}: ${r.text}`)
  return c
}

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const photo = (n) => 'data:image/jpeg;base64,' + readFileSync(join(HERE, 'demo-assets', `p${n}.jpg`)).toString('base64')

const alice = await login('alice')
const bob = await login('bob')
const carol = await login('carol')
console.log('账户就绪：alice / bob / carol')

for (const [h, n] of [['alice', '300'], ['bob', '150'], ['carol', '80']]) {
  const r = await alice.call('POST', '/api/dev/seed', { handle: h, amount: Number(n) })
  console.log(`发米 ${h} ${n} ->`, r.status === 200 ? r.json.data.balance : r.text)
}

const rights = [
  { title: '陈家铺老屋住宿一晚', type: 'stay', priceGrains: '80', validUntil: '2027-03-31', usageNote: '一晚含早粥，需提前三天预约，节假日不可用。', location: '浙江松阳' },
  { title: '沙溪周五市集半日向导', type: 'skill', priceGrains: '30', validUntil: '2027-06-30', usageNote: '周五上午 9 点戏台旁集合，雨天照常。', location: '云南大理' },
  { title: '天目山冷榨茶油 500ml', type: 'goods', priceGrains: '45', validUntil: '2027-06-30', usageNote: '核销后 48 小时内寄出，包邮。', location: '浙江临安' },
]
for (const r of rights) {
  const res = await alice.call('POST', '/api/rights', r)
  console.log(`权益「${r.title}」 ->`, res.status === 201 ? 'ok' : res.text)
}

// 实践记录：alice 两条、bob 一条
const notes = [
  '在陈家铺守了一锅红糖，从榨汁到起沙三个小时，老师傅说火候看泡沫的颜色。拍了灶台和起沙的两张。',
  '把晒秋的竹匾重新刷了一遍桐油，晾在屋檐下。风大，压了两块石头。',
]
let photoIdx = 1
for (const note of notes) {
  const up = await alice.call('POST', '/api/uploads', { dataUrl: photo(photoIdx++) })
  const r = await alice.call('POST', '/api/records', { note, photos: [up.json.data.url], place: '浙江松阳', tags: ['手艺', '村里日常'] })
  console.log('记录 ->', r.status === 201 ? r.json.data.hash.slice(0, 12) : r.text)
}

const upBob = await bob.call('POST', '/api/uploads', { dataUrl: photo(3) })
const bobRec = await bob.call('POST', '/api/records', {
  note: '带三个孩子编了一下午竹篮，最小的那个编反了三次，最后自己笑出声。', photos: [upBob.json.data.url], place: '浙江临安', tags: ['竹编'],
})
console.log('bob 记录 ->', bobRec.status === 201 ? 'ok' : bobRec.text)

// 互相见证
const feed = await carol.call('GET', '/api/records')
for (const rec of (feed.json?.data ?? []).slice(0, 2)) {
  const r = await carol.call('POST', `/api/records/${rec.id}/witness`)
  console.log(`carol 互鉴「${rec.note.slice(0, 10)}…」 ->`, r.status === 200 ? `count=${r.json.data.witnessCount}` : r.text)
}

console.log('\n完成。用 alice / bob / carol 登录体验。')
