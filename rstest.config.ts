import { defineConfig } from '@rstest/core'
import { sharedSass } from './rsbuild.shared'

export default defineConfig({
  include: ['tests/**/*.test.ts'],
  plugins: [sharedSass()],
  testTimeout: 240_000,
  hookTimeout: 30_000,
  maxConcurrency: 1,
  pool: {
    maxWorkers: 1,
  },
})
