import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, cpSync, symlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

// 与 task-witness 相同：把真实模块复制到隔离目录，避免碰正式库
const root = resolve(import.meta.dirname, '..')
const temp = mkdtempSync(join(process.env.TMPDIR, 'sj-multi-'))
const isolated = join(temp, 'apps', 'api')
cpSync(join(root, 'src'), join(isolated, 'src'), { recursive: true })
cpSync(join(root, 'package.json'), join(isolated, 'package.json'))
symlinkSync(join(root, 'node_modules'), join(isolated, 'node_modules'), 'dir')
symlinkSync(resolve(root, '../../packages'), join(temp, 'packages'), 'dir')
process.env.AGENT_KEY = 'test-agent-key'
process.env.RICE_MOCK = '1'
const load = (file) => import(pathToFileURL(join(isolated, 'src', file)).href)
const { db, nowIso } = await load('db.ts')
const { createSession } = await load('session.ts')
const { taskRoutes } = await load('routes/tasks.ts')
const { activityRoutes } = await load('routes/activities.ts')
const { settlePayment } = await load('routes/payments.ts')
const { mockSettle } = await load('rice.ts')
const { default: Fastify } = await import('fastify')

const app = Fastify()
await app.register(taskRoutes)
await app.register(activityRoutes)
await app.ready()

const stamp = nowIso()
for (const [id, handle] of [['pub', 'pub'], ['w1', 'w1'], ['w2', 'w2'], ['w3', 'w3'], ['w4', 'w4']]) {
  db.prepare('INSERT INTO users (id,handle,nickname,created_at) VALUES (?,?,?,?)').run(id, handle, handle, stamp)
}
const tok = (id) => createSession(id)
const auth = (id) => ({ authorization: `Bearer ${tok(id)}` })
const photo = ['/uploads/qa-photo.jpg']

async function createTask(slots, reward) {
  const res = await app.inject({
    method: 'POST', url: '/api/tasks', headers: auth('pub'),
    payload: {
      title: '多人搬运', description: '一起把院子里的木料搬到后院，需要几个人配合。',
      rewardGrains: reward, slots, lng: 100.164, lat: 25.693, area: '大理',
    },
  })
  assert.equal(res.statusCode, 201, res.body)
  return res.json().data.id
}

test('多人任务：名额未满可继续加入，满员后赏金锁定并平均分配', async () => {
  const id = await createTask(3, '10')
  const join = (who) => app.inject({ method: 'POST', url: `/api/tasks/${id}/claim`, headers: auth(who) })
  assert.equal((await join('w1')).statusCode, 200)
  assert.equal((await join('w1')).statusCode, 409, '同一个人不能重复加入')
  assert.equal((await join('w2')).statusCode, 200)

  let view = (await app.inject({ method: 'GET', url: `/api/tasks/${id}`, headers: auth('w3') })).json().data
  assert.equal(view.status, 'open')
  assert.equal(view.joined, 2)
  assert.equal(view.slots, 3)
  assert.equal(view.canClaim, true)
  assert.equal(view.perShare, null)

  assert.equal((await join('w3')).statusCode, 200)
  assert.equal((await join('w4')).statusCode, 409, '满员后不能再加入')

  view = (await app.inject({ method: 'GET', url: `/api/tasks/${id}`, headers: auth('pub') })).json().data
  assert.equal(view.status, 'in_progress')
  assert.deepEqual(view.workers.map((w) => w.share), ['4', '3', '3'])
  assert.equal(view.canClaim, false)

  const submit = (who) => app.inject({
    method: 'POST', url: `/api/tasks/${id}/submit`, headers: auth(who),
    payload: { note: `${who} 已经把木料搬到后院`, photos: photo },
  })
  assert.equal((await submit('w4')).statusCode, 403, '没加入的人不能提交')
  assert.equal((await submit('w1')).statusCode, 200)
  assert.equal((await app.inject({ method: 'GET', url: `/api/tasks/${id}`, headers: auth('pub') })).json().data.status, 'in_progress')
  assert.equal((await submit('w2')).statusCode, 200)
  const dup = await submit('w1')
  assert.equal(dup.statusCode, 200, '重复提交不报错，直接返回已提交')
  assert.equal(dup.json().data.already, true)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM submissions WHERE task_id=? AND user_id=?').get(id, 'w1').n, 1)
  assert.equal((await submit('w3')).statusCode, 200)
  assert.equal((await app.inject({ method: 'GET', url: `/api/tasks/${id}`, headers: auth('pub') })).json().data.status, 'submitted')

  const witness = await app.inject({ method: 'POST', url: `/api/tasks/${id}/witness`, headers: auth('pub'), payload: { decision: 'pass' } })
  assert.equal(witness.statusCode, 200, witness.body)
  const data = witness.json().data
  assert.equal(data.status, 'awaiting_payment')
  assert.equal(data.checkouts.length, 3)
  assert.deepEqual(data.checkouts.map((c) => [c.nickname, c.amount]), [['w1', '4'], ['w2', '3'], ['w3', '3']])
  assert.ok(data.checkouts.every((c) => c.checkoutUrl), 'mock 收银台应给出付款链接')

  const payments = db.prepare(`SELECT * FROM payments WHERE kind='task' AND user_id='pub' ORDER BY created_at, rowid`).all()
  assert.equal(payments.length, 3)
  for (const pay of payments) mockSettle(pay.rice_payment_id)
  assert.equal((await settlePayment(payments[0].id, 'pub')).state, 'paid')
  assert.equal((await app.inject({ method: 'GET', url: `/api/tasks/${id}`, headers: auth('pub') })).json().data.status, 'awaiting_payment')
  assert.equal((await settlePayment(payments[1].id, 'pub')).state, 'paid')
  const done = (await settlePayment(payments[2].id, 'pub')).state
  assert.equal(done, 'paid')

  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(id)
  assert.equal(task.status, 'completed')
  const recs = db.prepare(`SELECT user_id, amount, role FROM records WHERE ref_type='task' AND ref_id=? ORDER BY user_id`).all(id)
    .map((r) => ({ user_id: r.user_id, amount: r.amount, role: r.role }))
  assert.deepEqual(recs, [
    { user_id: 'pub', amount: '10', role: 'paid' },
    { user_id: 'w1', amount: '4', role: 'earned' },
    { user_id: 'w2', amount: '3', role: 'earned' },
    { user_id: 'w3', amount: '3', role: 'earned' },
  ])
})

test('退出会让份额重新锁定；整除不尽的余数给先接的人', async () => {
  const id = await createTask(2, '9')
  const join = (who) => app.inject({ method: 'POST', url: `/api/tasks/${id}/claim`, headers: auth(who) })
  assert.equal((await join('w1')).statusCode, 200)
  assert.equal((await app.inject({ method: 'POST', url: `/api/tasks/${id}/abandon`, headers: auth('w1') })).statusCode, 200)
  assert.equal((await join('w2')).statusCode, 200)
  assert.equal((await join('w3')).statusCode, 200)
  const view = (await app.inject({ method: 'GET', url: `/api/tasks/${id}`, headers: auth('pub') })).json().data
  assert.equal(view.status, 'in_progress')
  assert.deepEqual(view.workers.map((w) => w.share), ['5', '4'])
})


test('发布任务/活动支持多张照片，外链会被丢弃，第一张作封面', async () => {
  const stamp = nowIso()
  for (const [i, url] of ['/uploads/p1.jpg', '/uploads/p2.jpg'].entries()) {
    db.prepare('INSERT INTO uploads (id,user_id,url,sha256,size,mime,created_at) VALUES (?,?,?,?,?,?,?)')
      .run(`up${i}`, 'pub', url, 'hash', 1024, 'image/jpeg', stamp)
  }
  const res = await app.inject({
    method: 'POST', url: '/api/tasks', headers: auth('pub'),
    payload: {
      title: '带照片的任务', description: '这次发布要带两张真实的照片。', rewardGrains: 12,
      lng: 100.164, lat: 25.693, area: '大理',
      photos: ['/uploads/p1.jpg', 'https://evil.example/x.jpg', '/uploads/nope.jpg', '/uploads/p2.jpg', '/uploads/p1.jpg'],
    },
  })
  assert.equal(res.statusCode, 201, res.body)
  const task = res.json().data
  assert.deepEqual(task.photos, ['/uploads/p1.jpg', '/uploads/p2.jpg'])
  assert.equal(task.coverUrl, '/uploads/p1.jpg')

  const start = new Date(Date.now() + 3600_000).toISOString()
  const end = new Date(Date.now() + 7200_000).toISOString()
  const act = await app.inject({
    method: 'POST', url: '/api/activities', headers: auth('pub'),
    payload: { title: '带照片的活动', description: '一起上山捡菌子，记得穿长裤。', startAt: start, endAt: end, location: '苍山脚', lng: 100.13, lat: 25.7, photos: ['/uploads/p2.jpg'] },
  })
  assert.equal(act.statusCode, 201, act.body)
  assert.deepEqual(act.json().data.photos, ['/uploads/p2.jpg'])
})
