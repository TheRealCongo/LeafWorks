// Ported from RoadWorks playwright.config.ts (2.1.0).
import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'tests/e2e',
  // One temp folder for the run, deleted at its end: the tests' own folders and the apps' scratch files go in it.
  globalSetup: './tests/e2e/globalSetup.ts',
  timeout: 60_000,
  workers: 1,
  reporter: [['list']]
})
