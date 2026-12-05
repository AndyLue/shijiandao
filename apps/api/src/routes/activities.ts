import type { FastifyInstance } from 'fastify'
import { db, nowIso, tx, uid } from '../db.ts'
import { currentUser } from '../session.ts'
import { createRecord } from './records.ts'
import { amapReady, geocodeAddress, parsePoint } from '../geo.ts'
import { cleanPhotos, photosOf } from '../photos.ts'

const fail = (reply: any, status: number, code: string, message: string) =>
  reply.code(status).send({ ok: false, error: { code, message } })

function view(row: any, userId?: string) {
  const registration = userId && db.prepare('SELECT * FROM activity_registrations WHERE activity_id = ? AND user_id = ?').get(row.id, userId) as any
  return {
    id: row.id, title: row.title, description: row.description, startAt: row.start_at, endAt: row.end_at,
    location: row.location, createdAt: row.created_at,
    photos: photosOf(row),
    lng: row.lng ?? null, lat: row.lat ?? null, geoSource: row.geo_source ?? null,
    ended: !!row.end_at && Date.parse(row.end_at) <= Date.now(),
    organizer: { id: row.organizer_id, nickname: row.nickname ?? row.handle ?? '主办方' },
    isOrganizer: !!userId && row.organizer_id === userId,
    registration: registration ? {
      id: registration.id, confirmedAt: registration.confirmed_at,
      recordId: registration.record_id ?? null,
    } : null,
  }
}
const getActivity = (id: string) => db.prepare(`SELECT a.*, u.nickname, u.handle FROM activities a
  JOIN users u ON u.id = a.organizer_id WHERE a.id = ?`).get(id) as any

/** 地图模式：文字地点补坐标，成败都落库，避免重复解析 */
const geoInFlight = new Set<string>()
function fillActivityGeo(rows: any[]) {
  if (!amapReady()) return
  const targets = rows.filter((r) => r.lng == null && r.geo_source !== 'failed' && String(r.location || '').trim()).slice(0, 8)
  for (const row of targets) {
    const key = `act:${row.id}`
    if (geoInFlight.has(key)) continue
    geoInFlight.add(key)
    void geocodeAddress(String(row.location).trim())
      .then((point) => {
        if (point) db.prepare("UPDATE activities SET lng = ?, lat = ?, geo_source = 'text' WHERE id = ? AND lng IS NULL").run(point.lng, point.lat, row.id)
        else db.prepare("UPDATE activities SET geo_source = 'failed' WHERE id = ? AND lng IS NULL").run(row.id)
      })
      .finally(() => geoInFlight.delete(key))
  }
}

function validTime(value: string) {
  const m = /^(\d{4}-\d\d-\d\d)T(\d\d):(\d\d)(?::(\d\d)(?:\.\d{1,3})?)?(Z|[+-]\d\d:\d\d)$/.exec(value)
  if (!m || Number(m[2]) > 23 || Number(m[3]) > 59 || Number(m[4] ?? 0) > 59) return false
  if (m[5] !== 'Z' && (Number(m[5].slice(1, 3)) > 23 || Number(m[5].slice(4)) > 59)) return false
  const date = new Date(`${m[1]}T00:00:00Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === m[1] && Number.isFinite(Date.parse(value))
}

export async function activityRoutes(app: FastifyInstance) {
  app.get('/api/activities', async (req) => {
    const me = currentUser(req)
    const q = String((req.query as any)?.q ?? '').trim().slice(0, 30)
    const active = String((req.query as any)?.active ?? '') === '1'
    const nearLng = Number((req.query as any)?.lng), nearLat = Number((req.query as any)?.lat)
    const near = String((req.query as any)?.sort ?? 'new') === 'near' && Number.isFinite(nearLng) && Number.isFinite(nearLat)
      && Math.abs(nearLat) <= 90 && Math.abs(nearLng) <= 180
    let order = 'a.created_at DESC'
    const args: any[] = [q, `%${q}%`, `%${q}%`, `%${q}%`, active ? 1 : 0, nowIso()]
    if (near) {
      order = 'CASE WHEN a.lng IS NULL OR a.lat IS NULL THEN 1 ELSE 0 END, ((a.lng - ?) * (a.lng - ?) + (a.lat - ?) * (a.lat - ?)) ASC, a.created_at DESC'
      args.push(nearLng, nearLng, nearLat, nearLat)
    }
    const rows = db.prepare(`SELECT a.*, u.nickname, u.handle FROM activities a JOIN users u ON u.id = a.organizer_id
      WHERE (? = '' OR a.title LIKE ? OR a.description LIKE ? OR a.location LIKE ?)
        AND (? = 0 OR julianday(a.end_at) > julianday(?))
      ORDER BY ${order} LIMIT 50`).all(...args) as any[]
    if (String((req.query as any)?.geo ?? '') === '1') fillActivityGeo(rows)
    return { ok: true, data: rows.map(row => view(row, me?.id)) }
  })

  app.post('/api/activities', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const b = (req.body ?? {}) as any
    const title = typeof b.title === 'string' ? b.title.trim() : ''
    const description = typeof b.description === 'string' ? b.description.trim() : ''
    const location = typeof b.location === 'string' ? b.location.trim() : ''
    const startAt = typeof b.startAt === 'string' ? b.startAt.trim() : ''
    const endAt = typeof b.endAt === 'string' ? b.endAt.trim() : ''
    if (title.length < 2 || title.length > 40 || description.length < 4 || description.length > 2000 ||
        !location || location.length > 120 || !validTime(startAt) || !validTime(endAt) ||
        Date.parse(startAt) <= Date.now() || Date.parse(endAt) <= Date.parse(startAt)) {
      return fail(reply, 422, 'INVALID_INPUT', '请填写活动名称、说明、未来的开始时间、晚于开始的结束时间和地点')
    }
    const id = uid('act')
    const photos = cleanPhotos(b.photos)
    const picked = parsePoint(b.lng, b.lat)
    if (!picked) return fail(reply, 422, 'INVALID_INPUT', '请先在地图上选择活动地点')
    db.prepare('INSERT INTO activities (id, organizer_id, title, description, start_at, end_at, location, lng, lat, geo_source, photos_json, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, me.id, title, description, startAt, endAt, location,
        picked.lng, picked.lat, 'map', JSON.stringify(photos), nowIso())
    return reply.code(201).send({ ok: true, data: view(getActivity(id), me.id) })
  })

  app.get('/api/activities/:id', async (req, reply) => {
    const row = getActivity((req.params as any).id)
    if (!row) return fail(reply, 404, 'NOT_FOUND', '活动不存在')
    return { ok: true, data: view(row, currentUser(req)?.id) }
  })

  app.post('/api/activities/:id/register', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const row = getActivity((req.params as any).id)
    if (!row) return fail(reply, 404, 'NOT_FOUND', '活动不存在')
    if (row.organizer_id === me.id) return fail(reply, 403, 'FORBIDDEN', '主办方不能报名自己的活动')
    if (!row.end_at || !Number.isFinite(Date.parse(row.end_at)) || Date.parse(row.end_at) <= Date.now()) return fail(reply, 409, 'ACTIVITY_ENDED', '活动已结束或缺少结束时间，不能报名')
    const result = db.prepare('INSERT OR IGNORE INTO activity_registrations (id, activity_id, user_id, created_at) VALUES (?,?,?,?)')
      .run(uid('areg'), row.id, me.id, nowIso())
    return reply.code(result.changes ? 201 : 200).send({ ok: true, data: view(row, me.id) })
  })

  app.get('/api/activities/:id/registrations', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const row = getActivity((req.params as any).id)
    if (!row) return fail(reply, 404, 'NOT_FOUND', '活动不存在')
    if (row.organizer_id !== me.id) return fail(reply, 403, 'FORBIDDEN', '仅主办方可以管理报名')
    const registrations = db.prepare(`SELECT r.id, r.user_id, r.created_at, r.confirmed_at, r.record_id, u.nickname, u.handle
      FROM activity_registrations r JOIN users u ON u.id = r.user_id WHERE r.activity_id = ? ORDER BY r.created_at`).all(row.id) as any[]
    return { ok: true, data: registrations.map(r => ({ id: r.id, userId: r.user_id, handle: r.handle, nickname: r.nickname ?? r.handle ?? '参与者', createdAt: r.created_at, confirmedAt: r.confirmed_at, recordId: r.record_id ?? null })) }
  })

  app.post('/api/activities/:id/registrations/:registrationId/confirm', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    const params = req.params as any
    const row = getActivity(params.id)
    if (!row) return fail(reply, 404, 'NOT_FOUND', '活动不存在')
    if (row.organizer_id !== me.id) return fail(reply, 403, 'FORBIDDEN', '仅主办方可以确认到场')
    if (!row.start_at || Date.parse(row.start_at) > Date.now()) return fail(reply, 409, 'ACTIVITY_NOT_STARTED', '活动还没开始，不能确认到场')
    const registration = db.prepare('SELECT * FROM activity_registrations WHERE id = ? AND activity_id = ?').get(params.registrationId, row.id) as any
    if (!registration) return fail(reply, 404, 'NOT_FOUND', '报名不存在')
    const result = tx(() => {
      const fresh = db.prepare('SELECT * FROM activity_registrations WHERE id = ?').get(registration.id) as any
      if (fresh.record_id) return { recordId: fresh.record_id, confirmedAt: fresh.confirmed_at }
      const record = createRecord({ userId: fresh.user_id, title: row.title, place: row.location,
        note: `参加活动：${row.title}。活动时间：${row.start_at}。主办方已确认到场。`,
        tags: ['活动'], refType: 'activity', refId: row.id, counterpartyId: row.organizer_id,
        role: 'participant', source: 'activity_private' })
      const confirmedAt = nowIso()
      db.prepare('UPDATE activity_registrations SET confirmed_at = ?, record_id = ? WHERE id = ?').run(confirmedAt, record.id, fresh.id)
      return { recordId: record.id, confirmedAt }
    })
    return { ok: true, data: result }
  })
}
