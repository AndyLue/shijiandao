import { test } from 'node:test'
import assert from 'node:assert/strict'
import Fastify from 'fastify'

process.env.NODE_ENV = 'test'
process.env.SJ_DB_PATH = ':memory:'
process.env.AGENT_KEY = 'test-agent-key'
const { activityRoutes } = await import('../src/routes/activities.ts')
const { recordRoutes, privateActivityShareGuard, createRecord } = await import('../src/routes/records.ts')
const { db } = await import('../src/db.ts')
const { createSession } = await import('../src/session.ts')

test('报名后仅主办方逐人确认才幂等写入对应参与者实践链', async () => {
  const app = Fastify()
  await app.register(activityRoutes)
  await app.register(recordRoutes)
  for (const id of ['host', 'guest', 'other']) {
    db.prepare('INSERT INTO users (id, nickname, created_at) VALUES (?, ?, ?)').run(id, id, new Date().toISOString())
  }
  const tokens = Object.fromEntries(['host', 'guest', 'other'].map(id => [id, createSession(id)]))
  const request = (method, url, user, payload) => app.inject({ method, url, headers: user ? { authorization: `Bearer ${tokens[user]}` } : {}, payload })
  const payload = { title: '社区共耕活动', description: '一起来照顾社区菜园', startAt: '2030-05-01T10:00:00+08:00', endAt: '2030-05-01T12:00:00+08:00', location: '大理市喜洲镇共耕园', lng: 100.16, lat: 25.69 }
  assert.equal((await request('POST', '/api/activities', null, payload)).statusCode, 401)
  assert.equal((await request('POST', '/api/activities', 'host', { ...payload, location: '' })).statusCode, 422)
  assert.equal((await request('POST', '/api/activities', 'host', { ...payload, startAt: '2030-02-30T10:00:00+08:00' })).statusCode, 422)
  const created = await request('POST', '/api/activities', 'host', payload)
  assert.equal(created.statusCode, 201)
  const id = created.json().data.id
  assert.equal((await request('GET', '/api/activities?topic=活动', null)).json().data[0].id, id)
  assert.equal((await request('POST', `/api/activities/${id}/register`, 'host')).statusCode, 403)
  assert.equal((await request('POST', `/api/activities/${id}/register`, 'guest')).statusCode, 201)
  assert.equal((await request('POST', `/api/activities/${id}/register`, 'guest')).statusCode, 200)
  assert.equal((await request('GET', '/api/chain', 'guest')).json().data.items.length, 0)
  assert.equal((await request('GET', `/api/activities/${id}/registrations`, 'other')).statusCode, 403)
  const registrations = (await request('GET', `/api/activities/${id}/registrations`, 'host')).json().data
  assert.equal(registrations.length, 1)
  const rid = registrations[0].id
  db.prepare('UPDATE activities SET start_at=?, end_at=? WHERE id=?').run(new Date(Date.now()-3600000).toISOString(), new Date(Date.now()+3600000).toISOString(), id)
  assert.equal((await request('POST', `/api/activities/${id}/registrations/${rid}/confirm`, 'other')).statusCode, 403)
  assert.equal((await request('POST', `/api/activities/${id}/registrations/missing/confirm`, 'host')).statusCode, 404)
  assert.equal((await request('GET', '/api/chain', 'guest')).json().data.items.length, 0)
  assert.equal((await request('POST', `/api/activities/${id}/registrations/${rid}/confirm`, 'host')).statusCode, 200)
  assert.equal((await request('POST', `/api/activities/${id}/registrations/${rid}/confirm`, 'host')).statusCode, 200)
  const records = (await request('GET', '/api/chain', 'guest')).json().data.items
  assert.equal(records.length, 1)
  assert.equal(records[0].title, payload.title)
  assert.equal(records[0].place, payload.location)
  assert.match(records[0].note, /活动时间：\d{4}-/)
  assert.equal(records[0].refType, 'activity')
  assert.equal(records[0].refId, id)
  assert.equal(records[0].amount, null)
  assert.equal((await request('GET', '/api/chain', 'other')).json().data.items.length, 0)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM payments').get().n, 0)
  await app.close()
})

test('确认仅作用于该报名，写链异常时事务回滚并可重试', async () => {
  const app = Fastify()
  await app.register(activityRoutes)
  const tokens = Object.fromEntries(['host', 'guest', 'other'].map(id => [id, createSession(id)]))
  const request = (method, url, user, payload) => app.inject({ method, url, headers: user ? { authorization: `Bearer ${tokens[user]}` } : {}, payload })
  const created = await request('POST', '/api/activities', 'host', { title: '另一场活动', description: '真实的活动介绍', startAt: '2030-06-01T10:00:00+08:00', endAt: '2030-06-01T12:00:00+08:00', location: '沙溪古镇', lng: 100.16, lat: 25.69 })
  const id = created.json().data.id
  await request('POST', `/api/activities/${id}/register`, 'guest')
  await request('POST', `/api/activities/${id}/register`, 'other')
  const rows = (await request('GET', `/api/activities/${id}/registrations`, 'host')).json().data
  assert.equal(rows.length, 2)
  const guest = rows.find(r => r.nickname === 'guest')
  const other = rows.find(r => r.nickname === 'other')
  db.prepare('UPDATE activities SET start_at=?, end_at=? WHERE id=?').run(new Date(Date.now()-3600000).toISOString(), new Date(Date.now()+3600000).toISOString(), id)
  const path = `/api/activities/${id}/registrations/${guest.id}/confirm`
  assert.equal((await request('POST', path, null)).statusCode, 401)
  db.exec(`CREATE TRIGGER activity_fail_record BEFORE INSERT ON records WHEN NEW.ref_type='activity' AND NEW.ref_id='${id}' BEGIN SELECT RAISE(ABORT,'test failure'); END`)
  assert.equal((await request('POST', path, 'host')).statusCode, 500)
  assert.deepEqual({ ...db.prepare('SELECT confirmed_at, record_id FROM activity_registrations WHERE id=?').get(guest.id) }, { confirmed_at: null, record_id: null })
  assert.equal(db.prepare('SELECT COUNT(*) n FROM records WHERE ref_id=?').get(id).n, 0)
  db.exec('DROP TRIGGER activity_fail_record')
  const responses = await Promise.all([request('POST', path, 'host'), request('POST', path, 'host')])
  assert.deepEqual(responses.map(r => r.statusCode), [200, 200])
  assert.equal(responses[0].json().data.recordId, responses[1].json().data.recordId)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM records WHERE ref_id=?').get(id).n, 1)
  assert.equal(db.prepare('SELECT confirmed_at FROM activity_registrations WHERE id=?').get(other.id).confirmed_at, null)
  await app.close()
})


test('活动有效期及私有链：参与者本人可见，其余查询入口不泄露', async () => {
  const app = Fastify()
  await app.register(activityRoutes)
  await app.register(recordRoutes)
  const tokens = Object.fromEntries(['host', 'guest', 'other'].map(id => [id, createSession(id)]))
  const request = (method, url, user, payload) => app.inject({ method, url, headers: user ? { authorization: `Bearer ${tokens[user]}` } : {}, payload })
  const payload = { title: '隐私活动', description: '真实活动的详细说明', startAt: '2030-05-01T10:00:00+08:00', endAt: '2030-05-01T12:00:00+08:00', location: '私密地点', lng: 100.16, lat: 25.69 }
  for (const patch of [{ endAt: undefined }, { endAt: payload.startAt }, { endAt: '2030-04-30T12:00:00+08:00' }, { startAt: '2020-01-01T00:00:00Z', endAt: '2020-01-01T01:00:00Z' }]) {
    assert.equal((await request('POST', '/api/activities', 'host', { ...payload, ...patch })).statusCode, 422)
  }
  const created = await request('POST', '/api/activities', 'host', payload)
  assert.equal(created.statusCode, 201)
  const id = created.json().data.id
  assert.equal(created.json().data.endAt, payload.endAt)
  await request('POST', `/api/activities/${id}/register`, 'guest')
  const registrations = (await request('GET', `/api/activities/${id}/registrations`, 'host')).json().data
  assert.equal((await request('GET', `/api/activities/${id}/registrations`, null)).statusCode, 401)
  db.prepare('UPDATE activities SET start_at=?, end_at=? WHERE id=?').run(new Date(Date.now()-3600000).toISOString(), new Date(Date.now()+3600000).toISOString(), id)
  const result = await request('POST', `/api/activities/${id}/registrations/${registrations[0].id}/confirm`, 'host')
  assert.equal(result.statusCode, 200)
  const recordId = result.json().data.recordId
  assert.equal(db.prepare('SELECT source FROM records WHERE id=?').get(recordId).source, 'activity_private')
  assert.equal((await request('GET', '/api/chain', 'guest')).json().data.items.some(r => r.id === recordId), true)
  for (const [url, who] of [['/api/records', null], ['/api/records', 'other'], ['/api/chain', null], ['/api/chain/guest', 'other'], ['/api/chain/guest', 'host']]) {
    const data = (await request('GET', url, who)).json().data
    assert.equal((data.items || data).some(r => r.id === recordId), false, `${url} ${who}`)
  }
  const past = { ...payload, startAt: new Date(Date.now() + 60000).toISOString(), endAt: new Date(Date.now() + 120000).toISOString() }
  const endedId = (await request('POST', '/api/activities', 'host', past)).json().data.id
  db.prepare('UPDATE activities SET end_at=? WHERE id=?').run('2020-01-01T00:00:00Z', endedId)
  assert.equal((await request('POST', `/api/activities/${endedId}/register`, 'other')).statusCode, 409)
  await app.close()
})


test('旧活动记录隐私、非活动记录和分享接口防泄露', async () => {
  const app = Fastify()
  await privateActivityShareGuard(app)
  await app.register(recordRoutes)
  const { shareRoutes } = await import('../src/routes/share.ts')
  await app.register(shareRoutes)
  app.get('/share/:type/:id', async () => ({ leaked: true }))
  app.post('/api/share/publish', async () => ({ leaked: true }))
  const guest = createSession('guest')
  const headers = { authorization: `Bearer ${guest}` }
  const old = createRecord({ userId: 'guest', note: '旧活动私人地点', source: 'activity', refType: 'activity' })
  const regular = createRecord({ userId: 'guest', note: '普通公开记录', source: 'user' })
  const fetch = url => app.inject({ method: 'GET', url })
  assert.equal((await fetch('/api/records?scope=mine')).statusCode, 401)
  const publicRows = (await fetch('/api/records')).json().data
  assert.equal(publicRows.some(r => r.id === old.id), false)
  assert.equal(publicRows.some(r => r.id === regular.id), true)
  assert.equal((await app.inject({ method: 'GET', url: '/api/chain', headers })).json().data.items.some(r => r.id === old.id), true)
  for (const url of [`/api/share/record/${old.id}/text`, `/api/share/%72ecord/${old.id}/text`, `/share/record/${old.id}`]) assert.equal((await fetch(url)).statusCode, 404)
  assert.equal((await app.inject({ method: 'POST', url: '/api/share/publish', headers, payload: { refType: 'record', refId: old.id } })).statusCode, 404)
  assert.equal((await fetch(`/api/share/record/${regular.id}/text`)).statusCode, 200)
  await app.close()
})

test('历史活动没有结束时间时保持只读且不能报名', async () => {
  const app = Fastify()
  await app.register(activityRoutes)
  const id = 'legacy_activity'
  db.prepare('INSERT INTO activities (id, organizer_id, title, description, start_at, location, created_at) VALUES (?,?,?,?,?,?,?)').run(id, 'host', '历史活动', '历史活动说明', '2030-01-01T00:00:00Z', '大理', new Date().toISOString())
  const headers = { authorization: `Bearer ${createSession('other')}` }
  assert.equal((await app.inject({ method: 'GET', url: `/api/activities/${id}` })).json().data.endAt, null)
  assert.equal((await app.inject({ method: 'POST', url: `/api/activities/${id}/register`, headers })).statusCode, 409)
  assert.equal(db.prepare('SELECT end_at FROM activities WHERE id=?').get(id).end_at, null)
  await app.close()
})


test('agent 共享密钥不可读取旧版及新版活动私人记录', async () => {
  const { agentRoutes } = await import('../src/routes/agent.ts')
  const app = Fastify()
  await app.register(agentRoutes)
  db.prepare('UPDATE users SET handle=? WHERE id=?').run('guest', 'guest')
  const legacy = createRecord({ userId: 'guest', note: '历史私人活动记录', source: 'activity', refType: 'activity' })
  const current = createRecord({ userId: 'guest', note: '新版私人活动记录', source: 'activity_private', refType: 'activity' })
  const headers = { 'x-agent-key': 'test-agent-key' }
  const anon = (await app.inject({ method: 'GET', url: '/api/agent/chain?handle=guest', headers })).json().data
  assert.equal(anon.some(r => r.id === legacy.id || r.id === current.id), false)
  const own = (await app.inject({ method: 'GET', url: '/api/agent/chain?handle=guest', headers: { ...headers, authorization: `Bearer ${createSession('guest')}` } })).json().data
  assert.equal(own.some(r => r.id === legacy.id), true)
  assert.equal(own.some(r => r.id === current.id), true)
  await app.close()
})

test('活动记录详情只向主办方和记录本人开放，并返回主办方与确认到场者', async () => {
  const app = Fastify()
  await app.register(activityRoutes)
  await app.register(recordRoutes)
  const stamp = new Date().toISOString()
  for (const id of ['arhost', 'arguest', 'arother']) {
    db.prepare('INSERT INTO users (id, handle, nickname, created_at) VALUES (?, ?, ?, ?)').run(id, id, `昵称-${id}`, stamp)
  }
  db.prepare("UPDATE users SET avatar_url='/uploads/org-avatar.png' WHERE id='arhost'").run()
  db.prepare('INSERT INTO activities (id, organizer_id, title, description, start_at, end_at, location, lng, lat, geo_source, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run('ar_act', 'arhost', '共建菜园', '一起种菜、修篱笆。', '2026-11-29T09:00:00+08:00', '2026-11-29T12:00:00+08:00', '大理 · 喜洲', 100.16, 25.69, 'map', stamp)
  const rec = createRecord({ userId: 'arguest', title: '共建菜园', place: '大理 · 喜洲', note: '参加活动：共建菜园。', refType: 'activity', refId: 'ar_act', counterpartyId: 'arhost', role: 'participant', source: 'activity_private' })
  db.prepare('INSERT INTO activity_registrations (id, activity_id, user_id, created_at, confirmed_at, record_id) VALUES (?,?,?,?,?,?)')
    .run('ar_reg', 'ar_act', 'arguest', stamp, stamp, rec.id)
  const token = (id) => createSession(id)
  const call = (who, url) => app.inject({ method: 'GET', url, headers: who ? { authorization: `Bearer ${token(who)}` } : {} })
  assert.equal((await call(null, `/api/records/${rec.id}/activity`)).statusCode, 401)
  assert.equal((await call('arother', `/api/records/${rec.id}/activity`)).statusCode, 403)
  const own = await call('arguest', `/api/records/${rec.id}/activity`)
  assert.equal(own.statusCode, 200)
  const d = own.json().data
  assert.equal(d.activity.title, '共建菜园')
  assert.equal(d.organizer.nickname, '昵称-arhost')
  assert.equal(d.organizer.avatarUrl, '/uploads/org-avatar.png')
  assert.equal(d.participants.length, 1)
  assert.equal(d.participants[0].userId, 'arguest')
  assert.equal(d.participants[0].recordId, rec.id)
  assert.equal(d.chainNo, rec.hash.slice(0, 12).toUpperCase())
  const host = await call('arhost', `/api/records/${rec.id}/activity`)
  assert.equal(host.statusCode, 200)
  assert.equal(host.json().data.record.id, rec.id)
  const detail = await call('arguest', '/api/activities/ar_act')
  assert.equal(detail.json().data.registration.recordId, rec.id)
  const regs = await call('arhost', '/api/activities/ar_act/registrations')
  assert.equal(regs.json().data[0].recordId, rec.id)
  await app.close()
})
