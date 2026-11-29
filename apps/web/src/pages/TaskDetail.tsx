import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { api, type Task } from '../lib/api.ts'
import { useAuth } from '../lib/auth.tsx'
import { Money, StatusChip, Trust } from '../components/Bits.tsx'
import ShareBox from '../components/ShareBox.tsx'

async function fileToDataUrl(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file)
  const max = 1280
  const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/jpeg', 0.82)
}

export default function TaskDetail() {
  const { id } = useParams()
  const { user } = useAuth()
  const [task, setTask] = useState<Task | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [photos, setPhotos] = useState<string[]>([])
  const [rejectReason, setRejectReason] = useState('')
  const [disputeReason, setDisputeReason] = useState('')
  const [applyMsg, setApplyMsg] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  const load = useCallback(async () => {
    try { setTask(await api.get<Task>(`/api/tasks/${id}`)) } catch (e: any) { setError(e.message) }
  }, [id])
  useEffect(() => { void load() }, [load])

  async function act(fn: () => Promise<any>) {
    setBusy(true); setError('')
    try { await fn(); await load() } catch (e: any) { setError(e.message) } finally { setBusy(false) }
  }

  async function pickFiles(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []).slice(0, 9 - photos.length)
    for (const f of files) {
      try {
        const dataUrl = await fileToDataUrl(f)
        const r = await api.post<{ url: string }>('/api/uploads', { dataUrl })
        setPhotos((p) => [...p, r.url])
      } catch (err: any) { setError(err.message) }
    }
    if (fileRef.current) fileRef.current.value = ''
  }

  if (error && !task) return <div className="wrap page"><p className="muted">{error}</p></div>
  if (!task) return <div className="wrap page"><p className="muted">正在打开…</p></div>

  const t = task
  const deadline = t.witnessDeadline ? new Date(t.witnessDeadline) : null

  return (
    <div className="wrap page">
      <nav className="crumb"><Link to="/">任务</Link><span>/</span><span>{t.title}</span></nav>

      <div className="detail-grid">
        <div>
          <div className="row between">
            <StatusChip status={t.status} />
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
            <div><dt>发布者</dt><dd>{t.publisher.nickname} <Trust score={t.publisher.trustScore} /></dd></div>
            <div><dt>时间</dt><dd>{t.startAt || '—'} ~ {t.endAt || '—'}</dd></div>
            <div><dt>托管</dt><dd>{t.escrowStatus === 'held' ? '已冻结' : t.escrowStatus === 'released' ? '已发放' : t.escrowStatus === 'refunded' ? '已退回' : '—'}</dd></div>
            {t.worker && <div><dt>接单者</dt><dd>{t.worker.nickname} <Trust score={t.worker.trustScore} /></dd></div>}
            {deadline && <div><dt>见证截止</dt><dd>{deadline.toLocaleString('zh-CN')}</dd></div>}
          </dl>

          {t.latestSubmission && (
            <section className="submission">
              <span className="eyebrow">提交成果（第 {t.latestSubmission.seq} 次）</span>
              <p>{t.latestSubmission.note}</p>
              <div className="photo-grid">
                {t.latestSubmission.photos.map((p) => <a key={p} href={p} target="_blank" rel="noreferrer"><img src={p} alt="" /></a>)}
              </div>
              <p className="hash">存证 SHA256 · {t.latestSubmission.photoHash.slice(0, 32)}…</p>
            </section>
          )}

          {t.status === 'completed' && <ShareBox type="task" id={t.id} />}
        </div>

        <aside className="side">
          {/* 申请人列表 */}
          {t.isPublisher && t.applications && t.applications.length > 0 && (
            <section className="panel">
              <span className="eyebrow">申请人（{t.applications.length}）</span>
              {t.applications.map((a) => (
                <div key={a.id} className="applicant">
                  <div>
                    <div className="applicant-name">{a.user.nickname}</div>
                    <div className="muted small">技能命中 {(a.user.skillHit * 100).toFixed(0)}% · <Trust score={a.user.trustScore} /></div>
                    {a.message && <p className="small">{a.message}</p>}
                  </div>
                  {t.status === 'open'
                    ? <button className="btn btn-sm" disabled={busy}
                        onClick={() => act(() => api.post(`/api/tasks/${t.id}/select`, { applicationId: a.id }))}>选他</button>
                    : <span className={`chip ${a.status === 'selected' ? 'chip-ok' : 'chip-mute'}`}>{a.status === 'selected' ? '已选中' : '未选中'}</span>}
                </div>
              ))}
            </section>
          )}

          {/* 操作区 */}
          <section className="panel">
            <span className="eyebrow">我可以做什么</span>

            {!user && <p className="muted small">登录后可以申请或管理任务。</p>}

            {t.canApply && (
              <div className="stack">
                <textarea rows={3} value={applyMsg} onChange={(e) => setApplyMsg(e.target.value)} placeholder="为什么你合适？（可选）" />
                <button className="btn" disabled={busy}
                  onClick={() => act(() => api.post(`/api/tasks/${t.id}/apply`, { message: applyMsg }))}>申请接单</button>
              </div>
            )}
            {t.myApplication && <p className="muted small">你已申请，状态：{t.myApplication.status === 'pending' ? '等待发布者确认' : t.myApplication.status}</p>}

            {t.isWorker && ['in_progress', 'submitted'].includes(t.status) && (
              <div className="stack">
                <textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="说明你做了什么、交付了什么" />
                <div className="row gap wrap">
                  {photos.map((p) => <img key={p} src={p} className="thumb" alt="" />)}
                  <button type="button" className="thumb-add" onClick={() => fileRef.current?.click()}>+ 照片</button>
                  <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={pickFiles} />
                </div>
                <button className="btn" disabled={busy || !note.trim() || photos.length === 0}
                  onClick={() => act(() => api.post(`/api/tasks/${t.id}/submit`, { note, photos }))}>
                  提交成果（{photos.length}/9）
                </button>
              </div>
            )}

            {t.isPublisher && t.status === 'submitted' && (
              <div className="stack">
                <button className="btn" disabled={busy}
                  onClick={() => act(() => api.post(`/api/tasks/${t.id}/witness`, { decision: 'pass' }))}>见证通过，发放稻米</button>
                <input value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} placeholder="驳回理由（至少 4 字）" />
                <button className="btn btn-ghost" disabled={busy || rejectReason.trim().length < 4}
                  onClick={() => act(() => api.post(`/api/tasks/${t.id}/witness`, { decision: 'reject', reason: rejectReason }))}>
                  驳回，让对方修改
                </button>
                <p className="hint">已驳回 {t.rejectCount} 次。超时未见证将自动通过并发放。</p>
              </div>
            )}

            {t.isPublisher && t.status === 'open' && (
              <button className="btn btn-ghost" disabled={busy}
                onClick={() => act(() => api.post(`/api/tasks/${t.id}/cancel`))}>取消任务（退回冻结稻米）</button>
            )}

            {t.isWorker && t.rejectCount >= 2 && ['in_progress', 'submitted'].includes(t.status) && (
              <div className="stack">
                <input value={disputeReason} onChange={(e) => setDisputeReason(e.target.value)} placeholder="纠纷理由（至少 10 字）" />
                <button className="btn btn-ghost" disabled={busy || disputeReason.trim().length < 10}
                  onClick={() => act(() => api.post(`/api/tasks/${t.id}/dispute`, { reason: disputeReason }))}>发起纠纷</button>
              </div>
            )}

            {t.status === 'disputed' && <p className="muted small">已进入纠纷，平台会在 3 个工作日内裁定。</p>}
            {t.status === 'completed' && <p className="muted small">任务已完成，稻米已结算。凭流水可追溯每一次变动。</p>}
          </section>

          {error && <p className="error">{error}</p>}
        </aside>
      </div>
    </div>
  )
}
