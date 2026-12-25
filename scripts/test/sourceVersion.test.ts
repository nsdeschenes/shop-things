import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';

import {expect, test, vi} from 'vitest';

test('watch versions include test and migration configs and fixtures but skip nested tool caches', async () => {
  const root = await mkdtemp(join(tmpdir(), 'shop-things-source-'));
  async function put(name: string, content = '') {
    const path = join(root, name);
    await mkdir(dirname(path), {recursive: true});
    await writeFile(path, content);
  }

  vi.doMock('../workspace.ts', () => ({root}));
  try {
    const {sourceVersion} = await import('../sourceVersion.ts');
    for (const directory of [
      '',
      ...['contract', 'db', 'electron', 'interface'].map(name => 'packages/' + name),
    ]) {
      await put(join(directory, 'package.json'), '{}');
    }

    for (const name of [
      'pnpm-lock.yaml',
      'pnpm-workspace.yaml',
      'tsconfig.json',
      'packages/interface/index.html',
    ]) {
      await put(name);
    }

    let previous = await sourceVersion();
    for (const name of [
      'packages/interface/vitest.config.ts',
      'packages/electron/vitest.config.ts',
      'packages/electron/vitest.smoke.config.ts',
      'packages/db/drizzle.config.ts',
      'scripts/test/fixtures/example.mjs',
    ]) {
      await put(name);
      const next = await sourceVersion();
      expect(next).not.toBe(previous);
      previous = next;
    }

    await put('scripts/node_modules/.cache/typecheck/tsconfig.json.tsbuildinfo');
    expect(await sourceVersion()).toBe(previous);
  } finally {
    vi.doUnmock('../workspace.ts');
    await rm(root, {recursive: true, force: true});
  }
});
