import { defineConfig } from 'vitest/config';

// Unit tests cover the shared logic and the parts of the Worker that need no database, so they run in plain Node
// without the Cloudflare or PWA plugins from vite.config.ts.
export default defineConfig({
  test: { include: ['shared/**/*.test.ts', 'worker/**/*.test.ts'] },
});
