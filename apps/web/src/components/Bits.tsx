import { Link } from 'react-router-dom'

export function Money({ value, size = 'md' }: { value: string | number; size?: 'sm' | 'md' | 'lg' }) {
  return (
    <span className={`money money-${size}`}>
      <b>{value}</b><i>稻米</i>
    </span>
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

export function CTA({ to, children, ghost }: { to: string; children: React.ReactNode; ghost?: boolean }) {
  return <Link className={`btn ${ghost ? 'btn-ghost' : ''}`} to={to}>{children}</Link>
}
