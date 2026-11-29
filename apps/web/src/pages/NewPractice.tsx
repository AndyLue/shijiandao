import { useRef, useState } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import { api } from '../lib/api.ts'
import { useAuth } from '../lib/auth.tsx'
import { uploadImage } from '../lib/upload.ts'

const localNow = () => {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}

export default function NewPractice() {
  const { user, loading } = useAuth()
  const nav = useNavigate()
  const [note, setNote] = useState('')
  const [when, setWhen] = useState('')
  const [place, setPlace] = useState('')
  const [photos, setPhotos] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  async function pickFiles(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []).slice(0, 9 - photos.length)
    if (files.length) {
      setUploading(true)
      setError('')
      for (const f of files) {
        try { const r = await uploadImage(f); setPhotos((p) => [...p, r.url]) } catch (err: any) { setError(err.message) }
      }
      setUploading(false)
    }
    if (fileRef.current) fileRef.current.value = ''
  }

  async function submit() {
    if (note.trim().length < 4) { setError('至少写 4 个字，说清楚做了什么'); return }
    setBusy(true)
    setError('')
    try {
      const at = when ? new Date(when).toISOString() : undefined
      await api.post('/api/records', { note: note.trim(), place: place.trim(), photos, at })
      nav('/chain', { replace: true })
    } catch (e: any) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  if (loading) return <div className="sj-page"><div className="sj-empty-block">加载中…</div></div>
  if (!user) return <Navigate to={`/login?next=${encodeURIComponent('/chain/new')}`} replace />

  return (
    <div className="sj-page sj-create-page sj-practice-new">
      <button type="button" className="sj-back" onClick={() => nav('/chain')}>← 返回实践链</button>
      <header className="sj-page-head">
        <div>
          <div className="sj-kicker">实践链 / PRACTICE</div>
          <h1>补一条实践</h1>
          <p className="sj-page-sub">做过的事写下来，照片和地点一起存证。</p>
        </div>
      </header>

      <section className="sj-publish sj-create-card">
        <div className="sj-form">
          <label className="sj-field">
            <span>这条记录想留下什么</span>
            <textarea rows={5} value={note} maxLength={600} onChange={(e) => setNote(e.target.value)}
              placeholder="做了什么、和谁、当时是什么感觉" />
          </label>

          <label className="sj-field">
            <span>实践时间（可选）</span>
            <input type="datetime-local" value={when} max={localNow()} onChange={(e) => setWhen(e.target.value)} />
            <p className="sj-hint">{when ? `按 ${when.replace('T', ' ')} 记进链里` : '不填就是现在；补以前的实践可以改时间'}</p>
          </label>

          <div className="sj-field">
            <span>照片（最多 9 张，可后补）</span>
            <div className="sj-entry-photos">
              {photos.map((p, i) => (
                <div className="sj-practice-new-thumb" key={p}>
                  <img src={p} alt={`待存入影像 ${i + 1}`} />
                  <button type="button" className="sj-practice-new-remove" aria-label="移除这张照片"
                    onClick={() => setPhotos((list) => list.filter((x) => x !== p))}>×</button>
                </div>
              ))}
              {photos.length < 9 && (
                <button type="button" className="sj-thumb-add" disabled={uploading} onClick={() => fileRef.current?.click()}>
                  {uploading ? '…' : '+'}
                </button>
              )}
              <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={pickFiles} />
            </div>
          </div>

          <label className="sj-field">
            <span>地点（可选）</span>
            <input value={place} maxLength={60} onChange={(e) => setPlace(e.target.value)} placeholder="喜洲 · 社区共耕园" />
          </label>

          {error && <p className="sj-error">{error}</p>}

          <div className="sj-page-actions">
            <button type="button" className="sj-btn" disabled={busy || uploading || note.trim().length < 4} onClick={() => void submit()}>
              {busy ? '写入中…' : '写进链里'}
            </button>
            <button type="button" className="sj-btn ghost" onClick={() => nav('/chain')}>取消</button>
          </div>
          <p className="sj-hint">存下后不能改文字；照片可以之后再补。</p>
        </div>
      </section>
    </div>
  )
}
