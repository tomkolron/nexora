import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const here = path.dirname(fileURLToPath(import.meta.url));

// Unit tests for the web app and for shared/ui, which has no node_modules of
// its own (see shared/ui/package.json). Aliases mirror next.config.js and
// tsconfig paths so a test resolves imports exactly like the app build does;
// `npm test` first links shared/ui/node_modules to this app's.
export default defineConfig({
  root: path.resolve(here, '..'),
  // Keep the cache in this app's node_modules, not a new one at the repo root.
  cacheDir: path.resolve(here, 'node_modules/.vite'),
  resolve: {
    alias: [
      { find: '@nexora/ui', replacement: path.resolve(here, '../shared/ui/src') },
      { find: /^@\//, replacement: `${path.resolve(here, 'src')}/` },
    ],
  },
  test: {
    include: ['frontend/src/**/*.test.ts', 'shared/ui/src/**/*.test.ts'],
    environment: 'node',
  },
});
