import { test } from 'node:test'
import assert from 'node:assert/strict'
import Fastify from 'fastify'

process.env.NODE_ENV = 'test'
process.env.SJ_DB_PATH = ':memory:'
const { recordRoutes, createRecord } = await import('../src/routes/records.ts')
const { db } = await import('../src/db.ts')
const { createSession } = await import('../src/session.ts')

test('关系网络拒绝匿名访问，静态路由不被用户 ID 路由截获', async () => {
  const app = Fastify()
  await app.register(recordRoutes)
  const response = await app.inject({ method: 'GET', url: '/api/chain/network' })
  assert.equal(response.statusCode, 401)
  assert.equal(response.json().error.code, 'UNAUTHORIZED')
  await app.close()
})


test('只返回本人的记录和真实关系，不暴露无权查看的活动及私人字段', async () => {
  const app = Fastify()
  await app.register(recordRoutes)
  const stamp = '2026-11-01T00:00:00.000Z'
  for (const id of ['me', 'host', 'confirmed', 'pending', 'outsider', 'otherhost']) {
    db.prepare('INSERT INTO users (id, nickname, handle, avatar_url, payee_credential, created_at) VALUES (?,?,?,?,?,?)')
      .run(id, `昵称-${id}`, `handle-${id}`, `/avatar-${id}`, `secret-${id}`, stamp)
  }
  const activity = db.prepare('INSERT INTO activities (id, organizer_id, title, description, start_at, location, created_at) VALUES (?,?,?,?,?,?,?)')
  activity.run('act', 'host', '活动', '私人描述', stamp, '私密地点', stamp)
  activity.run('other-act', 'otherhost', '其他活动', '其他说明', stamp, '地点', stamp)
  const reg = db.prepare('INSERT INTO activity_registrations (id, activity_id, user_id, created_at, confirmed_at) VALUES (?,?,?,?,?)')
  reg.run('r1', 'act', 'me', stamp, stamp)
  reg.run('r2', 'act', 'confirmed', stamp, stamp)
  reg.run('r3', 'act', 'pending', stamp, null)
  reg.run('r4', 'other-act', 'outsider', stamp, stamp)
  const own = createRecord({ userId: 'me', title: '本人活动', note: '本人活动私人内容', source: 'activity_private', refType: 'activity', refId: 'act', counterpartyId: 'host' })
  const legacy = createRecord({ userId: 'me', title: '历史活动', note: '历史内容', source: 'activity', refType: 'activity', refId: 'act' })
  const personal = createRecord({ userId: 'me', title: '独立实践', note: '独立私人说明', source: 'user' })
  const counterpart = createRecord({ userId: 'me', title: '交易', note: '交易说明内容', counterpartyId: 'confirmed' })
  const missing = createRecord({ userId: 'me', title: '未知对方', note: '未知对方说明', counterpartyId: 'missing' })
  const spoof = createRecord({ userId: 'me', title: '普通引用', note: '普通记录内容', source: 'ai', refType: 'activity', refId: 'other-act' })
  const foreign = createRecord({ userId: 'outsider', title: '他人私人记录', note: '不应泄露的记录', source: 'activity_private', refType: 'activity', refId: 'other-act' })
  const token = createSession('me')
  const request = url => app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } })
  const response = await request('/api/chain/network')
  assert.equal(response.statusCode, 200)
  const body = response.json()
  assert.equal(body.ok, true)
  assert.equal(body.data.truncated, false)
  assert.deepEqual(new Set(body.data.records.map(r => r.id)), new Set([own.id, legacy.id, personal.id, counterpart.id, missing.id, spoof.id]))
  const byId = Object.fromEntries(body.data.records.map(r => [r.id, r]))
  assert.deepEqual(Object.keys(byId[own.id]).sort(), ['createdAt', 'id', 'people', 'refId', 'refType', 'source', 'title'])
  assert.equal(byId[own.id].source, 'activity_private')
  assert.equal(byId[own.id].refId, 'act')
  assert.deepEqual(byId[own.id].people.map(p => [p.id, p.relation]), [['me', '本人'], ['host', '主办方'], ['confirmed', '参与者']])
  assert.deepEqual(byId[own.id].people[0], { id: 'me', nickname: '昵称-me', handle: 'handle-me', avatarUrl: '/avatar-me', relation: '本人' })
  assert.deepEqual(byId[legacy.id].people.map(p => p.id), ['me', 'host', 'confirmed'])
  assert.deepEqual(byId[personal.id].people.map(p => p.id), ['me'])
  assert.deepEqual(byId[missing.id].people.map(p => p.id), ['me'])
  assert.deepEqual(byId[counterpart.id].people.map(p => [p.id, p.relation]), [['me', '本人'], ['confirmed', '对方']])
  assert.deepEqual(byId[spoof.id].people.map(p => p.id), ['me'])
  assert.equal(JSON.stringify(body).includes('secret-'), false)
  assert.equal(JSON.stringify(body).includes('私人内容'), false)
  assert.equal(JSON.stringify(body).includes('私密地点'), false)
  assert.equal(JSON.stringify(body).includes(foreign.id), false)
  assert.equal((await request('/api/chain/me')).json().data.items.some(r => r.id === own.id), true)
  await app.close()
})

test('超过 200 条才标记截断，按时间倒序且多条实践不去重', async () => {
  const app = Fastify()
  await app.register(recordRoutes)
  const stamp = '2026-11-01T00:00:00.000Z'
  db.prepare('INSERT INTO users (id, nickname, created_at) VALUES (?,?,?)').run('bulk', '批量用户', stamp)
  const request = () => app.inject({ method: 'GET', url: '/api/chain/network', headers: { authorization: `Bearer ${token}` } })
  const token = createSession('bulk')
  for (let i = 0; i < 200; i++) createRecord({ userId: 'bulk', note: '批量实践内容', title: String(i), at: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString() })
  let data = (await request()).json().data
  assert.equal(data.records.length, 200)
  assert.equal(data.truncated, false)
  assert.equal(data.records[0].title, '199')
  createRecord({ userId: 'bulk', note: '更新实践内容', title: 'newest', at: '2027-01-01T00:00:00.000Z' })
  data = (await request()).json().data
  assert.equal(data.records.length, 200)
  assert.equal(data.truncated, true)
  assert.equal(data.records[0].title, 'newest')
  assert.equal(data.records.some(r => r.title === '0'), false)
  assert.equal(new Set(data.records.map(r => r.id)).size, 200)
  await app.close()
})


test('空网络、失效活动引用和自身作为对方均不产生虚假人物', async () => {
  const app = Fastify()
  await app.register(recordRoutes)
  const stamp = '2026-11-01T00:00:00.000Z'
  db.prepare('INSERT INTO users (id, nickname, created_at) VALUES (?,?,?)').run('empty', '空用户', stamp)
  const token = createSession('empty')
  const get = () => app.inject({ method: 'GET', url: '/api/chain/network?userId=me', headers: { authorization: `Bearer ${token}` } })
  assert.deepEqual((await get()).json(), { ok: true, data: { records: [], truncated: false } })
  const rec = createRecord({ userId: 'empty', note: '失效活动引用', source: 'activity_private', refType: 'activity', refId: 'not-found', counterpartyId: 'empty' })
  const records = (await get()).json().data.records
  assert.equal(records.length, 1)
  assert.equal(records[0].id, rec.id)
  assert.deepEqual(records[0].people, [{ id: 'empty', nickname: '空用户', handle: null, avatarUrl: null, relation: '本人' }])
  await app.close()
})
