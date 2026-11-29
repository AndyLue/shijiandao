import { useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { api, type User } from '../lib/api.ts'
import { useAuth } from '../lib/auth.tsx'

const SKILLS = ['摄影', '文案', '木工', '做饭', '向导', '农活', '设计', '翻译', '带孩子', '开车']
const SLOTS = ['工作日白天', '工作日晚上', '周末', '寒暑假', '随时']

export default function Onboarding() {
  const { user, refresh, loading } = useAuth()
  const [params] = useSearchParams()
  const nav = useNavigate()
  const next = params.get('next') || '/'
  const [nickname, setNickname] = useState(user?.nickname ?? '')
  const [bio, setBio] = useState(user?.bio ?? '')
  const [area, setArea] = useState(user?.area ?? '')
  const [skills, setSkills] = useState<string[]>(user?.skills ?? [])
  const [slots, setSlots] = useState<string[]>(user?.slots ?? [])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState('')
  const [aiBusy, setAiBusy] = useState(false)
  const [aiReply, setAiReply] = useState('')
  const [aiSource, setAiSource] = useState('')

  const toggle = (arr: string[], set: (v: string[]) => void) => (s: string) =>
    set(arr.includes(s) ? arr.filter((x) => x !== s) : [...arr, s])

  async function aiFill() {
    if (!draft.trim()) return
    setAiBusy(true); setAiReply(''); setError('')
    try {
      const r = await api.post<{ card: any; source: string }>('/api/ai/card', { text: draft })
      const c = r.card
      if (c.nickname) setNickname(c.nickname)
      if (c.bio) setBio(c.bio)
      if (c.area) setArea(c.area)
      if (Array.isArray(c.skills) && c.skills.length) setSkills([...new Set([...skills, ...c.skills])].slice(0, 8))
      if (Array.isArray(c.slots) && c.slots.length) setSlots([...new Set([...slots, ...c.slots])].slice(0, 6))
      setAiSource(r.source)
      setAiReply([c.reply, c.missing?.length ? `还缺：${c.missing.join('、')}` : ''].filter(Boolean).join(' · '))
    } catch (e: any) { setError(e.message) } finally { setAiBusy(false) }
  }

  async function save(skip = false) {
    setBusy(true); setError('')
    try {
      await api.patch<User>('/api/me', { nickname, bio, area, skills, slots, skip })
      await refresh()
      nav(next, { replace: true })
    } catch (e: any) { setError(e.message); setBusy(false) }
  }

  if (!loading && !user) return <div className="wrap page narrow"><h1>先把资料补齐</h1><p className="muted">请先登录。</p></div>

  return (
    <div className="wrap page narrow">
      <span className="eyebrow">第一次来</span>
      <h1>让别人知道怎么找你</h1>
      <p className="muted">这一步只影响推荐准不准，随时可跳过。认证与信任分来自 xjdao，不在这里填。</p>

      <div className="ai-card">
        <span className="eyebrow" style={{ margin: 0 }}>让时鉴帮我填</span>
        <textarea rows={3} value={draft} onChange={(e) => setDraft(e.target.value)}
          placeholder="一句话就行：我在哪、会什么、什么时候有空。" />
        <div className="row gap" style={{ marginTop: 8 }}>
          <button type="button" className="btn btn-sm" onClick={aiFill} disabled={aiBusy || !draft.trim()}>
            {aiBusy ? '正在整理…' : '整理成时鉴卡'}
          </button>
          {aiSource && <span className="muted small">{aiSource === 'rules' ? '规则抽取' : 'Hermes · shijian'}</span>}
        </div>
        {aiReply && <p className="hint">{aiReply}</p>}
      </div>

      <div className="form">
        <label className="field"><span>昵称</span><input value={nickname} onChange={(e) => setNickname(e.target.value)} maxLength={24} /></label>
        <label className="field"><span>一句话介绍</span><textarea rows={2} value={bio} onChange={(e) => setBio(e.target.value)} maxLength={120} placeholder="我在松阳，会拍照，周末有空。" /></label>
        <label className="field"><span>活动范围</span><input value={area} onChange={(e) => setArea(e.target.value)} placeholder="浙江松阳" /></label>
        <div className="field">
          <span>技能</span>
          <div className="chips">{SKILLS.map((s) => (
            <button type="button" key={s} className={`chip-btn ${skills.includes(s) ? 'on' : ''}`} onClick={() => toggle(skills, setSkills)(s)}>{s}</button>
          ))}</div>
        </div>
        <div className="field">
          <span>空闲时段</span>
          <div className="chips">{SLOTS.map((s) => (
            <button type="button" key={s} className={`chip-btn ${slots.includes(s) ? 'on' : ''}`} onClick={() => toggle(slots, setSlots)(s)}>{s}</button>
          ))}</div>
        </div>
        {error && <p className="error">{error}</p>}
        <button className="btn btn-block" onClick={() => save(false)} disabled={busy}>保存，开始使用</button>
        <button className="btn btn-ghost btn-block" onClick={() => save(true)} disabled={busy}>跳过，稍后再说</button>
      </div>
    </div>
  )
}
