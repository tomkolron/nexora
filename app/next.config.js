/** @type {import('next').NextConfig} */
const path = require('path');

const nextConfig = {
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
