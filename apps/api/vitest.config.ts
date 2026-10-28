import { defineConfig } from 'vitest/config'

// Each test file opens its own in-memory database and runs every migration before its first test;
// on shared CI machines that alone can pass Vitest's 5 s default
export default defineConfig({
  test: { testTimeout: 20_000, hookTimeout: 30_000 },
})
