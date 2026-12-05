import { resolve } from 'path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: {
      '@shared': resolve(__dirname, 'src/shared'),
      '@renderer': resolve(__dirname, 'src/renderer')
    }
  },
  test: {
    include: ['tests/unit/**/*.test.ts', 'tests/unit/**/*.test.tsx'],
    environment: 'node',
    // One temp folder for the run, deleted at its end: every folder a test makes under the temp folder goes in it.
    globalSetup: ['tests/unit/globalSetup.ts'],
    passWithNoTests: true
  }
})
