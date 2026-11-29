import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api } from '../lib/api.ts'
import { useAuth } from '../lib/auth.tsx'
import { uploadImage } from '../lib/upload.ts'
import type { RecordItem } from './Home.tsx'

type Stats = { count: number; days: number; nickname: string | null; area: string | null } | null

export default function Chain() {
  const { user } = useAuth()
  const [params] = useSearchParams()
  const [items, setItems] = useState<RecordItem[]>([])
  const [stats, setStats] = useState<Stats>(null)
  const [open, setOpen] = useState(params.get('write') === '1')
  const [note, setNote] = useState('')
  const [place, setPlace] = useState('')
  const [photos, setPhotos] = useState<string[]>([])
  const [tags, setTags] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [aiBusy, setAiBusy] = useState(false)
  const [aiSource, setAiSource] = useState('')
  const [error, setError] = useState('')
  const [shareFor, setShareFor] = useState<{ id: string; url: string } | null>(null)
  const paid = params.get('state') === 'paid'
  const fileRef = useRef<HTMLInputElement>(null)

  const load = useCallback(async () => {
    try {
      const list = await api.get<RecordItem[]>('/api/records')
      setItems(list)
      if (user) {
        const chain = await api.get<{ stats: Stats }>('/api/chain')
        setStats(chain.stats)
      }
    } catch { /* ignore */ }
  }, [user])

  useEffect(() => { void load() }, [load])

  async function pickFiles(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []).slice(0, 9 - photos.length)
    for (const f of files) {
      try {
        const r = await uploadImage(f)
        setPhotos((p) => [...p, r.url])
      } catch (err: any) { setError(err.message) }
    }
    if (fileRef.current) fileRef.current.value = ''
  }

  async function aiWrite() {
    if (!note.trim()) return
    setAiBusy(true); setError('')
    try {
      const r = await api.post<{ note: string; tags: string[]; reply: string; source: string }>('/api/ai/record', { text: note, place })
      if (r.note) setNote(r.note)
      if (r.tags?.length) setTags(r.tags)
      setAiSource(r.source)
    } catch (e: any) { setError(e.message) } finally { setAiBusy(false) }
  }

  async function submit() {
    setBusy(true); setError('')
    try {
      const r = await api.post<any>('/api/records', { note, place, photos, tags })
      if (r?.needsPayment) {
        // 收款走 Rice 收银台，付完回跳 /rice/return 才落链
        window.location.assign(r.checkoutUrl)
        return
      }
      setNote(''); setPhotos([]); setTags([]); setOpen(false)
      await load()
    } catch (e: any) { setError(e.message) } finally { setBusy(false) }
  }

  async function share(id: string) {
    try {
      const d = await api.get<{ text: string; composeUrl: string }>(`/api/share/record/${id}/text`)
      await navigator.clipboard.writeText(d.text)
      setShareFor({ id, url: d.composeUrl })
    } catch (e: any) { setError(e.message) }
  }

  const grouped = useMemo(() => {
    const map = new Map<string, RecordItem[]>()
    for (const it of items) {
      const day = it.createdAt.slice(0, 10)
      if (!map.has(day)) map.set(day, [])
      map.get(day)!.push(it)
    }
    return [...map.entries()].sort((a, b) => b[0].localeCompare(a[0]))
  }, [items])

  return (
    <div className="wrap page">
      <header className="section-head">
        <div><span className="eyebrow">实践链</span><h1>一条不可编辑的履历</h1></div>
        <button className="btn btn-sm" onClick={() => setOpen((v) => !v)}>{open ? '收起' : '记一笔'}</button>
      </header>

      {paid && <p className="banner-ok">付款已确认，这条实践已经写进链里。</p>}

      {stats && (
        <div className="stat-row">
          <div><b>{stats.count}</b><span>条记录</span></div>
          <div><b>{stats.days}</b><span>个日子</span></div>
        </div>
      )}

      {open && (
        <section className="write-box">
          {!user ? (
            <p className="muted">登录后才能记一笔。<Link to="/login?next=/chain">去登录</Link></p>
          ) : (
            <>
              <span className="eyebrow">记一笔</span>
              <textarea rows={4} value={note} onChange={(e) => setNote(e.target.value)}
                placeholder="今天做了什么？写具体一点：在哪、和谁、做了什么、结果如何。" />
              <div className="row gap wrap" style={{ marginTop: 10 }}>
                {photos.map((p) => <img key={p} src={p} className="thumb" alt="" />)}
                <button type="button" className="thumb-add" onClick={() => fileRef.current?.click()}>+</button>
                <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={pickFiles} />
                <input value={place} onChange={(e) => setPlace(e.target.value)} placeholder="地点（可选）" style={{ maxWidth: 160 }} />
                <button type="button" className="btn btn-ghost btn-sm" onClick={aiWrite} disabled={aiBusy || !note.trim()}>
                  {aiBusy ? '正在写…' : 'AI 帮我写'}
                </button>
                {aiSource && <span className="muted small">{aiSource === 'rules' ? '规则整理' : 'Hermes · shijian'}</span>}
              </div>
              {tags.length > 0 && <div className="task-tags" style={{ marginTop: 8 }}>{tags.map((t) => <span key={t} className="tag">{t}</span>)}</div>}
              {error && <p className="error">{error}</p>}
              <div className="row gap" style={{ marginTop: 12 }}>
                <button className="btn" onClick={submit} disabled={busy || note.trim().length < 8 || photos.length === 0}>
                  {busy ? '提交中…' : `付款并存证（10 稻米 · ${photos.length}/9 张）`}
                </button>
                <span className="hint" style={{ margin: 0 }}>付款走 Rice 收银台；付完回跳才写入，写进去不可编辑。</span>
              </div>
            </>
          )}
        </section>
      )}

      {items.length === 0 && <p className="muted small">还没有记录。第一条链，从你开始。</p>}

      {grouped.map(([day, list]) => (
        <section key={day} className="timeline">
          <div className="day-label">{day}</div>
          {list.map((it) => (
            <article key={it.id} className="record">
              <div className="record-dot" />
              <div className="record-body">
                <div className="row between wrap">
                  <div className="row gap center">
                    <span className="record-author">{it.author.nickname}</span>
                    {it.place && <span className="muted small">{it.place}</span>}
                  </div>
                  <span className="muted small">{new Date(it.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</span>
                </div>
                {it.photos.length > 0 && (
                  <div className={`record-photos n${Math.min(it.photos.length, 3)}`}>
                    {it.photos.slice(0, 3).map((p) => <a key={p} href={p} target="_blank" rel="noreferrer"><img src={p} alt="" /></a>)}
                  </div>
                )}
                <p className="record-text">{it.note}</p>
                <div className="row between wrap record-foot">
                  <span className="hash">存证 {it.hash.slice(0, 16)}…</span>
                  <div className="row gap center">
                    {shareFor?.id === it.id ? (
                      <>
                        <span className="muted small">已复制</span>
                        <a className="mini-link" href={shareFor.url} target="_blank" rel="noreferrer">打开发布页 ↗</a>
                      </>
                    ) : (
                      <button className="mini-btn" onClick={() => share(it.id)}>分享到广场</button>
                    )}
                  </div>
                </div>
              </div>
            </article>
          ))}
        </section>
      ))}
    </div>
  )
}
