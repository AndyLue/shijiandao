import { useCallback, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { api } from '../lib/api.ts'
import { useAuth } from '../lib/auth.tsx'
import { uploadImage } from '../lib/upload.ts'
import type { RecordItem } from './Home.tsx'

type Stats = { count: number; days: number; dealt: number; nickname: string | null; area: string | null } | null

const dayKey = (iso: string) => iso.slice(0, 10)
const dayLabel = (iso: string) => {
  const d = new Date(iso)
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日`
}

export default function Chain() {
  const { user } = useAuth()
  const [items, setItems] = useState<RecordItem[]>([])
  const [stats, setStats] = useState<Stats>(null)
  const [open, setOpen] = useState(false)
  const [note, setNote] = useState('')
  const [place, setPlace] = useState('')
  const [photos, setPhotos] = useState<string[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [patched, setPatched] = useState<string | null>(null)
  const [shareFor, setShareFor] = useState<{ id: string; url: string } | null>(null)
  const [params] = useSearchParams()
  const fileRef = useRef<HTMLInputElement>(null)
  const patchRef = useRef<HTMLInputElement>(null)
  const patchTarget = useRef<string | null>(null)

  const load = useCallback(async () => {
    try {
      const d = await api.get<{ items: RecordItem[]; stats: Stats }>('/api/chain')
      setItems(d.items); setStats(d.stats)
    } catch (e: any) { setError(e.message) }
  }, [])
  useEffect(() => { void load() }, [load])
  useEffect(() => { if (user) setOpen(params.get('write') === '1') }, [params, user])

  async function submit() {
    setBusy(true); setError('')
    try {
      await api.post('/api/records', { note, place, photos })
      setNote(''); setPhotos([]); setOpen(false)
      await load()
    } catch (e: any) { setError(e.message) } finally { setBusy(false) }
  }

  async function pickFiles(e: React.ChangeEvent<HTMLInputElement>) {
    for (const f of Array.from(e.target.files ?? []).slice(0, 9 - photos.length)) {
      try { const r = await uploadImage(f); setPhotos((p) => [...p, r.url]) } catch (err: any) { setError(err.message) }
    }
    if (fileRef.current) fileRef.current.value = ''
  }

  /** 补充照片：交易自动生成的记录，用户可以随时补 */
  async function pickPatch(e: React.ChangeEvent<HTMLInputElement>) {
    const id = patchTarget.current
    if (!id) return
    const urls: string[] = []
    for (const f of Array.from(e.target.files ?? []).slice(0, 9)) {
      try { const r = await uploadImage(f); urls.push(r.url) } catch (err: any) { setError(err.message) }
    }
    if (patchRef.current) patchRef.current.value = ''
    if (!urls.length) return
    try {
      await api.patch(`/api/records/${id}`, { photos: urls })
      setPatched(id); await load()
    } catch (err: any) { setError(err.message) }
  }

  async function share(id: string) {
    try {
      const d = await api.get<{ text: string; composeUrl: string }>(`/api/share/record/${id}/text`)
      await navigator.clipboard.writeText(d.text)
      setShareFor({ id, url: d.composeUrl })
    } catch (e: any) { setError(e.message) }
  }

  const groups = items.reduce<Record<string, RecordItem[]>>((acc, r) => {
    (acc[dayKey(r.createdAt)] ??= []).push(r); return acc
  }, {})
  const days = Object.keys(groups).sort((a, b) => (a < b ? 1 : -1))

  return (
    <div className="wrap page">
      <section className="section-head">
        <div><span className="eyebrow">实践链</span><h1>成交过的事，都在这里</h1></div>
        {user && <button className="btn btn-sm" onClick={() => setOpen((v) => !v)}>{open ? '收起' : '补一条'}</button>}
      </section>
      <p className="muted small">交易成交时自动写链；照片和说明由你补，也可以让 AI 补。写进去的记录保留原始时间戳与哈希。</p>

      {stats && (
        <section className="stat-row">
          <div><b>{stats.count}</b><span>条记录</span></div>
          <div><b>{stats.dealt}</b><span>笔成交</span></div>
          <div><b>{stats.days}</b><span>天在链上</span></div>
        </section>
      )}

      {open && (
        <section className="write-box">
          <div className="form">
            <textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="这条记录想留下什么？" />
            <div className="row gap wrap">
              {photos.map((p) => <img key={p} src={p} className="thumb" alt="" />)}
              {photos.length < 9 && <button type="button" className="thumb-add" onClick={() => fileRef.current?.click()}>+</button>}
              <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={pickFiles} />
            </div>
            <input value={place} onChange={(e) => setPlace(e.target.value)} placeholder="地点（可选）" />
            {error && <p className="error">{error}</p>}
            <button className="btn" onClick={submit} disabled={busy || note.trim().length < 4}>{busy ? '写入中…' : '写进链里'}</button>
          </div>
        </section>
      )}

      <input ref={patchRef} type="file" accept="image/*" multiple hidden onChange={pickPatch} />

      {days.length === 0 && <p className="muted small">还没有记录。去市场成交一笔，链就会自己长出来。</p>}

      {days.map((day) => (
        <section key={day} className="day">
          <h2 className="day-label">{dayLabel(groups[day][0].createdAt)}</h2>
          <div className="timeline">
            {groups[day].map((it) => (
              <article key={it.id} className="tl-item">
                <span className="tl-dot" />
                <div className="record-card">
                  {it.amount && (
                    <div className="record-deal">
                      <span className={it.role === 'earned' ? 'deal-in' : 'deal-out'}>
                        {it.role === 'earned' ? '+' : '−'}{it.amount} 稻米
                      </span>
                      <span className="muted small">{it.role === 'earned' ? `来自 ${it.counterparty}` : `付给 ${it.counterparty}`}</span>
                      {it.refType === 'goods' && <span className="tag">商品</span>}
                      {it.refType === 'task' && <span className="tag">任务</span>}
                    </div>
                  )}
                  {it.photos.length > 0 && (
                    <div className="record-photos">
                      {it.photos.slice(0, 3).map((p) => <a key={p} href={p} target="_blank" rel="noreferrer"><img src={p} alt="" /></a>)}
                    </div>
                  )}
                  <p className="record-note">{it.note}</p>
                  <div className="row between wrap record-foot">
                    <span className="hash">存证 {it.hash.slice(0, 16)}…</span>
                    <div className="row gap center">
                      {it.isMine && (
                        <button className="mini-btn" onClick={() => { patchTarget.current = it.id; patchRef.current?.click() }}>
                          {patched === it.id ? '已补充' : '补照片'}
                        </button>
                      )}
                      {shareFor?.id === it.id ? (
                        <a className="mini-link" href={shareFor.url} target="_blank" rel="noreferrer">打开发布页 ↗</a>
                      ) : (
                        <button className="mini-btn" onClick={() => share(it.id)}>分享到广场</button>
                      )}
                    </div>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}
