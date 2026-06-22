/** @type {import('next').NextConfig} */
const path = require('path');
// 'mobile' and 'desktop' (Electron/Capacitor) both need a static export so
// Capacitor can copy the output into the native app. 'standalone' is only
// needed for the Docker-deployed web server.
const isNative = process.env.BUILD_MODE === 'mobile' || process.env.BUILD_MODE === 'desktop';

const nextConfig = {
  output: isNative ? 'export' : 'standalone',
  trailingSlash: isNative,
  transpilePackages: ['@emotion/react', '@nexora/nexora-lan'],
  webpack: (config) => {
    config.resolve.alias = {
      ...config.resolve.alias,
      '@emotion/react': require.resolve('@emotion/react'),
      '@nexora/nexora-lan': path.resolve(__dirname, 'plugins/nexora-lan/src/index.ts'),
    };
    return config;
  },
};

module.exports = nextConfig;
