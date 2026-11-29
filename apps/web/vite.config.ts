import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const API = 'http://localhost:8788'

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5174,
    strictPort: true,
    proxy: Object.fromEntries(
      ['/api', '/auth', '/rice', '/mock-checkout', '/share', '/uploads', '/healthz'].map((p) => [p, API]),
    ),
  },
})
