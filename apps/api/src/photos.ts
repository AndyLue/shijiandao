import { db } from './db.ts'

/**
 * 发布照片只接受本站上传产物：外链、未落库的地址一律丢弃，最多 9 张。
 * 第一张同时作为封面，旧数据只有 cover_url 时仍兼容。
 */
export function cleanPhotos(input: any, max = 9): string[] {
  if (!Array.isArray(input)) return []
  const out: string[] = []
  for (const raw of input) {
    if (typeof raw !== 'string' || !/^\/uploads\/[\w.-]+$/.test(raw)) continue
    if (out.includes(raw)) continue
    const found = db.prepare('SELECT 1 FROM uploads WHERE url = ?').get(raw)
    if (!found) continue
    out.push(raw)
    if (out.length >= max) break
  }
  return out
}

/** 从描述/标题里抓出本站上传地址：模型偶尔会把附件路径写进正文 */
export function photosInText(...texts: (string | null | undefined)[]): string[] {
  const out: string[] = []
  for (const text of texts) {
    for (const m of String(text ?? '').match(/\/uploads\/[\w.-]+/g) ?? []) {
      if (!out.includes(m)) out.push(m)
    }
  }
  return out
}

/** 去掉正文里的附件路径和「（图片附件：…）」这类说明，图片改由图集展示 */
export function stripPhotoMentions(text: string): string {
  let s = String(text ?? '')
  s = s.replace(/[（(]\s*(?:图片|照片|附图)?\s*(?:附件)?\s*[:：]?\s*(?:\/uploads\/[\w.-]+\s*[,，、]?\s*)+[）)]/g, '')
  s = s.replace(/\/uploads\/[\w.-]+/g, '')
  s = s.replace(/[（(]\s*[，,、]?\s*[）)]/g, '')
  s = s.replace(/\s*[，,]\s*(?=[，,。；])/g, '')
  s = s.replace(/\s{2,}/g, ' ').replace(/^[，,、。；\s]+|[，,、；\s]+$/g, '')
  return s.trim()
}

export function photosOf(row: any): string[] {
  try {
    const list = JSON.parse(row?.photos_json || '[]')
    if (Array.isArray(list) && list.length) return list.filter((p: any) => typeof p === 'string')
  } catch { /* ignore */ }
  return row?.cover_url ? [row.cover_url] : []
}
