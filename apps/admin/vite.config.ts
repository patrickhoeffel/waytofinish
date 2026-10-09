import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  // Deployed under /admin on the same origin as the app (ADMIN_BASE=/admin/ at build time)
  base: process.env.ADMIN_BASE ?? '/',
  server: { proxy: { '/api': process.env.VITE_API_PROXY ?? 'http://localhost:4017' } },
})
