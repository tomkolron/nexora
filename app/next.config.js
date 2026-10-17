/** @type {import('next').NextConfig} */
const path = require('path');

// The app has no env file of its own in a fresh checkout (app/.env* is
// gitignored), so NEXT_PUBLIC_API_URL etc. were undefined and login tried to
// open "undefined/auth/google/login". Fall back to the repo-root env files the
// backend and web app already use. Only NEXT_PUBLIC_* keys are taken, and any
// key already set (shell, CI, or an app/.env* file) wins. They're passed via
// `env` because Next resets process.env after loading this file.
function rootPublicEnv() {
  const dev = process.env.NODE_ENV !== 'production';
  const files = dev
    ? ['.env.development.local', '.env.local', '.env.development', '.env']
    : ['.env.production.local', '.env.local', '.env.production', '.env'];
  const out = {};
  for (const name of files) {
    let text;
    try {
      text = require('fs').readFileSync(path.resolve(__dirname, '..', name), 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*(NEXT_PUBLIC_[A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (!m) continue;
      const [, key, raw] = m;
      const value = raw.replace(/^(['"])(.*)\1$/, '$2');
      // Earlier files take precedence; within a file the last assignment wins.
      if (!(key in out) || out[key].file === name) out[key] = { value, file: name };
    }
  }
  return Object.fromEntries(
    Object.entries(out)
      .filter(([key]) => process.env[key] === undefined)
      .map(([key, { value }]) => [key, value]),
  );
}

const nextConfig = {
  env: rootPublicEnv(),
  // Always static export — Tauri bundles the output directory directly.
  output: 'export',
  trailingSlash: true,
  images: { unoptimized: true },
  // shared/ui peer deps (chakra, react, framer-motion) resolve from
  // app/node_modules at runtime. shared/ui/tsconfig.json now maps wildcard
  // imports to ../../app/node_modules so tsc can find type declarations.
  transpilePackages: ['@emotion/react', '@nexora/ui'],
  webpack: (config) => {
    // @nexora/ui is consumed as source (outside this app), so point its bare
    // imports (chakra, axios, swr, framer-motion, …) at this app's node_modules.
    // Do NOT add a `react`/`next` alias here, and do NOT add `react`/`next` to
    // tsconfig `paths`: Next injects tsconfig paths into webpack, and forcing
    // `react` to ./node_modules/react makes the RSC layer resolve React's
    // `react-server` export (react.shared-subset.js, null hooks) into client
    // pages -> "Cannot read properties of null (reading 'useEffect')". Let Next
    // resolve react/react-dom to its own compiled copy for every layer.
    config.resolve.alias = {
      ...config.resolve.alias,
      '@emotion/react': require.resolve('@emotion/react'),
      '@nexora/ui': path.resolve(__dirname, '../shared/ui/src'),
    };
    config.resolve.modules = [
      path.resolve(__dirname, 'node_modules'),
      ...(config.resolve.modules || ['node_modules']),
    ];
    return config;
  },
};

module.exports = nextConfig;
