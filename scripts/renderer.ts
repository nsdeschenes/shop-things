import {spawn} from 'node:child_process';
import type {ChildProcess} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

import {root, runIfMain} from './workspace.ts';

const interfaceRoot = join(root, 'packages/interface');
const host = '127.0.0.1';
const addressRequest = 'shop-things:renderer-address';

await runIfMain(import.meta.url, async () => {
  process.once('disconnect', () => process.exit());
  try {
    const requireInterface = createRequire(join(interfaceRoot, 'package.json'));
    const {createServer} = await import(
      pathToFileURL(requireInterface.resolve('vite')).href
    );
    const server = await createServer({
      server: {host, port: Number(process.argv[2]), strictPort: true},
    });
    await server.listen();

    server.printUrls();
    function reportAddress() {
      const address = server.httpServer?.address();
      if (!address || typeof address === 'string') {
        throw new Error('Vite has no bound HTTP address');
      }

      process.send!(`http://${address.address}:${address.port}`);
    }

    process.on('message', request => {
      if (request === addressRequest) {
        reportAddress();
      }
    });
    reportAddress();
  } catch (error) {
    // Vite may already hold watchers or IPC open after a failed bind.
    console.error(error);
    process.exit(1);
  }
});

async function waitForAddress(child: ChildProcess, reuse: boolean): Promise<unknown> {
  const controller = new AbortController();
  function stopped() {
    controller.abort(new Error('Vite stopped before reporting its address'));
  }

  child.once('exit', stopped);
  child.once('disconnect', stopped);
  try {
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
    const response = once(child, 'message', {signal});
    if (reuse) {
      child.send(addressRequest, error => {
        if (error) {
          controller.abort(error);
        }
      });
    }

    const [address] = await response;
    return address;
  } finally {
    child.off('exit', stopped);
    child.off('disconnect', stopped);
  }
}

export function developmentRenderer(cwd = interfaceRoot, port = 5173) {
  let active: ChildProcess | undefined;

  function start() {
    const child = spawn(
      process.execPath,
      [fileURLToPath(import.meta.url), String(port)],
      {
        cwd,
        detached: true,
        stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      }
    );
    active = child;
    function forget() {
      if (active === child) {
        active = undefined;
      }
    }

    child.once('exit', forget);
    child.on('error', error => {
      forget();
      console.error(error);
    });
    return child;
  }

  function stop() {
    const child = active;
    active = undefined;
    child?.kill('SIGTERM');
  }

  async function ready() {
    const reuse = active !== undefined;
    const child = active ?? start();
    try {
      const address = await waitForAddress(child, reuse);
      const expected = `http://${host}:${port}`;
      if (active !== child || !child.connected || address !== expected) {
        throw new Error('The development renderer is unavailable');
      }

      return expected;
    } catch (error) {
      if (active === child) {
        stop();
      }

      throw error;
    }
  }

  return {ready, stop};
}
