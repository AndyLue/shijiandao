// 三端共用：金额规范、分享文本、状态与文案。

export const AMOUNT_RE = /^[1-9][0-9]{0,18}$/
export const isCanonicalAmount = (v: unknown): v is string =>
  typeof v === 'string' && AMOUNT_RE.test(v)

export function formatGrains(v: string | number): string {
  const s = String(v)
  return /^\d+$/.test(s) ? s.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : s
}

export const SHARE_MAX = 300

export interface ShareArticle { title: string; summary?: string | null; url: string }

/** 广场分享文本：标题 / 摘要 / URL 各一行，总长 ≤300，优先保完整 URL。 */
export function buildShareText({ title, summary, url }: ShareArticle): string {
  const link = new URL(url)
  const isLocal = ['localhost', '127.0.0.1'].includes(link.hostname)
  const devHttp = (globalThis as any)?.process?.env?.NODE_ENV !== 'production' && link.protocol === 'http:'
  if (link.protocol !== 'https:' && !isLocal && !devHttp) throw new Error('分享链接必须是 HTTPS')
  if (link.username || link.password) throw new Error('分享链接不能带账号信息')
  const address = link.href
  if (address.length > SHARE_MAX) throw new Error('分享链接过长，请使用短链')

  const lines: string[] = []
  let budget = SHARE_MAX - address.length
  for (const raw of [title, summary]) {
    if (!raw || !raw.trim() || budget < 2) continue
    let line = ''
    for (const ch of raw.trim()) {
      if (line.length + ch.length > budget - 1) break
      line += ch
    }
    if (!line) continue
    lines.push(line.trimEnd())
    budget -= line.length + 1
  }
  return [...lines, address].join('\n')
}

export const TASK_STATUS = {
  open: '待匹配',
  in_progress: '进行中',
  submitted: '已提交',
  completed: '已完成',
  cancelled: '已取消',
  disputed: '纠纷中',
} as const

export type TaskStatus = keyof typeof TASK_STATUS

export const TASK_ACTION_LABEL: Record<string, string> = {
  created: '发布任务',
  applied: '申请接单',
  selected: '确认接单',
  submitted: '提交成果',
  witnessed: '见证通过',
  rejected: '见证驳回',
  auto_witnessed: '超时自动通过',
  cancelled: '取消任务',
  disputed: '发起纠纷',
  ruled: '平台裁定',
}

export const RICE_KIND_LABEL: Record<string, string> = {
  seed: '种子稻米',
  recharge: '充值入池',
  freeze: '发布冻结',
  unfreeze: '冻结退回',
  settle_out: '任务结算（付出）',
  settle_in: '任务结算（获得）',
  redeem: '兑换权益（托管）',
  redeem_out: '权益核销',
  redeem_in: '权益被核销',
  settle_in: '任务结算（获得）',
  settle_out: '任务结算（付出）',
  redeem_refund: '权益退回',
  dispute_in: '纠纷补发',
  dispute_out: '纠纷扣回',
}

export const RIGHT_TYPE_LABEL: Record<string, string> = {
  stay: '住宿',
  meal: '餐食',
  skill: '技能',
  goods: '物品',
  other: '其他',
}

export const BADGES = [
  { id: 'first_task', label: '初次实践', need: '完成 1 个任务', test: (s: any) => s.completedAsWorker >= 1 },
  { id: 'on_time', label: '准时之星', need: '准时提交 3 次', test: (s: any) => s.onTime >= 3 },
  { id: 'mutual', label: '互鉴达人', need: '见证通过 5 次', test: (s: any) => s.witnessed >= 5 },
  { id: 'first_publish', label: '首次发布', need: '发布 1 个任务', test: (s: any) => s.published >= 1 },
  { id: 'ten_witness', label: '见证十次', need: '累计见证 10 次', test: (s: any) => s.witnessed >= 10 },
] as const
