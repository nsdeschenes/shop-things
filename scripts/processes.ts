import {spawn} from 'node:child_process';
import type {ChildProcess, SpawnOptions} from 'node:child_process';
import {randomUUID} from 'node:crypto';

export type CommandOptions = Pick<SpawnOptions, 'cwd' | 'env' | 'stdio'>;

export function runCommand(
  command: string,
  args: string[],
  {cwd, env, stdio = 'inherit'}: CommandOptions = {}
) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, {cwd, env, stdio, shell: false});
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${command} ${args.join(' ')} failed (${signal ?? code})`));
      }
    });
  });
}

type ExitOutcome = 'exited' | 'declined' | 'unconfirmed';

export function requestOrderlyExit(
  child: ChildProcess,
  timeoutMs = 10_000
): Promise<ExitOutcome> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve('exited');
  }

  if (!child.connected) {
    return Promise.resolve('unconfirmed');
  }

  const requestId = randomUUID();
  return new Promise(resolve => {
    function finish(outcome: ExitOutcome) {
      clearTimeout(timer);
      child.removeListener('exit', onExit);
      child.removeListener('message', onMessage);
      resolve(outcome);
    }

    function onExit() {
      finish('exited');
    }

    function onMessage(message: unknown) {
      if (
        typeof message === 'object' &&
        message !== null &&
        'type' in message &&
        message.type === 'shop-things:quit-declined' &&
        'requestId' in message &&
        message.requestId === requestId
      ) {
        finish('declined');
      }
    }

    const timer = setTimeout(finish, timeoutMs, 'unconfirmed');
    child.once('exit', onExit);
    child.on('message', onMessage);
    try {
      child.send({type: 'shop-things:quit', requestId}, error => {
        if (error) {
          finish('unconfirmed');
        }
      });
    } catch {
      finish('unconfirmed');
    }
  });
}

export type SupervisorOptions = {
  version: () => string | Promise<string>;
  stop: () => ExitOutcome | Promise<ExitOutcome>;
  build: () => void | Promise<unknown>;
  start: () => void | Promise<unknown>;
  report?: (error: unknown) => void;
};

export class RestartSupervisor {
  options: SupervisorOptions & {report: (error: unknown) => void};
  attempted: string | null;
  running: Promise<void> | null;
  private retryRequested = false;

  constructor({version, stop, build, start, report = console.error}: SupervisorOptions) {
    this.options = {version, stop, build, start, report};
    this.attempted = null;
    this.running = null;
  }
  refresh(): Promise<void> {
    if (this.running) {
      return this.running;
    }

    this.running = this.checkAndCycle().finally(() => {
      this.running = null;
      this.retryRequested = false;
    });
    return this.running;
  }
  retry(): Promise<void> {
    this.retryRequested = true;
    return this.refresh();
  }
  async checkAndCycle() {
    const version = await this.options.version();
    if (this.retryRequested) {
      this.attempted = null;
    }

    await this.cycle(version);
  }
  async cycle(version: string) {
    while (version !== this.attempted) {
      this.attempted = version;
      const outcome = await this.options.stop();
      if (outcome !== 'exited') {
        if (outcome === 'declined') {
          this.attempted = await this.options.version();
        }

        this.options.report(
          new Error('Restart was not approved. The application remains open.')
        );
        return;
      }

      try {
        await this.options.build();
      } catch (error) {
        this.options.report(error);
        return;
      }

      const current = await this.options.version();
      if (current !== version) {
        version = current;
        continue;
      }

      await this.options.start();
    }
  }
}
