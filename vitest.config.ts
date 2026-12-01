import { defineConfig } from 'vitest/config';

// Unit tests cover the shared money logic only, so they run in plain Node
// without the Cloudflare or PWA plugins from vite.config.ts.
export default defineConfig({
  test: { include: ['shared/**/*.test.ts'] },
});
