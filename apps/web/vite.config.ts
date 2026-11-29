import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const API = 'http://localhost:8788'

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5174,
    strictPort: true,
    // 内网穿透（cloudflared 临时域名）会带自己的 Host，Vite 默认拦截
    allowedHosts: ['.trycloudflare.com'],
    proxy: Object.fromEntries(
      ['/api', '/auth', '/rice', '/mock-checkout', '/share', '/uploads', '/healthz'].map((p) => [p, API]),
    ),
  },
})
