import {defineConfig} from 'tsdown';

import {checkBuildTypes} from '../../scripts/workspace.ts';

export default defineConfig({
  entry: ['src/*.ts'],
  format: 'esm',
  platform: 'node',
  target: 'es2024',
  fixedExtension: false,
  dts: true,
  unbundle: true,
  clean: true,
  hooks: {
    'build:done': () => checkBuildTypes(import.meta.url),
  },
});
