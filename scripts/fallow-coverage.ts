import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {mergeCoverageRanges} from './fallow-coverage-map.ts';
import {pnpm, runIfMain} from './workspace.ts';

const packages = ['contract', 'db', 'electron', 'interface'];
const coverageReporter = ['--coverage', '--coverage.reporter=json'];
const report = 'coverage/coverage-final.json';

await runIfMain(import.meta.url, async () => {
  await pnpm(['--filter', 'electron', 'build:main'], {
    env: {...process.env, SHOP_THINGS_TEST_COVERAGE: '1'},
  });

  const blobs = await mkdtemp(join(tmpdir(), 'shop-things-fallow-coverage-'));
  try {
    for (const name of packages) {
      await pnpm([
        '--filter',
        `./packages/${name}`,
        'exec',
        'vitest',
        'run',
        '--testTimeout=20000',
        '--reporter=default',
        '--reporter=blob',
        `--outputFile.blob=${join(blobs, `${name}.json`)}`,
        ...coverageReporter,
        '--coverage.allowExternal',
        '--coverage.include=src/**/*.{ts,tsx}',
        '--coverage.include=dist/**/*.js',
        // Vitest matches sibling files by absolute path.
        '--coverage.include=**/packages/*/src/**/*.{ts,tsx}',
        '--coverage.include=**/packages/*/dist/**/*.js',
        '--coverage.exclude=**/*.test.*',
        '--coverage.exclude=**/routeTree.gen.ts',
      ]);
    }

    await pnpm([
      'exec',
      'vitest',
      'run',
      `--merge-reports=${blobs}`,
      ...coverageReporter,
    ]);
  } finally {
    await rm(blobs, {recursive: true, force: true});
  }

  await mergeCoverageRanges(report);
  await pnpm([
    'exec',
    'fallow',
    'health',
    '--coverage',
    report,
    '--report-only',
    ...process.argv.slice(2),
  ]);
});
