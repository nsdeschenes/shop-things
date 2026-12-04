import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve, sep} from 'node:path';

import {pnpm, root, runIfMain} from './workspace.ts';

const packages = [
  'packages/contract',
  'packages/db',
  'packages/electron',
  'packages/interface',
];

await runIfMain(import.meta.url, async () => {
  await pnpm(['--filter', 'electron', 'build:main'], {
    env: {...process.env, SHOP_THINGS_TEST_COVERAGE: '1'},
  });
  await pnpm([
    '--workspace-concurrency=1',
    ...packages.flatMap(directory => ['--filter', `./${directory}`]),
    'exec',
    'vitest',
    'run',
    '--testTimeout=20000',
    '--coverage',
    '--coverage.reporter=json',
    '--coverage.include=src/**/*.{ts,tsx}',
    '--coverage.include=dist/**/*.js',
    '--coverage.exclude=**/*.test.*',
    '--coverage.exclude=**/routeTree.gen.ts',
  ]);

  const directory = await mkdtemp(join(tmpdir(), 'shop-things-fallow-coverage-'));
  try {
    const coverage: Record<string, unknown> = {};
    for (const packageDirectory of packages) {
      const sourceDirectory = join(root, packageDirectory, 'src') + sep;
      const packageCoverage: Record<string, unknown> = JSON.parse(
        await readFile(
          join(root, packageDirectory, 'coverage/coverage-final.json'),
          'utf8'
        )
      );
      for (const [path, data] of Object.entries(packageCoverage)) {
        if (resolve(path).startsWith(sourceDirectory)) {
          coverage[path] = data;
        }
      }
    }

    const report = join(directory, 'coverage-final.json');
    await writeFile(report, JSON.stringify(coverage));
    await pnpm([
      'exec',
      'fallow',
      'health',
      '--coverage',
      report,
      '--report-only',
      ...process.argv.slice(2),
    ]);
  } finally {
    await rm(directory, {recursive: true, force: true});
  }
});
