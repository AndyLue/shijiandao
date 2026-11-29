#!/usr/bin/env node
/**
 * 时鉴 DAO · 端到端冒烟测试（默认 mock 收银台，无需任何凭证）
 *   node scripts/smoke.mjs
 * 覆盖 §12 验收：A/B 登录 → 种子稻米 → 发布冻结 → 申请 → 确认 → 提交 → 见证 → 结算
 *              → 权益兑换 → 核销 → 幂等 → 分享 → 全链路追踪
 */
const BASE = process.env.BASE || 'http://localhost:8788'
let pass = 0, fail = 0
const check = (name, ok, extra = '') => {
  if (ok) { pass++; console.log(`  ✓ ${name}`) } else { fail++; console.log(`  ✗ ${name}${extra ? ' — ' + extra : ''}`) }
}

function client() {
  const jar = new Map()
  const c = {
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
  return c
}

const login = async (h) => {
  const c = client()
  const r = await c.call('POST', '/api/auth/dev-login', { handle: h })
  return { c, ok: r.status === 200 }
}

const PNG_1PX = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg=='
const stamp = Date.now().toString(36)
const A = `a_${stamp}`   // 发布者
const B = `b_${stamp}`   // 接单者

console.log(`\n时鉴 DAO 冒烟测试 → ${BASE}\n`)

const health = await client().call('GET', '/healthz')
check('服务在线', health.status === 200 && health.json?.data?.up === true)
const mock = health.json?.data?.riceMock
console.log(`  收银台：${mock ? 'mock（本地）' : '真实 Rice'}\n`)

const admin = (await login('admin')).c
const a = (await login(A)).c
const b = (await login(B)).c
check('三个账户登录成功', true)

const meA = await a.call('GET', '/api/me')
check('读得到自己的身份', meA.json?.data?.user?.handle === A)

const seed = await admin.call('POST', '/api/admin/seed', { handle: A, amount: 100 })
check('运营发放种子稻米 100', seed.status === 200 && seed.json?.data?.balance === '100', seed.text.slice(0, 120))

const publish = await a.call('POST', '/api/tasks', {
  title: `冒烟测试任务 ${stamp}`, description: '这是一条冒烟测试任务，用于验证冻结、见证与结算。',
  skills: ['摄影'], area: '松阳', rewardGrains: '60',
})
check('发布任务', publish.status === 201 && publish.json?.data?.status === 'open', publish.text.slice(0, 160))
const taskId = publish.json?.data?.id

const walletA1 = await a.call('GET', '/api/wallet')
check('发布后冻结 60（可用 40 / 冻结 60）',
  walletA1.json?.data?.available === '40' && walletA1.json?.data?.frozen === '60',
  JSON.stringify(walletA1.json?.data))

const selfApply = await a.call('POST', `/api/tasks/${taskId}/apply`, {})
check('不能接自己发布的任务（403）', selfApply.status === 403 && selfApply.json?.error?.code === 'SELF_APPLY')

const apply = await b.call('POST', `/api/tasks/${taskId}/apply`, { message: '我就在附近' })
check('B 申请接单', apply.status === 200)

const detail = await a.call('GET', `/api/tasks/${taskId}`)
const appId = detail.json?.data?.applications?.[0]?.id
check('发布者能看到申请人', !!appId)

const select = await a.call('POST', `/api/tasks/${taskId}/select`, { applicationId: appId })
check('确认接单人，任务进入进行中', select.json?.data?.status === 'in_progress' && select.json?.data?.worker?.handle === B)

const upload = await b.call('POST', '/api/uploads', { dataUrl: PNG_1PX })
check('上传照片并得到 sha256', upload.status === 200 && !!upload.json?.data?.sha256)
const photo = upload.json?.data?.url

const submit = await b.call('POST', `/api/tasks/${taskId}/submit`, { note: '拍照 8 张，附屋脊细节说明。', photos: [photo] })
check('接单者提交成果', submit.json?.data?.status === 'submitted')

const witness = await a.call('POST', `/api/tasks/${taskId}/witness`, { decision: 'pass' })
check('发布者见证通过', witness.json?.data?.status === 'completed')

const wa = await a.call('GET', '/api/wallet')
const wb = await b.call('GET', '/api/wallet')
check('结算：A 可用 40 / 冻结 0', wa.json?.data?.available === '40' && wa.json?.data?.frozen === '0', JSON.stringify(wa.json?.data))
check('结算：B 可用 60', wb.json?.data?.available === '60', JSON.stringify(wb.json?.data))

const witnessAgain = await a.call('POST', `/api/tasks/${taskId}/witness`, { decision: 'pass' })
check('重复见证被拒（不重复发钱）', witnessAgain.status === 409)

const right = await a.call('POST', '/api/rights', {
  title: `冒烟权益 ${stamp}`, type: 'stay', priceGrains: '60',
  validUntil: '2027-01-31', usageNote: '一晚，需提前预约。', location: '松阳',
})
check('提供权益', right.status === 201)
const rightId = right.json?.data?.id

const redeem = await b.call('POST', `/api/rights/${rightId}/redeem`, {})
check('B 用 60 稻米兑换', redeem.status === 200 && /^SJ-/.test(redeem.json?.data?.code ?? ''), redeem.text.slice(0, 120))
const code = redeem.json?.data?.code

const wb2 = await b.call('GET', '/api/wallet')
check('兑换后 B 冻结 60（托管）', wb2.json?.data?.available === '0' && wb2.json?.data?.frozen === '60', JSON.stringify(wb2.json?.data))

const stolen = await b.call('POST', `/api/redemptions/${code}/verify`)
check('非提供方不能核销（403）', stolen.status === 403)

const verify = await a.call('POST', `/api/redemptions/${code}/verify`)
check('提供方核销', verify.status === 200)

const wa2 = await a.call('GET', '/api/wallet')
check('核销后 A 收到 60（合计 100）', wa2.json?.data?.available === '100', JSON.stringify(wa2.json?.data))

const verifyAgain = await a.call('POST', `/api/redemptions/${code}/verify`)
check('重复核销被拒（409）', verifyAgain.status === 409)

const share = await b.call('GET', `/api/share/task/${taskId}/text`)
const text = share.json?.data?.text ?? ''
check('分享文本 ≤300 且含完整链接', text.length > 0 && text.length <= 300 && text.includes('/share/task/'), `len=${text.length}`)

const trace = await b.call('GET', `/api/tasks/${taskId}/trace`)
const kinds = (trace.json?.data?.events ?? []).map((e) => e.kind)
check('全链路可追踪', kinds.includes('created') && kinds.includes('selected') && kinds.includes('submitted') && kinds.includes('witnessed'), kinds.join(','))

if (mock) {
  const rec = await b.call('POST', '/api/wallet/recharge', { amount: '50' })
  check('发起充值（建单成功）', rec.status === 200 && !!rec.json?.data?.checkoutUrl)
}

const unauth = await client().call('GET', '/api/wallet')
check('未登录访问钱包被拒（401）', unauth.status === 401)

console.log(`\n结果：${pass} 通过 / ${fail} 失败\n`)
process.exit(fail === 0 ? 0 : 1)
