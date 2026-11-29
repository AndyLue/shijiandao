#!/usr/bin/env node
/**
 * 演示数据：造三个账户 + 种子稻米 + 几个任务与权益。
 *   node scripts/demo.mjs
 * 需要先启动 API（pnpm dev:api）。
 */
const BASE = process.env.BASE || 'http://localhost:8788'

function client() {
  const jar = new Map()
  return {
    async call(method, path, body) {
      const res = await fetch(BASE + path, {
        method,
        headers: {
          'content-type': 'application/json',
          ...(jar.size ? { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'manual',
      })
      const raw = res.headers.getSetCookie?.() ?? []
      for (const c of raw) {
        const [pair] = c.split(';'); const i = pair.indexOf('=')
        if (i > 0) jar.set(pair.slice(0, i), pair.slice(i + 1))
      }
      const text = await res.text()
      let json = null
      try { json = text ? JSON.parse(text) : null } catch {}
      return { status: res.status, json, text }
    },
  }
}

async function login(handle) {
  const c = client()
  const r = await c.call('POST', '/api/auth/dev-login', { handle })
  if (r.status !== 200) throw new Error(`登录失败 ${handle}: ${r.text}`)
  return c
}

const admin = await login('admin')
const alice = await login('alice')
const bob = await login('bob')
const carol = await login('carol')
console.log('账户就绪：admin / alice / bob / carol')

for (const [h, n] of [['alice', '300'], ['bob', '120'], ['carol', '80']]) {
  const r = await admin.call('POST', '/api/admin/seed', { handle: h, amount: Number(n) })
  console.log(`种子稻米 ${h} ${n} ->`, r.status === 200 ? r.json.data.balance : r.text)
}

const tasks = [
  {
    title: '拍一组村口老屋的晨光照片',
    description: '需要早上 7 点前后光线，拍 8 张老屋立面与屋脊细节，附一段 100 字以内的说明。照片要原图，不要滤镜。',
    skills: ['摄影'], area: '浙江松阳', rewardGrains: '40',
  },
  {
    title: '帮村里的红糖坊写一段产品文案',
    description: '工坊今年冬至开锅，需要一段 200 字左右的介绍，用于包装和朋友圈。要有工艺细节，不要空话。',
    skills: ['文案'], area: '浙江松阳', rewardGrains: '25',
  },
  {
    title: '周末带三个孩子做一次竹编',
    description: '两小时，教最基础的十字编，材料我们准备。孩子 7-10 岁，需要有耐心。',
    skills: ['手艺', '带孩子'], area: '浙江临安', rewardGrains: '60',
  },
]

for (const t of tasks) {
  const r = await alice.call('POST', '/api/tasks', { ...t, startAt: '2026-12-06', endAt: '2026-12-08' })
  console.log(`发布「${t.title}」 ->`, r.status === 201 ? r.json.data.id : r.text)
}

const rights = [
  { title: '陈家铺老屋住宿一晚', type: 'stay', priceGrains: '80', validUntil: '2027-03-31', usageNote: '一晚含早粥，需提前三天预约，节假日不可用。', location: '浙江松阳' },
  { title: '沙溪周五市集半日向导', type: 'skill', priceGrains: '30', validUntil: '2027-06-30', usageNote: '周五上午 9 点在戏台旁集合，雨天照常。', location: '云南大理' },
]
for (const r of rights) {
  const res = await alice.call('POST', '/api/rights', r)
  console.log(`权益「${r.title}」 ->`, res.status === 201 ? res.json.data.id : res.text)
}

// bob 申请第一个任务
const list = await bob.call('GET', '/api/tasks?scope=open')
const first = list.json?.data?.[0]
if (first) {
  const r = await bob.call('POST', `/api/tasks/${first.id}/apply`, { message: '我就在松阳，早上有空，相机是富士。' })
  console.log('bob 申请 ->', r.status === 200 ? 'ok' : r.text)
}
console.log('\n完成。用 alice / bob / carol / admin 登录体验。')
