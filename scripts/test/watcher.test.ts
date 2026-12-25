import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PassThrough} from 'node:stream';

import {expect, test, vi} from 'vitest';

import {
  observeOutput,
  sourceProbe,
  WatcherGroups,
} from '../../acceptance/watcherSupport.ts';

test('watcher edits remain separate from application sources and preserve unexpected changes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'shop-things-watcher-'));
  const main = join(directory, 'main.tsx');
  const probe = sourceProbe(directory);
  try {
    await writeFile(main, 'original');
    probe.write('// first probe');
    await writeFile(main, 'edited');
    probe.write('invalid syntax !');
    expect(await readFile(main, 'utf8')).toBe('edited');
    probe.remove();
    await expect(readFile(probe.path)).rejects.toMatchObject({code: 'ENOENT'});
    probe.write('// second probe');
    await writeFile(probe.path, 'unexpected edit');
    expect(() => probe.write('another mutation')).toThrow(probe.path);
    expect(() => probe.remove()).toThrow(probe.path);
    expect(await readFile(probe.path, 'utf8')).toBe('unexpected edit');
    expect(await readFile(main, 'utf8')).toBe('edited');
  } finally {
    await rm(directory, {recursive: true, force: true});
  }
});

test('interleaved diagnostics do not corrupt split events and malformed lines reach the cleanup path', () => {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const events: unknown[] = [];
  const failure = vi.fn();
  let log = '';
  observeOutput(
    stdout,
    stderr,
    chunk => {
      log += chunk;
    },
    line => events.push(JSON.parse(line.slice(line.indexOf(' ') + 1))),
    failure
  );
  stdout.write('WATCHER_SPAWN {"pid":');
  stderr.write('diagnostic\nWATCHER_EXIT {}\n');
  stdout.write('123}\nWATCHER_EXIT {broken}\n');
  stdout.end();
  stderr.end();
  expect(log).toContain('diagnostic');
  expect(log).toContain('WATCHER_SPAWN');
  expect(events).toEqual([{pid: 123}]);
  expect(failure).toHaveBeenCalledExactlyOnceWith(expect.any(SyntaxError));
});

test.skipIf(process.platform === 'win32')(
  'an exited launcher still cleans up detached groups and verifies their termination',
  async () => {
    const launcher = spawn(process.execPath, ['-e', 'process.exit(1)'], {detached: true});
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      detached: true,
    });
    const groups = new WatcherGroups();
    try {
      groups.add(launcher.pid!);
      groups.add(child.pid!);
      await once(launcher, 'exit');
      await groups.exited(launcher.pid!);
      const record = vi.fn();
      await groups.cleanup(launcher, record);
      expect(child.signalCode).toBe('SIGKILL');
      expect(record).toHaveBeenCalledExactlyOnceWith(
        'FORCED_TEST_CLEANUP owned process group ' + child.pid
      );
      expect(() => process.kill(-child.pid!, 0)).toThrow(
        expect.objectContaining({code: 'ESRCH'})
      );
    } finally {
      child.kill('SIGKILL');
      launcher.kill('SIGKILL');
    }
  }
);
