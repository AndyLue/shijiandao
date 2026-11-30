import { test } from 'node:test'
import assert from 'node:assert/strict'
import Fastify from 'fastify'

process.env.NODE_ENV = 'test'
process.env.SJ_DB_PATH = ':memory:'
process.env.AMAP_WEB_KEY = 'test-key'
const { geoRoutes } = await import('../src/routes/geo.ts')
const { db } = await import('../src/db.ts')
const { createSession } = await import('../src/session.ts')

test('路线规划鉴权、参数与高德多段道路路线', async () => {
  const app = Fastify()
  await app.register(geoRoutes)
  db.prepare('INSERT INTO users (id, nickname, created_at) VALUES (?, ?, ?)').run('route-user', '路线用户', new Date().toISOString())
  const token = createSession('route-user')
  const headers = { authorization: `Bearer ${token}` }
  const stops = [{ name: '甲', lng: 100.16, lat: 25.69 }, { name: '乙', lng: 100.17, lat: 25.7 }, { name: '丙', lng: 100.18, lat: 25.71 }]
  const request = (payload, auth = headers) => app.inject({ method: 'POST', url: '/api/geo/route', headers: auth, payload })
  assert.equal((await request({ mode: 'walking', stops }, {})).statusCode, 401)
  assert.equal((await request({ mode: 'cycling', stops })).statusCode, 422)
  assert.equal((await request({ mode: 'walking', stops: [stops[0]] })).statusCode, 422)
  assert.equal((await request({ mode: 'walking', stops: [...stops.slice(0, 1), { name: '错', lng: '100', lat: 25 }] })).statusCode, 422)
  const oldFetch = globalThis.fetch
  const calls = []
  try {
    globalThis.fetch = async (url) => {
      calls.push(new URL(url))
      return new Response(JSON.stringify({ status: '1', route: { paths: [{ distance: '1000', duration: '600', steps: [{ polyline: '100.16,25.69;100.17,25.7' }] }] } }), { status: 200 })
    }
    const res = await request({ mode: 'walking', stops })
    assert.equal(res.statusCode, 200)
    assert.equal(calls.length, 2)
    assert.equal(calls[0].pathname, '/v3/direction/walking')
    assert.equal(calls[1].searchParams.get('origin'), '100.17,25.7')
    assert.equal(res.json().data.distance, 2000)
    assert.equal(res.json().data.duration, 1200)
    assert.deepEqual(res.json().data.legs[0].points, [[100.16,25.69],[100.17,25.7]])
    globalThis.fetch = async () => new Response(JSON.stringify({ status: '0' }), { status: 200 })
    assert.equal((await request({ mode: 'driving', stops })).statusCode, 502)
    globalThis.fetch = async () => new Response(JSON.stringify({ status: '1', route: { paths: [{ distance: '1', duration: '1', steps: [{ polyline: '' }] }] } }), { status: 200 })
    assert.equal((await request({ mode: 'driving', stops })).statusCode, 502)
    globalThis.fetch = async () => new Response(JSON.stringify({ status: '1', route: { paths: [{ distance: '', duration: null, steps: [{ polyline: '100.16,25.69;100.17,25.7' }] }] } }), { status: 200 })
    assert.equal((await request({ mode: 'driving', stops })).statusCode, 502)
  } finally { globalThis.fetch = oldFetch; await app.close() }
})

test('路线静态图：本人可取、他人与匿名不可取、上游失败不冒充图片', async () => {
  const app = Fastify()
  await app.register(geoRoutes)
  const now = new Date().toISOString()
  db.prepare('INSERT INTO users (id, nickname, created_at) VALUES (?, ?, ?)').run('img-user', '看图用户', now)
  db.prepare('INSERT INTO users (id, nickname, created_at) VALUES (?, ?, ?)').run('img-other', '别人', now)
  const headers = { authorization: `Bearer ${createSession('img-user')}` }
  const otherHeaders = { authorization: `Bearer ${createSession('img-other')}` }
  const stops = [{ name: '大理古城', lng: 100.164, lat: 25.693 }, { name: '喜洲古镇', lng: 100.128, lat: 25.85 }]
  const png = Buffer.alloc(2048, 7)
  const oldFetch = globalThis.fetch
  const calls = []
  try {
    globalThis.fetch = async (url) => {
      const u = new URL(url)
      calls.push(u)
      if (u.pathname.startsWith('/v3/direction/')) return new Response(JSON.stringify({ status: '1', route: { paths: [{ distance: '19000', duration: '1800', steps: [{ polyline: '100.164,25.693;100.15,25.72;100.128,25.85' }] }] } }), { status: 200 })
      if (u.pathname === '/v3/staticmap') return new Response(png, { status: 200, headers: { 'content-type': 'image/png' } })
      return new Response('no', { status: 404 })
    }
    const route = await app.inject({ method: 'POST', url: '/api/geo/route', headers, payload: { mode: 'driving', stops } })
    assert.equal(route.statusCode, 200)
    const imageUrl = route.json().data.imageUrl
    assert.match(imageUrl, /^\/api\/geo\/route-image\/[0-9a-f-]{36}\.png$/)

    const image = await app.inject({ method: 'GET', url: imageUrl, headers })
    assert.equal(image.statusCode, 200)
    assert.equal(image.headers['content-type'], 'image/png')
    assert.ok(image.rawPayload.length >= 1000)
    const staticCall = calls.find((u) => u.pathname === '/v3/staticmap')
    assert.ok(staticCall.searchParams.get('paths').includes('100.164'))
    assert.ok(staticCall.searchParams.get('markers').includes('100.128'))
    assert.ok(staticCall.searchParams.get('zoom'))

    assert.equal((await app.inject({ method: 'GET', url: imageUrl })).statusCode, 401)
    assert.equal((await app.inject({ method: 'GET', url: imageUrl, headers: otherHeaders })).statusCode, 404)
    assert.equal((await app.inject({ method: 'GET', url: '/api/geo/route-image/00000000-0000-0000-0000-000000000000.png', headers })).statusCode, 404)

    globalThis.fetch = async (url) => {
      const u = new URL(url)
      if (u.pathname.startsWith('/v3/direction/')) return new Response(JSON.stringify({ status: '1', route: { paths: [{ distance: '1', duration: '1', steps: [{ polyline: '100.164,25.693;100.128,25.85' }] }] } }), { status: 200 })
      return new Response('<html>error</html>', { status: 200, headers: { 'content-type': 'text/html' } })
    }
    const route2 = await app.inject({ method: 'POST', url: '/api/geo/route', headers, payload: { mode: 'driving', stops } })
    assert.equal(route2.statusCode, 200)
    assert.equal((await app.inject({ method: 'GET', url: route2.json().data.imageUrl, headers })).statusCode, 502)
  } finally { globalThis.fetch = oldFetch; await app.close() }
})
