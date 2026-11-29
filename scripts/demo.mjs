#!/usr/bin/env node
/**
 * 演示数据：账户 + 实践记录（每条走一次真实收款流程）。
 *   node scripts/demo.mjs
 */
const BASE = process.env.BASE || 'http://localhost:8788'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const photo = (n) => 'data:image/jpeg;base64,' + readFileSync(join(HERE, 'demo-assets', `p${n}.jpg`)).toString('base64')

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

const login = async (h) => {
  const c = client()
  const r = await c.call('POST', '/api/auth/dev-login', { handle: h })
  if (r.status !== 200) throw new Error(`登录失败 ${h}: ${r.text}`)
  return c
}

const alice = await login('alice')
const bob = await login('bob')
const carol = await login('carol')
console.log('账户就绪：alice / bob / carol')

/** 走一遍：建单 → 模拟收银台付款 → 回跳查单 → 落链 */
async function writeRecord(c, note, place, tags, photoIdx) {
  const up = await c.call('POST', '/api/uploads', { dataUrl: photo(photoIdx) })
  const r = await c.call('POST', '/api/records', { note, photos: [up.json.data.url], place, tags })
  if (r.status === 201) return r.json.data
  if (r.status !== 202) throw new Error('建单失败: ' + r.text)

  const mockId = r.json.data.checkoutUrl.split('/').pop()
  await c.call('POST', `/mock-checkout/${mockId}/pay`)
  const back = await c.call('GET', `/rice/return?rice_order_id=${mockId}`)
  const list = await c.call('GET', '/api/records')
  void back
  return (list.json.data || []).find((x) => x.note === note) ?? null
}

const rows = [
  [alice, '在陈家铺守了一锅红糖，从榨汁到起沙三个小时，老师傅说火候看泡沫的颜色。拍了灶台和起沙的两张。', '浙江松阳', ['手艺', '村里日常'], 1],
  [alice, '把晒秋的竹匾重新刷了一遍桐油，晾在屋檐下。风大，压了两块石头。', '浙江松阳', ['手艺'], 2],
  [bob, '带三个孩子编了一下午竹篮，最小的那个编反了三次，最后自己笑出声。', '浙江临安', ['竹编'], 3],
  [carol, '周五在寺登街跟着白族阿婆认了三种野菜，她说春天的最苦，夏天的最香。', '云南大理', ['市集', '吃食'], 4],
]

for (const [c, note, place, tags, p] of rows) {
  const rec = await writeRecord(c, note, place, tags, p)
  console.log(`记录「${note.slice(0, 12)}…」 ->`, rec ? rec.hash.slice(0, 12) : '失败')
}

console.log('\n完成。每条记录都走过一次「建单 → 收银台 → 回跳 → 落链」。')
