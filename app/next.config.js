/** @type {import('next').NextConfig} */
const path = require('path');

const nextConfig = {
  // Always static export — Tauri bundles the output directory directly.
  output: 'export',
  trailingSlash: true,
  images: { unoptimized: true },
  transpilePackages: ['@emotion/react'],
  webpack: (config) => {
    config.resolve.alias = {
      ...config.resolve.alias,
      '@emotion/react': require.resolve('@emotion/react'),
    };
    return config;
  },
};

module.exports = nextConfig;
