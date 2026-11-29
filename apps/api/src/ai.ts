import { spawn } from 'node:child_process'
import type { FastifyInstance } from 'fastify'
import { config } from './config.ts'
import { db } from './db.ts'
import { currentUser } from './session.ts'

/**
 * 智能体层：把「自然语言 → 时鉴卡草稿」与「推荐排序」交给 Hermes profile（默认为 shijian）。
 * 硬约束（与 SOUL.md 一致）：
 *   - 只产出草稿/排序，不写库；写库由用户在界面上确认后调用普通接口。
 *   - 不可用或超时就降级为规则匹配，主流程永不阻塞。
 */

const CARD_KEYS = ['nickname', 'bio', 'skills', 'slots', 'area', 'missing', 'reply']

function extractJson(text: string): any | null {
  if (!text) return null
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  const slice = text.slice(start, end + 1)
  try { return JSON.parse(slice) } catch { return null }
}

function runCli(prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const args = ['-p', config.hermes.profile, '-z', prompt]
    const child = spawn(config.hermes.bin, args, {
      env: { ...process.env, NO_PROXY: '*', no_proxy: '*' },
      timeout: config.hermes.timeoutMs,
    })
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => { out += d.toString() })
    child.stderr.on('data', (d) => { err += d.toString() })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0 || out.trim()) return resolve(out)
      reject(new Error(err.slice(0, 200) || `hermes exit ${code}`))
    })
  })
}

async function runApi(prompt: string): Promise<string> {
  const res = await fetch(`${config.hermes.baseUrl.replace(/\/$/, '')}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${config.hermes.apiKey}` },
    body: JSON.stringify({
      model: config.hermes.model,
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.2,
    }),
    signal: AbortSignal.timeout(config.hermes.timeoutMs),
  })
  if (!res.ok) throw new Error(`hermes api ${res.status}`)
  const json: any = await res.json()
  return json?.choices?.[0]?.message?.content ?? ''
}

async function ask(prompt: string): Promise<{ text: string; source: 'api' | 'cli' } | null> {
  const mode = config.hermes.mode
  if (mode === 'off') return null
  const tryApi = mode === 'api' || (mode === 'auto' && !!config.hermes.baseUrl && !!config.hermes.apiKey)
  if (tryApi) {
    try { return { text: await runApi(prompt), source: 'api' } } catch { /* 落到 cli */ }
  }
  if (mode === 'api') return null
  try { return { text: await runCli(prompt), source: 'cli' } } catch { return null }
}

/* ---------------- 规则降级 ---------------- */

const SKILL_WORDS: [RegExp, string][] = [
  [/摄影|拍照|相机|拍/, '摄影'],
  [/文案|写作|写一|稿/, '文案'],
  [/竹编|木工|手艺|编|修/, '手艺'],
  [/做饭|厨|餐|宴/, '做饭'],
  [/向导|带路|讲解|导览/, '向导'],
  [/农活|种地|插秧|收割|田/, '农活'],
  [/设计|画|视觉|排版/, '设计'],
  [/翻译|英文|日语/, '翻译'],
  [/带娃|带孩子|小孩/, '带孩子'],
  [/开车|接送|司机/, '开车'],
  [/剪辑|视频|拍片/, '视频'],
]
const SLOT_WORDS: [RegExp, string][] = [
  [/周末|周六|周日/, '周末'],
  [/工作日|平时|周一|周[二三四五]/, '工作日'],
  [/晚上|夜里|晚间/, '工作日晚上'],
  [/白天|上午|下午/, '白天'],
  [/随时|都可以|自由/, '随时'],
  [/寒暑假|假期/, '寒暑假'],
]

export function rulesCard(text: string) {
  const src = String(text || '')
  const skills = SKILL_WORDS.filter(([re]) => re.test(src)).map(([, s]) => s)
  const slots = SLOT_WORDS.filter(([re]) => re.test(src)).map(([, s]) => s)
  const areaMatch = src.match(/([\u4e00-\u9fa5]{2,6}(?:省|市|县|区|镇|村))/)
  const bio = src.replace(/\s+/g, ' ').trim().slice(0, 60)
  const missing: string[] = []
  if (!skills.length) missing.push('你擅长什么（技能）')
  if (!areaMatch) missing.push('你在哪个区域活动')
  if (!slots.length) missing.push('你什么时候有空')
  return {
    nickname: null,
    bio: bio || null,
    skills: [...new Set(skills)].slice(0, 6),
    slots: [...new Set(slots)].slice(0, 4),
    area: areaMatch ? areaMatch[1] : null,
    missing: missing.slice(0, 3),
    reply: skills.length ? '看看这样对不对，缺的补上。' : '先说说你最拿得出手的一件事？',
  }
}

export function scoreTask(task: any, me: any) {
  const need: string[] = JSON.parse(task.skills_json || '[]')
  const mine: string[] = JSON.parse(me?.skills_json || '[]')
  const hit = need.length ? need.filter((s) => mine.includes(s)).length / need.length : 0.5
  const area = !task.area ? 0.6 : (me?.area && task.area === me.area ? 1 : 0.25)
  const time = task.start_at && task.end_at ? 1 : 0.5
  const trust = task.publisher_trust ? Math.min(1, Number(task.publisher_trust) / 100) : 0.5
  const score = 0.4 * area + 0.3 * hit + 0.2 * time + 0.1 * trust
  const bits: string[] = []
  if (area === 1) bits.push('同区域')
  if (hit > 0) bits.push(`技能命中 ${Math.round(hit * 100)}%`)
  if (!bits.length) bits.push('时间可覆盖')
  return { score: Number(score.toFixed(4)), reason: bits.join(' · ').slice(0, 30) }
}

/* ---------------- 路由 ---------------- */

export async function aiRoutes(app: FastifyInstance) {
  app.get('/api/ai/health', async () => {
    let ok = false
    let source = 'off'
    if (config.hermes.mode !== 'off') {
      const r = await ask('只回答一个词：ok')
      ok = !!r
      source = r?.source ?? 'none'
    }
    return { ok: true, data: { enabled: config.hermes.mode !== 'off', ok, source, profile: config.hermes.profile } }
  })

  app.post('/api/ai/card', async (req) => {
    const me = currentUser(req)
    const text = String((req.body ?? {}).text ?? '').slice(0, 500)
    if (!text.trim()) return { ok: true, data: { card: rulesCard(''), source: 'rules' } }

    const prompt = [
      '你是时鉴 DAO 的建档助手。把用户这段话整理成时鉴卡草稿。',
      '只输出一个 JSON 对象，不要代码围栏、不要解释。字段：',
      '{"nickname":string|null,"bio":string|null,"skills":string[],"slots":string[],"area":string|null,"missing":string[],"reply":string}',
      '规则：没提到的字段留 null 或空数组；skills 最多 6 个短词；bio <= 60 字；missing 最多 3 条。',
      me?.nickname ? `当前昵称：${me.nickname}` : '',
      `用户说：${text}`,
    ].filter(Boolean).join('\n')

    const r = await ask(prompt)
    const parsed = r ? extractJson(r.text) : null
    if (parsed && typeof parsed === 'object') {
      const card: any = {}
      for (const k of CARD_KEYS) card[k] = parsed[k] ?? null
      if (!Array.isArray(card.skills)) card.skills = []
      if (!Array.isArray(card.slots)) card.slots = []
      if (!Array.isArray(card.missing)) card.missing = []
      return { ok: true, data: { card, source: r!.source } }
    }
    return { ok: true, data: { card: rulesCard(text), source: 'rules' } }
  })

  app.post('/api/ai/record', async (req) => {
    const text = String((req.body ?? {}).text ?? '').slice(0, 500).trim()
    const place = String((req.body ?? {}).place ?? '').slice(0, 40)
    if (!text) return { ok: true, data: { note: '', tags: [], reply: '先说一句你做了什么。', source: 'rules' } }

    const prompt = [
      '你是时鉴 DAO 的记录助手。把用户这一句话，写成一条可公开的实践记录。',
      '只输出 JSON：{"note":"80到160字，第一人称，具体，不夸张","tags":["2到4个短标签"],"reply":"<=30字的一句话"}',
      '规则：不承诺收益，不编造没提到的细节，不写广告腔。',
      place ? `地点：${place}` : '',
      `用户说：${text}`,
    ].filter(Boolean).join('\n')

    const r = await ask(prompt)
    const parsed = r ? extractJson(r.text) : null
    if (parsed?.note) {
      return {
        ok: true,
        data: {
          note: String(parsed.note).slice(0, 400),
          tags: Array.isArray(parsed.tags) ? parsed.tags.slice(0, 4).map((t: any) => String(t).slice(0, 8)) : [],
          reply: String(parsed.reply ?? '').slice(0, 40),
          source: r!.source,
        },
      }
    }
    const tags = SKILL_WORDS.filter(([re]) => re.test(text)).map(([, s]) => s).slice(0, 3)
    return {
      ok: true,
      data: { note: text.slice(0, 200), tags, reply: '先按原话记下，缺细节再补。', source: 'rules' },
    }
  })

  app.post('/api/ai/recommend', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return reply.code(401).send({ ok: false, error: { code: 'UNAUTHORIZED', message: '请先登录' } })
    const rows = db.prepare(
      `SELECT t.*, u.trust_score AS publisher_trust FROM tasks t JOIN users u ON u.id = t.publisher_id
        WHERE t.status = 'open' AND t.publisher_id != ? ORDER BY t.created_at DESC LIMIT 20`,
    ).all(me.id) as any[]
    if (!rows.length) return { ok: true, data: { picks: [], source: 'rules' } }

    const shortlist = rows.map((t) => ({
      id: t.id, title: t.title, skills: JSON.parse(t.skills_json || '[]'),
      area: t.area, startAt: t.start_at, endAt: t.end_at, reward: t.reward_grains,
    }))
    const profile = {
      skills: JSON.parse(me.skills_json || '[]'), area: me.area,
      slots: JSON.parse(me.slots_json || '[]'), trust: me.trust_score,
    }
    const prompt = [
      '你是时鉴 DAO 的撮合助手。只从给定清单里挑，不许新增。',
      '只输出 JSON：{"picks":[{"id":"清单里的 id","score":0到1,"reason":"<=30字，点出技能/时间/距离的具体依据"}]}',
      `我的资料：${JSON.stringify(profile)}`,
      `任务清单：${JSON.stringify(shortlist)}`,
    ].join('\n')

    const r = await ask(prompt)
    const parsed = r ? extractJson(r.text) : null
    const byId = new Map(rows.map((t) => [t.id, t]))
    if (parsed?.picks?.length) {
      const picks = parsed.picks
        .filter((p: any) => byId.has(p.id))
        .slice(0, 5)
        .map((p: any) => ({
          id: p.id,
          title: (byId.get(p.id) as any).title,
          score: Number(p.score) || 0,
          reason: String(p.reason ?? '').slice(0, 40),
        }))
      if (picks.length) return { ok: true, data: { picks, source: r!.source } }
    }
    const picks = rows
      .map((t) => ({ id: t.id, title: t.title, ...scoreTask(t, me) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 5)
    return { ok: true, data: { picks, source: 'rules' } }
  })
}
