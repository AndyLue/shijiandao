import { Link } from 'react-router-dom'
import type { Task } from '../lib/api.ts'

export const STATUS_LABEL: Record<string, string> = {
  open: '待匹配', in_progress: '进行中', submitted: '已提交',
  completed: '已完成', cancelled: '已取消', disputed: '纠纷中',
}

export function StatusChip({ status }: { status: string }) {
  const tone = status === 'completed' ? 'ok'
    : status === 'open' ? 'rice'
    : status === 'disputed' ? 'seal'
    : status === 'submitted' ? 'wait' : 'mute'
  return <span className={`chip chip-${tone}`}>{STATUS_LABEL[status] ?? status}</span>
}

export function Money({ value, size = 'md' }: { value: string | number; size?: 'sm' | 'md' | 'lg' }) {
  return (
    <span className={`money money-${size}`}>
      <b>{value}</b><i>稻米</i>
    </span>
  )
}

export function Trust({ score, badge }: { score?: string | null; badge?: string | null }) {
  if (!score && !badge) return <span className="trust trust-off">信任分未开放</span>
  return (
    <span className="trust">
      {badge && <em>{badge}</em>}
      {score && <span>信任 {score}</span>}
    </span>
  )
}

export function TaskCard({ task }: { task: Task }) {
  return (
    <Link to={`/tasks/${task.id}`} className="task-card">
      <div className="task-card-top">
        <StatusChip status={task.status} />
        {task.matchScore != null && <span className="match">匹配 {(task.matchScore * 100).toFixed(0)}%</span>}
      </div>
      <h3>{task.title}</h3>
      <p className="task-desc">{task.description.slice(0, 52)}{task.description.length > 52 ? '…' : ''}</p>
      <div className="task-tags">
        {task.skills.slice(0, 3).map((s) => <span key={s} className="tag">{s}</span>)}
        {task.area && <span className="tag tag-area">{task.area}</span>}
      </div>
      <div className="task-card-foot">
        <Money value={task.rewardGrains} />
        <span className="muted small">
          {task.publisher.nickname} · {task.applicationCount} 人申请
        </span>
      </div>
    </Link>
  )
}

export function Empty({ text, action }: { text: string; action?: React.ReactNode }) {
  return (
    <div className="empty">
      <p className="muted">{text}</p>
      {action}
    </div>
  )
}
