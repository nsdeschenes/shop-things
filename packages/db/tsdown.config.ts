import {defineConfig} from 'tsdown';

import {checkBuildTypes} from '../../scripts/workspace.ts';

export default defineConfig({
  entry: ['src/*.ts'],
  format: 'esm',
  platform: 'node',
  target: 'es2024',
  sourcemap: process.env.SHOP_THINGS_TEST_COVERAGE === '1' ? 'inline' : false,
  fixedExtension: false,
  dts: true,
  unbundle: true,
  clean: true,
  hooks: {
    'build:done': () => checkBuildTypes(import.meta.url),
  },
});
