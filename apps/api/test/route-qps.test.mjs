import { test } from 'node:test'
import assert from 'node:assert/strict'
import Fastify from 'fastify'

process.env.NODE_ENV = 'test'
process.env.SJ_DB_PATH = ':memory:'
process.env.AMAP_WEB_KEY = 'test-key'
const { geoRoutes } = await import('../src/routes/geo.ts')
const { db } = await import('../src/db.ts')
const { createSession } = await import('../src/session.ts')

test('高德限流：第 4 段被 CUQPS 拦住时自动退避重试，不掉整条路线', async () => {
  const app = Fastify()
  await app.register(geoRoutes)
  db.prepare('INSERT INTO users (id, nickname, created_at) VALUES (?, ?, ?)').run('qps-user', '限流用户', new Date().toISOString())
  const token = createSession('qps-user')
  const stops = [
    { name: '甲', lng: 100.16, lat: 25.69 },
    { name: '乙', lng: 100.17, lat: 25.7 },
    { name: '丙', lng: 100.18, lat: 25.71 },
  ]
  const oldFetch = globalThis.fetch
  const calls = []
  try {
    globalThis.fetch = async () => {
      calls.push(Date.now())
      if (calls.length === 1) {
        return new Response(JSON.stringify({ status: '0', info: 'CUQPS_HAS_EXCEEDED_THE_LIMIT', infocode: '10021' }), { status: 200 })
      }
      return new Response(JSON.stringify({
        status: '1',
        route: { paths: [{ distance: '1000', duration: '600', steps: [{ polyline: '100.16,25.69;100.17,25.7' }] }] },
      }), { status: 200 })
    }
    const res = await app.inject({
      method: 'POST', url: '/api/geo/route',
      headers: { authorization: `Bearer ${token}` },
      payload: { mode: 'driving', stops },
    })
    assert.equal(res.statusCode, 200, res.body)
    assert.equal(res.json().data.legs.length, 2)
    assert.equal(calls.length, 3)
    assert.ok(calls[1] - calls[0] >= 1000, '限流后要退避，不能立刻再打')
  } finally { globalThis.fetch = oldFetch; await app.close() }
})
