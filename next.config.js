import path from 'path';
import { fileURLToPath } from 'url';
import { securityHeaders } from './security-headers.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const nextConfig = {
  output: 'standalone',
  poweredByHeader: false,
  allowedDevOrigins: ['127.0.0.1', 'localhost'],
  turbopack: {
    root: __dirname,
  },
  // Render's Docker build sets this (Dockerfile): type checking there takes memory the build is short of, and nothing reaches main
  // without CI's own tsc and type-checked build passing. Every other build still checks.
  typescript: { ignoreBuildErrors: process.env.SKIP_BUILD_TYPE_CHECK === '1' },
  // Next.js starts a build worker per processor, and Render's build machine shows 47 with 8 GB for all of them, so its
  // Docker build caps them (Dockerfile). Unset, Next.js picks the number.
  ...(Number(process.env.BUILD_WORKERS) > 0 ? { experimental: { cpus: Number(process.env.BUILD_WORKERS) } } : {}),
  // Dev file watchers: Blender jobs and Python caches must not retrigger Fast Refresh.
  webpack: (config, { dev }) => {
    if (dev) {
      const extra = ['**/.blender-jobs/**', '**/__pycache__/**'];
      const previous = config.watchOptions?.ignored;
      config.watchOptions = {
        ...config.watchOptions,
        ignored: [...(Array.isArray(previous) ? previous : previous ? [previous] : ['**/.git/**', '**/node_modules/**']), ...extra],
      };
    }
    return config;
  },
  // HSTS, nosniff, framing, referrer, permissions and the Content-Security-Policies on every response
  // (security-headers.mjs)
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders({ dev: process.env.NODE_ENV !== 'production' }) }];
  },
};

export default nextConfig;
