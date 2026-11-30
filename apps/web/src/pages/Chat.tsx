import { useEffect, useRef, useState } from 'react'
import { Link, useOutletContext } from 'react-router-dom'
import { api, type PlaceCandidate } from '../lib/api.ts'
import { useAuth } from '../lib/auth.tsx'
import { uploadImage } from '../lib/upload.ts'
import { renderMarkdown } from '../lib/markdown.ts'
import { LocationPicker } from '../components/AmapMap.tsx'
import ChatRoute, { splitRouteMarker, type RoutePlan } from './ChatRoute.tsx'

type Msg = {
  id: string
  role: 'user' | 'assistant'
  content: string
  thinking?: string
  elapsed?: number
  stopped?: boolean
  error?: string
  photos?: string[]
  /** AI 让前端弹出的地点确认卡；内容里的 [[SJ_PLACE:…]] 标记不会显示 */
  placeQuery?: string
  routePlan?: RoutePlan
}

type Live = {
  thinking: string
  answer: string
  phase: 'thinking' | 'answering'
  elapsed: number
  startedAt: number
  error?: string
}

type HistoryItem = {
  id: string
  title: string
  at: number
  msgs: Msg[]
}

const CHIPS = [
  '有什么活可以接',
  '帮我发个任务',
  '完善我的资料',
  '写条实践链',
]

const SHORTCUTS = [
  { label: '逛市场，看看有什么活', say: '有什么活可以接？' },
  { label: '发布一个任务', say: '帮我发个任务' },
  { label: '写一条实践链', say: '把今天做的事写进实践链' },
  { label: '查我发布的东西', say: '我发布的东西现在什么状态' },
  { label: '完善我的资料', say: '帮我完善个人资料：介绍和技能' },
  { label: '看看最近的活动', say: '最近有什么活动可以报名？' },
]

const HELLO = '我是时鉴的助理。发任务、上架、接单、提交成果、报名活动、完善资料、写实践链，说一句话就行。'

const uid = () => Math.random().toString(36).slice(2, 10)
const curKey = (id: string) => `sj.chat.cur.v1.${id}`
const histKey = (id: string) => `sj.chat.hist.v1.${id}`

type PlaceChoice = { name: string; address: string | null; lng: number; lat: number }
const PLACE_MARK = /\[\[\s*SJ_PLACE\s*[:：]\s*([^\]\n]{1,80})\s*\]\]/i

function splitPlaceMarker(raw: string): { text: string; query: string | null } {
  const text = String(raw ?? '')
  const all = new RegExp(PLACE_MARK.source, 'gi')
  const m = text.match(all)
  if (!m?.length) return { text: text.trim(), query: null }
  const first = m[0].match(PLACE_MARK)
  return {
    text: text.replace(all, '').replace(/\n{3,}/g, '\n\n').trim(),
    query: first?.[1]?.trim() || null,
  }
}

/** 流式回答里还没闭合的地点标记也要先藏起来，避免用户看到半截标记 */
function visibleLiveAnswer(text: string) {
  const i = text.search(/\[\[\s*SJ_PLACE\s*[:：]|<sj-route(?:>|$)/i)
  return i >= 0 ? text.slice(0, i) : text
}

function Dots() {
  return <span className="sj-dots" aria-hidden="true"><i /><i /><i /></span>
}

/** 长按 550ms 唤出操作条；正在选中文字时不触发 */
function useLongPress(onLongPress: () => void) {
  const timer = useRef<number | null>(null)
  const clear = () => {
    if (timer.current != null) { window.clearTimeout(timer.current); timer.current = null }
  }
  return {
    onPointerDown: () => {
      clear()
      timer.current = window.setTimeout(() => {
        timer.current = null
        if (!window.getSelection()?.toString()) onLongPress()
      }, 550)
    },
    onPointerUp: clear,
    onPointerLeave: clear,
    onPointerCancel: clear,
    onContextMenu: (e: React.MouseEvent) => { e.preventDefault(); onLongPress() },
  }
}

function ThinkBlock({ text, elapsed, live = false, phase }: {
  text: string
  elapsed?: number
  live?: boolean
  phase?: 'thinking' | 'answering'
}) {
  const [open, setOpen] = useState(false)
  const touched = useRef(false)
  const bodyRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (live && phase === 'answering' && !touched.current) setOpen(false)
  }, [live, phase])

  useEffect(() => {
    if (live && open && bodyRef.current) bodyRef.current.scrollTop = bodyRef.current.scrollHeight
  }, [text, live, open])

  const thinkingNow = live && phase === 'thinking'
  const label = thinkingNow ? '思考中…' : `已思考 ${elapsed || 0}s`

  return (
    <div className="sj-think">
      <button
        type="button"
        className={`sj-think-pill${thinkingNow ? ' live' : ''}`}
        onClick={() => { touched.current = true; setOpen((v) => !v) }}
        aria-expanded={open}
        aria-label="思考过程"
      >
        <span className="sj-think-bulb" aria-hidden="true" />
        {label}
        {thinkingNow && <Dots />}
      </button>
      {open && <div className="sj-think-body" ref={bodyRef}>{text || '正在理解你的问题…'}</div>}
    </div>
  )
}

function UserMessage({ m, onLongPress, onPhoto }: {
  m: Msg
  onLongPress: () => void
  onPhoto: (url: string) => void
}) {
  const lp = useLongPress(onLongPress)
  return (
    <div className="sj-msg user" {...lp}>
      {!!m.photos?.length && (
        <div className={`sj-msg-photos n${Math.min(3, m.photos.length)}`}>
          {m.photos.map((p) => <img key={p} src={p} alt="已上传图片" onClick={() => onPhoto(p)} />)}
        </div>
      )}
      {m.content ? <div className="sj-msg-text">{m.content}</div> : null}
    </div>
  )
}

function PlaceCard({ query, onConfirm }: { query: string; onConfirm: (p: PlaceChoice) => void }) {
  const [term, setTerm] = useState(query)
  const [items, setItems] = useState<PlaceCandidate[]>([])
  const [selected, setSelected] = useState<PlaceCandidate | null>(null)
  const [point, setPoint] = useState<{ lng: number; lat: number } | null>(null)
  const [address, setAddress] = useState('')
  const [mapKey, setMapKey] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)

  function choose(item: PlaceCandidate) {
    setSelected(item)
    setPoint({ lng: item.lng, lat: item.lat })
    setAddress(item.address || item.area || '')
    setMapKey((k) => k + 1)
  }

  async function search(next?: string) {
    const q = String(next ?? term).trim()
    if (q.length < 2) { setItems([]); setError(''); return }
    setBusy(true); setError(''); setDone(false)
    try {
      const r = await api.get<{ candidates: PlaceCandidate[] }>(`/api/geo/search?q=${encodeURIComponent(q)}`)
      const list = r.candidates ?? []
      setItems(list)
      const local = list.find((x) => (x.lng >= 99.5 && x.lng <= 101.5 && x.lat >= 24.5 && x.lat <= 26.5) || !!x.area?.includes('大理'))
      if (local) choose(local)
      else { setSelected(null); setPoint(null); setMapKey((k) => k + 1) }
    } catch (e: any) {
      setError(e?.message || '搜索失败，直接在地图上点也可以')
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => { if (query.trim()) void search(query) }, []) // eslint-disable-line react-hooks/exhaustive-deps

  function confirm() {
    if (!point || done) return
    const name = selected?.name || (address ? address.split(/[，,]/)[0] : '') || term.trim() || '地图选点'
    onConfirm({ name, address: selected?.address || address || null, lng: point.lng, lat: point.lat })
    setDone(true)
  }

  return (
    <div className="sj-chat-place">
      <div className="sj-chat-place-head">
        <div>
          <b>地点确认</b>
          <span>{done ? '已确认，继续处理中…' : '按描述找到的位置，确认或在地图上调整'}</span>
        </div>
      </div>
      <form className="sj-chat-place-search" onSubmit={(e) => { e.preventDefault(); void search(term) }}>
        <input value={term} onChange={(e) => setTerm(e.target.value)} placeholder="搜地点，比如 大理古城人民路" aria-label="搜索地点" />
        <button type="submit" disabled={busy}>{busy ? '搜…' : '搜索'}</button>
      </form>
      {items.length > 0 && (
        <div className="sj-chat-place-list">
          {items.map((item) => (
            <button key={item.id} type="button" className={selected?.id === item.id ? 'on' : ''} onClick={() => choose(item)}>
              <b>{item.name}</b>
              <span>{[item.area, item.address].filter(Boolean).join(' · ') || '地图上的这个点'}</span>
            </button>
          ))}
        </div>
      )}
      {!items.length && !busy && error && <p className="sj-error">{error}</p>}
      <div className="sj-chat-place-foot">
        <span>{selected ? `${selected.name}${selected.address ? ` · ${selected.address}` : ''}` : address || '没搜到大理的地点就点地图选'}</span>
        <button type="button" className="sj-btn" disabled={!point || busy || done} onClick={confirm}>
          {done ? '已确认' : '就是这里，继续'}
        </button>
      </div>
      <div className="sj-chat-place-map">
        <LocationPicker
          key={mapKey}
          value={point}
          onChange={(v) => {
            setPoint(v)
            if (!v) { setSelected(null); setAddress('') }
          }}
          onAddress={setAddress}
        />
      </div>
    </div>
  )
}

function AssistantMessage({ m, copied, onCopy, onRetry, onLongPress, onPlaceConfirm, onPickLocation }: {
  m: Msg
  copied: string | null
  onCopy: (id: string, text: string) => void
  onRetry: () => void
  onLongPress: () => void
  onPlaceConfirm: (p: PlaceChoice) => void
  onPickLocation: () => void
}) {
  const lp = useLongPress(onLongPress)
  const parsed = splitPlaceMarker(m.content)
  const placeQuery = m.placeQuery ?? parsed.query
  const asksLocation = !placeQuery && /(经纬度|lng\s*\/\s*lat|经纬|请[^。！？\n]{0,10}坐标|需要[^。！？\n]{0,10}坐标|提供[^。！？\n]{0,10}坐标|填写[^。！？\n]{0,10}坐标|给我[^。！？\n]{0,6}坐标|发我[^。！？\n]{0,6}坐标)/i.test(parsed.text)
  return (
    <div className={`sj-msg assistant${m.error ? ' has-error' : ''}`} {...lp}>
      {m.thinking ? <ThinkBlock text={m.thinking} elapsed={m.elapsed} /> : null}
      {parsed.text
        ? <div className="sj-md" dangerouslySetInnerHTML={{ __html: renderMarkdown(parsed.text) }} />
        : null}
      {placeQuery ? <PlaceCard query={placeQuery} onConfirm={onPlaceConfirm} /> : null}
      {m.routePlan && <ChatRoute plan={m.routePlan} />}
      {asksLocation && (
        <button type="button" className="sj-btn ghost sj-place-fallback" onClick={onPickLocation}>
          不填经纬度，在地图上选地点
        </button>
      )}
      {!parsed.text && !placeQuery && m.stopped && <p className="sj-hint">已停止生成。</p>}
      {m.error && <p className="sj-error">{m.error}</p>}
      <div className="sj-msg-foot">
        {!m.thinking && !!m.elapsed && <span>{m.elapsed}s</span>}
        {m.stopped && <span>已停止</span>}
        {parsed.text && (
          <button type="button" onClick={() => onCopy(m.id, parsed.text)}>{copied === m.id ? '已复制' : '复制'}</button>
        )}
        {m.error && <button type="button" onClick={onRetry}>重试</button>}
      </div>
    </div>
  )
}

export default function Chat() {
  const { user, loading } = useAuth()
  const setChatFullscreen = useOutletContext<(open: boolean) => void>()
  const [chatOpen, setChatOpen] = useState(false)
  const [msgs, setMsgs] = useState<Msg[]>([{ id: 'hello', role: 'assistant', content: HELLO }])
  const [live, setLive] = useState<Live | null>(null)
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [photos, setPhotos] = useState<string[]>([])
  const [place, setPlace] = useState<PlaceChoice | null>(null)
  const [health, setHealth] = useState<{ enabled: boolean; model: string; baseUrl: boolean } | null>(null)
  const [copied, setCopied] = useState<string | null>(null)
  const [showJump, setShowJump] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [history, setHistory] = useState<HistoryItem[]>([])
  const [sheet, setSheet] = useState<Msg | null>(null)
  const [confirmNew, setConfirmNew] = useState(false)
  const [lightbox, setLightbox] = useState<string | null>(null)
  const [placeOpen, setPlaceOpen] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const liveRef = useRef<Live | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const stoppedRef = useRef(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const atBottomRef = useRef(true)
  const restoredRef = useRef(false)

  const started = chatOpen
  const active = !!live

  useEffect(() => {
    setChatFullscreen(chatOpen)
    return () => setChatFullscreen(false)
  }, [chatOpen, setChatFullscreen])

  // 软键盘弹出时用 visualViewport 的高度，保证输入框和发送键始终在可视区
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    const apply = () => {
      document.documentElement.style.setProperty('--sj-vvh', `${Math.round(vv.height)}px`)
      const el = scrollRef.current
      if (el && atBottomRef.current) requestAnimationFrame(() => { el.scrollTop = el.scrollHeight })
    }
    apply()
    vv.addEventListener('resize', apply)
    vv.addEventListener('scroll', apply)
    return () => {
      vv.removeEventListener('resize', apply)
      vv.removeEventListener('scroll', apply)
      document.documentElement.style.removeProperty('--sj-vvh')
    }
  }, [])

  // 回来/刷新恢复上次对话；当前对话存 sessionStorage，历史存 localStorage
  useEffect(() => {
    restoredRef.current = false
    if (!user) { restoredRef.current = true; return }
    try {
      const raw = sessionStorage.getItem(curKey(user.id))
      if (raw) {
        const data = JSON.parse(raw)
        if (Array.isArray(data?.msgs) && data.msgs.length) {
          setMsgs(data.msgs.map((m: Msg) => ({ ...m, id: m.id || uid() })))
        }
        if (data?.chatOpen) setChatOpen(true)
      }
      const hist = localStorage.getItem(histKey(user.id))
      if (hist) {
        const list = JSON.parse(hist)
        if (Array.isArray(list)) setHistory(list.slice(0, 20))
      }
    } catch { /* 存储坏了就当新对话 */ }
    restoredRef.current = true
  }, [user?.id])

  useEffect(() => {
    if (!user || !restoredRef.current) return
    const timer = window.setTimeout(() => {
      try {
        const keep = msgs.filter((m) => m.id !== 'hello')
        sessionStorage.setItem(curKey(user.id), JSON.stringify({ v: 1, msgs: keep, chatOpen }))
      } catch { /* 空间满就算了 */ }
    }, 120)
    return () => window.clearTimeout(timer)
  }, [msgs, chatOpen, user?.id])

  function saveHistory(list: HistoryItem[]) {
    setHistory(list)
    if (!user) return
    try { localStorage.setItem(histKey(user.id), JSON.stringify(list.slice(0, 20))) } catch { /* ignore */ }
  }

  function putLive(next: Live | null) {
    liveRef.current = next
    setLive(next)
  }

  useEffect(() => {
    api.get<{ enabled: boolean; model: string; baseUrl: boolean }>('/api/chat/health').then(setHealth).catch(() => setHealth(null))
  }, [])

  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => {
      const l = liveRef.current
      if (!l) return
      const next = { ...l, elapsed: Math.max(1, Math.floor((Date.now() - l.startedAt) / 1000)) }
      liveRef.current = next
      setLive(next)
    }, 1000)
    return () => clearInterval(timer)
  }, [active])

  function pinToBottom() {
    const el = scrollRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
    requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight
      requestAnimationFrame(() => {
        el.scrollTop = el.scrollHeight
        onScroll()
      })
    })
  }

  function onScroll() {
    const el = scrollRef.current
    if (!el) return
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight
    atBottomRef.current = distance < 80
    setShowJump(distance >= 120)
  }

  useEffect(() => {
    if (atBottomRef.current) pinToBottom()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [msgs, live?.answer, live?.thinking])

  useEffect(() => {
    if (started) pinToBottom()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [started])

  function append(kind: 'thinking' | 'answer', chunk: string) {
    const l = liveRef.current
    if (!l || !chunk) return
    const next = kind === 'thinking'
      ? { ...l, thinking: l.thinking + chunk, phase: 'thinking' as const }
      : { ...l, answer: l.answer + chunk, phase: 'answering' as const }
    liveRef.current = next
    setLive(next)
  }

  function setLiveError(message: string) {
    const l = liveRef.current
    if (!l) return
    const next = { ...l, error: message }
    liveRef.current = next
    setLive(next)
  }

  function finalize(stopped = false) {
    const l = liveRef.current
    if (!l) return
    const raw = (l.answer || '').trim()
    const route = splitRouteMarker(raw)
    const parsed = splitPlaceMarker(route.text)
    const content = parsed.text
    const placeQuery = parsed.query ?? undefined
    const routePlan = route.plan ?? undefined
    const thinking = (l.thinking || '').trim()
    const wasStopped = stopped || stoppedRef.current
    const hasError = !!l.error
    const message = l.error || (route.invalid ? '行程信息不完整，请重新描述地点和时间。' : (!content && !wasStopped && !placeQuery && !routePlan ? '助理没有返回内容' : ''))
    const elapsed = Math.max(1, Math.floor((Date.now() - l.startedAt) / 1000))
    putLive(null)
    setMsgs((list) => [
      ...list,
      {
        id: uid(),
        role: 'assistant',
        content,
        placeQuery,
        routePlan,
        thinking: thinking || undefined,
        elapsed,
        stopped: wasStopped || undefined,
        error: message || (hasError ? l.error : undefined),
      },
    ])
  }

  async function fallbackNonStream(payload: { role: string; content: string }[]) {
    try {
      const r = await api.post<{ reply: string }>('/api/chat', { messages: payload })
      const l = liveRef.current
      if (l) {
        const next = { ...l, answer: r.reply, phase: 'answering' as const }
        liveRef.current = next
        setLive(next)
      }
      finalize()
    } catch (e: any) {
      setLiveError(e?.message || '智能体连接失败')
      finalize()
    }
  }

  // 模型需要看到图片 URL；界面上图片只以缩略图显示
  function toPayload(list: Msg[]) {
    return list
      .filter((m) => m.content.trim() || m.photos?.length)
      .map((m) => ({
        role: m.role,
        content: [
          m.content.trim(),
          m.photos?.length ? `（已上传图片：${m.photos.join(' ')}）` : '',
        ].filter(Boolean).join('\n\n'),
      }))
  }

  async function send(content?: string, opts?: { appendUser?: boolean; history?: Msg[]; photos?: string[]; attachPlace?: boolean }) {
    const said = (content ?? text).trim()
    const attachments = opts?.photos ?? photos
    const placeForSend = opts?.attachPlace === false ? null : place
    if ((!said && !attachments.length && !placeForSend) || liveRef.current) return
    if (placeForSend && !said) {
      setError('先写一句文字，选好的地点会跟着一起发送。')
      return
    }
    if (!user) { setError('登录后才能对话'); return }
    setChatOpen(true)

    const placeLine = placeForSend
      ? `地点：${placeForSend.name}${placeForSend.address ? `（${placeForSend.address}）` : ''}，坐标 ${placeForSend.lng},${placeForSend.lat}。`
      : ''
    const messageContent = [said, placeLine].filter(Boolean).join('\n\n')
    const base = opts?.history ?? msgs
    const userMsg: Msg = {
      id: uid(),
      role: 'user',
      content: messageContent,
      photos: attachments.length ? attachments : undefined,
    }
    const history = opts?.appendUser === false ? base : [...base, userMsg]
    if (opts?.appendUser !== false) setMsgs(history)

    setText(''); setPhotos([]); setPlace(null); setError('')
    stoppedRef.current = false
    atBottomRef.current = true
    setShowJump(false)
    putLive({ thinking: '', answer: '', phase: 'thinking', elapsed: 0, startedAt: Date.now() })
    pinToBottom()

    const controller = new AbortController()
    abortRef.current = controller
    const payload = toPayload(history)

    try {
      const res = await fetch('/api/chat/stream', {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ messages: payload }),
        signal: controller.signal,
      })

      if (res.status === 404) { await fallbackNonStream(payload); return }
      if (!res.ok) {
        const detail = await res.text().catch(() => '')
        if (res.status === 401) throw new Error('登录状态已失效，重新登录一次即可。')
        throw new Error(`智能体 ${res.status}${detail ? `：${detail.slice(0, 80)}` : ''}`)
      }
      if (!res.body) throw new Error('智能体没有返回内容')

      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buf = ''
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
        let idx = buf.indexOf('\n\n')
        while (idx >= 0) {
          const block = buf.slice(0, idx)
          buf = buf.slice(idx + 2)
          for (const line of block.split('\n')) {
            if (!line.startsWith('data:')) continue
            const raw = line.slice(5).trim()
            if (!raw) continue
            let ev: any
            try { ev = JSON.parse(raw) } catch { continue }
            if (ev.type === 'thinking' && ev.text) append('thinking', ev.text)
            else if (ev.type === 'answer' && ev.text) append('answer', ev.text)
            else if (ev.type === 'error' && ev.message) setLiveError(ev.message)
            else if (ev.type === 'done') { finalize(); return }
          }
          idx = buf.indexOf('\n\n')
        }
      }
      finalize()
    } catch (e: any) {
      if (stoppedRef.current) { finalize(true); return }
      const msg = e?.name === 'AbortError'
        ? '等太久了，助理没有回话。再发一次，或者换个说法。'
        : (e?.message || '智能体连接失败')
      setLiveError(msg)
      finalize()
    } finally {
      abortRef.current = null
    }
  }

  function stop() {
    stoppedRef.current = true
    abortRef.current?.abort()
  }

  function retry() {
    const lastUser = [...msgs].reverse().find((m) => m.role === 'user')
    if (!lastUser) return
    const base = msgs.slice()
    const tail = base[base.length - 1]
    if (tail?.role === 'assistant' && (tail.error || tail.stopped)) base.pop()
    setMsgs(base)
    void send(lastUser.content, { appendUser: false, history: base, photos: lastUser.photos })
  }

  function quote(m: Msg) {
    const body = m.content.trim().slice(0, 400)
    setText(`> ${body.replace(/\n/g, '\n> ')}\n\n`)
    setSheet(null)
    setChatOpen(true)
    setTimeout(() => document.querySelector<HTMLTextAreaElement>('.sj-composer textarea')?.focus(), 60)
  }

  function resetConversation() {
    stoppedRef.current = true
    abortRef.current?.abort()
    putLive(null)
    setMsgs([{ id: uid(), role: 'assistant', content: HELLO }])
    setError(''); setPhotos([]); setText(''); setPlace(null); setCopied(null)
    setHistoryOpen(false)
  }

  function startNewChat() {
    setConfirmNew(false)
    setMenuOpen(false)
    const said = msgs.filter((m) => m.role === 'user')
    if (said.length) {
      const item: HistoryItem = {
        id: uid(),
        title: (said[0].content || '图片对话').slice(0, 30),
        at: Date.now(),
        msgs: msgs.filter((m) => m.id !== 'hello'),
      }
      saveHistory([item, ...history].slice(0, 20))
    }
    resetConversation()
  }

  function openNewChat() {
    setMenuOpen(false)
    if (msgs.some((m) => m.role === 'user')) setConfirmNew(true)
    else resetConversation()
  }

  function openHistoryItem(item: HistoryItem) {
    stoppedRef.current = true
    abortRef.current?.abort()
    putLive(null)
    setMsgs(item.msgs.length ? item.msgs : [{ id: uid(), role: 'assistant', content: HELLO }])
    setHistoryOpen(false)
    setChatOpen(true)
    setError('')
  }

  async function pickFiles(e: React.ChangeEvent<HTMLInputElement>) {
    const room = Math.max(0, 3 - photos.length)
    for (const f of Array.from(e.target.files ?? []).slice(0, room)) {
      try {
        const r = await uploadImage(f)
        setPhotos((p) => (p.length >= 3 || p.includes(r.url) ? p : [...p, r.url]))
      } catch (err: any) { setError(err.message) }
    }
    if (fileRef.current) fileRef.current.value = ''
  }

  async function copy(id: string, content: string) {
    const legacy = () => {
      const area = document.createElement('textarea')
      area.value = content
      area.style.position = 'fixed'
      area.style.opacity = '0'
      document.body.appendChild(area)
      area.select()
      const ok = document.execCommand('copy')
      area.remove()
      if (!ok) throw new Error('copy failed')
    }
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(content)
      else legacy()
      setCopied(id)
      setTimeout(() => setCopied(null), 1600)
    } catch {
      try {
        legacy()
        setCopied(id)
        setTimeout(() => setCopied(null), 1600)
      } catch {
        setError('复制失败，请手动选择文本。')
      }
    }
  }

  const composer = (sticky: boolean) => (
    <form
      className="sj-composer"
      onSubmit={(e) => { e.preventDefault(); if (!active) void send() }}
    >
      {sticky && (
        <>
          <button type="button" className="sj-plus" onClick={() => fileRef.current?.click()} disabled={photos.length >= 3} title="传图片" aria-label="上传图片">＋</button>
          <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={pickFiles} />
          <button type="button" className="sj-plus sj-placebtn" onClick={() => setPlaceOpen(true)} disabled={!user || active} title="地图选点" aria-label="地图选点">
            <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 21s6-5.4 6-11a6 6 0 1 0-12 0c0 5.6 6 11 6 11Z" />
              <circle cx="12" cy="10" r="2.2" />
            </svg>
          </button>
        </>
      )}
      <textarea
        rows={1}
        onFocus={() => { if (!sticky) setChatOpen(true) }}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={!user ? '登录后开始…' : health?.enabled === false ? '智能体未接入，暂不能对话' : active ? '生成中…' : '和时鉴聊聊…'}
        disabled={!user || health?.enabled === false}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            if (!active) void send()
          }
        }}
      />
      {active ? (
        <button className="sj-send stop" type="button" onClick={stop} aria-label="停止生成">
          <span className="sj-stop-ico" aria-hidden="true" />
        </button>
      ) : (
        <button className="sj-send" type="submit" disabled={!user || (!text.trim() && (photos.length === 0 || !!place)) || health?.enabled === false} aria-label="发送">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M5 12h13M12 5l7 7-7 7" />
          </svg>
        </button>
      )}
    </form>
  )

  if (!started) {
    return (
      <div className="sj-ai">
        <div className="sj-ai-map" aria-hidden="true" />
        <div className="sj-ai-inner">
          <div className="sj-ai-copy">
            <div className="sj-eyebrow">SHIJIAN INTELLIGENCE</div>
            <h1>今天，想在大理<br />遇见什么？</h1>
            <p className="sj-ai-sub">问一处风景，也问一种生活。</p>

            {composer(false)}

            {!loading && !user ? (
              <div className="sj-login-tip">
                <span>登录后就能对话。身份只认 xjdao 返回的账号，不动你的稻米。</span>
                <Link className="sj-btn" to="/login?next=/chat">去登录</Link>
              </div>
            ) : (
              <div className="sj-chips">
                {CHIPS.map((c, i) => (
                  <button key={c} className={`sj-chip${i === 0 ? ' on' : ''}`} disabled={active || !user || health?.enabled === false} onClick={() => void send(c)}>{c}</button>
                ))}
              </div>
            )}

            <p className="sj-ai-note">
              {health?.enabled ? '智能体已连接' : '智能体未连接（服务未启动）'}
              {' · '}发布、抢单、提交、写链都会真实落库；付款只给收银台链接，不替用户付。
            </p>
            {error && <p className="sj-error">{error}</p>}
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="sj-chat">
      <aside className="sj-chat-side">
        <div className="sj-side-title">AI 助手</div>
        <p className="sj-side-sub">说一句话，事就办了。下面是常用动作。</p>
        <div className="sj-side-list">
          {SHORTCUTS.map((s) => (
            <button key={s.label} className="sj-side-item" disabled={active || !user || health?.enabled === false} onClick={() => void send(s.say)}>
              {s.label}
            </button>
          ))}
        </div>
        <div className="sj-side-foot">
          助理只会返回真实接口结果；付款给链接，不代付。
        </div>
      </aside>

      <section className="sj-chat-main">
        <header className="sj-chat-head">
          <button className="sj-iconbtn" type="button" onClick={() => setChatOpen(false)} aria-label="返回">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M15 5l-7 7 7 7" />
            </svg>
          </button>
          <div className="sj-chat-title">
            <b>AI 助手</b>
            <span
              className={`sj-dot${health?.enabled ? ' on' : ''}`}
              title={health?.enabled ? '智能体在线' : '智能体未连接'}
              aria-label={health?.enabled ? '智能体在线' : '智能体未连接'}
            />
          </div>
          <button className="sj-iconbtn" type="button" onClick={() => setMenuOpen((v) => !v)} aria-label="更多" aria-expanded={menuOpen}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
              <circle cx="5" cy="12" r="1.7" /><circle cx="12" cy="12" r="1.7" /><circle cx="19" cy="12" r="1.7" />
            </svg>
          </button>
          {menuOpen && (
            <>
              <div className="sj-menu-mask" onClick={() => setMenuOpen(false)} />
              <div className="sj-chat-menu" role="menu">
                <button type="button" role="menuitem" onClick={openNewChat}>新对话</button>
                <button type="button" role="menuitem" onClick={() => { setHistoryOpen(true); setMenuOpen(false) }}>
                  最近对话{history.length ? ` · ${history.length}` : ''}
                </button>
              </div>
            </>
          )}
        </header>

        {health && !health.enabled && (
          <p className="sj-error">助手当前未启用（HERMES_MODE=off 或网关没起），先把网关拉起来再聊。</p>
        )}

        <div className="sj-messages" ref={scrollRef} onScroll={onScroll}>
          {msgs.map((m) => (
            m.role === 'user'
              ? <UserMessage key={m.id} m={m} onLongPress={() => setSheet(m)} onPhoto={setLightbox} />
              : <AssistantMessage key={m.id} m={m} copied={copied} onCopy={copy} onRetry={retry} onLongPress={() => setSheet(m)}
                  onPickLocation={() => setPlaceOpen(true)}
                  onPlaceConfirm={(p) => {
                    if (active) return
                    void send(`确认地点：${p.name}${p.address ? `（${p.address}）` : ''}，坐标 ${p.lng},${p.lat}。请继续发布。`, { attachPlace: false })
                  }} />
          ))}

          {live && (
            <div className="sj-msg assistant live">
              <ThinkBlock text={live.thinking} elapsed={live.elapsed} live phase={live.phase} />
              {live.answer
                ? <div className="sj-md" dangerouslySetInnerHTML={{ __html: renderMarkdown(visibleLiveAnswer(live.answer)) }} />
                : null}
              {live.phase === 'answering' && <span className="sj-caret" aria-hidden="true" />}
              {live.phase === 'answering' && (
                <div className="sj-live-status"><Dots />正在回答 · {live.elapsed}s</div>
              )}
              {live.error && <p className="sj-error">{live.error}</p>}
            </div>
          )}
        </div>

        {showJump && (
          <button type="button" className="sj-jump" onClick={pinToBottom}>↓ 最新</button>
        )}

        {photos.length > 0 && (
          <div className="sj-photos">
            {photos.map((p) => (
              <div className="sj-photo" key={p}>
                <img src={p} alt="待发送图片" />
                <button type="button" aria-label="移除这张图片" onClick={() => setPhotos((list) => list.filter((x) => x !== p))}>×</button>
              </div>
            ))}
            <span className="sj-photo-count">{photos.length}/3</span>
          </div>
        )}

        {place && (
          <div className="sj-place-attach">
            <span className="sj-place-attach-pin" aria-hidden="true">◎</span>
            <div className="sj-place-attach-copy">
              <b>{place.name}</b>
              <span>{place.address || `${place.lng}, ${place.lat}`}</span>
              {!text.trim() && <em>再写一句文字，地点会一起发送</em>}
            </div>
            <button type="button" aria-label="移除待发送地点" onClick={() => setPlace(null)}>×</button>
          </div>
        )}

        {composer(true)}
        {error && <p className="sj-error">{error}</p>}

        {historyOpen && (
          <div className="sj-history">
            <div className="sj-history-head">
              <b>最近对话</b>
              <button className="sj-iconbtn" type="button" onClick={() => setHistoryOpen(false)} aria-label="关闭">×</button>
            </div>
            {history.length ? (
              <div className="sj-history-list">
                {history.map((h) => (
                  <button key={h.id} type="button" className="sj-history-item" onClick={() => openHistoryItem(h)}>
                    <span>{h.title}</span>
                    <small>{new Date(h.at).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</small>
                  </button>
                ))}
              </div>
            ) : <p className="sj-hint">还没有历史对话。点「新对话」时，当前这段会存到这里。</p>}
          </div>
        )}
      </section>

      {sheet && (
        <div className="sj-sheet-mask" onClick={() => setSheet(null)}>
          <div className="sj-sheet" onClick={(e) => e.stopPropagation()}>
            <button type="button" onClick={() => { void copy(sheet.id, sheet.content); setSheet(null) }}>复制</button>
            {sheet.role === 'assistant' && <button type="button" onClick={() => { setSheet(null); retry() }}>重新生成</button>}
            {sheet.content && <button type="button" onClick={() => quote(sheet)}>引用</button>}
            <button type="button" className="cancel" onClick={() => setSheet(null)}>取消</button>
          </div>
        </div>
      )}

      {confirmNew && (
        <div className="sj-sheet-mask" onClick={() => setConfirmNew(false)}>
          <div className="sj-sheet" onClick={(e) => e.stopPropagation()}>
            <p className="sj-sheet-title">开始新对话？</p>
            <p className="sj-sheet-sub">当前这段会存进「最近对话」，之后还能找回来。</p>
            <div className="sj-sheet-row">
              <button type="button" onClick={() => setConfirmNew(false)}>取消</button>
              <button type="button" className="danger" onClick={startNewChat}>开始新对话</button>
            </div>
          </div>
        </div>
      )}

      {placeOpen && (
        <div className="sj-chat-place-mask" onClick={() => setPlaceOpen(false)}>
          <div className="sj-chat-place-modal" onClick={(e) => e.stopPropagation()}>
            <div className="sj-chat-place-modal-head">
              <b>选择地点</b>
              <button type="button" onClick={() => setPlaceOpen(false)} aria-label="关闭">×</button>
            </div>
            <PlaceCard query="" onConfirm={(p) => {
              setPlace(p)
              setPlaceOpen(false)
              setError('')
            }} />
          </div>
        </div>
      )}

      {lightbox && (
        <div className="sj-lightbox" onClick={() => setLightbox(null)}>
          <img src={lightbox} alt="图片预览" />
        </div>
      )}
    </div>
  )
}
