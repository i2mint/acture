import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // Chromium on macOS sometimes takes about 10 s to exit after a page had media, however it is closed:
    // that is the default limit of a hook, and the hooks here close browsers.
    hookTimeout: 40_000,
  },
});
