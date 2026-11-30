import { useRef, useState } from 'react'
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom'
import { api, type Task } from '../lib/api.ts'
import { publishRef, savePending } from '../lib/publish.ts'
import { useAuth } from '../lib/auth.tsx'
import { LocationPicker } from '../components/AmapMap.tsx'
import { ActivityCreateForm } from './Activity.tsx'
import { uploadImage } from '../lib/upload.ts'
import { shortArea } from '../lib/amap.ts'

const PUB_TYPES = ['住宿', '美食', '活动', '任务', '物品'] as const
type PubType = typeof PUB_TYPES[number]
type Kind = 'task' | 'goods'
const asPubType = (v: string | null): PubType | null =>
  v && (PUB_TYPES as readonly string[]).includes(v) ? (v as PubType) : null

export default function CreateTask() {
  const { user, loading } = useAuth()
  const [params] = useSearchParams()
  const nav = useNavigate()
  const [type, setType] = useState<PubType>(asPubType(params.get('type')) ?? (params.get('kind') === 'goods' ? '物品' : '任务'))
  const [form, setForm] = useState({
    title: '', description: '', skills: '', area: '', address: '', rewardGrains: '20',
    stock: '', slots: '1',
  })
  const [pos, setPos] = useState<{ lng: number; lat: number } | null>(null)
  const [showMap, setShowMap] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)
  const isGoods = type === '住宿' || type === '美食' || type === '物品'
  const kind: Kind = isGoods ? 'goods' : 'task'

  const [photos, setPhotos] = useState<string[]>([])
  const [uploading, setUploading] = useState(false)

  async function pickPhotos(files: FileList | null) {
    if (!files?.length) return
    const room = 9 - photos.length
    if (room <= 0) return
    setUploading(true)
    setError('')
    try {
      const added: string[] = []
      for (const f of Array.from(files).slice(0, room)) {
        try {
          const up = await uploadImage(f)
          added.push(up.url)
        } catch (e: any) {
          setError(e.message)
        }
      }
      if (added.length) setPhotos((old) => [...old, ...added].slice(0, 9))
    } finally { setUploading(false); if (fileRef.current) fileRef.current.value = '' }
  }

  async function publish() {
    if (!form.title.trim()) { setError('先给这件事起个名字'); return }
    if (!pos) { setError('请先在地图上选择地点，发布后才能出现在推荐地图'); setShowMap(true); return }
    const reward = Number(form.rewardGrains)
    if (!Number.isInteger(reward) || reward < 1) { setError('稻米数量要填正整数'); return }
    setBusy(true)
    setError('')
    try {
      const t = await api.post<Task>('/api/tasks', {
        ...form,
        kind,
        category: isGoods ? type : null,
        lng: pos?.lng ?? null,
        lat: pos?.lat ?? null,
        rewardGrains: reward,
        slots: kind === 'task' ? Math.min(8, Math.max(1, Number(form.slots) || 1)) : 1,
        photos,
        skills: kind === 'task' ? form.skills.split(/[,，\s]+/).filter(Boolean).slice(0, 6) : [],
      })
      const refType = t.kind === 'goods' ? 'goods' : 'task'
      const returnTo = `/tasks/${t.id}?publish=1`
      try {
        const r = await publishRef(refType, t.id, returnTo)
        if (r.needAuth && r.authorizeUrl) {
          savePending(refType, t.id, returnTo)
          window.location.assign(r.authorizeUrl)
          return
        }
        if (r.posted) {
          nav(`/tasks/${t.id}?shared=1`)
          return
        }
      } catch { /* 主体已创建，发帖失败不阻塞；详情页可以重试 */ }
      nav(`/tasks/${t.id}`)
    } catch (e: any) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  if (loading) return <div className="sj-page"><div className="sj-empty-block">加载中…</div></div>
  if (!user) {
    const next = `/tasks/new?type=${encodeURIComponent(type)}`
    return <Navigate to={`/login?next=${encodeURIComponent(next)}`} replace />
  }

  return (
    <div className="sj-page sj-create-page">
      <button type="button" className="sj-back" onClick={() => nav('/tasks')}>← 返回推荐</button>
      <header className="sj-page-head">
        <div>
          <div className="sj-kicker">发布 / CREATE</div>
          <h1>{type === '活动' ? '发布活动' : isGoods ? `上架${type}` : '发布任务'}</h1>
          <p className="sj-page-sub">
            {type === '活动' ? '一起见面，一起实践。' : isGoods ? '把手里好的东西，交给会用它的人。' : '让一个想法，变成大家一起完成的事。'}
          </p>
        </div>
      </header>

      <section className="sj-publish sj-create-card" style={{ marginBottom: 12 }}>
        <div className="sj-form">
          <div className="sj-field">
            <span>发布类型</span>
            <div className="sj-choice">
              {PUB_TYPES.map((t) => (
                <button type="button" key={t} className={type === t ? 'on' : ''}
                  onClick={() => { setType(t); nav(`/tasks/new?type=${encodeURIComponent(t)}`, { replace: true }) }}>{t}</button>
              ))}
            </div>
          </div>

        </div>
      </section>

      {type === '活动' ? <ActivityCreateForm /> : (
      <section className="sj-publish sj-create-card">
        <div className="sj-form">
          <div className="sj-publish-grid">
            <div className="sj-photo-grid">
              {photos.map((p, i) => (
                <div key={p} className="sj-photo-thumb">
                  <img src={p} alt="" />
                  {i === 0 && <em>封面</em>}
                  <button type="button" aria-label="移除照片" onClick={() => setPhotos((old) => old.filter((x) => x !== p))}>×</button>
                </div>
              ))}
              {photos.length < 9 && (
                <button type="button" className="sj-photo-add" disabled={uploading} onClick={() => fileRef.current?.click()}>
                  {uploading ? '上传中…' : <>＋ 照片<br />最多 9 张</>}
                </button>
              )}
              <input ref={fileRef} type="file" accept="image/*" multiple hidden
                onChange={(e) => void pickPhotos(e.target.files)} />
            </div>
            <div className="sj-form">
              <label className="sj-field">
                <span>{isGoods ? '商品名称' : '任务名称'}</span>
                <input value={form.title} maxLength={40} onChange={(e) => setForm({ ...form, title: e.target.value })}
                  placeholder={isGoods ? '给好物起一个清楚的名字' : '给任务起一个清楚的名字'} />
              </label>
              <div className="sj-row2">
                <label className="sj-field">
                  <span>{isGoods ? '价格（稻米）' : '赏金（稻米）'}</span>
                  <input inputMode="numeric" value={form.rewardGrains}
                    onChange={(e) => setForm({ ...form, rewardGrains: e.target.value })} />
                </label>
                <label className="sj-field">
                  <span>地点</span>
                  <input value={form.area} onChange={(e) => setForm({ ...form, area: e.target.value })}
                    placeholder="选点后自动填入" />
                </label>
              </div>
            </div>
          </div>

          <label className="sj-field">
            <span>{isGoods ? '商品介绍' : '任务介绍'}</span>
            <textarea rows={4} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })}
              placeholder={isGoods ? '说说它是什么、怎么交付、有什么细节' : '写下要做的事、希望伙伴如何参与'} />
          </label>

          <div className="sj-field">
            <span>地点（在地图上选点，必填）</span>
            {pos ? (
              <div className="sj-place-card">
                <div className="sj-place-text">
                  <input className="sj-place-input" value={form.address} maxLength={80}
                    onChange={(e) => setForm({ ...form, address: e.target.value })}
                    placeholder="补充门牌 / 集合点（可选）" />
                  <small>{pos.lng.toFixed(5)}, {pos.lat.toFixed(5)}</small>
                </div>
                <button type="button" className="sj-mini" onClick={() => setShowMap(true)}>重选</button>
                <button type="button" className="sj-mini" onClick={() => { setPos(null); setForm((f) => ({ ...f, address: '' })) }}>清除</button>
              </div>
            ) : (
              <button type="button" className="sj-place-pick" onClick={() => setShowMap(true)}>
                <span aria-hidden="true">📍</span> 在地图上选择地点
              </button>
            )}
            {showMap && (
              <>
                <LocationPicker value={pos} onChange={setPos}
                  onAddress={(text) => { setForm((f) => ({ ...f, address: text.slice(0, 80), area: f.area || shortArea(text) })); setShowMap(false) }} />
                <div className="sj-picker-actions">
                  <button type="button" className="sj-mini" onClick={() => setShowMap(false)}>收起地图</button>
                </div>
              </>
            )}
          </div>

          <div className="sj-row2">
            {isGoods ? (
              <label className="sj-field">
                <span>库存（空=不限）</span>
                <input inputMode="numeric" value={form.stock}
                  onChange={(e) => setForm({ ...form, stock: e.target.value })} placeholder="不限" />
              </label>
            ) : (
              <>
                <label className="sj-field">
                  <span>技能</span>
                  <input value={form.skills} onChange={(e) => setForm({ ...form, skills: e.target.value })}
                    placeholder="摄影, 向导" />
                </label>
                <label className="sj-field">
                  <span>需要几个人（赏金平均分）</span>
                  <input inputMode="numeric" value={form.slots}
                    onChange={(e) => setForm({ ...form, slots: e.target.value.replace(/\D/g, '').slice(0, 1) })} placeholder="1" />
                </label>
              </>
            )}
          </div>

          {error && <p className="sj-error">{error}</p>}

          <div className="sj-page-actions">
            <button type="button" className="sj-btn" disabled={busy || !form.title.trim()} onClick={() => void publish()}>
              {busy ? '发布中…' : isGoods ? `上架${type}` : '发布任务'}
            </button>
            <button type="button" className="sj-btn ghost" onClick={() => nav('/tasks')}>取消</button>
          </div>
          <p className="sj-hint">发布后会通过 xjdao 接口自动发到广场；需要发帖权限时会先带你授权一次，回来自动补发。</p>
        </div>
      </section>
      )}
    </div>
  )
}
