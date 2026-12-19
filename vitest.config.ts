import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: ['./testMongo.ts'],
    // Bound memory and CPU use on local development machines.
    fileParallelism: false,
  },
});
