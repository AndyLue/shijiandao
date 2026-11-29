import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../lib/api.ts'
import { useAuth } from '../lib/auth.tsx'
import { uploadImage } from '../lib/upload.ts'

type Msg = { role: 'user' | 'assistant'; content: string }

const CHIPS = [
  '帮我发个任务：找人拍一组村口老屋的晨光，赏金 30 稻米',
  '有什么活可以接？',
  '我发布的东西现在什么状态',
  '把今天刷竹匾这件事写进实践链',
]

export default function Chat() {
  const { user, loading } = useAuth()
  const [msgs, setMsgs] = useState<Msg[]>([
    { role: 'assistant', content: '我是时鉴的助理。你可以让我发任务、上架商品、抢单、提交成果、写实践链。说一句话就行。' },
  ])
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [photos, setPhotos] = useState<string[]>([])
  const [health, setHealth] = useState<{ enabled: boolean; model: string; baseUrl: boolean } | null>(null)
  const [waited, setWaited] = useState(0)
  const fileRef = useRef<HTMLInputElement>(null)
  const endRef = useRef<HTMLDivElement>(null)

  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth' }) }, [msgs, busy])

  useEffect(() => {
    api.get<{ enabled: boolean; model: string; baseUrl: boolean }>('/api/chat/health').then(setHealth).catch(() => setHealth(null))
  }, [])

  useEffect(() => {
    if (!busy) { setWaited(0); return }
    const t = setInterval(() => setWaited((n) => n + 1), 1000)
    return () => clearInterval(t)
  }, [busy])

  async function pickFiles(e: React.ChangeEvent<HTMLInputElement>) {
    for (const f of Array.from(e.target.files ?? []).slice(0, 3)) {
      try { const r = await uploadImage(f); setPhotos((p) => [...p, r.url]) } catch (err: any) { setError(err.message) }
    }
    if (fileRef.current) fileRef.current.value = ''
  }

  async function send(content?: string) {
    const said = (content ?? text).trim()
    if (!said || busy) return
    const attachments = photos
    const outbound: Msg[] = [
      ...msgs,
      { role: 'user', content: attachments.length ? `${said}\n\n（已上传图片：${attachments.join(' ')}）` : said },
    ]
    setMsgs(outbound); setText(''); setPhotos([]); setBusy(true); setError('')
    try {
      const r = await api.post<{ reply: string }>('/api/chat', {
        messages: outbound.filter((m) => m.role !== 'assistant' || m.content).map((m) => ({ role: m.role, content: m.content })),
      })
      setMsgs((m) => [...m, { role: 'assistant', content: r.reply }])
    } catch (e: any) {
      const msg = e?.status === 401
        ? '登录状态已失效（我重启过服务），点下面的按钮重新进一下。'
        : e?.name === 'AbortError' || /timeout/i.test(String(e?.message))
          ? '等太久了，助理没有在 90 秒内回话。再发一次，或者换个说法。'
          : e.message
      setError(msg)
      setMsgs((m) => [...m, { role: 'assistant', content: `出了点问题：${msg}` }])
    } finally { setBusy(false) }
  }

  if (!loading && !user) {
    return (
      <div className="wrap page narrow">
        <h1>AI 助手</h1>
        <p className="muted">登录后就能对话。如果你刚才登录过，可能是服务重启导致会话失效，重新进一次即可。</p>
        <Link className="btn" to="/login?next=/chat">去登录</Link>
      </div>
    )
  }

  return (
    <div className="wrap page chat-page">
      <header className="section-head">
        <div><span className="eyebrow">AI 助手</span><h1>说一句话，事就办了</h1></div>
        <Link className="btn btn-ghost btn-sm" to="/tasks">去市场</Link>
      </header>

      {health && !health.enabled && (
        <p className="error">助手当前未启用（HERMES_MODE=off 或网关没起），先把网关拉起来再聊。</p>
      )}
      <div className="chat-box">
        {msgs.map((m, i) => (
          <div key={i} className={`bubble ${m.role}`}>
            <div className="bubble-body">{m.content}</div>
          </div>
        ))}
        {busy && (
          <div className="bubble assistant">
            <div className="bubble-body typing">正在处理… {waited}s（一般 10–25 秒）</div>
          </div>
        )}
        <div ref={endRef} />
      </div>

      {msgs.length <= 1 && (
        <div className="chips">
          {CHIPS.map((c) => (
            <button key={c} className="chip-btn" onClick={() => send(c)}>{c}</button>
          ))}
        </div>
      )}

      {photos.length > 0 && (
        <div className="row gap wrap" style={{ marginBottom: 8 }}>
          {photos.map((p) => <img key={p} src={p} className="thumb" alt="" />)}
        </div>
      )}

      <div className="chat-input">
        <button type="button" className="icon-btn" onClick={() => fileRef.current?.click()} title="传图片">＋</button>
        <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={pickFiles} />
        <textarea rows={1} value={text} onChange={(e) => setText(e.target.value)}
          placeholder="例如：帮我发个任务，找人拍村口老屋，赏金 30 稻米"
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() } }} />
        <button className="btn" onClick={() => send()} disabled={busy || !text.trim()}>发送</button>
      </div>
      {error && <p className="error">{error}</p>}
      <p className="hint">
        {health?.enabled ? `模型 ${health.model}` : '模型未连接'} · 助理会真实调用平台接口：发布、抢单、提交、写链都会落库；付款只会给你链接，不会替你付。
      </p>
    </div>
  )
}
