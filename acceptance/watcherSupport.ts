import type {ChildProcess} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {readFileSync, unlinkSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import type {Readable} from 'node:stream';
import {setTimeout as delay} from 'node:timers/promises';

// The interface type check includes all of src. Never mutate a tracked application file.
export function sourceProbe(directory: string) {
  const path = join(directory, `watcher-${randomUUID()}.ts`);
  let owned: string | undefined;
  function remove() {
    if (owned === undefined) {
      return;
    }

    if (readFileSync(path, 'utf8') !== owned) {
      throw new Error(
        `Unexpected edits left at ${path}. Review them before removing the probe.`
      );
    }

    unlinkSync(path);
    owned = undefined;
  }

  function write(text: string) {
    remove();
    writeFileSync(path, text, {flag: 'wx'});
    owned = text;
  }

  return {path, write, remove};
}

export function observeOutput(
  stdout: Readable,
  stderr: Readable,
  log: (text: string) => void,
  onLine: (line: string) => void,
  fail: (error: unknown) => void
) {
  for (const stream of [stdout, stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', log);
    stream.on('error', fail);
  }

  const lines = createInterface({input: stdout});
  lines.on('error', fail);
  lines.on('line', line => {
    try {
      onLine(line);
    } catch (error) {
      fail(error);
    }
  });
}

export class WatcherGroups {
  private readonly live = new Set<number>();

  add(pid: number) {
    if (!Number.isSafeInteger(pid) || pid <= 0) {
      throw new Error('Missing watcher process group');
    }

    this.live.add(pid);
  }

  // A group can outlive its leader. Forget it as soon as the last member is gone.
  async exited(pid: number) {
    while (this.live.has(pid)) {
      this.check(pid);
      if (this.live.has(pid)) {
        await delay(100, undefined, {ref: false});
      }
    }
  }

  private check(pid: number, signal: 0 | 'SIGKILL' = 0) {
    try {
      process.kill(-pid, signal);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
        throw error;
      }

      this.live.delete(pid);
    }
  }

  terminate(record: (message: string) => void) {
    for (const pid of this.live) {
      try {
        this.check(pid, 'SIGKILL');
      } catch (error) {
        record(`CLEANUP_FAILURE ${pid} ${String(error)}`);
      }
    }
  }

  private stopRemainingGroups(signaled: Set<number>, record: (message: string) => void) {
    const failures: unknown[] = [];
    for (const pid of this.live) {
      try {
        this.check(pid);
        if (this.live.has(pid) && !signaled.has(pid)) {
          record('FORCED_TEST_CLEANUP owned process group ' + pid);
          this.check(pid, 'SIGKILL');
          signaled.add(pid);
        }
      } catch (error) {
        failures.push(error);
        record(`CLEANUP_FAILURE ${pid} ${String(error)}`);
      }
    }

    if (failures.length) {
      throw new AggregateError(failures, 'Could not clean up all watcher groups');
    }
  }

  async cleanup(launcher: ChildProcess, record: (message: string) => void) {
    if (launcherRunning(launcher)) {
      launcher.kill('SIGTERM');
      const deadline = Date.now() + 15_000;
      while (launcherRunning(launcher) && Date.now() < deadline) {
        await delay(100);
      }
    }

    const deadline = Date.now() + 5000;
    const signaled = new Set<number>();
    while (true) {
      this.stopRemainingGroups(signaled, record);
      if (!this.live.size && !launcherRunning(launcher) && !launcher.connected) {
        return;
      }

      if (Date.now() >= deadline) {
        throw new Error(
          'Watcher cleanup unconfirmed for groups ' + [...this.live].join(',')
        );
      }

      await delay(100);
    }
  }
}

function launcherRunning(launcher: ChildProcess) {
  return (
    launcher.exitCode === null &&
    launcher.signalCode === null &&
    launcher.pid !== undefined
  );
}
