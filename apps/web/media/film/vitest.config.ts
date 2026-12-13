import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { environment: 'node', include: ['media/film/*.test.ts'] },
});
