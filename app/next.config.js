/** @type {import('next').NextConfig} */
const path = require('path');

const nextConfig = {
  // Always static export — Tauri bundles the output directory directly.
  output: 'export',
  trailingSlash: true,
  images: { unoptimized: true },
  // shared/ui peer deps (chakra, react, framer-motion) are not installed in
  // shared/ui itself — they resolve from app/node_modules at runtime. tsc
  // cannot find them when it follows the @nexora/ui path alias into the source,
  // so we skip type errors at build time.
  typescript: { ignoreBuildErrors: true },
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
