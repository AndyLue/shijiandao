import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { api, type Task } from '../lib/api.ts'
import { useAuth } from '../lib/auth.tsx'
import { Money } from '../components/Bits.tsx'
import { uploadImage } from '../lib/upload.ts'
import { STATUS_LABEL } from './Tasks.tsx'

export default function TaskDetail() {
  const { id } = useParams()
  const [params] = useSearchParams()
  const { user } = useAuth()
  const [task, setTask] = useState<Task | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [photos, setPhotos] = useState<string[]>([])
  const [rejectReason, setRejectReason] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)
  const state = params.get('state')
  const justShared = params.get('share') === '1'
  const [shareMsg, setShareMsg] = useState('')
  const [shareText, setShareText] = useState('')
  const [posted, setPosted] = useState<string | null>(null)
  const [composeUrl, setComposeUrl] = useState('https://xjdao.net/compose')
  const [matches, setMatches] = useState<{ nickname: string; area: string | null; skills: string[]; completed: number; score: number; reason: string }[]>([])

  const load = useCallback(async () => {
    try { setTask(await api.get<Task>(`/api/tasks/${id}`)) } catch (e: any) { setError(e.message) }
  }, [id])
  useEffect(() => { void load() }, [load])
  const t_kind_hint = task?.kind ?? 'task'
  const isOwner = !!user && !!task && task.publisher?.id === user.id
  const openTask = task?.kind === 'task' && task?.status === 'open'
  useEffect(() => {
    if (!isOwner || !openTask) { setMatches([]); return }
    api.get<typeof matches>(`/api/tasks/${id}/matches`).then(setMatches).catch(() => {})
  }, [isOwner, openTask, id])
  useEffect(() => {
    if (!t_kind_hint) return
    api.get<{ postUrl: string | null }>(`/api/share/post?refType=${t_kind_hint}&refId=${id}`)
      .then((d) => { if (d.postUrl) setPosted(d.postUrl) })
      .catch(() => {})
  }, [t_kind_hint, id])

  useEffect(() => {
    if (!justShared) return
    // 文档要求：剪贴板失败时用户还能手动复制，所以文案必须可见
    api.get<{ text: string; composeUrl: string }>(`/api/share/${t_kind_hint}/${id}/text`)
      .then((d) => { setShareText(d.text); setComposeUrl(d.composeUrl) })
      .catch(() => {})
  }, [justShared, id])

  async function act(fn: () => Promise<any>) {
    setBusy(true); setError('')
    try { await fn(); await load() } catch (e: any) { setError(e.message) } finally { setBusy(false) }
  }

  async function pickFiles(e: React.ChangeEvent<HTMLInputElement>) {
    for (const f of Array.from(e.target.files ?? []).slice(0, 9 - photos.length)) {
      try { const r = await uploadImage(f); setPhotos((p) => [...p, r.url]) } catch (err: any) { setError(err.message) }
    }
    if (fileRef.current) fileRef.current.value = ''
  }

  async function witnessPass() {
    setBusy(true); setError('')
    try {
      const r = await api.post<Task>(`/api/tasks/${id}/witness`, { decision: 'pass' })
      if (r.checkoutUrl) { window.location.assign(r.checkoutUrl); return }
      await load()
    } catch (e: any) { setError(e.message); setBusy(false) }
  }

  /** 分享到乡建广场：优先走真实发帖（POST /v1/posts），没有发帖权限时回退到复制 + 打开 compose */
  async function share() {
    setShareMsg('')
    const kind = t.kind === 'goods' ? 'goods' : 'task'
    const win = window.open('', '_blank')
    try {
      const r = await api.post<any>('/api/share/publish', { refType: kind, refId: t.id })
      if (r?.posted && r.postUrl) {
        win?.close()
        setPosted(r.postUrl)
        setShareMsg('已发布到乡建广场。')
        return
      }
      // 需要授权（或本地开发账号）→ 回退
      const d = await api.get<{ text: string; composeUrl: string }>(`/api/share/${kind}/${t.id}/text`)
      setShareText(d.text); setComposeUrl(d.composeUrl)
      try { await navigator.clipboard.writeText(d.text) } catch { /* ignore */ }
      if (win) win.location.href = d.composeUrl
      setShareMsg(r?.message ? `${r.message}。文案已复制，粘贴发布。` : '文案已复制，广场已打开：粘贴 → 发布。')
    } catch (e: any) {
      win?.close()
      setShareMsg(e.message)
    }
  }

  async function checkout(path: string) {
    setBusy(true); setError('')
    try {
      const r = await api.post<{ checkoutUrl: string }>(path)
      window.location.assign(r.checkoutUrl)
    } catch (e: any) { setError(e.message); setBusy(false) }
  }

  if (error && !task) return <div className="wrap page"><p className="muted">{error}</p></div>
  if (!task) return <div className="wrap page"><p className="muted">正在打开…</p></div>
  const t = task
  const isGoods = t.kind === 'goods'

  return (
    <div className="wrap page">
      <nav className="crumb"><Link to="/tasks">{isGoods ? '商品' : '任务'}</Link><span>/</span><span>{t.title}</span></nav>
      {state === 'paid' && <p className="banner-ok">稻米已付给对方，这笔交易已经记进双方的实践链。</p>}
      {justShared && (
        <p className="banner-ok">
          已生成分享文案，发布页已打开：粘贴 → 发布即可。
        </p>
      )}

      <div className="detail-grid">
        <div>
          <div className="row between">
            <span className={`chip ${t.status === 'completed' ? 'chip-ok' : t.status === 'awaiting_payment' ? 'chip-wait' : 'chip-rice'}`}>
              {t.category ?? STATUS_LABEL[t.status]}
            </span>
            <span className="muted small">{new Date(t.createdAt).toLocaleString('zh-CN')}</span>
          </div>
          <h1 className="task-title">{t.title}</h1>
          <div className="task-tags">
            {t.skills.map((s) => <span key={s} className="tag">{s}</span>)}
            {t.area && <span className="tag tag-area">{t.area}</span>}
          </div>
          <p className="task-desc-lg">{t.description}</p>

          <dl className="meta-grid">
            <div><dt>{isGoods ? '售价' : '赏金'}</dt><dd><Money value={t.rewardGrains} /></dd></div>
            <div><dt>{isGoods ? '提供者' : '发布者'}</dt><dd>{t.publisher.nickname}</dd></div>
            {isGoods && <div><dt>库存</dt><dd>{t.stock == null ? '不限量' : `${t.remaining ?? 0} / ${t.stock}`}</dd></div>}
            <div><dt>{isGoods ? '已售' : '接单人'}</dt>
              <dd>{isGoods ? `${t.soldCount} 份` : (t.worker ? t.worker.nickname : '还没人抢')}</dd></div>
            <div><dt>收款能力</dt><dd>{t.worker?.payeeReady || t.publisher.payeeReady ? '已绑定收款应用' : '未绑定'}</dd></div>
          </dl>

          {t.latestSubmission && (
            <section className="submission">
              <span className="eyebrow">提交成果（第 {t.latestSubmission.seq} 次）</span>
              <p>{t.latestSubmission.note}</p>
              <div className="record-photos">
                {t.latestSubmission.photos.map((p) => <a key={p} href={p} target="_blank" rel="noreferrer"><img src={p} alt="" /></a>)}
              </div>
              <p className="hash">存证 SHA256 · {t.latestSubmission.hash.slice(0, 32)}…</p>
            </section>
          )}
        </div>

        <aside className="side">
          <section className="panel">
            <span className="eyebrow">操作</span>
            {!user && (
              <div className="stack">
                <p className="muted small">登录后才能抢单或购买。</p>
                <Link className="btn" to={`/login?next=/tasks/${t.id}`}>去登录</Link>
              </div>
            )}

            {t.canClaim && (
              <div className="stack">
                <button className="btn" disabled={busy}
                  onClick={() => act(() => api.post(`/api/tasks/${t.id}/claim`))}>
                  {busy ? '抢单中…' : '抢单 · 我来做'}
                </button>
                <p className="hint">先到先得。抢到后你会进入「进行中」，交付成果等发布者见证。</p>
              </div>
            )}

            {isGoods && t.remaining === 0 && <p className="muted small">已售罄。</p>}
            {t.canBuy && (
              <div className="stack">
                <button className="btn" disabled={busy} onClick={() => checkout(`/api/tasks/${t.id}/buy`)}>
                  {busy ? '正在打开…' : `用稻米买 · ${t.rewardGrains} 稻米`}
                </button>
                <p className="hint">付完即成交，稻米直接进提供者的收款钱包。</p>
              </div>
            )}

            {t.isWorker && !isGoods && ['in_progress', 'submitted'].includes(t.status) && (
              <div className="stack">
                <textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="说明你交付了什么" />
                <div className="row gap wrap">
                  {photos.map((p) => <img key={p} src={p} className="thumb" alt="" />)}
                  <button type="button" className="thumb-add" onClick={() => fileRef.current?.click()}>+</button>
                  <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={pickFiles} />
                </div>
                <button className="btn" disabled={busy || note.trim().length < 10 || photos.length === 0}
                  onClick={() => act(() => api.post(`/api/tasks/${t.id}/submit`, { note, photos }))}>
                  提交成果（{photos.length}/9）
                </button>
              </div>
            )}

            {t.isPublisher && t.status === 'submitted' && (
              <div className="stack">
                <button className="btn" disabled={busy} onClick={witnessPass}>见证通过，去付稻米</button>
                <input value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} placeholder="驳回理由（至少 4 字）" />
                <button className="btn btn-ghost" disabled={busy || rejectReason.trim().length < 4}
                  onClick={() => act(() => api.post(`/api/tasks/${t.id}/witness`, { decision: 'reject', reason: rejectReason }))}>
                  驳回，让他改
                </button>
              </div>
            )}

            {t.isPublisher && t.status === 'awaiting_payment' && (
              <div className="stack">
                <p className="muted small">付款单已生成，去收银台付 {t.rewardGrains} 稻米。</p>
                <button className="btn" disabled={busy} onClick={() => checkout(`/api/tasks/${t.id}/pay`)}>
                  {busy ? '正在打开…' : '去收银台付款'}
                </button>
              </div>
            )}

            {posted ? (
              <a className="btn btn-ghost" href={posted} target="_blank" rel="noreferrer">查看广场帖子 ↗</a>
            ) : (
              <button className="btn btn-ghost" onClick={share}>发布到乡建广场</button>
            )}
            {shareMsg && <p className="hint">{shareMsg}</p>}

            {isOwner && openTask && matches.length > 0 && (
              <div className="match-box">
                <p className="notice-title">可能合适的人（任务仍然公开，谁都能抢）</p>
                <ul className="match-list">
                  {matches.map((m) => (
                    <li key={m.nickname}>
                      <b>{m.nickname}</b>
                      <span className="muted small">{m.area ?? '—'}{m.completed ? ` · 完成过 ${m.completed} 单` : ''}</span>
                      <span className="match-why">{m.reason}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {t.isPublisher && t.status === 'open' && (
              <button className="btn btn-ghost" disabled={busy} onClick={() => act(() => api.post(`/api/tasks/${t.id}/cancel`))}>
                {isGoods ? '下架' : '取消任务'}
              </button>
            )}

            {shareText && (
              <div className="stack">
                <label className="field">
                  <span>分享内容（≤300 字，可手动复制）</span>
                  <textarea rows={4} readOnly value={shareText} onFocus={(e) => e.currentTarget.select()} />
                </label>
                <div className="row gap">
                  <button type="button" className="btn btn-sm" onClick={async () => {
                    try { await navigator.clipboard.writeText(shareText); setShareMsg('已复制。') }
                    catch { setShareMsg('请手动全选复制。') }
                  }}>复制</button>
                  <a className="btn btn-sm btn-ghost" href={composeUrl} target="_blank" rel="noopener noreferrer">打开乡建发布页</a>
                </div>
              </div>
            )}

            {t.status === 'completed' && <p className="muted small">已完成，双方实践链各多一条记录。</p>}
            {error && <p className="error">{error}</p>}
          </section>
        </aside>
      </div>
    </div>
  )
}
