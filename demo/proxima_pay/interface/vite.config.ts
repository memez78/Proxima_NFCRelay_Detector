import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// Plain Vite config for the Proxima interface. The Figma Make plugins from the design export are left out.
// `npm run build` writes static files to dist/, which server.py serves at http://127.0.0.1:5000
export default defineConfig({
  base: '/',
  plugins: [react(), tailwindcss()],
  server: { host: '127.0.0.1', port: 5173 },
})
