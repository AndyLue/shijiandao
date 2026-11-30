import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, cpSync, symlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '..')
const temp = mkdtempSync(join(process.env.TMPDIR, 'sj-agent-profile-'))
const isolated = join(temp, 'apps', 'api')
cpSync(join(root, 'src'), join(isolated, 'src'), { recursive: true })
cpSync(join(root, 'package.json'), join(isolated, 'package.json'))
symlinkSync(join(root, 'node_modules'), join(isolated, 'node_modules'), 'dir')
symlinkSync(resolve(root, '../../packages'), join(temp, 'packages'), 'dir')
process.env.AGENT_KEY = 'test-agent-key'
process.env.RICE_MOCK = '1'
const load = (file) => import(pathToFileURL(join(isolated, 'src', file)).href)
const { db, nowIso, uid } = await load('db.ts')
const { agentRoutes } = await load('routes/agent.ts')
const { default: Fastify } = await import('fastify')

const app = Fastify()
await app.register(agentRoutes)
await app.ready()
const stamp = nowIso()
for (const [id, h] of [['u1', 'h1'], ['u2', 'h2']]) {
  db.prepare('INSERT INTO users (id,handle,nickname,area,created_at) VALUES (?,?,?,?,?)').run(id, h, h, '大理', stamp)
}
const post = (url, payload) => app.inject({ method: 'POST', url, headers: { 'x-agent-key': 'test-agent-key' }, payload })
const patch = (url, payload) => app.inject({ method: 'PATCH', url, headers: { 'x-agent-key': 'test-agent-key' }, payload })
const get = (url) => app.inject({ method: 'GET', url, headers: { 'x-agent-key': 'test-agent-key' } })

test('对话改资料：介绍、技能、可服务时间、地区', async () => {
  const res = await patch('/api/agent/profile', {
    handle: 'h1', bio: '在大理做木工，也拍照。', area: '大理古城',
    skills: ['木工', '摄影', '修屋顶'], slots: ['周末上午', '工作日晚'], skillsText: '接小件木作和上门维修。',
  })
  assert.equal(res.statusCode, 200, res.body)
  const me = (await get('/api/agent/me?handle=h1')).json().data
  assert.equal(me.bio, '在大理做木工，也拍照。')
  assert.equal(me.area, '大理古城')
  assert.deepEqual(me.skills, ['木工', '摄影', '修屋顶'])
  assert.deepEqual(me.slots, ['周末上午', '工作日晚'])
  assert.equal(me.skillsText, '接小件木作和上门维修。')
})

test('只改这次提到的字段，别的资料一个不动', async () => {
  const before = (await get('/api/agent/me?handle=h1')).json().data
  const res = await patch('/api/agent/profile', { handle: 'h1', bio: '只换一句介绍，其他都不动。' })
  assert.equal(res.statusCode, 200, res.body)
  const after = (await get('/api/agent/me?handle=h1')).json().data
  assert.equal(after.bio, '只换一句介绍，其他都不动。')
  assert.deepEqual(after.skills, before.skills)
  assert.deepEqual(after.slots, before.slots)
  assert.equal(after.area, before.area)
  assert.equal(after.nickname, before.nickname)
  assert.equal(after.skillsText, before.skillsText)
})

function addActivity(id, organizer, startHours) {
  const start = new Date(Date.now() + startHours * 3600_000)
  db.prepare('INSERT INTO activities (id,organizer_id,title,description,start_at,end_at,location,created_at,photos_json) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(id, organizer, '苍山捡菌子', '一起上山，认菌子。', start.toISOString(), new Date(start.getTime() + 3 * 3600_000).toISOString(), '苍山', stamp, '[]')
  return id
}

test('活动：看列表、报名、取消报名；主办方和已结束不能报', async () => {
  const upcoming = addActivity('act1', 'u2', 48)
  const ended = addActivity('act2', 'u2', -48)
  let list = (await get('/api/agent/activities?handle=h1')).json().data
  const hit = list.find((a) => a.id === upcoming)
  assert.ok(hit)
  assert.equal(hit.joined, false)

  assert.equal((await post('/api/agent/activity/join', { handle: 'h1', activityId: upcoming })).statusCode, 200)
  list = (await get('/api/agent/activities?handle=h1')).json().data
  assert.equal(list.find((a) => a.id === upcoming).joined, true)
  assert.equal((await post('/api/agent/activity/join', { handle: 'h2', activityId: upcoming })).statusCode, 409)
  assert.equal((await post('/api/agent/activity/join', { handle: 'h1', activityId: ended })).statusCode, 409)
  assert.equal((await post('/api/agent/activity/leave', { handle: 'h1', activityId: upcoming })).statusCode, 200)
  assert.equal((await get('/api/agent/activities?handle=h1')).json().data.find((a) => a.id === upcoming).joined, false)
})

test('撤回自己未开始的发布，不能撤回别人的', async () => {
  const id = uid('task')
  db.prepare(`INSERT INTO tasks (id,publisher_id,title,description,skills_json,reward_grains,kind,status,created_at,updated_at)
    VALUES (?,?,?,?, '[]', 5, 'task', 'open', ?, ?)`).run(id, 'u1', '搬木料', '把木料搬到后院。', stamp, stamp)
  assert.equal((await post('/api/agent/cancel', { handle: 'h2', taskId: id })).statusCode, 403)
  const res = await post('/api/agent/cancel', { handle: 'h1', taskId: id })
  assert.equal(res.statusCode, 200, res.body)
  assert.equal(db.prepare('SELECT status FROM tasks WHERE id=?').get(id).status, 'cancelled')
})

test('改商品价格和库存、生成分享链接', async () => {
  const id = uid('goods')
  db.prepare(`INSERT INTO tasks (id,publisher_id,title,description,skills_json,reward_grains,kind,category,stock,status,created_at,updated_at)
    VALUES (?,?,?,?, '[]', 5, 'goods', '物品', 3, 'open', ?, ?)`).run(id, 'u1', '旧木桌', '实木桌，自取。', stamp, stamp)
  const res = await post('/api/agent/goods/update', { handle: 'h1', taskId: id, price: 8, stock: null })
  assert.equal(res.statusCode, 200, res.body)
  const row = db.prepare('SELECT reward_grains, stock FROM tasks WHERE id=?').get(id)
  assert.equal(row.reward_grains, '8')
  assert.equal(row.stock, null)
  const share = (await get(`/api/agent/share?handle=h1&type=goods&id=${id}`)).json().data
  assert.ok(share.url.endsWith(`/tasks/${id}`))
})
