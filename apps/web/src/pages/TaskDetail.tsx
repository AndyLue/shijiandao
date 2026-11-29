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
  const [applyMsg, setApplyMsg] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)
  const state = params.get('state')

  const load = useCallback(async () => {
    try { setTask(await api.get<Task>(`/api/tasks/${id}`)) } catch (e: any) { setError(e.message) }
  }, [id])
  useEffect(() => { void load() }, [load])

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

  /** 见证通过：后端生成付款单（收款方=完成者），这里直接带发布者去收银台 */
  async function witnessPass() {
    setBusy(true); setError('')
    try {
      const r = await api.post<Task>(`/api/tasks/${id}/witness`, { decision: 'pass' })
      if (r.checkoutUrl) { window.location.assign(r.checkoutUrl); return }
      await load()
    } catch (e: any) { setError(e.message); setBusy(false) }
  }

  async function buy() {
    setBusy(true); setError('')
    try {
      const r = await api.post<{ checkoutUrl: string }>(`/api/tasks/${id}/buy`)
      window.location.assign(r.checkoutUrl)
    } catch (e: any) { setError(e.message); setBusy(false) }
  }

  async function pay() {
    setBusy(true); setError('')
    try {
      const r = await api.post<{ checkoutUrl: string }>(`/api/tasks/${id}/pay`)
      window.location.assign(r.checkoutUrl)
    } catch (e: any) { setError(e.message); setBusy(false) }
  }

  if (error && !task) return <div className="wrap page"><p className="muted">{error}</p></div>
  if (!task) return <div className="wrap page"><p className="muted">正在打开…</p></div>
  const t = task

  return (
    <div className="wrap page">
      <nav className="crumb"><Link to="/tasks">{t.kind === 'service' ? '服务' : '任务'}</Link><span>/</span><span>{t.title}</span></nav>

      {state === 'paid' && <p className="banner-ok">稻米已经付给完成者，任务完成。</p>}

      <div className="detail-grid">
        <div>
          <div className="row between">
            <span className={`chip ${t.status === 'completed' ? 'chip-ok' : t.status === 'awaiting_payment' ? 'chip-wait' : 'chip-rice'}`}>
              {STATUS_LABEL[t.status] ?? t.status}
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
            <div><dt>奖励</dt><dd><Money value={t.rewardGrains} /></dd></div>
            <div><dt>发布者</dt><dd>{t.publisher.nickname}</dd></div>
            <div><dt>接单者</dt><dd>{t.worker ? t.worker.nickname : '还没人选'}</dd></div>
            <div><dt>收款能力</dt><dd>{t.worker ? (t.worker.payeeReady ? '已绑定收款应用' : '未绑定') : '—'}</dd></div>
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
          {t.isPublisher && t.applications && t.applications.length > 0 && (
            <section className="panel">
              <span className="eyebrow">申请人（{t.applications.length}）</span>
              {t.applications.map((a) => (
                <div key={a.id} className="applicant">
                  <div>
                    <div className="applicant-name">{a.user.nickname}</div>
                    <div className="muted small">{a.user.payeeReady ? '可收款' : '未绑定收款应用'}</div>
                    {a.message && <p className="small">{a.message}</p>}
                  </div>
                  {t.status === 'open'
                    ? <button className="btn btn-sm" disabled={busy} onClick={() => act(() => api.post(`/api/tasks/${t.id}/select`, { applicationId: a.id }))}>选他</button>
                    : <span className={`chip ${a.status === 'selected' ? 'chip-ok' : 'chip-mute'}`}>{a.status === 'selected' ? '已选中' : '未选中'}</span>}
                </div>
              ))}
            </section>
          )}

          <section className="panel">
            <span className="eyebrow">操作</span>

            {t.kind === 'service' && !t.isPublisher && t.status === 'open' && (
              <div className="stack">
                <p className="muted small">直接付稻米给提供者，付款后即完成。</p>
                <button className="btn" disabled={busy} onClick={buy}>{busy ? '正在打开…' : `立即购买 · ${t.rewardGrains} 稻米`}</button>
              </div>
            )}

            {t.kind !== 'service' && t.canApply && (
              <div className="stack">
                <textarea rows={3} value={applyMsg} onChange={(e) => setApplyMsg(e.target.value)} placeholder="为什么你合适（可选）" />
                <button className="btn" disabled={busy} onClick={() => act(() => api.post(`/api/tasks/${t.id}/apply`, { message: applyMsg }))}>申请接单</button>
              </div>
            )}
            {t.myApplication && <p className="muted small">你已申请：{t.myApplication.status === 'pending' ? '等待发布者确认' : t.myApplication.status}</p>}

            {t.isWorker && ['in_progress', 'submitted'].includes(t.status) && (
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
                  驳回，让对方修改
                </button>
                <p className="hint">通过后会跳 Rice 收银台，稻米直接进完成者的收款钱包。</p>
              </div>
            )}

            {t.isPublisher && t.status === 'awaiting_payment' && (
              <div className="stack">
                <p className="muted small">已生成付款单，等你去收银台支付 {t.rewardGrains} 稻米。</p>
                <button className="btn" disabled={busy} onClick={pay}>{busy ? '正在打开…' : '去收银台付款'}</button>
              </div>
            )}

            {t.isPublisher && t.status === 'open' && (
              <button className="btn btn-ghost" disabled={busy} onClick={() => act(() => api.post(`/api/tasks/${t.id}/cancel`))}>取消任务</button>
            )}

            {t.status === 'completed' && <p className="muted small">已完成，稻米已付给 {t.worker?.nickname}。</p>}
            {error && <p className="error">{error}</p>}
          </section>
        </aside>
      </div>
    </div>
  )
}
