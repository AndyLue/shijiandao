import { db, nowIso, uid } from './db.ts'

export function notify(userId: string, kind: string, title: string, body: string, ref?: { type: string; id: string }) {
  db.prepare(
    'INSERT INTO notifications (id, user_id, kind, title, body, ref_type, ref_id, created_at) VALUES (?,?,?,?,?,?,?,?)',
  ).run(uid('nt'), userId, kind, title, body, ref?.type ?? null, ref?.id ?? null, nowIso())
}
