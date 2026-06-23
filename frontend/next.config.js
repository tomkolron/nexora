/** @type {import('next').NextConfig} */
const path = require('path');
// 'mobile' needs a static export so Capacitor can copy the output into the
// native app. 'standalone' is only needed for the Docker-deployed web server.
const isNative = process.env.BUILD_MODE === 'mobile';

const nextConfig = {
  output: isNative ? 'export' : 'standalone',
  trailingSlash: isNative,
  transpilePackages: ['@emotion/react', '@nexora/nexora-lan', '@nexora/ui'],
  webpack: (config) => {
    config.resolve.alias = {
      ...config.resolve.alias,
      '@emotion/react': require.resolve('@emotion/react'),
      '@nexora/nexora-lan': path.resolve(__dirname, 'plugins/nexora-lan/src/index.ts'),
      '@nexora/ui': path.resolve(__dirname, '../shared/ui/src'),
    };
    // Ensure shared/ui imports resolve from the frontend's node_modules
    config.resolve.modules = [
      path.resolve(__dirname, 'node_modules'),
      ...(config.resolve.modules || ['node_modules']),
    ];
    return config;
  },
};

module.exports = nextConfig;
