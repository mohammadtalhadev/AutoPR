import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

// realpath fixes the drive-letter case on Windows. Started from d:\, Vite
// otherwise loads node_modules under two paths and bundles React twice.
const root = realpathSync.native(fileURLToPath(new URL('.', import.meta.url)))

export default defineConfig({
  root,
  plugins: [tailwindcss(), react()],
  resolve: {
    alias: { '@': `${root}/src` },
  },
})
