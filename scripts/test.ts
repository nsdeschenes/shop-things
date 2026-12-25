import {buildAll} from './build.ts';
import {testElectron, testInterface, testReportArguments} from './testHelpers.ts';
import {pnpm, runIfMain} from './workspace.ts';

export async function testAll({includeScripts = true} = {}) {
  await buildAll({interfaceBuild: false});
  // buildAll and testElectron already check the interface and Electron contracts.
  for (const name of ['contract', 'db']) {
    const prefix = ['--filter', `@shop-things/${name}`, 'exec'];
    await pnpm([...prefix, 'tsc', '-p', 'tsconfig.test.json']);
    await pnpm([...prefix, 'vitest', 'run', ...testReportArguments(`${name}-tests`)]);
  }

  await pnpm(['--filter', '@shop-things/db', 'migrations:check']);
  await testElectron();
  await testInterface();
  if (!includeScripts) {
    return;
  }

  await pnpm(['exec', 'tsc', '-p', 'scripts/tsconfig.test.json']);
  return pnpm([
    'exec',
    'vitest',
    'run',
    '--config',
    'scripts/vitest.config.ts',
    ...testReportArguments('scripts-tests'),
  ]);
}

await runIfMain(import.meta.url, () =>
  testAll({includeScripts: !process.argv.includes('--packages-only')})
);
