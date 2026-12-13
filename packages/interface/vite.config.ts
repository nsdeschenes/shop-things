import {sentryVitePlugin} from '@sentry/bundler-plugins/vite';
import {unplugin as stylex} from '@stylexjs/unplugin';
import {tanstackRouter} from '@tanstack/router-plugin/vite';
import react from '@vitejs/plugin-react';
import {defineConfig} from 'vite';

// An empty name prevents Sentry from inferring a release from the environment or Git.
const release = process.env.SHOP_THINGS_SENTRY_RELEASE ?? '';

function failReleaseBuild(error: Error): never {
  throw error;
}

// https://vite.dev/config/
export default defineConfig({
  base: './',
  plugins: [
    tanstackRouter({
      target: 'react',
      autoCodeSplitting: true,
      // Keep generated routes type-checked; the default header includes @ts-nocheck.
      routeTreeFileHeader: ['// noinspection JSUnusedGlobalSymbols'],
    }),
    stylex.vite({
      useCSSLayers: {
        before: ['reset'],
        prefix: 'stylex',
      },
      dev: process.env.NODE_ENV === 'development',
      runtimeInjection: false,
    }),
    react(),
    sentryVitePlugin({
      errorHandler: release ? failReleaseBuild : undefined,
      reactComponentAnnotation: {enabled: true},
      release: {name: release, finalize: false, setCommits: false},
      sourcemaps: {disable: !release},
      telemetry: false,
    }),
  ],
  // Release cold optimized modules before this application's browser crawl can stall.
  optimizeDeps: {
    holdUntilCrawlEnd: false,
    // HMR is disabled, so lazy Tabs must not replace the mounted React dependency graph.
    include: ['@base-ui/react/tabs', 'effect/Effect', 'effect/Result'],
  },
  server: {
    // Electron's cooperative watcher owns updates before a document can replace drafts.
    hmr: false,
    host: '127.0.0.1',
    strictPort: true,
  },
  build: {
    outDir: '../electron/dist/renderer',
    emptyOutDir: true,
  },
});
