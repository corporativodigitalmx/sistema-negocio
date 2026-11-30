import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Expose Vercel's deployment environment so previews can fail closed.
export default defineConfig({
  define: {
    'import.meta.env.VERCEL_ENV': JSON.stringify(process.env.VERCEL_ENV || ''),
  },
  plugins: [react()],
})
