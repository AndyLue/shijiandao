import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, cpSync, symlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '..')
const temp = mkdtempSync(join(process.env.TMPDIR, 'sj-agent-photos-'))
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

db.prepare('INSERT INTO users (id,handle,nickname,area,created_at) VALUES (?,?,?,?,?)').run('u1', 'h1', '小伟哥', '大理', nowIso())
const img = '/uploads/1795999779278-30b5e1423eeb4f34a299.jpg'
db.prepare('INSERT INTO uploads (id,user_id,url,sha256,size,mime,created_at) VALUES (?,?,?,?,?,?,?)')
  .run(uid('up'), 'u1', img, 'x', 1, 'image/jpeg', nowIso())

const post = (url, payload) => app.inject({ method: 'POST', url, headers: { 'x-agent-key': 'test-agent-key' }, payload })

test('AI 发布任务：描述里的附件路径进图集，不留在正文', async () => {
  const res = await post('/api/agent/tasks', {
    handle: 'h1', title: '跑腿代买菜', rewardGrains: 1, lng: 100.164, lat: 25.694,
    description: `在大理古城帮忙代买菜，按附图购买（图片附件：${img}），买好后送到护国路172号。`,
  })
  assert.equal(res.statusCode, 200)
  const row = db.prepare("SELECT * FROM tasks WHERE title='跑腿代买菜'").get()
  assert.equal(row.cover_url, img)
  assert.deepEqual(JSON.parse(row.photos_json), [img])
  assert.equal(row.description.includes('/uploads/'), false)
  assert.ok(row.description.includes('按附图购买'))
})

test('AI 上架商品：同样把附件放进 photos', async () => {
  const res = await post('/api/agent/goods', {
    handle: 'h1', title: '自家腌的酸菜', rewardGrains: 2, category: '美食', lng: 100.164, lat: 25.694,
    description: `一坛两斤，酸脆（图片见 ${img}），古城自取。`,
  })
  assert.equal(res.statusCode, 200)
  const row = db.prepare("SELECT * FROM tasks WHERE title='自家腌的酸菜'").get()
  assert.deepEqual(JSON.parse(row.photos_json), [img])
  assert.equal(row.description.includes('/uploads/'), false)
})
