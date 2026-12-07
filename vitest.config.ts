import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts', 'packages/*/tests/**/*.test.ts'],
    // The case suite writes to a scratch state directory per test, so tests
    // can run in parallel files without sharing a trail.
    testTimeout: 30000
  }
})
