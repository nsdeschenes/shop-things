import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {mergeCoverageRanges} from './fallow-coverage-map.ts';
import {pnpm, runIfMain} from './workspace.ts';

const coverageReporter = ['--coverage', '--coverage.reporter=json'];
const report = 'coverage/coverage-final.json';

await runIfMain(import.meta.url, async () => {
  const blobs = await mkdtemp(join(tmpdir(), 'shop-things-fallow-coverage-'));
  try {
    await pnpm(['test', '--packages-only'], {
      env: {
        ...process.env,
        SHOP_THINGS_TEST_COVERAGE: '1',
        SHOP_THINGS_COVERAGE_BLOBS: blobs,
      },
    });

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
