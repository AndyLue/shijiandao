import type { FastifyInstance } from 'fastify'
import { db } from '../db.ts'
import { currentUser } from '../session.ts'

const fail = (reply: any, s: number, code: string, msg: string) =>
  reply.code(s).send({ ok: false, error: { code, message: msg } })

/** 只读概况：管理员用来核对「数据有没有跑通」，不含任何写操作 */
export async function adminRoutes(app: FastifyInstance) {
  app.get('/api/admin/stats', async (req, reply) => {
    const me = currentUser(req)
    if (!me) return fail(reply, 401, 'UNAUTHORIZED', '请先登录')
    if (!me.is_admin) return fail(reply, 403, 'FORBIDDEN', '需要管理员权限')

    const n = (sql: string) => ((db.prepare(sql).get() as any)?.n ?? 0) as number
    const sum = (sql: string) => ((db.prepare(sql).get() as any)?.s ?? 0) as number

    return {
      ok: true,
      data: {
        users: n('SELECT COUNT(*) n FROM users'),
        tasks: {
          open: n("SELECT COUNT(*) n FROM tasks WHERE kind='task' AND status='open'"),
          running: n("SELECT COUNT(*) n FROM tasks WHERE kind='task' AND status IN ('in_progress','submitted','awaiting_payment')"),
          completed: n("SELECT COUNT(*) n FROM tasks WHERE kind='task' AND status='completed'"),
        },
        goods: {
          onSale: n("SELECT COUNT(*) n FROM tasks WHERE kind='goods' AND status='open'"),
          soldOut: n("SELECT COUNT(*) n FROM tasks WHERE kind='goods' AND status='sold_out'"),
        },
        orders: n("SELECT COUNT(*) n FROM orders WHERE status='paid'"),
        records: n('SELECT COUNT(*) n FROM records'),
        payments: {
          pending: n("SELECT COUNT(*) n FROM payments WHERE status='pending'"),
          paid: n("SELECT COUNT(*) n FROM payments WHERE status='paid'"),
          volume: sum("SELECT COALESCE(SUM(CAST(amount AS INTEGER)),0) s FROM payments WHERE status='paid'"),
        },
      },
    }
  })
}
