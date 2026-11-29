import { useCallback, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { api } from '../lib/api.ts'
import { publishRef, savePending, takePending } from '../lib/publish.ts'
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
  const [posted, setPosted] = useState<Record<string, string>>({})
  const [shareBusy, setShareBusy] = useState<string | null>(null)
  const [params] = useSearchParams()
  const publishPending = params.get('publish') === '1'
  const pendingDone = useRef(false)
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
    setError('')
    setShareBusy(id)
    const returnTo = '/chain?publish=1'
    try {
      const r = await publishRef('record', id, returnTo)
      if (r.posted && r.postUrl) {
        setPosted((p) => ({ ...p, [id]: r.postUrl! }))
        return
      }
      if (r.needAuth && r.authorizeUrl) {
        savePending('record', id, returnTo)
        window.location.assign(r.authorizeUrl)
        return
      }
      setError(r.message || '发布失败，请稍后重试。')
    } catch (e: any) {
      setError(e.message)
    } finally {
      setShareBusy(null)
    }
  }

  // OAuth 授权回来后自动补发，只跑一次。
  useEffect(() => {
    if (!publishPending || pendingDone.current) return
    const p = takePending((x) => x.refType === 'record')
    if (!p) return
    pendingDone.current = true
    void (async () => {
      try {
        const r = await publishRef('record', p.refId, p.returnTo)
        if (r.posted && r.postUrl) {
          setPosted((prev) => ({ ...prev, [p.refId]: r.postUrl! }))
          window.history.replaceState({}, '', '/chain')
        } else if (r.needAuth) {
          setError('授权未完成，请重新点击“分享到广场”。')
        } else {
          setError(r.message || '发布失败，请稍后重试。')
        }
      } catch (e: any) {
        setError(e.message)
      }
    })()
  }, [publishPending])

  const groups = items.reduce<Record<string, RecordItem[]>>((acc, r) => {
    (acc[dayKey(r.createdAt)] ??= []).push(r); return acc
  }, {})
  const days = Object.keys(groups).sort((a, b) => (a < b ? 1 : -1))

  return (
    <div className="sj-page">
      <div className="sj-chain">
        <aside className="sj-chain-side">
          <div className="sj-kicker">实践链 / PRACTICE</div>
          <h1>把行动，<br />留在时间里</h1>
          <p className="sj-page-sub">每一次参与，都成为我们共同的记忆。成交自动写链，照片和说明由人补。</p>

          {stats && (
            <div className="sj-chain-stats">
              <div><b>{stats.count}</b><span>条记录</span></div>
              <div><b>{stats.dealt}</b><span>笔成交</span></div>
              <div><b>{stats.days}</b><span>天在链上</span></div>
            </div>
          )}

          {user && (
            <button type="button" className="sj-btn block" onClick={() => setOpen((v) => !v)}>
              {open ? '收起' : '＋ 补一条实践'}
            </button>
          )}

          <p className="sj-chain-note">
            记录写入后，时间戳与哈希不可改。交易成交时自动写链，照片可以随时补。
            也可以把记录分享到乡建广场。
          </p>
        </aside>

        <section>
          {open && user && (
            <section className="sj-publish" style={{ marginTop: 0 }}>
              <div className="sj-form">
                <label className="sj-field">
                  <span>这条记录想留下什么</span>
                  <textarea rows={4} value={note} onChange={(e) => setNote(e.target.value)} placeholder="做了什么、和谁、当时是什么感觉" />
                </label>
                <div className="sj-field">
                  <span>照片（最多 9 张，可后补）</span>
                  <div className="sj-entry-photos">
                    {photos.map((p) => <img key={p} src={p} alt="" />)}
                    {photos.length < 9 && <button type="button" className="sj-thumb-add" onClick={() => fileRef.current?.click()}>+</button>}
                    <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={pickFiles} />
                  </div>
                </div>
                <label className="sj-field">
                  <span>地点（可选）</span>
                  <input value={place} onChange={(e) => setPlace(e.target.value)} placeholder="喜洲 · 社区共耕园" />
                </label>
                {error && <p className="sj-error">{error}</p>}
                <div className="sj-page-actions">
                  <button className="sj-btn" onClick={submit} disabled={busy || note.trim().length < 4}>{busy ? '写入中…' : '写进链里'}</button>
                  <button type="button" className="sj-btn ghost" onClick={() => setOpen(false)}>取消</button>
                </div>
              </div>
            </section>
          )}

          <input ref={patchRef} type="file" accept="image/*" multiple hidden onChange={pickPatch} />

          {error && !open && <p className="sj-error">{error}</p>}

          {days.length === 0 && (
            <div className="sj-empty-block">
              还没有记录。去市场成交一笔，链就会自己长出来。
            </div>
          )}

          {days.map((day) => (
            <section key={day}>
              <h2 className="sj-day">{dayLabel(groups[day][0].createdAt)}</h2>
              <div className="sj-timeline">
                {groups[day].map((it) => (
                  <article key={it.id} className="sj-entry">
                    <div className="sj-entry-head">
                      {it.amount && (
                        <>
                          <span className={`sj-entry-value ${it.role === 'earned' ? 'in' : 'out'}`}>
                            {it.role === 'earned' ? '+' : '−'}{it.amount} 稻米
                          </span>
                          <span className="sj-hint" style={{ margin: 0 }}>
                            {it.role === 'earned' ? `来自 ${it.counterparty}` : `付给 ${it.counterparty}`}
                          </span>
                          <span className="sj-meta-side">{it.refType === 'goods' ? '商品' : '任务'}</span>
                        </>
                      )}
                    </div>

                    {it.photos.length > 0 && (
                      <div className="sj-entry-photos">
                        {it.photos.slice(0, 3).map((p) => (
                          <a key={p} href={p} target="_blank" rel="noreferrer"><img src={p} alt="" /></a>
                        ))}
                      </div>
                    )}

                    {it.note && <p className="sj-entry-note">{it.note}</p>}

                    <div className="sj-entry-foot">
                      <span className="sj-hash">存证 {it.hash.slice(0, 16)}…</span>
                      <div className="sj-entry-actions">
                        {it.isMine && (
                          <button className="sj-mini" onClick={() => { patchTarget.current = it.id; patchRef.current?.click() }}>
                            {patched === it.id ? '已补充' : '补照片'}
                          </button>
                        )}
                        {posted[it.id] ? (
                          <a className="sj-mini link" href={posted[it.id]} target="_blank" rel="noreferrer">查看广场帖子 ↗</a>
                        ) : (
                          <button className="sj-mini" disabled={shareBusy === it.id} onClick={() => void share(it.id)}>
                            {shareBusy === it.id ? '发布中…' : '分享到广场'}
                          </button>
                        )}
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            </section>
          ))}
        </section>
      </div>
    </div>
  )
}
