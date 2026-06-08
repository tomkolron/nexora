/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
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