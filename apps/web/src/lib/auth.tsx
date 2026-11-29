import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { api, type AppConfig, type User } from './api.ts'

type AuthState = {
  loading: boolean; user: User | null; config: AppConfig | null
  refresh: () => Promise<void>; devLogin: (h: string) => Promise<void>; logout: () => Promise<void>
}
const Ctx = createContext<AuthState | null>(null)

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [loading, setLoading] = useState(true)
  const [user, setUser] = useState<User | null>(null)
  const [config, setConfig] = useState<AppConfig | null>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const [me, cfg] = await Promise.all([api.get<{ user: User | null }>('/api/me'), api.get<AppConfig>('/api/config')])
      setUser(me.user); setConfig(cfg)
    } finally { setLoading(false) }
  }, [])

  useEffect(() => { void refresh() }, [refresh])

  const devLogin = useCallback(async (h: string) => {
    await api.post('/api/auth/dev-login', { handle: h }); await refresh()
  }, [refresh])
  const logout = useCallback(async () => { await api.post('/api/auth/logout'); await refresh() }, [refresh])

  const value = useMemo(() => ({ loading, user, config, refresh, devLogin, logout }),
    [loading, user, config, refresh, devLogin, logout])
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useAuth() {
  const v = useContext(Ctx)
  if (!v) throw new Error('useAuth 必须在 AuthProvider 内')
  return v
}
