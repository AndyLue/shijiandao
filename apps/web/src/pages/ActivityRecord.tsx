import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { api, type Activity } from '../lib/api.ts'
import { useAuth } from '../lib/auth.tsx'
import type { RecordItem } from './Home.tsx'

type ActivityRecordData = {
  record: RecordItem
  activity: Pick<Activity, 'id' | 'title' | 'description' | 'startAt' | 'endAt' | 'location'> & {
    lng: number | null; lat: number | null
  }
  organizer: {
    id: string
    nickname: string
    handle: string | null
    avatarUrl: string | null
    area: string | null
  }
  participants: {
    userId: string
    nickname: string
    handle: string | null
    avatarUrl: string | null
    area: string | null
    confirmedAt: string | null
    recordId: string | null
  }[]
  chainNo: string
}

const pad = (n: number) => String(n).padStart(2, '0')
const ymd = (d: Date) => `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())}`
const hm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`

function dateText(startAt: string, endAt: string | null) {
  const start = new Date(startAt)
  if (!Number.isFinite(start.getTime())) return '日期待补充'
  const end = endAt ? new Date(endAt) : null
  const sameDay = end && Number.isFinite(end.getTime()) && ymd(start) === ymd(end)
  const date = sameDay ? ymd(start) : end && Number.isFinite(end.getTime()) ? `${ymd(start)} — ${ymd(end)}` : ymd(start)
  return `${date} · ${sameDay ? '单日活动' : end ? '多日活动' : '活动'}`
}

function timeText(startAt: string, endAt: string | null) {
  const start = new Date(startAt)
  if (!Number.isFinite(start.getTime())) return '具体时段待主办方补充'
  const end = endAt ? new Date(endAt) : null
  if (!end || !Number.isFinite(end.getTime())) return `${hm(start)} 开始`
  return `${hm(start)} — ${hm(end)}`
}

function Avatar({ url, name, className = '' }: { url: string | null; name: string; className?: string }) {
  return (
    <span className={`sj-ar-avatar ${className}`}>
      {url ? <img src={url} alt="" /> : <i>{(name || '鉴').slice(0, 1)}</i>}
    </span>
  )
}

export default function ActivityRecord() {
  const { id } = useParams()
  const { user, loading: authLoading } = useAuth()
  const [data, setData] = useState<ActivityRecordData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    if (authLoading) return
    if (!user) { setLoading(false); return }
    setLoading(true)
    setError('')
    api.get<ActivityRecordData>(`/api/records/${id}/activity`)
      .then(setData)
      .catch((e: any) => setError(e?.message || '活动记录加载失败'))
      .finally(() => setLoading(false))
  }, [id, user?.id, authLoading])

  if (authLoading || loading) {
    return <div className="sj-page sj-ar-page"><div className="sj-empty-block">正在打开活动记录…</div></div>
  }
  if (!user) {
    return (
      <div className="sj-page sj-ar-page">
        <div className="sj-ar-login">
          <p>登录后才能查看活动记录。</p>
          <Link className="sj-btn" to={`/login?next=${encodeURIComponent(`/chain/record/${id}`)}`}>去登录</Link>
        </div>
      </div>
    )
  }
  if (error || !data) {
    return (
      <div className="sj-page sj-ar-page">
        <nav className="sj-ar-crumb"><Link to="/chain">← 实践链</Link><span>/</span><span>活动记录</span></nav>
        <div className="sj-ar-error">
          <h1>打不开这条记录</h1>
          <p>{error || '记录不存在或没有查看权限。'}</p>
          <Link className="sj-btn ghost" to="/chain">回实践链</Link>
        </div>
      </div>
    )
  }

  const { record, activity, organizer, participants, chainNo } = data
  const photos = record.photos ?? []
  const date = dateText(activity.startAt, activity.endAt)
  const time = timeText(activity.startAt, activity.endAt)
  const ownerConfirmed = participants.some((p) => p.recordId === record.id)
  const people = participants.length

  return (
    <div className="sj-page sj-ar-page">
      <nav className="sj-ar-crumb">
        <Link to="/chain">← 实践链</Link>
        <span>/</span>
        <span>活动记录</span>
      </nav>

      <article className="sj-ar">
        <header className="sj-ar-cover">
          {photos.length ? (
            <div className={`sj-ar-photos n${Math.min(3, photos.length)}`}>
              {photos.map((url, i) => (
                <img key={`${url}-${i}`} src={url} alt={`活动影像 ${i + 1}`} loading={i === 0 ? 'eager' : 'lazy'} />
              ))}
            </div>
          ) : (
            <div className="sj-ar-no-photo">
              <span aria-hidden="true">◎</span>
              <p>这场活动还没有留下影像。</p>
              {record.isMine && <small>可以回到实践链，点「补照片」把这次实践补上。</small>}
            </div>
          )}
          {photos.length > 1 && <span className="sj-ar-photo-count">影像合集 · {photos.length}</span>}
        </header>

        <div className="sj-ar-heading">
          <p className="sj-ar-kicker">{activity.location}</p>
          <h1>{activity.title || record.title || '活动记录'}</h1>
          <p className="sj-ar-when">{date} · {time}</p>
        </div>

        <section className="sj-ar-card sj-ar-organizer" aria-label="主办方">
          <Avatar url={organizer.avatarUrl} name={organizer.nickname} />
          <div className="sj-ar-organizer-copy">
            <span className="sj-ar-label">主办方</span>
            <b>{organizer.nickname}</b>
            <small>{organizer.handle ? `@${organizer.handle}` : '社区主办方'}{organizer.area ? ` · ${organizer.area}` : ''}</small>
          </div>
          <span className="sj-ar-relation">主办</span>
        </section>

        <section className="sj-ar-card sj-ar-people" aria-label="参与的鉴行者">
          <div className="sj-ar-section-head">
            <div>
              <span className="sj-ar-label">参与的鉴行者</span>
              <h2>{people} 位实践者已确认到场</h2>
            </div>
            <span className="sj-ar-mono">{chainNo}</span>
          </div>
          {people > 0 ? (
            <div className="sj-ar-avatars">
              {participants.map((p) => (
                <span className="sj-ar-person" key={p.userId} title={p.nickname}>
                  <Avatar url={p.avatarUrl} name={p.nickname} className="small" />
                  <em>{p.nickname}</em>
                </span>
              ))}
            </div>
          ) : (
            <p className="sj-ar-empty-line">主办方还没有确认到场者。</p>
          )}
          <p className="sj-ar-relation-line">
            {organizer.nickname} 主办 · {ownerConfirmed ? '这条实践记录由已确认到场的实践者留下' : '记录来自实践者'}
          </p>
        </section>

        <section className="sj-ar-card sj-ar-facts">
          <div>
            <span className="sj-ar-label">地点</span>
            <b>{activity.location || '地点待补充'}</b>
          </div>
          <div>
            <span className="sj-ar-label">链编号</span>
            <b className="sj-ar-mono">{chainNo}</b>
          </div>
        </section>

        <section className="sj-ar-card sj-ar-intro">
          <span className="sj-ar-label">活动简介</span>
          <h2>{activity.title || '这场活动'}</h2>
          <p>{activity.description || '主办方还没有补充活动简介。'}</p>
          <p className="sj-ar-hint">活动记录只在主办方和记录本人之间可见。</p>
        </section>
      </article>
    </div>
  )
}
