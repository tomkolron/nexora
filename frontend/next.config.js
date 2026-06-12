/** @type {import('next').NextConfig} */
const isMobile = process.env.BUILD_MODE === 'mobile';

const nextConfig = {
  output: isMobile ? 'export' : 'standalone',
  trailingSlash: isMobile,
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
