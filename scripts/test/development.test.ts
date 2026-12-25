import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

import {expect, test, vi} from 'vitest';

import {watchTests} from '../development.ts';
import {developmentRenderer} from '../renderer.ts';
import {sourceVersion} from '../sourceVersion.ts';
import {testAll} from '../test.ts';

vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {...actual, spawn: vi.fn(actual.spawn)};
});
vi.mock('node:timers/promises', () => ({setTimeout: vi.fn()}));
vi.mock('../sourceVersion.ts', () => ({sourceVersion: vi.fn()}));
vi.mock('../test.ts', () => ({testAll: vi.fn()}));

test('only the bound Vite child can authorize a renderer, including after it exits', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'shop-things-renderer-'));
  const other = createServer((_request, response) => response.end('other server'));
  other.listen(0, '127.0.0.1');
  await once(other, 'listening');
  const address = other.address();
  if (!address || typeof address === 'string') {
    throw new Error('Expected an HTTP listener');
  }

  const renderer = developmentRenderer(directory, address.port);
  const url = `http://127.0.0.1:${address.port}`;
  try {
    await writeFile(join(directory, 'index.html'), 'our renderer');
    expect(await (await fetch(url)).text()).toBe('other server');
    await expect(renderer.ready()).rejects.toThrow();
    await new Promise<void>(resolve => other.close(() => resolve()));
    await expect(renderer.ready()).resolves.toBe(url);
    expect(await (await fetch(url)).text()).toContain('our renderer');
    const child = vi.mocked(spawn).mock.results.at(-1)!.value;
    await expect(renderer.ready()).resolves.toBe(url);
    expect(vi.mocked(spawn).mock.results.at(-1)!.value).toBe(child);
    const exited = once(child, 'exit');
    child.kill('SIGKILL');
    await exited;
    await expect(renderer.ready()).resolves.toBe(url);
    expect(vi.mocked(spawn).mock.results.at(-1)!.value).not.toBe(child);
  } finally {
    renderer.stop();
    other.close();
    await rm(directory, {recursive: true, force: true});
  }
});

test('shutdown cancels an in-flight Vite startup', async () => {
  const renderer = developmentRenderer();
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  vi.mocked(spawn).mockReturnValueOnce(child);
  const pending = renderer.ready();
  child.emit('message', 'http://127.0.0.1:5173');
  renderer.stop();
  await expect(pending).rejects.toThrow('unavailable');
});

test('a failed source snapshot leaves the last test version intact and retries after the poll delay', async () => {
  const missing = Object.assign(new Error('rename during save'), {code: 'ENOENT'});
  vi.mocked(sourceVersion)
    .mockResolvedValueOnce('first')
    .mockRejectedValueOnce(missing)
    .mockResolvedValueOnce('first')
    .mockResolvedValueOnce('second');
  vi.mocked(delay)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error('end test'));
  const report = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await expect(watchTests()).rejects.toThrow('end test');
    expect(report).toHaveBeenCalledExactlyOnceWith(missing);
    expect(testAll).toHaveBeenCalledTimes(2);
    expect(vi.mocked(delay).mock.calls).toEqual([[500], [500], [500], [500]]);
  } finally {
    report.mockRestore();
  }
});
