import { useEffect, useState } from 'react'
import { api } from '../lib/api.ts'

export default function ShareBox({ type, id }: { type: 'task' | 'right'; id: string }) {
  const [data, setData] = useState<{ text: string; url: string; composeUrl: string } | null>(null)
  const [msg, setMsg] = useState('')

  useEffect(() => {
    api.get<any>(`/api/share/${type}/${id}/text`).then(setData).catch(() => {})
  }, [type, id])

  const track = (action: 'copy' | 'open_compose') =>
    void api.post('/api/share/events', { refType: type, refId: id, action }).catch(() => {})

  async function copy() {
    if (!data) return
    try {
      await navigator.clipboard.writeText(data.text)
      track('copy'); setMsg('已复制。打开乡建发布页粘贴即可。')
    } catch {
      setMsg('复制失败，请手动选中文本复制。')
      const el = document.getElementById('sj-share') as HTMLTextAreaElement | null
      el?.focus(); el?.select()
    }
  }

  if (!data) return null
  return (
    <section className="share-box">
      <div className="share-head">
        <span className="eyebrow">分享到乡建广场</span>
        <span className="muted small">≤300 字 · 链接完整</span>
      </div>
      <textarea id="sj-share" readOnly rows={4} value={data.text} />
      <div className="row gap">
        <button type="button" className="btn btn-ghost btn-sm" onClick={copy}>复制分享内容</button>
        <a className="btn btn-sm" href={data.composeUrl} target="_blank" rel="noreferrer"
           onClick={() => track('open_compose')}>打开发布页</a>
      </div>
      {msg && <p className="hint">{msg}</p>}
    </section>
  )
}
