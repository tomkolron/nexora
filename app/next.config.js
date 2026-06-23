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
    config.resolve.alias = {
      ...config.resolve.alias,
      '@emotion/react': require.resolve('@emotion/react'),
      '@nexora/ui': path.resolve(__dirname, '../shared/ui/src'),
    };
    // Ensure shared/ui imports resolve from the app's node_modules
    config.resolve.modules = [
      path.resolve(__dirname, 'node_modules'),
      ...(config.resolve.modules || ['node_modules']),
    ];
    return config;
  },
};

module.exports = nextConfig;
