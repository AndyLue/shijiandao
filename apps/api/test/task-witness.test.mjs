import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, cpSync, symlinkSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

// db.ts uses a fixed path relative to src, so copy the real modules into an isolated workspace.
const root = resolve(import.meta.dirname, '..')
const temp = mkdtempSync(join(process.env.TMPDIR, 'sj-witness-'))
const isolated = join(temp, 'apps', 'api')
cpSync(join(root, 'src'), join(isolated, 'src'), { recursive: true })
cpSync(join(root, 'package.json'), join(isolated, 'package.json'))
symlinkSync(join(root, 'node_modules'), join(isolated, 'node_modules'), 'dir')
symlinkSync(resolve(root, '../../packages'), join(temp, 'packages'), 'dir')
process.env.AGENT_KEY = 'test-agent-key'
process.env.RICE_MOCK = '1'
const load = (file) => import(pathToFileURL(join(isolated, 'src', file)).href)
const { db, nowIso } = await load('db.ts')
const { config } = await load('config.ts')
const { createSession } = await load('session.ts')
const { taskRoutes } = await load('routes/tasks.ts')
const { agentRoutes } = await load('routes/agent.ts')
const { settlePayment } = await load('routes/payments.ts')
const { mockSettle } = await load('rice.ts')
const { default: Fastify } = await import('fastify')
const app = Fastify()
await app.register(taskRoutes)
await app.register(agentRoutes)
await app.ready()
const stamp = nowIso()
db.prepare('INSERT INTO users (id,handle,nickname,created_at) VALUES (?,?,?,?)').run('pub', 'pub', '发布者', stamp)
db.prepare('INSERT INTO users (id,handle,nickname,created_at) VALUES (?,?,?,?)').run('worker', 'worker', '接单人', stamp)
const token = createSession('pub')
function fixture(id) {
  db.prepare(`INSERT INTO tasks (id,publisher_id,title,description,reward_grains,kind,status,accepted_by,created_at,updated_at) VALUES (?, 'pub','任务标题','任务说明','30','task','submitted','worker',?,?)`).run(id, stamp, stamp)
  db.prepare(`INSERT INTO submissions (id,task_id,user_id,note,photos_json,seq,created_at) VALUES (?,?,'worker','真实但可能隐私的成果说明','[]',1,?)`).run('sub-'+id,id,stamp)
}
function records(id) { return db.prepare(`SELECT * FROM records WHERE ref_type='task' AND ref_id=? ORDER BY user_id`).all(id) }

test('Web witness records acceptance before any payment and settlement reuses records', async () => {
  fixture('web')
  const result = await app.inject({method:'POST',url:'/api/tasks/web/witness',headers:{authorization:`Bearer ${token}`},payload:{decision:'pass'}})
  assert.equal(result.statusCode, 200, result.body)
  const before = records('web')
  assert.equal(before.length,2)
  assert.ok(before.every(r => r.amount == null && r.role == null))
  assert.ok(before.every(r => !/收下|付了|付出/.test(r.note)))
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get('web')
  const payment = db.prepare('SELECT * FROM payments WHERE id=?').get(task.payment_id)
  assert.equal(payment.status, 'pending')
  mockSettle(payment.rice_payment_id)
  assert.equal((await settlePayment(payment.id,'pub')).state,'paid')
  assert.equal((await settlePayment(payment.id,'pub')).state,'paid')
  const after = records('web')
  assert.deepEqual(after.map(r=>r.id),before.map(r=>r.id))
  assert.deepEqual(after.map(r=>[r.user_id,r.role,r.amount]),[['pub','paid','30'],['worker','earned','30']])
  for (const r of after) assert.equal(r.hash, createHash('sha256').update(`${r.created_at}\n\n${r.note}`).digest('hex'))
})

test('agent enforces explicit pass, refuses repeats, never exposes submission', async () => {
  fixture('agent')
  const call = (decision) => app.inject({method:'POST',url:'/api/agent/witness',headers:{'x-agent-key':'test-agent-key'},payload:{handle:'pub',taskId:'agent',decision}})
  assert.equal((await call('maybe')).statusCode,422)
  assert.equal(records('agent').length,0)
  assert.equal((await call('pass')).statusCode,200)
  assert.equal((await call('pass')).statusCode,409)
  const r = records('agent')
  assert.equal(r.length,2)
  assert.ok(r.every(x => !x.note.includes('真实但可能隐私') && x.photos_json === '[]' && x.amount === null && x.role === null))
})

test('missing credential and upstream timeout do not undo acceptance; retry uses same payment', async () => {
  fixture('missing')
  config.rice.mock = false
  const originalFetch = globalThis.fetch
  const originalPoint = config.rice.pointId
  config.rice.pointId = 'test-point'
  db.prepare(`UPDATE users SET payee_wallet_id='test-wallet', payee_point_id='test-point' WHERE id='worker'`).run()
  let calls = 0
  globalThis.fetch = async () => { calls++; throw new Error('offline') }
  try {
    const res = await app.inject({method:'POST',url:'/api/agent/witness',headers:{'x-agent-key':'test-agent-key'},payload:{handle:'pub',taskId:'missing',decision:'pass'}})
    assert.equal(res.statusCode,200)
    assert.equal(res.json().data.paymentError,'PAYEE_NOT_BOUND')
    assert.equal(calls,0)
    const task = db.prepare('SELECT * FROM tasks WHERE id=?').get('missing')
    assert.equal(task.status,'awaiting_payment')
    assert.equal(records('missing').length,2)
    db.prepare(`UPDATE users SET payee_credential='test-credential' WHERE id='worker'`).run()
    const retry = await app.inject({method:'POST',url:'/api/tasks/missing/pay',headers:{authorization:`Bearer ${token}`}})
    assert.equal(retry.statusCode,502)
    assert.equal(calls,1)
    assert.equal(db.prepare('SELECT payment_id FROM tasks WHERE id=?').get('missing').payment_id,task.payment_id)
    assert.equal(db.prepare('SELECT status FROM payments WHERE id=?').get(task.payment_id).status,'pending')
    assert.equal(records('missing').length,2)
    db.prepare(`UPDATE users SET payee_credential='different-credential' WHERE id='worker'`).run()
    const blocked = await app.inject({method:'POST',url:'/api/agent/pay',headers:{'x-agent-key':'test-agent-key'},payload:{handle:'pub',taskId:'missing'}})
    assert.equal(blocked.json().error.code,'PAYEE_CHANGED')
    assert.equal(calls,1)
    db.prepare(`UPDATE users SET payee_credential='test-credential' WHERE id='worker'`).run()
    globalThis.fetch = async (_url, opts) => {
      const order = JSON.parse(opts.body)
      assert.equal(order.external_order_id, task.payment_id)
      return new Response(JSON.stringify({data:{id:'fake-intent',external_order_id:order.external_order_id,amount:order.amount,status:'pending',point_id:'test-point',payee_account_id:'test-wallet',checkout_url:'https://xjdao.net/point-checkout/fake'}}),{status:200})
    }
    const success = await app.inject({method:'POST',url:'/api/agent/pay',headers:{'x-agent-key':'test-agent-key'},payload:{handle:'pub',taskId:'missing'}})
    assert.equal(success.statusCode,200,success.body)
    assert.equal(db.prepare('SELECT COUNT(*) n FROM payments WHERE json_extract(payload_json,\'$.taskId\')=?').get('missing').n,1)
  } finally { config.rice.mock = true; config.rice.pointId = originalPoint; globalThis.fetch = originalFetch }
})

test('upstream failure during Web approval leaves accepted records and retryable payment', async () => {
  fixture('upstream-failure')
  config.rice.mock = false
  const originalPoint = config.rice.pointId
  config.rice.pointId = 'test-point'
  db.prepare(`UPDATE users SET payee_credential='test-credential', payee_wallet_id='test-wallet', payee_point_id='test-point' WHERE id='worker'`).run()
  const fetchBefore = globalThis.fetch
  globalThis.fetch = async () => { throw new Error('network failure') }
  try {
    const res = await app.inject({method:'POST',url:'/api/tasks/upstream-failure/witness',headers:{authorization:`Bearer ${token}`},payload:{decision:'pass'}})
    assert.equal(res.statusCode,200)
    assert.equal(res.json().data.paymentError,'RICE_UPSTREAM_ERROR')
    assert.equal(res.json().data.checkoutUrl,null)
    assert.equal(records('upstream-failure').length,2)
    const task = db.prepare('SELECT * FROM tasks WHERE id=?').get('upstream-failure')
    assert.equal(task.status,'awaiting_payment')
    assert.equal(db.prepare('SELECT status FROM payments WHERE id=?').get(task.payment_id).status,'pending')
  } finally { globalThis.fetch = fetchBefore; config.rice.pointId = originalPoint; config.rice.mock = true }
})

test('concurrent and unauthorized approvals cannot create duplicates', async () => {
  fixture('race')
  const workerToken = createSession('worker')
  const call = (t) => app.inject({method:'POST',url:'/api/tasks/race/witness',headers:{authorization:`Bearer ${t}`},payload:{decision:'pass'}})
  assert.equal((await call(workerToken)).statusCode,403)
  const result = await Promise.all([call(token), call(token)])
  assert.deepEqual(result.map(r=>r.statusCode).sort(),[200,409])
  assert.equal(records('race').length,2)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM payments WHERE json_extract(payload_json,\'$.taskId\')=?').get('race').n,1)
})

test('mismatched upstream amount must not record receipt', async () => {
  fixture('mismatch')
  const result = await app.inject({method:'POST',url:'/api/tasks/mismatch/witness',headers:{authorization:`Bearer ${token}`},payload:{decision:'pass'}})
  assert.equal(result.statusCode,200)
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get('mismatch')
  const pay = db.prepare('SELECT * FROM payments WHERE id=?').get(task.payment_id)
  mockSettle(pay.rice_payment_id)
  db.prepare('UPDATE mock_payments SET amount=? WHERE id=?').run('31',pay.rice_payment_id)
  assert.equal((await settlePayment(pay.id,'pub')).state,'mismatch:amount')
  assert.equal(db.prepare('SELECT status FROM payments WHERE id=?').get(pay.id).status,'pending')
  assert.ok(records('mismatch').every(r=>r.amount === null && r.role === null))
})

test('record insertion failure rolls back acceptance and payment together', async () => {
  fixture('rollback')
  db.exec(`CREATE TRIGGER fail_witness_record BEFORE INSERT ON records WHEN NEW.ref_id='rollback' BEGIN SELECT RAISE(ABORT,'test failure'); END`)
  try {
    const res = await app.inject({method:'POST',url:'/api/tasks/rollback/witness',headers:{authorization:`Bearer ${token}`},payload:{decision:'pass'}})
    assert.equal(res.statusCode,500)
    assert.equal(db.prepare('SELECT status FROM tasks WHERE id=?').get('rollback').status,'submitted')
    assert.equal(db.prepare('SELECT COUNT(*) n FROM payments WHERE json_extract(payload_json,\'$.taskId\')=?').get('rollback').n,0)
    assert.equal(records('rollback').length,0)
  } finally { db.exec('DROP TRIGGER fail_witness_record') }
})

test('legacy payment with unknown credential never recreates an existing upstream order', async () => {
  fixture('legacy')
  const { acceptTask, taskCheckout } = await load('routes/payments.ts')
  const id = acceptTask('legacy', 'pub')
  db.prepare(`UPDATE payments SET payload_json=?, rice_payment_id='original-id' WHERE id=?`).run(JSON.stringify({taskId:'legacy'}), id)
  let calls = 0
  const previous = globalThis.fetch
  config.rice.mock = false
  db.prepare(`UPDATE users SET payee_credential='test-credential' WHERE id='worker'`).run()
  globalThis.fetch = async () => { calls++; throw new Error('must not call upstream') }
  try {
    await assert.rejects(taskCheckout(id), e => e.code === 'MANUAL_REVIEW')
    assert.equal((await settlePayment(id, 'pub')).state, 'manual_review')
    assert.equal(calls, 0)
    assert.equal(db.prepare('SELECT rice_payment_id FROM payments WHERE id=?').get(id).rice_payment_id, 'original-id')
  } finally { globalThis.fetch = previous; config.rice.mock = true }
})

test('agent key alone cannot read private activity records by claiming a handle', async () => {
  const { createRecord } = await load('routes/records.ts')
  createRecord({userId:'worker', note:'活动私人内容', source:'activity_private'})
  const response = await app.inject({method:'GET',url:'/api/agent/chain?handle=worker',headers:{'x-agent-key':'test-agent-key'}})
  assert.equal(response.statusCode,200)
  assert.ok(!response.body.includes('活动私人内容'))
})

test('closed upstream orders never return checkout or replace the original ID', async () => {
  const { acceptTask, taskCheckout } = await load('routes/payments.ts')
  for (const status of ['expired', 'canceled', 'succeeded', 'unknown']) {
    const id = `terminal-${status}`
    fixture(id)
    const pid = acceptTask(id, 'pub')
    await taskCheckout(pid)
    const row = db.prepare('SELECT * FROM payments WHERE id=?').get(pid)
    db.prepare('UPDATE mock_payments SET status=? WHERE id=?').run(status, row.rice_payment_id)
    await assert.rejects(taskCheckout(pid), e => ['PAYMENT_CLOSED','ALREADY_PAID','MANUAL_REVIEW'].includes(e.code))
    assert.equal(db.prepare('SELECT rice_payment_id FROM payments WHERE id=?').get(pid).rice_payment_id,row.rice_payment_id)
  }
})

test('reconciliation reaches paid orders behind twenty unresolvable attempts', async () => {
  const { acceptTask, taskCheckout, paymentReconciler } = await load('routes/payments.ts')
  for (let i=0;i<25;i++) {
    const pid = `stuck-${i}`
    db.prepare(`INSERT INTO payments (id,user_id,kind,amount,payload_json,external_order_id,rice_payment_id,status,expires_at,created_at) VALUES (?,'pub','task','30','{}',?,?,'pending',?,?)`).run(pid,pid,`bad-${i}`,stamp,stamp)
  }
  fixture('fair-paid')
  const id = acceptTask('fair-paid','pub')
  await taskCheckout(id)
  mockSettle(db.prepare('SELECT rice_payment_id FROM payments WHERE id=?').get(id).rice_payment_id)
  const reconcile = paymentReconciler()
  for (let i=0;i<10;i++) await reconcile()
  assert.equal(db.prepare('SELECT status FROM payments WHERE id=?').get(id).status,'paid')
})

test('reject event rollback and concurrent reject/pass preserve one decision', async () => {
  fixture('reject-rollback')
  db.exec(`CREATE TRIGGER reject_event_error BEFORE INSERT ON task_events WHEN NEW.task_id='reject-rollback' AND NEW.kind='rejected' BEGIN SELECT RAISE(ABORT,'failure'); END`)
  const web = (id, decision) => app.inject({method:'POST',url:`/api/tasks/${id}/witness`,headers:{authorization:`Bearer ${token}`},payload:{decision,reason:'不符合约定'}})
  try {
    assert.equal((await web('reject-rollback','reject')).statusCode,500)
    assert.equal(db.prepare('SELECT status FROM tasks WHERE id=?').get('reject-rollback').status,'submitted')
  } finally { db.exec('DROP TRIGGER reject_event_error') }
  fixture('reject-race')
  const agent = app.inject({method:'POST',url:'/api/agent/witness',headers:{'x-agent-key':'test-agent-key'},payload:{handle:'pub',taskId:'reject-race',decision:'reject',reason:'不符合约定'}})
  const results = await Promise.all([web('reject-race','pass'),agent])
  assert.deepEqual(results.map(r=>r.statusCode).sort(),[200,409])
  const events = db.prepare(`SELECT kind FROM task_events WHERE task_id='reject-race' AND kind IN ('witnessed','rejected')`).all()
  assert.equal(events.length,1)
})

test('real-protocol response keeps terminal ID, rejects wrong optional wallet, allows absent wallet', async () => {
  const { acceptTask, taskCheckout } = await load('routes/payments.ts')
  const previous = {fetch:globalThis.fetch, mock:config.rice.mock, point:config.rice.pointId}
  config.rice.mock = false
  config.rice.pointId = 'test-point'
  db.prepare(`UPDATE users SET payee_credential='test-credential', payee_wallet_id='test-wallet', payee_point_id='test-point' WHERE id='worker'`).run()
  try {
    for (const [name,status,wallet] of [['wrong-wallet','pending','other-wallet'],['expired-create','expired','test-wallet'],['canceled-create','canceled','test-wallet']]) {
      fixture(name)
      const pid = acceptTask(name,'pub')
      globalThis.fetch = async (_url, opts) => new Response(JSON.stringify({data:{id:`rice-${name}`,external_order_id:pid,amount:'30',status,point_id:'test-point',payee_account_id:wallet,checkout_url:'https://xjdao.net/point-checkout/fake'}}),{status:200})
      await assert.rejects(taskCheckout(pid), e => ['MANUAL_REVIEW','PAYMENT_CLOSED'].includes(e.code))
      assert.equal(db.prepare('SELECT rice_payment_id FROM payments WHERE id=?').get(pid).rice_payment_id,`rice-${name}`)
    }
    // payee_account_id 是可选响应字段：缺失时仍用收款人凭证和 point 核对，不能误判 MANUAL_REVIEW。
    fixture('no-wallet')
    const noWallet = acceptTask('no-wallet','pub')
    globalThis.fetch = async (_url, opts) => new Response(JSON.stringify({data:{id:'rice-no-wallet',external_order_id:noWallet,amount:'30',status:'pending',point_id:'test-point',checkout_url:'https://xjdao.net/point-checkout/fake'}}),{status:200})
    const checkout = await taskCheckout(noWallet)
    assert.equal(checkout.checkoutUrl, 'https://xjdao.net/point-checkout/fake')
    assert.equal(db.prepare('SELECT rice_payment_id FROM payments WHERE id=?').get(noWallet).rice_payment_id,'rice-no-wallet')
  } finally { globalThis.fetch=previous.fetch; config.rice.mock=previous.mock; config.rice.pointId=previous.point }
})

test('authenticated owner can see own private activity record', async () => {
  const workerToken = createSession('worker')
  const response = await app.inject({method:'GET',url:'/api/agent/chain?handle=worker',headers:{'x-agent-key':'test-agent-key',authorization:`Bearer ${workerToken}`}})
  assert.ok(response.body.includes('活动私人内容'))
  const other = await app.inject({method:'GET',url:'/api/agent/chain?handle=worker',headers:{'x-agent-key':'test-agent-key',authorization:`Bearer ${token}`}})
  assert.ok(!other.body.includes('活动私人内容'))
})

test('task settlement verifies the payee snapshot, not the platform wallet', async () => {
  const { acceptTask, taskCheckout } = await load('routes/payments.ts')
  const old = {fetch:globalThis.fetch, mock:config.rice.mock, point:config.rice.pointId, wallet:config.rice.payeeAccountId}
  config.rice.mock = false; config.rice.pointId = 'test-point'; config.rice.payeeAccountId = 'unrelated-platform-wallet'
  db.prepare(`UPDATE users SET payee_credential='test-credential', payee_wallet_id='test-wallet', payee_point_id='test-point' WHERE id='worker'`).run()
  fixture('wallet-settle')
  const id = acceptTask('wallet-settle','pub')
  let wallet = 'test-wallet'; let status = 'pending'
  globalThis.fetch = async (_url, opts) => new Response(JSON.stringify({data:{id:'rice-wallet-settle',external_order_id:id,amount:'30',status,point_id:'test-point',payee_account_id:wallet,transaction_id:status==='succeeded'?'txn-wallet-settle':undefined,checkout_url:'https://xjdao.net/point-checkout/fake'}}),{status:200})
  try {
    await taskCheckout(id)
    status='succeeded'; wallet='wrong-wallet'
    assert.equal((await settlePayment(id,'pub')).state,'mismatch:payee')
    wallet='test-wallet'
    assert.equal((await settlePayment(id,'pub')).state,'paid')
  } finally { globalThis.fetch=old.fetch; config.rice.mock=old.mock; config.rice.pointId=old.point; config.rice.payeeAccountId=old.wallet }
})

test.after(async () => { await app.close(); db.close(); rmSync(temp,{recursive:true,force:true}) })
