import {unplugin as stylex} from '@stylexjs/unplugin';
import react from '@vitejs/plugin-react';
import {defineConfig} from 'vitest/config';

export default defineConfig({
  plugins: [
    // Compile StyleX without the Vite development server's CSS polling timer.
    stylex.rollup({
      useCSSLayers: {before: ['reset'], prefix: 'stylex'},
      dev: false,
      runtimeInjection: false,
    }),
    react(),
  ],
  test: {
    // Bound local jsdom memory on shared hosts. CI has a dedicated runner.
    ...(!process.env.CI && {maxWorkers: 1}),
    environment: 'jsdom',
    setupFiles: ['./test/setup.ts'],
  },
});
