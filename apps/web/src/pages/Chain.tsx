import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { Link, Navigate, useSearchParams } from 'react-router-dom'
import { api } from '../lib/api.ts'
import { publishRef, savePending, takePending } from '../lib/publish.ts'
import { uploadImage } from '../lib/upload.ts'
import type { RecordItem } from './Home.tsx'
const ChainNetwork = lazy(() => import('./ChainNetwork.tsx'))

const dayKey = (iso: string) => {
  const d = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
const dayLabel = (day: string) => day.slice(5).replace('-', '.')
const isVideo = (url: string, mime: string | null) =>
  mime?.startsWith('video/') || /\.(mp4|m4v|webm|mov|ogv)(?:[?#]|$)/i.test(url)

function PracticeMedia({ record }: { record: RecordItem }) {
  const items = record.media?.length ? record.media : record.photos.map((url) => ({ url, mime: null }))
  const [index, setIndex] = useState(0)
  const track = useRef<HTMLDivElement>(null)
  const move = (next: number) => {
    const el = track.current
    if (el) el.scrollTo({ left: Math.max(0, Math.min(next, items.length - 1)) * el.clientWidth, behavior: 'smooth' })
  }
  return (
    <div className="sj-practice-media">
      {items.length ? <>
        <div className="sj-practice-slides" ref={track} onScroll={(e) => {
          const el = e.currentTarget
          const next = Math.max(0, Math.min(items.length - 1, Math.round(el.scrollLeft / el.clientWidth)))
          setIndex(next)
          el.querySelectorAll('video').forEach((video) => {
            if (Number(video.dataset.index) !== next && !video.paused) video.pause()
          })
        }}>
          {items.map((item, i) => (
            <div className="sj-practice-slide" key={`${item.url}-${i}`}>
              {isVideo(item.url, item.mime)
                ? <video src={item.url} data-index={i} controls playsInline preload="metadata" aria-label={`视频 ${i + 1}`} />
                : <img src={item.url} alt={`实践影像 ${i + 1}`} loading="lazy" />}
            </div>
          ))}
        </div>
        <span className="sj-practice-count">影像合集 · {items.length}</span>
        {items.length > 1 && <>
          <button type="button" className="sj-media-arrow prev" disabled={index === 0} onClick={() => move(index - 1)} aria-label="上一张影像">‹</button>
          <button type="button" className="sj-media-arrow next" disabled={index === items.length - 1} onClick={() => move(index + 1)} aria-label="下一张影像">›</button>
        </>}
        <span className="sj-media-index">{index + 1} / {items.length}</span>
      </> : <div className="sj-practice-no-media">暂无影像</div>}
      <div className={`sj-practice-overlay${items[index] && isVideo(items[index].url, items[index].mime) ? ' video' : ''}`}>
        <div className="sj-practice-record-title">{record.title || record.place || '实践记录'}</div>
        {record.note && <p className="sj-practice-record-note">{record.note}</p>}
        {record.amount && (
          <div className={`sj-practice-record-value ${record.role === 'earned' ? 'in' : 'out'}`}>
            {record.role === 'earned' ? '+' : '−'}{record.amount} 稻米 · {record.role === 'earned' ? '来自' : '付给'} {record.counterparty || '对方'}
          </div>
        )}
        <div className="sj-practice-record-date">
          {dayKey(record.createdAt)} · {record.author.nickname || record.author.handle || '鉴行者'}
          {' · '}存证 {record.hash.slice(0, 10)}…
        </div>
      </div>
    </div>
  )
}

export default function Chain() {
  const [items, setItems] = useState<RecordItem[]>([])
  const [loading, setLoading] = useState(true)
  const [viewMode, setViewMode] = useState<'timeline' | 'network'>('timeline')
  const [selectedDay, setSelectedDay] = useState<string | null>(null)
  const [selectedRecord, setSelectedRecord] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [patched, setPatched] = useState<string | null>(null)
  const [posted, setPosted] = useState<Record<string, string>>({})
  const [shareBusy, setShareBusy] = useState<string | null>(null)
  const [params] = useSearchParams()
  const publishPending = params.get('publish') === '1'
  const legacyWrite = params.get('write') === '1'
  const pendingDone = useRef(false)
  const patchRef = useRef<HTMLInputElement>(null)
  const dateRef = useRef<HTMLElement>(null)
  const patchTarget = useRef<string | null>(null)

  const load = useCallback(async () => {
    try {
      const d = await api.get<{ items: RecordItem[] }>('/api/chain')
      setItems(d.items)
    } catch (e: any) { setError(e.message) } finally { setLoading(false) }
  }, [])
  useEffect(() => { void load() }, [load])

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
  const days = Object.keys(groups).sort()
  const activeDay = selectedDay && groups[selectedDay] ? selectedDay : days[days.length - 1]
  const dayRecords = activeDay ? groups[activeDay] : []
  const foundIndex = dayRecords.findIndex((item) => item.id === selectedRecord)
  const recordIndex = foundIndex < 0 ? 0 : foundIndex
  const record = dayRecords[recordIndex]

  useEffect(() => {
    const container = dateRef.current
    const current = container?.querySelector<HTMLElement>('[aria-pressed="true"]')
    if (container && current) container.scrollLeft = current.offsetLeft - container.offsetLeft - (container.clientWidth - current.offsetWidth) / 2
  }, [activeDay, days.length])

  if (legacyWrite) return <Navigate to="/chain/new" replace />

  return (
    <div className="sj-page sj-practice-page">
      <div className="sj-chain sj-practice-chain">
        <header className="sj-practice-header">
          <div>
            <div className="sj-kicker">实践链 / PRACTICE</div>
            <h1>时鉴，需要实践</h1>
          </div>
          <div className="sj-practice-header-actions">
            <button type="button" className="sj-network-toggle" onClick={() => setViewMode(viewMode === 'timeline' ? 'network' : 'timeline')} aria-label={viewMode === 'timeline' ? '切换到链图' : '切换到时间轴'} aria-pressed={viewMode === 'network'}>
              {viewMode === 'timeline' ? '链图' : '时间轴'}
            </button>
            <Link className="sj-chain-add" to="/chain/new" aria-label="补实践" title="补实践">＋</Link>
          </div>
        </header>
        <section className="sj-practice-content">
          <input ref={patchRef} type="file" accept="image/*" multiple hidden onChange={pickPatch} />

          {viewMode === 'network' ? <Suspense fallback={<div className="sj-network-empty">正在加载链图…</div>}><ChainNetwork /></Suspense> : <>
          {error && <p className="sj-error">{error}</p>}

          {loading && <div className="sj-empty-block">正在加载…</div>}
          {!loading && !error && days.length === 0 && (
            <div className="sj-empty-block">还没有记录。去市场成交一笔，链就会自己长出来。</div>
          )}

          {record && <>
            <article className="sj-practice-record">
              <PracticeMedia key={record.id} record={record} />
              <div className="sj-practice-tools">
                <div className="sj-practice-tools-actions">
                  {record.refType === 'activity' && record.refId && (
                    <Link className="sj-mini link" to={`/chain/record/${record.id}`}>活动记录</Link>
                  )}
                  {record.isMine && <button type="button" className="sj-mini" onClick={() => { patchTarget.current = record.id; patchRef.current?.click() }}>
                    {patched === record.id ? '已补充' : '补照片'}
                  </button>}
                  {record.source !== 'activity_private' && !(record.source === 'activity' && record.refType === 'activity') && (posted[record.id]
                    ? <a className="sj-mini link" href={posted[record.id]} target="_blank" rel="noreferrer">查看广场帖子 ↗</a>
                    : <button type="button" className="sj-mini" disabled={shareBusy === record.id} onClick={() => void share(record.id)}>
                      {shareBusy === record.id ? '发布中…' : '分享到广场'}
                    </button>)}
                </div>
                {dayRecords.length > 1 && <div className="sj-practice-record-switch" aria-label="切换当日记录">
                  <button type="button" disabled={recordIndex === 0} onClick={() => setSelectedRecord(dayRecords[recordIndex - 1].id)} aria-label="当日上一条">‹</button>
                  <span>当日 {recordIndex + 1} / {dayRecords.length}</span>
                  <button type="button" disabled={recordIndex === dayRecords.length - 1} onClick={() => setSelectedRecord(dayRecords[recordIndex + 1].id)} aria-label="当日下一条">›</button>
                </div>}
              </div>
            </article>
            <nav ref={dateRef} className="sj-practice-dates" aria-label="按日期切换实践记录">
              {days.map((day) => <button key={day} type="button" className={`sj-practice-date${day === activeDay ? ' on' : ''}`}
                aria-label={day} aria-pressed={day === activeDay} onClick={() => { setSelectedDay(day); setSelectedRecord(null) }}>
                <span className="sj-practice-ticks" aria-hidden="true" /><span>{dayLabel(day)}</span>
              </button>)}
            </nav>
          </>}
          {!record && days.length > 0 && (
            <div className="sj-practice-none">这一天还没有记录。</div>
          )}
          </>}
        </section>
      </div>
    </div>
  )
}
