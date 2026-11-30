import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, cpSync, symlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '..')
const temp = mkdtempSync(join(process.env.TMPDIR, 'sj-photos-'))
const isolated = join(temp, 'apps', 'api')
cpSync(join(root, 'src'), join(isolated, 'src'), { recursive: true })
cpSync(join(root, 'package.json'), join(isolated, 'package.json'))
symlinkSync(join(root, 'node_modules'), join(isolated, 'node_modules'), 'dir')
symlinkSync(resolve(root, '../../packages'), join(temp, 'packages'), 'dir')
process.env.RICE_MOCK = '1'
const load = (file) => import(pathToFileURL(join(isolated, 'src', file)).href)
const { db, nowIso, uid } = await load('db.ts')
const { photosInText, stripPhotoMentions, cleanPhotos, photosOf } = await load('photos.ts')
const { taskView } = await load('routes/tasks.ts')

function addUpload(url) {
  db.prepare('INSERT INTO uploads (id,user_id,url,sha256,size,mime,created_at) VALUES (?,?,?,?,?,?,?)')
    .run(uid('up'), 'u1', url, 'x', 1, 'image/jpeg', nowIso())
}

test('正文里的附件路径会被抓出来，并从描述里清理掉', () => {
  db.prepare('INSERT OR IGNORE INTO users (id,handle,nickname,created_at) VALUES (?,?,?,?)').run('u1', 'u1', '发布者', nowIso())
  addUpload('/uploads/1795999779278-30b5e1423eeb4f34a299.jpg')
  const raw = '在大理古城帮忙代买菜，按附图购买（图片附件：/uploads/1795999779278-30b5e1423eeb4f34a299.jpg），买好后联系我交付到 大理古城（护国路172号）。'
  assert.deepEqual(photosInText(raw), ['/uploads/1795999779278-30b5e1423eeb4f34a299.jpg'])
  assert.equal(stripPhotoMentions(raw), '在大理古城帮忙代买菜，按附图购买，买好后联系我交付到 大理古城（护国路172号）。')
  assert.deepEqual(cleanPhotos([...photosInText(raw), 'https://evil.example/x.jpg', '/uploads/missing.jpg']), ['/uploads/1795999779278-30b5e1423eeb4f34a299.jpg'])
})

test('详情接口不把附件路径当正文，图片走图集', () => {
  const id = uid('task')
  const raw = '按附图购买（图片附件：/uploads/1795999779278-30b5e1423eeb4f34a299.jpg），买好送到古城。'
  db.prepare(`INSERT INTO tasks (id,publisher_id,title,description,skills_json,reward_grains,kind,status,photos_json,cover_url,created_at,updated_at)
    VALUES (?,?,?,?, '[]', 1, 'task', 'open', ?, ?, ?, ?)`)
    .run(id, 'u1', '跑腿代买菜', raw, JSON.stringify(['/uploads/1795999779278-30b5e1423eeb4f34a299.jpg']), '/uploads/1795999779278-30b5e1423eeb4f34a299.jpg', nowIso(), nowIso())
  const row = db.prepare('SELECT * FROM tasks WHERE id=?').get(id)
  const view = taskView(row, null)
  assert.deepEqual(view.photos, ['/uploads/1795999779278-30b5e1423eeb4f34a299.jpg'])
  assert.equal(view.coverUrl, '/uploads/1795999779278-30b5e1423eeb4f34a299.jpg')
  assert.equal(view.description.includes('/uploads/'), false)
  assert.ok(view.description.includes('按附图购买'))
})

test('没有图片的旧任务保留原描述', () => {
  const id = uid('task')
  db.prepare(`INSERT INTO tasks (id,publisher_id,title,description,skills_json,reward_grains,kind,status,created_at,updated_at)
    VALUES (?,?,?,?, '[]', 1, 'task', 'open', ?, ?)`)
    .run(id, 'u1', '纯文字任务', '只是文字描述，没有任何附件路径。', nowIso(), nowIso())
  const view = taskView(db.prepare('SELECT * FROM tasks WHERE id=?').get(id), null)
  assert.deepEqual(view.photos, [])
  assert.equal(view.description, '只是文字描述，没有任何附件路径。')
})
