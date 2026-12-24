import {join} from 'node:path';

import {pnpm} from './workspace.ts';

export function testReportArguments(name: string) {
  const directory = process.env.ACCEPTANCE_REPORT_DIR;
  const blobs = process.env.SHOP_THINGS_COVERAGE_BLOBS;
  const reporters = ['--reporter=default'];
  if (directory) {
    reporters.push(
      '--reporter=json',
      `--outputFile.json=${join(directory, name + '.json')}`
    );
  }

  if (blobs) {
    reporters.push(
      '--reporter=blob',
      `--outputFile.blob=${join(blobs, name + '.json')}`,
      '--coverage',
      '--coverage.reporter=json',
      '--coverage.allowExternal',
      '--coverage.include=src/**/*.{ts,tsx}',
      '--coverage.include=dist/**/*.js',
      // Vitest matches sibling files by absolute path.
      '--coverage.include=**/packages/*/src/**/*.{ts,tsx}',
      '--coverage.include=**/packages/*/dist/**/*.js',
      '--coverage.exclude=**/*.test.*',
      '--coverage.exclude=**/routeTree.gen.ts'
    );
  }

  return directory || blobs ? reporters : [];
}

// Only the package entry points forward filters. Root and smoke runs stay complete.
export function packageTestArguments() {
  return process.argv.slice(process.argv[2] === '--' ? 3 : 2);
}

export async function testElectron(smoke = false, args: string[] = []) {
  await pnpm(['--filter', 'electron', 'exec', 'tsc', '-p', 'tsconfig.test.json']);
  await pnpm(['--filter', 'electron', 'exec', 'tsc', '-p', 'tsconfig.contract.json']);
  await pnpm([
    '--filter',
    'electron',
    'exec',
    'vitest',
    'run',
    ...(smoke ? ['--config', 'vitest.smoke.config.ts'] : []),
    ...args,
    ...testReportArguments(smoke ? 'smoke-tests' : 'electron-tests'),
  ]);
}

export async function testInterface(args: string[] = []) {
  await pnpm([
    '--filter',
    '@shop-things/interface',
    'exec',
    'vitest',
    'run',
    ...args,
    ...testReportArguments('interface-tests'),
  ]);
}
