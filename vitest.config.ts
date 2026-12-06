import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Multiple integration suites share local MongoDB (workessy_test) and local CPU Ollama inference.
    // Running test files sequentially prevents cross-suite deleteMany() races and CPU starvation.
    fileParallelism: false,
  },
});
