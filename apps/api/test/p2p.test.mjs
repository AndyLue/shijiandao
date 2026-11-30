import { test } from 'node:test'
import assert from 'node:assert/strict'
import Fastify from 'fastify'

process.env.NODE_ENV = 'test'
process.env.SJ_DB_PATH = ':memory:'
process.env.RICE_MOCK = '1'
process.env.RICE_PAYEE_ACCOUNT_ID = 'wallet_test'
process.env.RICE_POINT_ID = 'point_test'
process.env.AGENT_KEY = 'test-agent-key'

const { paymentRoutes, settlePayment } = await import('../src/routes/payments.ts')
const { mockSettle } = await import('../src/rice.ts')
const { db } = await import('../src/db.ts')
const { createSession } = await import('../src/session.ts')

test('扫码付款：收款人本人收款，付款人和收款人各自看到流水方向', async () => {
  const app = Fastify()
  await app.register(paymentRoutes)
  const stamp = new Date().toISOString()
  db.prepare('INSERT INTO users (id, handle, nickname, created_at) VALUES (?, ?, ?, ?)').run('payer', 'payer', '付款人', stamp)
  db.prepare('INSERT INTO users (id, handle, nickname, created_at) VALUES (?, ?, ?, ?)').run('payee', 'payee', '收款人', stamp)
  db.prepare(`UPDATE users SET payee_app_id='app_test', payee_credential='credential_test_long_enough',
    payee_wallet_id='wallet_test', payee_point_id='point_test' WHERE id='payee'`).run()
  const payer = createSession('payer')
  const payee = createSession('payee')
  const call = (method, url, token, payload) => app.inject({
    method, url, headers: token ? { authorization: `Bearer ${token}` } : {}, payload,
  })

  assert.equal((await call('GET', '/api/pay/payee')).json().data.payeeReady, true)
  assert.equal((await call('POST', '/api/pay/payee', payer, { amount: '0' })).statusCode, 422)
  assert.equal((await call('POST', '/api/pay/payee', payer, { amount: '1.5' })).statusCode, 422)
  assert.equal((await call('POST', '/api/pay/payee', payee, { amount: '1' })).statusCode, 403)

  const created = await call('POST', '/api/pay/payee', payer, { amount: '7', note: '扫码测试' })
  assert.equal(created.statusCode, 200, created.body)
  const data = created.json().data
  assert.equal(data.amount, '7')
  assert.match(data.checkoutUrl, /^\/mock-checkout\//)

  const riceId = data.checkoutUrl.split('/').pop()
  mockSettle(riceId)
  assert.equal((await settlePayment(data.paymentId, 'payer')).state, 'paid')
  assert.equal((await settlePayment(data.paymentId, 'payer')).state, 'paid')

  const outgoing = (await call('GET', '/api/payments', payer)).json().data[0]
  assert.equal(outgoing.kind, 'p2p')
  assert.equal(outgoing.direction, 'out')
  assert.equal(outgoing.status, 'paid')
  assert.equal(outgoing.counterparty.handle, 'payee')

  const incoming = (await call('GET', '/api/payments', payee)).json().data[0]
  assert.equal(incoming.kind, 'p2p')
  assert.equal(incoming.direction, 'in')
  assert.equal(incoming.amount, '7')
  assert.equal(incoming.counterparty.handle, 'payer')

  await app.close()
})

test('扫码付款真实协议：用收款人凭证建单，回跳核对收款钱包后落 paid', async () => {
  const { config } = await import('../src/config.ts')
  const app = Fastify()
  await app.register(paymentRoutes)
  const stamp = new Date().toISOString()
  db.prepare('INSERT INTO users (id, handle, nickname, created_at) VALUES (?, ?, ?, ?)').run('payer2', 'payer2', '付款人2', stamp)
  db.prepare('INSERT INTO users (id, handle, nickname, created_at) VALUES (?, ?, ?, ?)').run('payee2', 'payee2', '收款人2', stamp)
  db.prepare(`UPDATE users SET payee_app_id='app2', payee_credential='credential_payee2_long_enough',
    payee_wallet_id='wallet2', payee_point_id='point2' WHERE id='payee2'`).run()
  const payer = createSession('payer2')
  const old = { fetch: globalThis.fetch, mock: config.rice.mock, point: config.rice.pointId, wallet: config.rice.payeeAccountId }
  config.rice.mock = false
  config.rice.pointId = 'point2'
  config.rice.payeeAccountId = 'platform-wallet-must-not-be-used'
  let riceId = 'rice-p2p-1'
  let externalId = ''
  try {
    globalThis.fetch = async (_url, init) => {
      const body = init?.body ? JSON.parse(String(init.body)) : null
      if (init?.method === 'POST') {
        assert.equal(body.amount, '9')
        externalId = body.external_order_id
        return new Response(JSON.stringify({ data: {
          id: riceId, external_order_id: body.external_order_id, status: 'pending', amount: '9',
          point_id: 'point2', checkout_url: 'https://xjdao.net/point-checkout/fake',
        } }), { status: 201 })
      }
      return new Response(JSON.stringify({ data: {
        id: riceId, external_order_id: externalId, status: 'succeeded', amount: '9',
        point_id: 'point2', transaction_id: 'txn-p2p-1',
      } }), { status: 200 })
    }
    const created = await app.inject({ method: 'POST', url: '/api/pay/payee2', headers: { authorization: `Bearer ${payer}` }, payload: { amount: '9' } })
    assert.equal(created.statusCode, 200, created.body)
    const data = created.json().data
    assert.equal(data.checkoutUrl, 'https://xjdao.net/point-checkout/fake')
    // 回放时用真实结算路径；上游查单返回 succeeded。
    const settled = await settlePayment(data.paymentId, 'payer2')
    assert.equal(settled.state, 'paid')
    assert.equal(db.prepare('SELECT status FROM payments WHERE id=?').get(data.paymentId).status, 'paid')
  } finally {
    globalThis.fetch = old.fetch; config.rice.mock = old.mock; config.rice.pointId = old.point; config.rice.payeeAccountId = old.wallet
    await app.close()
  }
})
