#!/usr/bin/env node
/**
 * 时鉴 DAO · 端到端冒烟
 *   市场：任务抢单 + 商品直购，都用稻米付给对方的收款应用
 *   实践链：成交自动写链（双方各一条）+ 用户补照片 + AI 补链
 *   node scripts/smoke.mjs
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const BASE = process.env.BASE || 'http://localhost:8788'
const AGENT_KEY = process.env.AGENT_KEY || 'dev-agent-key-please-change'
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

const payMock = async (c, checkoutUrl) => {
  const id = String(checkoutUrl).split('/').pop()
  await c.call('POST', `/mock-checkout/${id}/pay`)
  return c.call('GET', `/rice/return?rice_order_id=${id}`)
}

console.log(`\n时鉴 DAO 冒烟 → ${BASE}\n`)
const stamp = Date.now().toString(36)

const health = await client().call('GET', '/healthz')
check('服务在线', health.status === 200)
console.log(`  收银台：${health.json?.data?.riceMock ? 'mock（本地）' : '真实 Rice'}\n`)

const A = client()
await A.call('POST', '/api/auth/dev-login', { handle: `pa_${stamp}` })
const B = client()
await B.call('POST', '/api/auth/dev-login', { handle: `pb_${stamp}` })
await B.call('POST', '/api/me/payee', { appId: 'smoke_app', credential: 'smoke-credential-0123456789abcdef' })
check('双账户登录 + 收款应用绑定', true)

const unauth = await client().call('GET', '/api/payments')
check('未登录被拒（401）', unauth.status === 401)

const up = await A.call('POST', '/api/uploads', { dataUrl: PHOTO })
check('上传图片得到 sha256', up.status === 200 && /^[0-9a-f]{64}$/.test(up.json?.data?.sha256 ?? ''))

const manual = await A.call('POST', '/api/records', { note: `在村里刷了一遍竹匾（${stamp}）`, photos: [up.json?.data?.url], place: '松阳' })
check('手动补一条记录', manual.status === 201 && /^[0-9a-f]{64}$/.test(manual.json?.data?.hash ?? ''), manual.text.slice(0, 100))

const up3 = await A.call('POST', '/api/uploads', { dataUrl: PHOTO })
const patched = await A.call('PATCH', `/api/records/${manual.json?.data?.id}`, { photos: [up3.json?.data?.url] })
check('记录可补照片', patched.status === 200 && patched.json?.data?.photos?.length === 2)

/* ---------- 任务：抢单 → 提交 → 见证 → 付款 ---------- */
const task = await A.call('POST', '/api/tasks', {
  kind: 'task', title: `冒烟任务 ${stamp}`, description: '这是一条冒烟任务，用于验证抢单、见证与付款。',
  skills: ['摄影'], area: '松阳', rewardGrains: '30',
})
check('发布任务', task.status === 201 && task.json?.data?.status === 'open')
const shareMeta = task.json?.data?.share
check('发布即带广场分享文案', !!shareMeta && shareMeta.text.length <= 300 && shareMeta.composeUrl.includes('/compose') && shareMeta.url.includes('/share/task/'),
  JSON.stringify(shareMeta ?? {}))
const tid = task.json?.data?.id

const selfClaim = await A.call('POST', `/api/tasks/${tid}/claim`)
check('不能抢自己的任务（403）', selfClaim.status === 403)

const claim = await B.call('POST', `/api/tasks/${tid}/claim`)
check('抢单成功 → 进行中', claim.json?.data?.status === 'in_progress' && claim.json?.data?.worker !== null)

const C = client()
await C.call('POST', '/api/auth/dev-login', { handle: `pc_${stamp}` })
const stolen = await C.call('POST', `/api/tasks/${tid}/claim`)
check('别人再抢被拒（409）', stolen.status === 409)

const sub = await B.call('POST', `/api/tasks/${tid}/submit`, { note: '拍了八张，附屋脊细节说明。', photos: [up.json?.data?.url] })
check('提交成果', sub.json?.data?.status === 'submitted')

const wit = await A.call('POST', `/api/tasks/${tid}/witness`, { decision: 'pass' })
check('见证通过生成付款单', wit.status === 200 && wit.json?.data?.status === 'awaiting_payment' && !!wit.json?.data?.checkoutUrl)

await payMock(A, wit.json?.data?.checkoutUrl)
const done = await A.call('GET', `/api/tasks/${tid}`)
check('付款后任务完成', done.json?.data?.status === 'completed')

const pay = (await A.call('GET', '/api/payments')).json?.data?.find((x) => x.kind === 'task')
check('付款单收款方是接单人', pay?.status === 'paid' && !!pay?.payeeUserId)

/* ---------- 商品：可重复售卖 + 库存 ---------- */
const goods = await A.call('POST', '/api/tasks', {
  kind: 'goods', category: '住宿', title: `老屋住一晚 ${stamp}`, description: '含早粥，需提前三天预约。',
  area: '松阳', rewardGrains: '80', stock: 2,
})
check('发布商品（带库存）', goods.status === 201 && goods.json?.data?.kind === 'goods' && goods.json?.data?.stock === 2)
check('商品发布带分享文案', !!goods.json?.data?.share && goods.json.data.share.url.includes('/share/goods/'))
const gid = goods.json?.data?.id

const buy = await B.call('POST', `/api/tasks/${gid}/buy`)
check('下单生成付款单', buy.status === 200 && !!buy.json?.data?.checkoutUrl && !!buy.json?.data?.orderId)
const orderId = buy.json?.data?.orderId
await payMock(B, buy.json?.data?.checkoutUrl)

const g1 = await A.call('GET', `/api/tasks/${gid}`)
check('付款后商品仍在售（可重复卖）', g1.json?.data?.status === 'open' && g1.json?.data?.soldCount === 1, `status=${g1.json?.data?.status} sold=${g1.json?.data?.soldCount}`)

const buy2 = await C.call('POST', `/api/tasks/${gid}/buy`)
check('第二个人能再买一份', buy2.status === 200)
await payMock(C, buy2.json?.data?.checkoutUrl)
const g2 = await A.call('GET', `/api/tasks/${gid}`)
check('库存卖完后售罄', g2.json?.data?.status === 'sold_out' && g2.json?.data?.remaining === 0, `status=${g2.json?.data?.status} remain=${g2.json?.data?.remaining}`)

const buy3 = await B.call('POST', `/api/tasks/${gid}/buy`)
check('售罄后不能再买（409）', buy3.status === 409)

const myOrders = await B.call('GET', '/api/orders?role=buyer')
check('买家能看到自己的订单', (myOrders.json?.data ?? []).some((o) => o.id === orderId && o.status === 'paid'))
const sellOrders = await A.call('GET', '/api/orders?role=seller')
check('卖家能看到卖出的订单', (sellOrders.json?.data ?? []).length >= 2)

const srch = await A.call('POST', '/api/tasks', {
  kind: 'task', title: `搜索目标 ${stamp}`, description: '用于验证关键词搜索的任务描述。', rewardGrains: '5',
})
const search = await A.call('GET', `/api/tasks?scope=open&kind=task&q=${encodeURIComponent('搜索目标')}`)
check('市场可按关键词搜索', (search.json?.data ?? []).some((t) => t.id === srch.json?.data?.id))

/* ---------- 实践链：成交自动写链 ---------- */
const aChain = await A.call('GET', '/api/chain')
const bChain = await B.call('GET', '/api/chain')
const aGoods = (aChain.json?.data?.items ?? []).find((r) => r.refId === gid && r.role === 'earned')
const bGoods = (bChain.json?.data?.items ?? []).find((r) => r.refId === gid && r.role === 'paid')
check('卖家的链上多一条（收下 80 稻米）', !!aGoods && aGoods.amount === '80' && !!aGoods.counterparty)
check('买家的链上多一条（付出 80 稻米）', !!bGoods && bGoods.amount === '80')
const aGoodsAll = (aChain.json?.data?.items ?? []).filter((r) => r.refId === gid && r.role === 'earned')
check('同一商品两笔成交各写一条', aGoodsAll.length === 2, String(aGoodsAll.length))

const bTask = (bChain.json?.data?.items ?? []).find((r) => r.refId === tid && r.role === 'earned')
check('接单人的链上多一条（收下 30 稻米）', !!bTask && bTask.amount === '30')

/* ---------- AI 补链 ---------- */
const agent = await fetch(BASE + '/api/agent/records', {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-agent-key': AGENT_KEY },
  body: JSON.stringify({ handle: `pb_${stamp}`, note: 'AI 补一条：这次拍摄用了 35mm，光比很大。', tags: ['摄影'] }),
})
const agentJson = await agent.json().catch(() => null)
check('AI 可代写链（X-Agent-Key）', agent.status === 201 && agentJson?.data?.source === 'ai', `status=${agent.status}`)

const badAgent = await fetch(BASE + '/api/agent/records', {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-agent-key': 'wrong' },
  body: JSON.stringify({ handle: 'x', note: 'nope' }),
})
check('错误 agent key 被拒', badAgent.status === 401)

/* ---------- 分享 ---------- */
const share = await A.call('GET', `/api/share/record/${manual.json?.data?.id}/text`)
const text = share.json?.data?.text ?? ''
check('分享文本 ≤300 且含落地页', text.length > 0 && text.length <= 300 && text.includes('/share/record/'))
const landing = await A.call('GET', `/share/record/${manual.json?.data?.id}`)
check('分享落地页可打开', landing.status === 200 && landing.text.includes('时鉴'))

/* ---------- 广场直发 ---------- */
const pub = await A.call('POST', '/api/share/publish', { refType: 'task', refId: tid })
check('无发帖令牌时要求授权（needAuth）', pub.status === 200 && pub.json?.data?.needAuth === true, JSON.stringify(pub.json?.data ?? {}))

/* ---------- 定向推荐 ---------- */
await B.call('PATCH', '/api/me', { skills: ['摄影', '向导'], area: '浙江松阳' })
const mt = await A.call('POST', '/api/tasks', {
  title: '找人拍一组清晨菜市场的照片', description: '早上六点菜市场，出十张，要会拍照。',
  rewardGrains: '30', skills: ['摄影'], area: '浙江松阳', kind: 'task',
})
const mtId = mt.json?.data?.id
const mm = await A.call('GET', `/api/tasks/${mtId}/matches`)
const mmList = mm.json?.data ?? []
check('发布任务能算出定向推荐', mmList.some((c) => String(c.reason).includes('摄影')), JSON.stringify(mmList))
check('推荐里不含发布者本人', !mmList.some((c) => c.handle === `pa_${stamp}`), JSON.stringify(mmList.map((c) => c.handle)))

/* ---------- 智能体接口 ---------- */
const badKey = await fetch(BASE + '/api/agent/me?handle=x', { headers: { 'x-agent-key': 'wrong' } })
check('agent key 错误被拒（401）', badKey.status === 401)

const agentPub = await fetch(BASE + '/api/agent/tasks', {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-agent-key': AGENT_KEY },
  body: JSON.stringify({ handle: `pa_${stamp}`, title: `智能体发起的任务 ${stamp}`, description: '验证智能体发布链路，赏金 15 稻米。', rewardGrains: '15', area: '松阳' }),
})
const agentTask = await agentPub.json().catch(() => null)
check('智能体可发布任务（含 speak 回执）', agentPub.status === 200 && agentTask?.ok === true && !!agentTask?.speak && !!agentTask?.data?.id, agentTask?.speak ?? '')

const agentMarket = await fetch(BASE + `/api/agent/market?handle=pa_${stamp}&kind=task`, { headers: { 'x-agent-key': AGENT_KEY } })
const agentMarketJson = await agentMarket.json().catch(() => null)
check('智能体可查市场', agentMarket.status === 200 && Array.isArray(agentMarketJson?.data) && agentMarketJson.data.some((t) => t.id === agentTask?.data?.id))

const chatHealth = await client().call('GET', '/api/chat/health')
check('对话接口在线', chatHealth.status === 200 && chatHealth.json?.data?.enabled === true)

const ai = await client().call('GET', '/api/ai/health')
check('智能体探活', ai.status === 200 && ai.json?.data?.enabled === true)

console.log(`\n结果：${pass} 通过 / ${fail} 失败\n`)
process.exit(fail === 0 ? 0 : 1)
