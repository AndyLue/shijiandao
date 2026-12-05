import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, cpSync, symlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '..')
const temp = mkdtempSync(join(process.env.TMPDIR, 'sj-sort-'))
const isolated = join(temp, 'apps', 'api')
cpSync(join(root, 'src'), join(isolated, 'src'), { recursive: true })
cpSync(join(root, 'package.json'), join(isolated, 'package.json'))
symlinkSync(join(root, 'node_modules'), join(isolated, 'node_modules'), 'dir')
symlinkSync(resolve(root, '../../packages'), join(temp, 'packages'), 'dir')
process.env.RICE_MOCK = '1'
const load = (file) => import(pathToFileURL(join(isolated, 'src', file)).href)
const { db, nowIso } = await load('db.ts')
const { taskRoutes } = await load('routes/tasks.ts')
const { activityRoutes } = await load('routes/activities.ts')
const { default: Fastify } = await import('fastify')

const app = Fastify()
await app.register(taskRoutes)
await app.register(activityRoutes)
await app.ready()
const stamp = nowIso()
db.prepare('INSERT INTO users (id,handle,nickname,created_at) VALUES (?,?,?,?)').run('pub', 'pub', '发布者', stamp)

const task = (id, title, lng, lat, created) => db.prepare(`INSERT INTO tasks
  (id,publisher_id,title,description,skills_json,reward_grains,kind,lng,lat,geo_source,status,created_at,updated_at)
  VALUES (?,?,?,?, '[]', 5, 'task', ?, ?, 'map', 'open', ?, ?)`)
  .run(id, 'pub', title, `${title}的说明`, lng, lat, created, created)

const ORIGIN = { lng: 100.164, lat: 25.693 }
task('near', '最近的', 100.165, 25.694, '2026-11-01T00:00:00.000Z')
task('mid', '中间距离', 100.18, 25.70, '2026-11-05T00:00:00.000Z')
task('far', '最远的', 100.30, 25.80, '2026-11-09T00:00:00.000Z')
task('nogeo', '没有坐标', null, null, '2026-11-10T00:00:00.000Z')

test('默认按发布时间：最新在最前', async () => {
  const res = await app.inject({ method: 'GET', url: '/api/tasks?scope=open&kind=all' })
  assert.equal(res.statusCode, 200, res.body)
  const titles = res.json().data.map((t) => t.title)
  assert.deepEqual(titles, ['没有坐标', '最远的', '中间距离', '最近的'])
})

test('按距离：最近的先，没坐标的排最后', async () => {
  const res = await app.inject({ method: 'GET', url: `/api/tasks?scope=open&kind=all&sort=near&lng=${ORIGIN.lng}&lat=${ORIGIN.lat}` })
  assert.equal(res.statusCode, 200, res.body)
  const titles = res.json().data.map((t) => t.title)
  assert.deepEqual(titles, ['最近的', '中间距离', '最远的', '没有坐标'])
})

test('活动也能按距离排', async () => {
  const add = (id, title, lng, lat, created) => db.prepare(`INSERT INTO activities
    (id,organizer_id,title,description,start_at,end_at,location,lng,lat,geo_source,photos_json,created_at)
    VALUES (?,?,?,?,?,?,?,?,?, 'map', '[]', ?)`)
    .run(id, 'pub', title, '活动说明', '2026-12-31T10:00:00.000Z', '2026-12-31T12:00:00.000Z', '大理', lng, lat, created)
  add('actnear', '近的活动', 100.165, 25.694, '2026-11-01T00:00:00.000Z')
  add('actfar', '远的活动', 100.30, 25.80, '2026-11-09T00:00:00.000Z')
  const res = await app.inject({ method: 'GET', url: `/api/activities?active=1&sort=near&lng=${ORIGIN.lng}&lat=${ORIGIN.lat}` })
  assert.equal(res.statusCode, 200, res.body)
  const titles = res.json().data.map((a) => a.title)
  assert.deepEqual(titles, ['近的活动', '远的活动'])
})
