import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import * as echarts from 'echarts/core'
import { GraphChart } from 'echarts/charts'
import { TooltipComponent } from 'echarts/components'
import { SVGRenderer } from 'echarts/renderers'
import { api, ApiError } from '../lib/api.ts'
import './ChainNetwork.css'

echarts.use([GraphChart, TooltipComponent, SVGRenderer])

type Person = { id: string; nickname: string | null; handle: string | null; avatarUrl: string | null; relation: string }
type Practice = { id: string; title: string | null; createdAt: string; source: string; refType: string | null; refId: string | null; people: Person[] }
type Network = { records: Practice[]; truncated: boolean }

type Node = { id: string; name: string; handle: string | null; self: boolean; count: number; relations: Set<string> }
type Edge = { source: string; target: string; weight: number; titles: Set<string> }

/**
 * 链图：只画人与人。
 * 一个人和另一个人在几条真实实践里同时出现，就连一条线，线越粗共同实践越多；
 * 事件本身不画成节点，只作为关系的证据出现在提示里。
 */
export default function ChainNetwork() {
  const [data, setData] = useState<Network | null>(null)
  const [error, setError] = useState('')
  const [unauthorized, setUnauthorized] = useState(false)
  const [narrow, setNarrow] = useState(false)
  const el = useRef<HTMLDivElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let alive = true
    api.get<Network>('/api/chain/network').then((d) => { if (alive) setData(d) }).catch((e: unknown) => {
      if (!alive) return
      if (e instanceof ApiError && e.status === 401) setUnauthorized(true)
      else setError(e instanceof Error ? e.message : '链图加载失败')
    })
    return () => { alive = false }
  }, [])

  useEffect(() => {
    const node = wrapRef.current
    if (!node) return
    const update = () => setNarrow(node.clientWidth < 560)
    update()
    const ro = new ResizeObserver(update)
    ro.observe(node)
    return () => ro.disconnect()
  }, [data])

  const graph = useMemo(() => {
    const people = new Map<string, Node>()
    const edges = new Map<string, Edge>()
    const records = data?.records ?? []

    const touch = (p: Person) => {
      const prior = people.get(p.id)
      if (prior) {
        if (p.relation !== '本人') prior.relations.add(p.relation)
        return prior
      }
      const node: Node = {
        id: p.id, name: p.nickname || p.handle || '鉴行者', handle: p.handle,
        self: p.relation === '本人', count: 0,
        relations: new Set(p.relation === '本人' ? [] : [p.relation]),
      }
      people.set(p.id, node)
      return node
    }

    records.forEach((r) => {
      const ids = [...new Set(r.people.map((p) => p.id))]
      r.people.forEach(touch)
      ids.forEach((id) => { const n = people.get(id); if (n) n.count += 1 })
      for (let i = 0; i < ids.length; i += 1) {
        for (let j = i + 1; j < ids.length; j += 1) {
          const [a, b] = ids[i] < ids[j] ? [ids[i], ids[j]] : [ids[j], ids[i]]
          const key = `${a}|${b}`
          const prior = edges.get(key)
          const title = (r.title || '实践记录').slice(0, 24)
          if (prior) { prior.weight += 1; prior.titles.add(title) }
          else edges.set(key, { source: a, target: b, weight: 1, titles: new Set([title]) })
        }
      }
    })

    // 同名不同人时用 @handle 区分，避免图上看起来是一个人
    const byName = new Map<string, Node[]>()
    people.forEach((n) => {
      const list = byName.get(n.name) ?? []
      list.push(n)
      byName.set(n.name, list)
    })
    byName.forEach((list) => {
      if (list.length < 2) return
      list.forEach((n) => {
        const raw = people.get(n.id)
        if (!raw) return
        raw.name = raw.handle ? `${raw.name} @${raw.handle}` : `${raw.name} · ${raw.id.slice(-4)}`
      })
    })

    return { nodes: [...people.values()], edges: [...edges.values()], records: records.length }
  }, [data])

  useEffect(() => {
    if (!data || !el.current || !graph.nodes.length) return
    const chart = echarts.init(el.current, undefined, { renderer: 'svg' })
    const option = {
      backgroundColor: 'transparent',
      animationDuration: 650,
      animationEasingUpdate: 'quinticInOut',
      tooltip: {
        trigger: 'item',
        confine: true,
        backgroundColor: 'rgba(23,18,31,.97)',
        borderColor: '#67547e',
        borderWidth: 1,
        padding: [9, 11],
        textStyle: { color: '#f1e8fa', fontSize: 12, lineHeight: 19 },
        formatter: (p: any) => {
          if (p.dataType === 'edge') {
            const d = p.data
            const titles = [...(d.titles as Set<string>)].slice(0, 4).join('、')
            return `<b>${d.sourceName} ↔ ${d.targetName}</b><br/>共同实践 ${d.weight} 条${titles ? `<br/><span style="color:#b9a7ce">${titles}${d.titles.size > 4 ? '…' : ''}</span>` : ''}`
          }
          const d = p.data
          const rel = d.self ? '本人' : [...(d.relations as Set<string>)].join(' / ')
          return `<b>${d.name}</b><br/><span style="color:#b9a7ce">${rel} · ${d.count} 条实践</span>`
        },
      },
      series: [{
        type: 'graph',
        layout: 'force',
        roam: true,
        draggable: true,
        selectedMode: 'single',
        top: 16, bottom: 16, left: 16, right: 16,
        symbol: 'circle',
        edgeSymbol: ['none', 'none'],
        categories: [
          { name: '本人', itemStyle: { color: '#7c4bc0', borderColor: '#e6d0ff' } },
          { name: '关联人', itemStyle: { color: '#2c2238', borderColor: '#8b6cb0' } },
        ],
        label: {
          show: true, position: 'right', color: '#f1e8fa',
          fontSize: narrow ? 10 : 12, distance: 6,
          formatter: '{b}',
        },
        labelLayout: { hideOverlap: true },
        lineStyle: { color: '#a97ee0', opacity: 0.45, curveness: 0.09, width: 1 },
        emphasis: {
          focus: 'adjacency', scale: 1.12,
          label: { show: true, fontWeight: 'bold' },
          lineStyle: { width: 3, opacity: 0.95 },
        },
        select: {
          itemStyle: { borderColor: '#f1e6ff', borderWidth: 2.5 },
          label: { fontWeight: 'bold' },
          lineStyle: { opacity: 0.9, width: 2.4 },
        },
        force: {
          repulsion: narrow ? 190 : 330,
          edgeLength: narrow ? [58, 105] : [90, 170],
          gravity: 0.08, friction: 0.18, layoutAnimation: true,
        },
        data: graph.nodes.map((n) => ({
          id: n.id,
          name: n.name,
          category: n.self ? 0 : 1,
          symbolSize: n.self ? (narrow ? 40 : 48) : Math.min(narrow ? 34 : 42, 18 + n.count * 6),
          itemStyle: { borderWidth: n.self ? 2.5 : 1.5 },
          self: n.self,
          count: n.count,
          relations: n.relations,
        })),
        edges: graph.edges.map((e) => {
          const a = graph.nodes.find((n) => n.id === e.source)
          const b = graph.nodes.find((n) => n.id === e.target)
          return {
            source: e.source,
            target: e.target,
            value: e.weight,
            sourceName: a?.name ?? '',
            targetName: b?.name ?? '',
            weight: e.weight,
            titles: e.titles,
            lineStyle: { width: 1 + Math.min(4.5, Math.log2(e.weight + 1) * 1.7), opacity: 0.4 + Math.min(0.4, e.weight * 0.12) },
          }
        }),
      }],
    }
    chart.setOption(option as any)
    const ro = new ResizeObserver(() => chart.resize())
    ro.observe(el.current)
    return () => { ro.disconnect(); chart.dispose() }
  }, [data, graph, narrow])

  if (unauthorized) return <div className="sj-network-empty">登录后查看自己的链图。<Link to="/login">去登录</Link></div>
  if (error) return <div className="sj-network-empty" role="alert">{error}</div>
  if (!data) return <div className="sj-network-empty">正在加载链图…</div>
  if (!graph.records) return <div className="sj-network-empty">还没有实践记录。记录实践后，和你一起出现过的人会连到这里。</div>
  if (graph.nodes.length <= 1) return <div className="sj-network-empty">还没有关联人。每完成一次真实的协作、交易或活动，链图就会多一条线。</div>

  return <div className="sj-network" ref={wrapRef}>
    <div className="sj-network-info">
      <div><b>链图</b><span>{graph.nodes.length - 1} 位关联人 · {graph.edges.length} 条真实关系 · {graph.records} 条实践{data.truncated ? ' · 仅显示最近 200 条' : ''}</span></div>
      <div className="sj-network-hint">拖动节点 · 滚轮缩放 · 点节点只看它的关系</div>
    </div>
    <div className="sj-chain-graph" ref={el} role="img" aria-label="人与人之间的实践关系链图" />
  </div>
}
