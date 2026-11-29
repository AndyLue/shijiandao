import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import type { FastifyInstance } from 'fastify'
import { config } from '../config.ts'
import { db, nowIso, uid } from '../db.ts'
import { currentUser } from '../session.ts'

const MAX_BYTES = 20 * 1024 * 1024
const EXT: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
}

export async function uploadRoutes(app: FastifyInstance) {
  app.post('/api/uploads', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return reply.code(401).send({ ok: false, error: { code: 'UNAUTHORIZED', message: '请先登录' } })
    const dataUrl = String((req.body as any)?.dataUrl ?? '')
    const m = /^data:(image\/[a-z+]+);base64,(.+)$/i.exec(dataUrl)
    if (!m) return reply.code(422).send({ ok: false, error: { code: 'INVALID_INPUT', message: '只支持图片 dataURL' } })
    const mime = m[1].toLowerCase()
    const ext = EXT[mime]
    if (!ext) return reply.code(422).send({ ok: false, error: { code: 'INVALID_INPUT', message: '只支持 JPEG/PNG/WebP/GIF' } })

    const buf = Buffer.from(m[2], 'base64')
    if (buf.length > MAX_BYTES) {
      return reply.code(422).send({ ok: false, error: { code: 'TOO_LARGE', message: '单张图片不能超过 20MB' } })
    }
    const sha256 = createHash('sha256').update(buf).digest('hex')
    const dir = `${config.dataDir}uploads/`
    mkdirSync(dir, { recursive: true })
    const name = `${Date.now()}-${uid()}.${ext}`
    writeFileSync(dir + name, buf)
    const url = `/uploads/${name}`
    db.prepare('INSERT INTO uploads (id, user_id, url, sha256, size, mime, created_at) VALUES (?,?,?,?,?,?,?)')
      .run(uid('up'), me.id, url, sha256, buf.length, mime, nowIso())
    void config
    return { ok: true, data: { url, sha256, size: buf.length } }
  })
}
