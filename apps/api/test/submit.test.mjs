import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, cpSync, symlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '..')
const temp = mkdtempSync(join(process.env.TMPDIR, 'sj-submit-'))
const isolated = join(temp, 'apps', 'api')
cpSync(join(root, 'src'), join(isolated, 'src'), { recursive: true })
cpSync(join(root, 'package.json'), join(isolated, 'package.json'))
symlinkSync(join(root, 'node_modules'), join(isolated, 'node_modules'), 'dir')
symlinkSync(resolve(root, '../../packages'), join(temp, 'packages'), 'dir')
process.env.RICE_MOCK = '1'
const load = (file) => import(pathToFileURL(join(isolated, 'src', file)).href)
const { db, nowIso, uid } = await load('db.ts')
const { createSession } = await load('session.ts')
const { taskRoutes } = await load('routes/tasks.ts')
const { default: Fastify } = await import('fastify')

const app = Fastify()
await app.register(taskRoutes)
await app.ready()

const stamp = nowIso()
for (const id of ['pub', 'w1']) {
  db.prepare('INSERT INTO users (id,handle,nickname,created_at) VALUES (?,?,?,?)').run(id, id, id, stamp)
}
const photo = '/uploads/qa-submit.jpg'
db.prepare('INSERT INTO uploads (id,user_id,url,sha256,size,mime,created_at) VALUES (?,?,?,?,?,?,?)')
  .run(uid('up'), 'w1', photo, 'abc', 1, 'image/jpeg', stamp)
const auth = (id) => ({ authorization: `Bearer ${createSession(id)}` })
const payload = { note: '早餐已经送到门口，照片是交付现场。', photos: [photo] }

test('重复点提交：第二次返回已提交，不重复落库', async () => {
  const created = await app.inject({
    method: 'POST', url: '/api/tasks', headers: auth('pub'),
    payload: { title: '买早饭', description: '帮忙买一份早饭送到古城门口的客栈前台。', rewardGrains: 10, lng: 100.164, lat: 25.693, area: '大理' },
  })
  assert.equal(created.statusCode, 201, created.body)
  const id = created.json().data.id
  assert.equal((await app.inject({ method: 'POST', url: `/api/tasks/${id}/claim`, headers: auth('w1') })).statusCode, 200)

  const first = await app.inject({ method: 'POST', url: `/api/tasks/${id}/submit`, headers: auth('w1'), payload })
  assert.equal(first.statusCode, 200, first.body)
  assert.equal(first.json().data.latestSubmission.seq, 1)

  const second = await app.inject({ method: 'POST', url: `/api/tasks/${id}/submit`, headers: auth('w1'), payload })
  assert.equal(second.statusCode, 200, second.body)
  assert.equal(second.json().data.already, true)
  const count = db.prepare('SELECT COUNT(*) AS n FROM submissions WHERE task_id=?').get(id).n
  assert.equal(count, 1, '同一个人重复点提交只保留一条成果')
  const view = (await app.inject({ method: 'GET', url: `/api/tasks/${id}`, headers: auth('w1') })).json().data
  assert.equal(view.canSubmit, false)
  assert.equal(view.mySubmission.seq, 1)
})

test('老任务只有 accepted_by 没有 task_workers 行也能提交', async () => {
  const id = uid('task')
  db.prepare(`INSERT INTO tasks (id,publisher_id,title,description,skills_json,reward_grains,kind,slots,accepted_by,accepted_at,status,created_at,updated_at)
    VALUES (?,?,?,?, '[]', 5, 'task', 1, ?, ?, 'in_progress', ?, ?)`)
    .run(id, 'pub', '老任务补交', '历史任务没有参与者表，也要能交成果。', 'w1', stamp, stamp, stamp)
  const first = await app.inject({ method: 'POST', url: `/api/tasks/${id}/submit`, headers: auth('w1'), payload })
  assert.equal(first.statusCode, 200, first.body)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM task_workers WHERE task_id=?').get(id).n, 1)
  const second = await app.inject({ method: 'POST', url: `/api/tasks/${id}/submit`, headers: auth('w1'), payload })
  assert.equal(second.statusCode, 200, second.body)
  assert.equal(second.json().data.already, true)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM submissions WHERE task_id=?').get(id).n, 1)
})

test('被驳回后可以重新提交', async () => {
  const created = await app.inject({
    method: 'POST', url: '/api/tasks', headers: auth('pub'),
    payload: { title: '修院门', description: '院门合页松了，帮忙重新固定并上油。', rewardGrains: 8, lng: 100.164, lat: 25.693, area: '大理' },
  })
  const id = created.json().data.id
  assert.equal((await app.inject({ method: 'POST', url: `/api/tasks/${id}/claim`, headers: auth('w1') })).statusCode, 200)
  assert.equal((await app.inject({ method: 'POST', url: `/api/tasks/${id}/submit`, headers: auth('w1'), payload })).statusCode, 200)
  const rejected = await app.inject({ method: 'POST', url: `/api/tasks/${id}/witness`, headers: auth('pub'), payload: { decision: 'reject', reason: '照片看不清合页位置' } })
  assert.equal(rejected.statusCode, 200, rejected.body)
  const again = await app.inject({ method: 'POST', url: `/api/tasks/${id}/submit`, headers: auth('w1'), payload: { note: '重新拍了两张，合页已固定并上油。', photos: [photo] } })
  assert.equal(again.statusCode, 200, again.body)
  const count = db.prepare('SELECT COUNT(*) AS n FROM submissions WHERE task_id=?').get(id).n
  assert.equal(count, 2, '驳回后允许再交一次')
})
