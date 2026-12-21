import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    setupFiles: ['./tests/components/setup.js'],
    include: ['tests/components/**/*.test.jsx'],
    clearMocks: true,
    restoreMocks: true,
  },
})
