import {readFile, rm, writeFile} from 'node:fs/promises';

import {expect, test} from 'vitest';

import {withBuildFixture} from './buildFixture.ts';
import type {BuildFixture} from './buildFixture.ts';

const forbiddenPreloadImport = /Backend code entered the preload bundle/;
const prohibitedDependency = /Prohibited contract dependency/;

test('direct Electron builds prepare dependencies, enforce browser boundaries and clean up failed preloads', async ({
  signal,
}) => {
  await withBuildFixture(
    'electron-build',
    async fixture => {
      for (const name of ['contract', 'db', 'electron']) {
        await rm(fixture.path(`packages/${name}/dist`), {recursive: true, force: true});
      }

      await fixture.pnpm(['--filter', 'electron', 'build:main']);
      for (const output of [
        'contract/dist/client.js',
        'electron/dist/main.js',
        'db/dist/index.d.ts',
      ]) {
        const contents = await readFile(fixture.path(`packages/${output}`), 'utf8');
        expect(contents.trim(), output).not.toBe('');
      }

      await verifyPreloadBytes(fixture);
      await verifyBrowserDependencies(fixture);
      await verifyFailedBuild(fixture);
    },
    {signal}
  );
});

async function verifyPreloadBytes(fixture: BuildFixture) {
  const outputs = ['preload.cjs', 'preload.meta.json'];
  const original = await Promise.all(
    outputs.map(name => readFile(fixture.path(`packages/electron/dist/${name}`)))
  );
  for (let attempt = 0; attempt < 10; attempt++) {
    await fixture.nodeFile('packages/electron/scripts/buildPreload.mjs', [], {
      cwd: 'packages/electron',
    });
    for (const [index, name] of outputs.entries()) {
      expect(
        await readFile(fixture.path(`packages/electron/dist/${name}`))
      ).toStrictEqual(original[index]);
    }
  }
}

async function verifyFailedBuild(fixture: BuildFixture) {
  const preload = fixture.path('packages/electron/src/preload.ts');
  await writeFile(
    preload,
    Buffer.concat([await readFile(preload), Buffer.from('\nimport "node:fs";\n')])
  );
  await expect(fixture.pnpm(['--filter', 'electron', 'build:main'])).rejects.toThrow(
    forbiddenPreloadImport
  );
  for (const output of ['preload.cjs', 'preload.meta.json']) {
    await expect(
      readFile(fixture.path(`packages/electron/dist/${output}`))
    ).rejects.toMatchObject({code: 'ENOENT'});
  }
}

async function verifyBrowserDependencies(fixture: BuildFixture) {
  const inspect = 'scripts/test/inspectBuildFixture.ts';
  await fixture.nodeFile(inspect);
  const manifestPath = fixture.path('packages/contract/package.json');
  const original = await readFile(manifestPath);
  const manifest = JSON.parse(original.toString());
  manifest.dependencies['@shop-things/db'] = 'workspace:*';
  await writeFile(manifestPath, JSON.stringify(manifest));
  await expect(fixture.nodeFile(inspect)).rejects.toThrow(prohibitedDependency);
  // The subsequent build must fail only because of the forbidden preload import.
  await writeFile(manifestPath, original);
}
