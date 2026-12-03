import {defineConfig} from 'tsdown';

import {checkBuildTypes} from '../../scripts/workspace.ts';

export default defineConfig({
  entry: ['src/*.ts'],
  format: 'esm',
  platform: 'browser',
  target: 'es2024',
  dts: true,
  unbundle: true,
  clean: true,
  hooks: {
    'build:done': () => checkBuildTypes(import.meta.url),
  },
});
