/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // NEXT_DIST_DIR lets a check build run without touching the dev server's .next
  distDir: process.env.NEXT_DIST_DIR || '.next',
};
module.exports = nextConfig;
