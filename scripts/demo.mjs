#!/usr/bin/env node
/**
 * 演示数据：账户 + 收款应用 + 任务/服务 + 实践记录（记录走一次真实收款流程）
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

// 个人资料：定向推荐靠技能 / 地点 / 完成记录打分
const profiles = {
  alice: { bio: '在松阳做红糖、看老屋', area: '浙江松阳', skills: ['文案', '摄影', '做饭'] },
  bob: { bio: '本地摄影师，山路熟', area: '浙江松阳', skills: ['摄影', '向导', '开车'] },
  carol: { bio: '在大理带市集、编竹篮', area: '云南大理', skills: ['向导', '竹编', '带孩子'] },
}
for (const [h, prof] of Object.entries(profiles)) {
  const c = h === 'alice' ? alice : h === 'bob' ? bob : carol
  await c.call('PATCH', '/api/me', prof)
}
console.log('个人资料已补：技能 / 地点 / 简介')

// 收款应用（模拟环境不校验真伪；真实环境要填自己的 appId + RICE_PAYMENT_KEY）
for (const [c, h] of [[alice, 'alice'], [bob, 'bob']]) {
  await c.call('POST', '/api/me/payee', {
    appId: `demo_${h}_app`, credential: `demo-credential-${h}-0123456789abcdef`,
    walletId: `wallet_${h}`, pointId: 'point_rice',
  })
}
console.log('收款应用已绑定：alice / bob')

const tasks = [
  { kind: 'goods', category: '住宿', cover: 2, title: '陈家铺老屋 · 住一晚', description: '一晚含早粥，需提前三天预约。土灶、天井、能看云海。', area: '浙江松阳', rewardGrains: '80', address: '陈家铺村 17 号', stock: 3 },
  { kind: 'goods', category: '餐饮', cover: 4, title: '沙溪周五市集 · 半日向导', description: '周五上午 9 点戏台旁集合，带你认白族吃食与手艺，雨天照常。', area: '云南大理', rewardGrains: '30', stock: 20 },
  { kind: 'task', cover: 1, title: '帮忙拍一组村口老屋的晨光照片', description: '早上七点前后，拍 8 张老屋立面与屋脊细节，附一段说明。照片要原图。', skills: ['摄影'], area: '浙江松阳', rewardGrains: '60' },
  { kind: 'task', cover: 5, title: '给红糖坊写一段产品文案', description: '今年冬至开锅，需要一段 200 字左右的介绍，要有工艺细节，不要空话。', skills: ['文案'], area: '浙江松阳', rewardGrains: '25' },
]
for (const t of tasks) {
  if (t.cover) {
    const up = await alice.call('POST', '/api/uploads', { dataUrl: photo(t.cover) })
    if (up.json?.data?.url) t.coverUrl = up.json.data.url
    delete t.cover
  }
  const r = await alice.call('POST', '/api/tasks', t)
  console.log(`发布「${t.title}」 ->`, r.status === 201 ? r.json.data.id : r.text)
}

const open = await bob.call('GET', '/api/tasks?scope=open&kind=task')
const target = open.json?.data?.[0]
if (target) {
  const r = await bob.call('POST', `/api/tasks/${target.id}/claim`)
  console.log('bob 抢单 ->', r.status === 200 ? 'ok' : r.text)

  // 走完整一笔：提交 → 见证 → 付稻米 → 完成
  const up = await bob.call('POST', '/api/uploads', { dataUrl: photo(2) })
  await bob.call('POST', `/api/tasks/${target.id}/submit`, { note: '拍了八张，选了屋脊与门环细节。', photos: [up.json.data.url] })
  const wit = await alice.call('POST', `/api/tasks/${target.id}/witness`, { decision: 'pass' })
  if (wit.status === 200) {
    await payCheckout(alice, wit.json.data.checkoutUrl)
    console.log(`任务「${target.title}」完成，alice 付给 bob ${target.rewardGrains} 稻米`)
  } else console.log('见证失败:', wit.text)
}

// 买一单商品
const goodsList = await bob.call('GET', '/api/tasks?scope=open&kind=goods')
const goods = goodsList.json?.data?.[0]
if (goods) {
  const buy = await bob.call('POST', `/api/tasks/${goods.id}/buy`)
  if (buy.status === 200) {
    await payCheckout(bob, buy.json.data.checkoutUrl)
    console.log(`bob 买下「${goods.title}」，付给 alice ${goods.rewardGrains} 稻米`)
  } else console.log('购买失败:', buy.text)
}

/** 走一次模拟收银台 */
async function payCheckout(c, checkoutUrl) {
  const id = String(checkoutUrl).split('/').pop()
  await c.call('POST', `/mock-checkout/${id}/pay`)
  await c.call('GET', `/rice/return?rice_order_id=${id}`)
}

/** 手动补一条（交易之外的记录） */
async function writeRecord(c, note, place, tags, photoIdx) {
  const up = await c.call('POST', '/api/uploads', { dataUrl: photo(photoIdx) })
  const r = await c.call('POST', '/api/records', { note, photos: [up.json.data.url], place, tags })
  if (r.status !== 201) throw new Error('写入失败: ' + r.text)
  return r.json.data
}

// 管理员账号（只读概况用；普通功能与普通用户一致）
const admin = await client()
const al = await admin.call('POST', '/api/auth/dev-login', { handle: 'admin' })
console.log('管理员 admin ->', al.status === 200 ? 'ok' : al.text)

const rows = [
  [alice, '在陈家铺守了一锅红糖，从榨汁到起沙三个小时，老师傅说火候看泡沫的颜色。', '浙江松阳', ['手艺'], 1],
  [bob, '带三个孩子编了一下午竹篮，最小的那个编反了三次，最后自己笑出声。', '浙江临安', ['竹编'], 3],
  [carol, '周五在寺登街跟着白族阿婆认了三种野菜，她说春天的最苦，夏天的最香。', '云南大理', ['市集'], 4],
]
for (const [c, note, place, tags, p] of rows) {
  const rec = await writeRecord(c, note, place, tags, p)
  console.log(`记录「${note.slice(0, 10)}…」 ->`, rec ? rec.hash.slice(0, 12) : '失败')
}

console.log('\n完成。任务/服务由 alice 发布、bob 可接；记录已落链。')
