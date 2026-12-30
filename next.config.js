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
