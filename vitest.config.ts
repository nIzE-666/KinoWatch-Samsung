import { defineConfig } from 'vitest/config'
import preact from '@preact/preset-vite'

export default defineConfig({
  plugins: [preact()],
  define: {
    __APP_VERSION__: JSON.stringify('0.0.0-test'),
    __TV_DIAGNOSTICS_URL__: JSON.stringify(''),
    __KINOWATCH_TIZEN_BUILD__: JSON.stringify(false)
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['tests/setup.ts'],
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx']
  }
})
