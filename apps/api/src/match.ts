import { db } from './db.ts'

/**
 * 定向推荐：按「技能对口 → 同片区 → 干过同类活」给公开在抢的任务找人。
 * 只读公开资料（昵称/地点/技能/完成数），不碰凭证与身份字段。
 * 推荐只是提示，任务仍然谁都能抢，不改派单规则。
 */
export interface Candidate {
  handle: string | null
  nickname: string
  area: string | null
  skills: string[]
  skillsText: string
  bio: string
  avatarUrl: string | null
  completed: number
  score: number
  reason: string
}

export function matchCandidates(task: any, limit = 5): Candidate[] {
  const need = (JSON.parse(task.skills_json || '[]') as string[]).map((s) => String(s).trim()).filter(Boolean)
  const needSet = new Set(need)
  const rows = db.prepare(
    `SELECT u.*, (
        SELECT COUNT(*) FROM tasks t
         WHERE t.accepted_by = u.id AND t.status = 'completed'
       ) AS done
       FROM users u WHERE u.id <> ?`,
  ).all(task.publisher_id) as any[]

  const out: Candidate[] = []
  for (const u of rows) {
    const skills: string[] = JSON.parse(u.skills_json || '[]')
    const hit = skills.filter((s) => needSet.has(String(s).trim()))
    const profileText = `${u.skills_text ?? ''} ${u.bio ?? ''}`.trim()
    const textHits = need.filter((s) => s && profileText.includes(s))
    const reasons: string[] = []
    let score = 0

    if (hit.length) { score += 3 * hit.length; reasons.push(`技能对口：${hit.join('、')}`) }
    if (textHits.length) { score += Math.min(3, textHits.length) * 1.5; reasons.push(`技能描述匹配：${textHits.slice(0, 3).join('、')}`) }
    if (u.skills_text) score += 0.3
    if (task.area && u.area && String(u.area) === String(task.area)) { score += 2; reasons.push(`同在 ${u.area}`) }
    if (u.done > 0) { score += Math.min(3, Number(u.done)); reasons.push(`完成过 ${u.done} 单`) }
    if (u.bio) score += 0.5
    // 一个信号都没有的人不推，避免「随便凑五个」
    if (score < 1) continue

    out.push({
      handle: u.handle ?? null,
      nickname: u.nickname ?? '邻居',
      area: u.area ?? null,
      skills,
      skillsText: u.skills_text ?? '',
      bio: u.bio ?? '',
      avatarUrl: u.avatar_url ?? null,
      completed: Number(u.done ?? 0),
      score: Math.round(score * 10) / 10,
      reason: reasons.join('；') || '资料完整',
    })
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit)
}
