import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    // src/test/ is the integration suite, which needs a real VS Code.
    include: ['src/core/**/*.test.ts'],
  },
});
