import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, type Right, type WalletData } from '../lib/api.ts'
import { useAuth } from '../lib/auth.tsx'
import { Money, CTA } from '../components/Bits.tsx'

export interface RecordItem {
  id: string; note: string; photos: string[]; place: string | null; tags: string[]
  hash: string; createdAt: string; witnessCount: number; witnessed: boolean; isMine: boolean
  author: { id: string; nickname: string; handle: string; area: string | null; skills: string[] }
}

export default function Home() {
  const { user } = useAuth()
  const [records, setRecords] = useState<RecordItem[]>([])
  const [rights, setRights] = useState<Right[]>([])
  const [wallet, setWallet] = useState<WalletData | null>(null)

  useEffect(() => {
    api.get<RecordItem[]>('/api/records').then(setRecords).catch(() => {})
    api.get<Right[]>('/api/rights?scope=market').then(setRights).catch(() => {})
    if (user) api.get<WalletData>('/api/wallet').then(setWallet).catch(() => {})
  }, [user])

  return (
    <div className="wrap page">
      <section className="hero">
        <div className="hero-eyebrow">时鉴 DAO · 实践与互鉴</div>
        <h1>做过的事，<br />留成一条链。</h1>
        <p className="lede">
          你拍下、写下、被人见证——三段就成链。稻米不靠发放，靠别人愿意为你的实践付一次。
          不可提现，只能换村里真实的一晚、一餐、一门手艺。
        </p>
        <div className="row gap" style={{ marginTop: 18 }}>
          <CTA to="/chain?write=1">记一笔实践</CTA>
          <CTA to="/rights" ghost>看看能换什么</CTA>
        </div>
        {user && wallet && (
          <div className="hero-wallet">
            <div><span className="muted small">可用</span><Money value={wallet.available} size="lg" /></div>
            <div><span className="muted small">托管中</span><Money value={wallet.frozen} /></div>
          </div>
        )}
      </section>

      <section className="section">
        <header className="section-head">
          <div><span className="eyebrow">实践链</span><h2>最近被记下来的</h2></div>
          <Link className="btn btn-ghost btn-sm" to="/chain">看全部</Link>
        </header>
        {records.length === 0 && <p className="muted small">还没有记录。第一条链，从你开始。</p>}
        <div className="grid-2">
          {records.slice(0, 4).map((r) => (
            <article key={r.id} className="record-mini">
              <div className="record-mini-photo">
                {r.photos[0] ? <img src={r.photos[0]} alt="" /> : <div className="photo-fallback" />}
              </div>
              <div>
                <div className="row between">
                  <span className="muted small">{r.author.nickname}{r.place ? ` · ${r.place}` : ''}</span>
                  <span className="muted small">{r.witnessCount} 人互鉴</span>
                </div>
                <p className="record-note">{r.note.slice(0, 68)}{r.note.length > 68 ? '…' : ''}</p>
              </div>
            </article>
          ))}
        </div>
      </section>

      <section className="section">
        <header className="section-head">
          <div><span className="eyebrow">权益</span><h2>稻米能换的东西</h2></div>
          <Link className="btn btn-ghost btn-sm" to="/rights">全部</Link>
        </header>
        <div className="grid-2">
          {rights.slice(0, 4).map((r) => (
            <article key={r.id} className="right-card">
              <div className="row between"><span className="tag">{({ stay: '住宿', meal: '餐食', skill: '技能', goods: '物品', other: '其他' } as Record<string, string>)[r.type] ?? '其他'}</span><Money value={r.priceGrains} /></div>
              <h3>{r.title}</h3>
              <p className="muted small">{r.usageNote || '—'}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="section how">
        <div className="how-item"><span className="num">01</span><h3>记一笔</h3><p>照片 + 一段话，服务端打时间戳并对照片做 sha256，写进不可编辑的链。</p></div>
        <div className="how-item"><span className="num">02</span><h3>被互鉴</h3><p>别人点一次互鉴，这条记录多一分可信。信任不靠自吹，靠别人愿意作证。</p></div>
        <div className="how-item"><span className="num">03</span><h3>换一份真实</h3><p>稻米被兑换时先托管，提供方核销才到账；7 天没核销自动结算，拒绝就退回。</p></div>
      </section>
    </div>
  )
}
