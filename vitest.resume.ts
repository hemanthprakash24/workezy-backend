import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    fileParallelism: false,
    setupFiles: ['./resume-isolation.ts'],
    testTimeout: 30000,
    hookTimeout: 30000,
  },
});
