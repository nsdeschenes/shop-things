import {createRequire} from 'node:module';

const requireElectron = createRequire(
  new URL('../packages/electron/package.json', import.meta.url)
);
const {build} = requireElectron('esbuild');
await build({
  entryPoints: {
    'controlled-editor': 'acceptance/controlled-editor.ts',
    'telemetry-client': 'acceptance/telemetry-client.ts',
    'telemetry-errors': 'packages/interface/test/acceptance/telemetry-errors.ts',
  },
  bundle: true,
  nodePaths: ['packages/interface/node_modules'],
  platform: 'browser',
  format: 'esm',
  outdir: 'acceptance-reports/harness',
  outExtension: {'.js': '.mjs'},
});
