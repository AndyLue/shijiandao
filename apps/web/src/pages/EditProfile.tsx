import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api, type User } from '../lib/api.ts'
import { useAuth } from '../lib/auth.tsx'
import { uploadImage } from '../lib/upload.ts'

const SKILLS = ['摄影', '文案', '木工', '做饭', '向导', '农活', '设计', '翻译', '带孩子', '开车', '竹编']
const MAX_SKILLS = 8

type Form = {
  nickname: string
  bio: string
  area: string
  avatarUrl: string
  skillsText: string
  skills: string[]
}

export default function EditProfile() {
  const { user, loading, refresh } = useAuth()
  const nav = useNavigate()
  const [form, setForm] = useState<Form>({ nickname: '', bio: '', area: '', avatarUrl: '', skillsText: '', skills: [] })
  const [custom, setCustom] = useState('')
  const [busy, setBusy] = useState(false)
  const [avatarBusy, setAvatarBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)

  // 进页面先拉一次最新资料：AI 在对话里改完，缓存里的 user 可能是旧的
  const pulled = useRef(false)
  useEffect(() => {
    if (pulled.current) return
    pulled.current = true
    void refresh()
  }, [refresh])

  useEffect(() => {
    if (!user) return
    setForm({
      nickname: user.nickname ?? '', bio: user.bio ?? '', area: user.area ?? '',
      avatarUrl: user.avatarUrl ?? '', skillsText: user.skillsText ?? '',
      skills: Array.isArray(user.skills) ? user.skills : [],
    })
  }, [user])

  const allSkills = useMemo(
    () => [...new Set([...SKILLS, ...form.skills])],
    [form.skills],
  )

  function toggleSkill(s: string) {
    setForm((f) => ({
      ...f,
      skills: f.skills.includes(s)
        ? f.skills.filter((x) => x !== s)
        : f.skills.length >= MAX_SKILLS ? f.skills : [...f.skills, s],
    }))
  }

  function addCustom() {
    const s = custom.trim().slice(0, 20)
    if (!s) return
    setForm((f) => ({ ...f, skills: f.skills.includes(s) ? f.skills : f.skills.length >= MAX_SKILLS ? f.skills : [...f.skills, s] }))
    setCustom('')
  }

  async function uploadAvatar(file?: File) {
    if (!file) return
    setError('')
    setAvatarBusy(true)
    try {
      const r = await uploadImage(file, { maxSide: 640, targetBytes: 300_000 })
      setForm((f) => ({ ...f, avatarUrl: r.url }))
    } catch (e: any) {
      setError(e?.message || '头像上传失败')
    } finally {
      setAvatarBusy(false)
    }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    if (form.nickname.trim().length < 1) { setError('昵称不能为空'); return }
    setBusy(true)
    try {
      await api.patch<User>('/api/me', {
        nickname: form.nickname.trim(),
        bio: form.bio.trim(),
        area: form.area.trim(),
        avatarUrl: form.avatarUrl || '',
        skillsText: form.skillsText.trim(),
        skills: form.skills,
      })
      await refresh()
      setSaved(true)
      window.setTimeout(() => nav('/me', { replace: true }), 450)
    } catch (e: any) {
      setError(e?.message || '保存失败')
    } finally {
      setBusy(false)
    }
  }

  if (!loading && !user) {
    return (
      <div className="sj-profile-edit">
        <div className="sj-edit-head">
          <Link className="sj-quiet" to="/me">← 返回我的</Link>
          <h1>编辑个人资料</h1>
          <span />
        </div>
        <div className="sj-edit-card">
          <p className="sj-card-sub">登录后才能编辑个人资料。</p>
          <Link className="sj-btn" to="/login?next=/me/edit">去登录</Link>
        </div>
      </div>
    )
  }
  if (!user) return <div className="sj-profile-edit"><p className="sj-card-sub">…</p></div>

  return (
    <div className="sj-profile-edit">
      <div className="sj-edit-head">
        <Link className="sj-quiet" to="/me">← 返回我的</Link>
        <h1>编辑个人资料</h1>
        <button className="sj-btn" type="submit" form="profile-form" disabled={busy || avatarBusy}>
          {busy ? '保存中…' : saved ? '已保存' : '保存'}
        </button>
      </div>

      <form id="profile-form" className="sj-edit-form" onSubmit={save}>
        <section className="sj-edit-card sj-edit-avatar-card">
          <div className="sj-edit-avatar-row">
            <label className="sj-edit-avatar" aria-label="选择头像">
              {form.avatarUrl
                ? <img src={form.avatarUrl} alt="头像" />
                : <span>{(form.nickname || user.nickname || '鉴').slice(0, 1)}</span>}
              {avatarBusy && <i className="sj-edit-avatar-mask">上传中…</i>}
              <input type="file" accept="image/*" hidden onChange={(e) => void uploadAvatar(e.target.files?.[0])} />
            </label>
            <div className="sj-edit-avatar-copy">
              <h2>头像</h2>
              <p>用一张能代表你的照片。别人在任务匹配和你的个人资料里会看到它。</p>
              <div className="sj-edit-avatar-actions">
                <label className="sj-btn ghost sm">
                  {avatarBusy ? '上传中…' : '换一张'}
                  <input type="file" accept="image/*" hidden onChange={(e) => void uploadAvatar(e.target.files?.[0])} />
                </label>
                {form.avatarUrl && <button className="sj-quiet" type="button" onClick={() => setForm((f) => ({ ...f, avatarUrl: '' }))}>移除</button>}
              </div>
            </div>
          </div>
        </section>

        <section className="sj-edit-card">
          <div className="sj-edit-section-head">
            <h2>基本资料</h2>
            <span className="sj-mono">公开可见</span>
          </div>
          <label className="sj-field">
            <span>昵称</span>
            <input value={form.nickname} onChange={(e) => setForm({ ...form, nickname: e.target.value.slice(0, 24) })} placeholder="别人怎么称呼你" maxLength={24} />
          </label>
          <label className="sj-field">
            <span>一句话介绍</span>
            <textarea rows={2} value={form.bio} onChange={(e) => setForm({ ...form, bio: e.target.value.slice(0, 120) })} placeholder="比如：在喜洲做木工，也帮人拍照片" maxLength={120} />
            <small>{form.bio.length}/120</small>
          </label>
          <label className="sj-field">
            <span>活动范围</span>
            <input value={form.area} onChange={(e) => setForm({ ...form, area: e.target.value.slice(0, 40) })} placeholder="大理 · 喜洲" maxLength={40} />
          </label>
        </section>

        <section className="sj-edit-card">
          <div className="sj-edit-section-head">
            <h2>技能标签</h2>
            <span className="sj-mono">{form.skills.length}/{MAX_SKILLS}</span>
          </div>
          <p className="sj-card-sub">标签用于精准匹配；选你最拿手、也愿意接的。</p>
          <div className="sj-edit-skills">
            {allSkills.map((s) => (
              <button
                type="button" key={s}
                className={`chip-btn${form.skills.includes(s) ? ' on' : ''}`}
                onClick={() => toggleSkill(s)}
              >
                {s}
              </button>
            ))}
          </div>
          <div className="sj-edit-custom-skill">
            <input
              value={custom}
              onChange={(e) => setCustom(e.target.value.slice(0, 20))}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addCustom() } }}
              placeholder="自定义技能，如：短视频剪辑"
              maxLength={20}
            />
            <button type="button" className="sj-btn ghost sm" onClick={addCustom} disabled={!custom.trim() || form.skills.length >= MAX_SKILLS}>添加</button>
          </div>
        </section>

        <section className="sj-edit-card">
          <div className="sj-edit-section-head">
            <h2>技能描述</h2>
            <span className="sj-mono">{form.skillsText.length}/500</span>
          </div>
          <p className="sj-card-sub">写给 AI 和人看：你会什么、做过什么、能解决什么问题。任务匹配会读这段描述。</p>
          <textarea
            className="sj-edit-skills-text"
            rows={7}
            value={form.skillsText}
            onChange={(e) => setForm({ ...form, skillsText: e.target.value.slice(0, 500) })}
            placeholder="例如：我在喜洲做了三年木工，会做桌椅、修旧家具，也能带体验课。拍照和剪短视频是我的副业，周末可接大理古城周边的拍摄。"
            maxLength={500}
          />
        </section>

        <section className="sj-edit-card sj-edit-preview">
          <div className="sj-edit-section-head">
            <h2>别人会看到</h2>
            <span className="sj-mono">预览</span>
          </div>
          <div className="sj-edit-preview-row">
            <div className="sj-edit-avatar small">
              {form.avatarUrl ? <img src={form.avatarUrl} alt="" /> : <span>{(form.nickname || '鉴').slice(0, 1)}</span>}
            </div>
            <div>
              <b>{form.nickname || '你的昵称'}</b>
              <p>{form.bio || '一句话介绍会出现在这里。'}</p>
              <span className="sj-mono">{form.area || '活动范围未填'}</span>
            </div>
          </div>
          {form.skills.length > 0 && (
            <div className="sj-edit-preview-skills">
              {form.skills.map((s) => <span key={s}>{s}</span>)}
            </div>
          )}
          {form.skillsText && <p className="sj-edit-preview-text">{form.skillsText}</p>}
        </section>

        {error && <p className="sj-form-error" role="alert">{error}</p>}
        <div className="sj-edit-bottom">
          <Link className="sj-btn ghost" to="/me">取消</Link>
          <button className="sj-btn" type="submit" disabled={busy || avatarBusy}>{busy ? '保存中…' : saved ? '已保存' : '保存资料'}</button>
        </div>
      </form>
    </div>
  )
}
