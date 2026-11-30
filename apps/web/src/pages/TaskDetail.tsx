import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { api, type Task } from '../lib/api.ts'
import { publishRef, savePending, takePending } from '../lib/publish.ts'
import { useAuth } from '../lib/auth.tsx'
import { uploadImage } from '../lib/upload.ts'
import { STATUS_LABEL } from './Tasks.tsx'
import { LocationPicker } from '../components/AmapMap.tsx'

export default function TaskDetail() {
  const { id } = useParams()
  const [params] = useSearchParams()
  const { user } = useAuth()
  const [task, setTask] = useState<Task | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [photos, setPhotos] = useState<string[]>([])
  const [uploading, setUploading] = useState(false)
  const [submitMsg, setSubmitMsg] = useState('')
  const [rejectReason, setRejectReason] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)
  const state = params.get('state')
  const justShared = params.get('shared') === '1'
  const publishPending = params.get('publish') === '1'
  const [shareMsg, setShareMsg] = useState('')
  const [posted, setPosted] = useState<string | null>(null)
  const pendingDone = useRef(false)
  const [matches, setMatches] = useState<{ nickname: string; area: string | null; skills: string[]; avatarUrl?: string | null; completed: number; score: number; reason: string }[]>([])
  const [showLocate, setShowLocate] = useState(false)
  const [locatePos, setLocatePos] = useState<{ lng: number; lat: number } | null>(null)
  const [locateAddress, setLocateAddress] = useState('')

  async function saveLocation() {
    if (!task || !locatePos) return
    setBusy(true); setError('')
    try {
      const r = await api.patch<Task>(`/api/tasks/${task.id}/location`, { lng: locatePos.lng, lat: locatePos.lat, address: locateAddress })
      setTask(r); setShowLocate(false); setLocatePos(null)
    } catch (e: any) { setError(e.message) } finally { setBusy(false) }
  }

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

  // OAuth 授权回来后，用同一个对象自动补发；只跑一次，避免循环。
  useEffect(() => {
    if (!publishPending || pendingDone.current) return
    const p = takePending((x) => (x.refType === 'task' || x.refType === 'goods') && x.refId === String(id))
    if (!p) return
    pendingDone.current = true
    void (async () => {
      try {
        const r = await publishRef(p.refType, p.refId, p.returnTo)
        if (r.posted && r.postUrl) {
          setPosted(r.postUrl)
          setShareMsg('已发布到乡建广场。')
          window.history.replaceState({}, '', `/tasks/${p.refId}`)
        } else if (r.needAuth) {
          setShareMsg('授权未完成，请重新点击“发布到乡建广场”。')
        } else {
          setShareMsg(r.message || '发布失败，请稍后重试。')
        }
      } catch (e: any) {
        setShareMsg(e.message)
      }
    })()
  }, [publishPending, id])

  async function act(fn: () => Promise<any>) {
    setBusy(true); setError('')
    try { await fn(); await load() } catch (e: any) { setError(e.message) } finally { setBusy(false) }
  }

  async function pickFiles(e: React.ChangeEvent<HTMLInputElement>) {
    const picked = Array.from(e.target.files ?? []).slice(0, 9 - photos.length)
    if (!picked.length) return
    setUploading(true); setError('')
    try {
      for (const f of picked) {
        try { const r = await uploadImage(f); setPhotos((p) => [...p, r.url]) } catch (err: any) { setError(err.message) }
      }
    } finally {
      setUploading(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  async function submitWorkNow() {
    if (note.trim().length < 10) { setError('交付说明至少 10 个字，写清楚你交付了什么。'); return }
    if (!photos.length) { setError('至少上传 1 张交付照片。'); return }
    setBusy(true); setError(''); setSubmitMsg('')
    try {
      await api.post(`/api/tasks/${id}/submit`, { note, photos })
      setSubmitMsg('已提交，等待发布者验收。')
      await load()
      window.setTimeout(() => document.querySelector('.sj-submit-done')?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 80)
    } catch (e: any) {
      setError(e.message)
    } finally { setBusy(false) }
  }

  async function witnessPass() {
    setBusy(true); setError('')
    try {
      const r = await api.post<Task & { paymentError?: string | null; checkouts?: { checkoutUrl?: string; nickname: string; amount: string; error?: string }[] }>(`/api/tasks/${id}/witness`, { decision: 'pass' })
      const list = r.checkouts ?? []
      if (list.length <= 1 && r.checkoutUrl) { window.location.assign(r.checkoutUrl); return }
      setTask(r)
      const missing = list.filter((c) => !c.checkoutUrl)
      setError(missing.length
        ? `${missing.map((c) => c.nickname).join('、')} 还没绑定收款应用，先付其他人；绑定后再回来付。`
        : (r.paymentError ? '验收已通过并记录实践；暂时无法打开收银台，可稍后重试。' : ''))
    } catch (e: any) { setError(e.message) } finally { setBusy(false) }
  }

  /** 发布到乡建广场：服务端直接用 xjdao 接口发帖；令牌过期时去授权，回来后自动补发 */
  async function share() {
    if (!task) return
    const kind = task.kind === 'goods' ? 'goods' : 'task'
    const returnTo = `/tasks/${task.id}?publish=1`
    setBusy(true)
    setShareMsg('正在发布到乡建广场…')
    try {
      const r = await publishRef(kind, task.id, returnTo)
      if (r.posted && r.postUrl) {
        setPosted(r.postUrl)
        setShareMsg('已发布到乡建广场。')
        return
      }
      if (r.needAuth && r.authorizeUrl) {
        savePending(kind, task.id, returnTo)
        setShareMsg('需要授权发帖权限，正在跳转…')
        window.location.assign(r.authorizeUrl)
        return
      }
      setShareMsg(r.message || '发布失败，请稍后重试。')
    } catch (e: any) {
      setShareMsg(e.message)
    } finally {
      setBusy(false)
    }
  }

  async function checkout(path: string, body?: any) {
    setBusy(true); setError('')
    try {
      const r = await api.post<{ checkoutUrl: string }>(path, body)
      window.location.assign(r.checkoutUrl)
    } catch (e: any) { setError(e.message); setBusy(false) }
  }

  if (error && !task) return <div className="sj-page"><div className="sj-empty-block">{error}</div></div>
  if (!task) return <div className="sj-page"><div className="sj-empty-block">正在打开…</div></div>
  const t = task
  const isGoods = t.kind === 'goods'
  const effectiveStatus = isGoods && t.status === 'open' && t.remaining === 0 ? 'sold_out' : t.status
  const tone = effectiveStatus === 'completed' || effectiveStatus === 'sold_out' ? 'done' : ['awaiting_payment', 'submitted'].includes(effectiveStatus) ? 'wait' : ''
  const goodsStatus: Record<string, string> = { open: '在售', sold_out: '售罄', cancelled: '已下架', completed: '已完成' }
  const statusText = isGoods ? (goodsStatus[effectiveStatus] ?? STATUS_LABEL[effectiveStatus] ?? effectiveStatus) : (STATUS_LABEL[effectiveStatus] ?? effectiveStatus)
  const badgeText = isGoods && t.category ? `${t.category} · ${statusText}` : statusText
  const payeeReady = isGoods ? t.publisher.payeeReady : !!t.worker?.payeeReady
  const payeeLabel = !isGoods && !t.worker ? '等待接单' : payeeReady ? '已绑定收款应用' : '未绑定'

  return (
    <div className="sj-page">
      <nav className="crumb">
        <Link to="/tasks">{isGoods ? '好物' : '任务'}</Link>
        <span>/</span>
        <span>{t.title}</span>
      </nav>

      {state === 'paid' && <div className="sj-banner">稻米已付给对方，这笔交易已经记进双方的实践链。</div>}
      {justShared && (
        <div className="sj-banner">已发布到乡建广场，帖子链接在右侧操作卡。</div>
      )}

      <div className="sj-detail">
        <div className="sj-detail-main">
          <div className="sj-entry-head" style={{ marginBottom: 0 }}>
            <span className={`sj-state ${tone}`}>{badgeText}</span>
            <span className="sj-hash">{new Date(t.createdAt).toLocaleString('zh-CN')}</span>
          </div>

          <h1 className="sj-detail-title">{t.title}</h1>

          <div className="sj-choice" style={{ gap: 8 }}>
            {t.skills.map((s) => <span key={s} className="sj-meta-side" style={{ marginLeft: 0 }}>{s}</span>)}
            {t.area && <span className="sj-meta-side" style={{ marginLeft: 0 }}>{t.area}</span>}
          </div>

          <p className="sj-detail-desc">{t.description}</p>

          {(t.photos?.length ?? 0) > 0 || t.coverUrl ? (
            <div className="sj-photo-gallery">
              {(t.photos?.length ? t.photos : [t.coverUrl!]).map((p) => <img key={p} src={p} alt="" loading="lazy" />)}
            </div>
          ) : null}

          <dl className="sj-meta">
            <div>
              <dt>{isGoods ? '售价' : '赏金'}</dt>
              <dd><span className="sj-price">{t.rewardGrains}<small>稻米</small></span></dd>
            </div>
            <div>
              <dt>{isGoods ? '提供者' : '发布者'}</dt>
              <dd>{t.publisher.nickname}</dd>
            </div>
            {isGoods && (
              <div>
                <dt>库存</dt>
                <dd>{t.stock == null ? '不限量' : `${t.remaining ?? 0} / ${t.stock}`}</dd>
              </div>
            )}
            <div>
              <dt>{isGoods ? '已售' : '参与'}</dt>
              <dd>{isGoods ? `${t.soldCount} 份` : (t.joined ? `${t.joined}/${t.slots ?? 1} 人` : '还没人接')}</dd>
            </div>
            <div>
              <dt>收款能力</dt>
              <dd>{payeeLabel}</dd>
            </div>
            {t.area && (
              <div>
                <dt>地点</dt>
                <dd>{t.area}{t.address ? ` · ${t.address}` : ''}</dd>
              </div>
            )}
          </dl>

          {!isGoods && (t.workers?.length ?? 0) > 0 && (
            <section className="sj-workers">
              <h3>参与者 {t.joined}/{t.slots}</h3>
              <ul>
                {t.workers!.map((w, i) => (
                  <li key={`${w.handle || w.nickname}-${i}`}>
                    <b>{w.nickname}</b>
                    <span className="sj-hint" style={{ margin: 0 }}>
                      {w.accepted ? `已到账 ${w.share} 稻米`
                        : w.submitted ? `已提交 · ${w.share ?? '待分配'} 稻米`
                          : w.share ? `${w.share} 稻米` : '等人数满锁定份额'}
                    </span>
                    {t.isPublisher && !w.submitted && ['open', 'in_progress'].includes(t.status) && w.id && (
                      <button type="button" className="sj-mini" disabled={busy}
                        onClick={() => { if (window.confirm(`把 ${w.nickname} 移出任务？`)) void act(() => api.delete(`/api/tasks/${t.id}/workers/${w.id}`)) }}>
                        移出
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {isOwner && (
            <section className="sj-locate">
              <div className="sj-locate-head">
                <div>
                  <h3>地图位置</h3>
                  <p className="sj-hint">
                    {t.lng != null && t.lat != null
                      ? (t.geoSource === 'text' ? '当前是按文字地点解析的近似位置' : '已标注，会出现在推荐地图')
                      : '还没标注，不会出现在推荐地图'}
                  </p>
                </div>
                <button type="button" className="sj-mini" onClick={() => setShowLocate((v) => !v)}>
                  {showLocate ? '收起' : t.lng != null && t.lat != null ? '修改位置' : '在地图上标记'}
                </button>
              </div>
              {showLocate && (
                <LocationPicker
                  value={locatePos ?? (t.lng != null && t.lat != null ? { lng: Number(t.lng), lat: Number(t.lat) } : null)}
                  onChange={setLocatePos}
                  onAddress={setLocateAddress}
                />
              )}
              {showLocate && (
                <div className="sj-page-actions">
                  <button type="button" className="sj-btn" disabled={busy || !locatePos} onClick={() => void saveLocation()}>保存位置</button>
                </div>
              )}
            </section>
          )}

          {t.latestSubmission && (
            <section className="sj-submission">
              <h3>提交成果（第 {t.latestSubmission.seq} 次）</h3>
              <p className="sj-entry-note">{t.latestSubmission.note}</p>
              <div className="sj-entry-photos">
                {t.latestSubmission.photos.map((p) => (
                  <a key={p} href={p} target="_blank" rel="noreferrer"><img src={p} alt="" /></a>
                ))}
              </div>
              <p className="sj-hash">存证 SHA256 · {t.latestSubmission.hash.slice(0, 32)}…</p>
            </section>
          )}
        </div>

        <aside className="sj-detail-side">
          <section className="sj-action-card">
            <div className="sj-action-price">
              <span className="sj-kicker">{isGoods ? '售价' : '赏金'}</span>
              <div className="sj-price sj-price-lg">{t.rewardGrains}<small>稻米</small></div>
            </div>
            <h3>操作</h3>

            {isOwner && t.status === 'open' && (
              <p className="sj-hint" style={{ marginTop: 0 }}>
                {isGoods ? '这是你上架的商品，别人可以直接用稻米购买。' : '这是你发布的任务，别人可以直接抢单。'}
              </p>
            )}

            {!user && (
              <>
                <p className="sj-hint" style={{ marginTop: 0 }}>登录后才能抢单或购买。</p>
                <Link className="sj-btn" to={`/login?next=/tasks/${t.id}`}>去登录</Link>
              </>
            )}

            {t.canClaim && (
              <>
                <button className="sj-btn" disabled={busy}
                  onClick={() => act(() => api.post(`/api/tasks/${t.id}/claim`))}>
                  {busy ? '加入中…' : (t.slots && t.slots > 1 ? `加入任务 · 还差 ${Math.max(0, t.slots - (t.joined ?? 0))} 人` : '抢单 · 我来做')}
                </button>
                <p className="sj-hint">
                  {t.slots && t.slots > 1
                    ? `这个任务需要 ${t.slots} 人一起做，赏金按人数平均分配（余数给先接的人）。`
                    : '先到先得。抢到后你会进入「进行中」，交付成果等发布者见证。'}
                </p>
              </>
            )}

            {isGoods && t.remaining === 0 && <p className="sj-hint">已售罄。</p>}

            {t.canBuy && (
              <>
                <button className="sj-btn" disabled={busy} onClick={() => checkout(`/api/tasks/${t.id}/buy`)}>
                  {busy ? '正在打开…' : `用稻米买 · ${t.rewardGrains} 稻米`}
                </button>
                <p className="sj-hint">付完即成交，稻米直接进提供者的收款钱包。</p>
              </>
            )}

            {t.isWorker && !isGoods && t.canSubmit && (
              <div className="sj-form" style={{ marginTop: 10 }}>
                <label className="sj-field">
                  <span>交付说明</span>
                  <textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="说明你交付了什么" />
                </label>
                <div className="sj-entry-photos">
                  {photos.map((p) => <img key={p} src={p} alt="" />)}
                  {photos.length < 9 && <button type="button" className="sj-thumb-add" disabled={uploading} onClick={() => fileRef.current?.click()}>＋</button>}
                  <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={pickFiles} />
                </div>
                {uploading && <p className="sj-hint" style={{ margin: '6px 0 0' }}>图片上传中，传完再提交…</p>}
                {!uploading && note.trim().length < 10 && <p className="sj-hint" style={{ margin: '6px 0 0' }}>交付说明还差 {10 - note.trim().length} 个字</p>}
                {!uploading && photos.length === 0 && <p className="sj-hint" style={{ margin: '6px 0 0' }}>至少上传 1 张交付照片</p>}
                {error && <p className="sj-error" style={{ margin: '6px 0 0' }} role="alert">{error}</p>}
                <button className="sj-btn" disabled={busy || uploading} onClick={submitWorkNow}>
                  {uploading ? '图片上传中…' : busy ? '正在提交…' : `提交成果（${photos.length}/9）`}
                </button>
              </div>
            )}

            {t.isWorker && !isGoods && !t.canSubmit && t.mySubmission && ['in_progress', 'submitted'].includes(t.status) && (
              <div className="sj-submit-done" role="status" style={{ marginTop: 10 }}>
                <p className="sj-hint" style={{ margin: 0, color: 'var(--sj-highlight)' }}>{submitMsg || `你已提交（第 ${t.mySubmission.seq} 次），等待发布者验收。`}</p>
              </div>
            )}
            {error && !t.canSubmit && <p className="sj-error" style={{ marginTop: 8 }} role="alert">{error}</p>}

            {t.isWorker && !isGoods && t.status === 'in_progress' && (
              <button className="sj-btn ghost" disabled={busy}
                onClick={() => { if (window.confirm('放弃后任务会回到待匹配，确认放弃？')) void act(() => api.post(`/api/tasks/${t.id}/abandon`)) }}>
                放弃接单
              </button>
            )}

            {t.isPublisher && t.status === 'submitted' && (
              <div className="sj-form" style={{ marginTop: 10 }}>
                <button className="sj-btn" disabled={busy} onClick={witnessPass}>见证通过，去付稻米</button>
                <label className="sj-field">
                  <span>驳回理由</span>
                  <input value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} placeholder="至少 4 字" />
                </label>
                <button className="sj-btn ghost" disabled={busy || rejectReason.trim().length < 4}
                  onClick={() => act(() => api.post(`/api/tasks/${t.id}/witness`, { decision: 'reject', reason: rejectReason }))}>
                  驳回，让他改
                </button>
              </div>
            )}

            {t.isPublisher && t.status === 'awaiting_payment' && (
              <div className="sj-form" style={{ marginTop: 10 }}>
                <p className="sj-hint" style={{ margin: 0 }}>验收已通过，稻米尚未付清；每人一笔，由你逐笔确认。</p>
                {(t.payments?.length ?? 0) > 0 ? (
                  <ul className="sj-pay-list">
                    {t.payments!.map((p) => (
                      <li key={p.id}>
                        <span>{p.nickname} · {p.amount} 稻米</span>
                        {p.status === 'paid'
                          ? <em>已到账</em>
                          : <button type="button" className="sj-btn" disabled={busy}
                              onClick={() => checkout(`/api/tasks/${t.id}/pay`, { paymentId: p.id })}>
                              {busy ? '正在打开…' : '去付款'}
                            </button>}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <button className="sj-btn" disabled={busy} onClick={() => checkout(`/api/tasks/${t.id}/pay`)}>
                    {busy ? '正在打开…' : '去收银台付款'}
                  </button>
                )}
              </div>
            )}

            <div style={{ marginTop: 12 }}>
              {posted ? (
                <a className="sj-btn ghost" href={posted} target="_blank" rel="noreferrer">查看广场帖子 ↗</a>
              ) : (
                <button className="sj-btn ghost" type="button" onClick={share} disabled={busy}>
                  {busy ? '发布中…' : '发布到乡建广场'}
                </button>
              )}
              {shareMsg && <p className="sj-hint">{shareMsg}</p>}
            </div>

            {isOwner && openTask && matches.length > 0 && (
              <div className="sj-match">
                <h4>可能合适的人（任务仍然公开，谁都能抢）</h4>
                <ul>
                  {matches.map((m) => (
                    <li key={m.nickname}>
                      <span className="sj-match-avatar">{m.avatarUrl ? <img src={m.avatarUrl} alt="" /> : m.nickname.slice(0, 1)}</span>
                      <b>{m.nickname}</b>
                      <span className="sj-hint" style={{ margin: 0 }}>
                        {m.area ?? '—'}{m.completed ? ` · 完成过 ${m.completed} 单` : ''}
                      </span>
                      <em>{m.reason}</em>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {t.isPublisher && ['open', 'in_progress'].includes(t.status) && (
              <button className="sj-btn ghost" disabled={busy}
                onClick={() => {
                  if (t.status === 'in_progress' && !window.confirm('取消后接单人会被释放，确认取消？')) return
                  void act(() => api.post(`/api/tasks/${t.id}/cancel`))
                }}>
                {isGoods ? '下架' : t.status === 'open' ? '取消任务' : '取消并释放接单人'}
              </button>
            )}

            {t.status === 'completed' && <p className="sj-hint">已完成，双方实践链各多一条记录。</p>}
            {error && <p className="sj-error">{error}</p>}
          </section>
        </aside>
      </div>
    </div>
  )
}
