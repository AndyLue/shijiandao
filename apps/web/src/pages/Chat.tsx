import { useEffect, useRef, useState } from 'react'
import { Link, useOutletContext } from 'react-router-dom'
import { api } from '../lib/api.ts'
import { useAuth } from '../lib/auth.tsx'
import { uploadImage } from '../lib/upload.ts'
import { renderMarkdown } from '../lib/markdown.ts'

type Msg = {
  id: string
  role: 'user' | 'assistant'
  content: string
  thinking?: string
  elapsed?: number
  stopped?: boolean
  error?: string
}

type Live = {
  thinking: string
  answer: string
  phase: 'thinking' | 'answering'
  elapsed: number
  startedAt: number
  error?: string
}

const CHIPS = [
  '有什么活可以接',
  '帮我发个任务',
  '写条实践链',
]

const SHORTCUTS = [
  { label: '逛市场，看看有什么活', say: '有什么活可以接？' },
  { label: '发布一个任务', say: '帮我发个任务' },
  { label: '写一条实践链', say: '把今天做的事写进实践链' },
  { label: '查我发布的东西', say: '我发布的东西现在什么状态' },
]

const HELLO = '我是时鉴的助理。你可以让我发任务、上架商品、抢单、提交成果、写实践链。说一句话就行。'

const uid = () => Math.random().toString(36).slice(2, 10)

function Dots() {
  return <span className="sj-dots" aria-hidden="true"><i /><i /><i /></span>
}

function ThinkBlock({ text, elapsed, live = false, phase, defaultOpen = false }: {
  text: string
  elapsed?: number
  live?: boolean
  phase?: 'thinking' | 'answering'
  defaultOpen?: boolean
}) {
  const [open, setOpen] = useState(defaultOpen)
  const touched = useRef(false)
  const bodyRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (live && phase === 'answering' && !touched.current) setOpen(false)
  }, [live, phase])

  useEffect(() => {
    if (live && open && bodyRef.current) bodyRef.current.scrollTop = bodyRef.current.scrollHeight
  }, [text, live, open])

  const tail = text.trim().split('\n').filter(Boolean).slice(-1)[0]?.slice(-90) || '正在理解你的问题…'
  const thinkingNow = live && phase === 'thinking'

  return (
    <div className="sj-think">
      <button
        type="button"
        className={`sj-think-head${thinkingNow ? ' live' : ''}`}
        onClick={() => { touched.current = true; setOpen((v) => !v) }}
        aria-expanded={open}
      >
        <span className="sj-think-label">{thinkingNow ? '深度思考' : '思考过程'}</span>
        {thinkingNow && <Dots />}
        <span className="sj-think-time">{elapsed ? `${elapsed}s` : ''}</span>
        <svg className={`sj-chev${open ? ' open' : ''}`} width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
          <path d="M6 3.8L10.4 8 6 12.2" />
        </svg>
      </button>
      {open ? (
        <div className="sj-think-body" ref={bodyRef}>{text || '正在理解你的问题…'}</div>
      ) : (
        <div className="sj-think-preview">{tail}</div>
      )}
    </div>
  )
}

function AssistantMessage({ m, copied, onCopy, onRetry }: {
  m: Msg
  copied: string | null
  onCopy: (id: string, text: string) => void
  onRetry: () => void
}) {
  return (
    <div className={`sj-msg assistant${m.error ? ' has-error' : ''}`}>
      {m.thinking ? <ThinkBlock text={m.thinking} elapsed={m.elapsed} /> : null}
      {m.content
        ? <div className="sj-md" dangerouslySetInnerHTML={{ __html: renderMarkdown(m.content) }} />
        : null}
      {!m.content && m.stopped && <p className="sj-hint">已停止生成。</p>}
      {m.error && <p className="sj-error">{m.error}</p>}
      <div className="sj-msg-foot">
        {!m.thinking && !!m.elapsed && <span>{m.elapsed}s</span>}
        {m.stopped && <span>已停止</span>}
        {m.content && (
          <button type="button" onClick={() => onCopy(m.id, m.content)}>{copied === m.id ? '已复制' : '复制'}</button>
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
  const [health, setHealth] = useState<{ enabled: boolean; model: string; baseUrl: boolean } | null>(null)
  const [copied, setCopied] = useState<string | null>(null)
  const [showJump, setShowJump] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const liveRef = useRef<Live | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const stoppedRef = useRef(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const atBottomRef = useRef(true)

  const started = chatOpen
  const active = !!live

  useEffect(() => {
    setChatFullscreen(chatOpen)
    return () => setChatFullscreen(false)
  }, [chatOpen, setChatFullscreen])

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
    const content = (l.answer || '').trim()
    const thinking = (l.thinking || '').trim()
    const wasStopped = stopped || stoppedRef.current
    const hasError = !!l.error
    const message = l.error || (!content && !wasStopped ? '助理没有返回内容' : '')
    const elapsed = Math.max(1, Math.floor((Date.now() - l.startedAt) / 1000))
    putLive(null)
    setMsgs((list) => [
      ...list,
      {
        id: uid(),
        role: 'assistant',
        content,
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

  async function send(content?: string, opts?: { appendUser?: boolean; history?: Msg[] }) {
    const said = (content ?? text).trim()
    if (!said || liveRef.current) return
    if (!user) { setError('登录后才能对话'); return }
    setChatOpen(true)

    const base = opts?.history ?? msgs
    const attachments = photos
    const userMsg: Msg = {
      id: uid(),
      role: 'user',
      content: attachments.length ? `${said}\n\n（已上传图片：${attachments.join(' ')}）` : said,
    }
    const history = opts?.appendUser === false ? base : [...base, userMsg]
    if (opts?.appendUser !== false) setMsgs(history)

    setText(''); setPhotos([]); setError('')
    stoppedRef.current = false
    atBottomRef.current = true
    setShowJump(false)
    putLive({ thinking: '', answer: '', phase: 'thinking', elapsed: 0, startedAt: Date.now() })
    pinToBottom()

    const controller = new AbortController()
    abortRef.current = controller
    const payload = history.filter((m) => m.content.trim()).map((m) => ({ role: m.role, content: m.content }))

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
    void send(lastUser.content, { appendUser: false, history: base })
  }

  function reset() {
    stoppedRef.current = true
    abortRef.current?.abort()
    putLive(null)
    setMsgs([{ id: uid(), role: 'assistant', content: HELLO }])
    setError(''); setPhotos([]); setText(''); setCopied(null)
  }

  async function pickFiles(e: React.ChangeEvent<HTMLInputElement>) {
    for (const f of Array.from(e.target.files ?? []).slice(0, 3)) {
      try { const r = await uploadImage(f); setPhotos((p) => [...p, r.url]) } catch (err: any) { setError(err.message) }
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
          <button type="button" className="sj-plus" onClick={() => fileRef.current?.click()} title="传图片" aria-label="上传图片">＋</button>
          <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={pickFiles} />
        </>
      )}
      <textarea
        rows={1}
        autoFocus={sticky}
        onFocus={() => { if (!sticky) setChatOpen(true) }}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={!user ? '登录后开始…' : health?.enabled === false ? '智能体未接入，暂不能对话' : active ? '正在生成，可点右侧停止…' : '和时鉴聊聊…'}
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
        <button className="sj-send" type="submit" disabled={!user || !text.trim() || health?.enabled === false} aria-label="发送">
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
          <button className="sj-back" type="button" onClick={() => setChatOpen(false)}>← 返回</button>
          <button className="sj-back" type="button" onClick={reset}>新对话</button>
          <span className="sj-status">{health?.enabled ? '智能体已连接' : '智能体未连接'}</span>
        </header>

        {health && !health.enabled && (
          <p className="sj-error">助手当前未启用（HERMES_MODE=off 或网关没起），先把网关拉起来再聊。</p>
        )}

        <div className="sj-messages" ref={scrollRef} onScroll={onScroll}>
          {msgs.map((m) => (
            m.role === 'user'
              ? <div key={m.id} className="sj-msg user">{m.content}</div>
              : <AssistantMessage key={m.id} m={m} copied={copied} onCopy={copy} onRetry={retry} />
          ))}

          {live && (
            <div className="sj-msg assistant live">
              <ThinkBlock text={live.thinking} elapsed={live.elapsed} live phase={live.phase} defaultOpen />
              {live.answer
                ? <div className="sj-md" dangerouslySetInnerHTML={{ __html: renderMarkdown(live.answer) }} />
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
            {photos.map((p) => <img key={p} src={p} alt="" />)}
          </div>
        )}

        {composer(true)}
        {error && <p className="sj-error">{error}</p>}
      </section>
    </div>
  )
}
