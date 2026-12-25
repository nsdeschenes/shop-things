import {EventEmitter} from 'node:events';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

import {Effect} from 'effect';
import {beforeEach, expect, test, vi} from 'vitest';

import type {ActionService} from '../src/actionService.js';

// Electron APIs require a desktop runtime; mock that boundary and run the real entry point.
const electron = vi.hoisted(() => {
  const loadURL = vi.fn();
  const loadFile = vi.fn();
  const windowOn =
    vi.fn<(event: string, listener: (event: {preventDefault(): void}) => void) => void>();
  const close = vi.fn();
  return {
    app: {
      whenReady: vi.fn<() => Promise<void>>(),
      on: vi.fn<(event: string, listener: () => void) => void>(),
      quit: vi.fn(),
      getPath: vi.fn<(name: string) => string>(),
      getVersion: vi.fn(() => '1.0.0'),
      getAppPath: () => '/shop-things',
      isPackaged: false,
    },
    Menu: {buildFromTemplate: vi.fn(), setApplicationMenu: vi.fn()},
    safeStorage: {
      isEncryptionAvailable: () => false,
      encryptString: vi.fn(),
      decryptString: vi.fn(),
    },
    dialog: {showMessageBox: vi.fn(async () => ({response: 0}))},
    ipcMain: {
      handle: vi.fn(),
      removeHandler: vi.fn(),
      on: vi.fn(),
      removeListener: vi.fn(),
    },
    BrowserWindow: Object.assign(
      vi.fn(function (this: {loadURL: typeof loadURL; loadFile: typeof loadFile}) {
        this.loadURL = loadURL;
        this.loadFile = loadFile;
        Object.assign(this, {
          on: windowOn,
          close,
          isDestroyed: () => false,
          webContents: Object.assign(new EventEmitter(), {
            mainFrame: {url: ''},
            isDestroyed: () => false,
            send: vi.fn(),
            setWindowOpenHandler: vi.fn(),
          }),
        });
      }),
      {getAllWindows: vi.fn<() => object[]>()}
    ),
    loadURL,
    loadFile,
    windowOn,
    close,
  };
});

vi.mock('electron', () => electron);

beforeEach(async () => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  vi.stubEnv('VITE_DEV_SERVER_URL', '');
  electron.app.whenReady.mockResolvedValue(undefined);
  electron.app.getVersion.mockReturnValue('1.0.0');
  electron.loadURL.mockResolvedValue(undefined);
  electron.loadFile.mockResolvedValue(undefined);
  const userData = await mkdtemp(join(tmpdir(), 'shop-things-main-'));
  electron.app.getPath.mockReturnValue(userData);
  electron.BrowserWindow.getAllWindows.mockReturnValue([]);
  const {ActionService} = await import('../src/actionService.js');
  const start = vi.spyOn(ActionService.prototype, 'start');
  return async () => {
    try {
      await Promise.all(start.mock.results.map(result => result.value));
      for (const service of new Set(start.mock.contexts as ActionService[])) {
        await service.closeUnprotectedWhenIdle();
      }
    } finally {
      start.mockRestore();
      vi.unstubAllEnvs();
      await rm(userData, {recursive: true, force: true});
    }
  };
});

async function startApp() {
  await import('../src/main.ts');
  await vi.waitFor(() => expect(electron.BrowserWindow).toHaveBeenCalledTimes(1));
}

test('loads the development server when configured', async () => {
  vi.stubEnv('VITE_DEV_SERVER_URL', 'http://127.0.0.1:5173');
  await startApp();

  expect(electron.BrowserWindow).toHaveBeenCalledWith({
    width: 800,
    height: 600,
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      preload: fileURLToPath(new URL('../src/preload.cjs', import.meta.url)),
    },
  });
  expect(electron.loadURL).toHaveBeenCalledWith('http://127.0.0.1:5173');
  expect(electron.loadFile).not.toHaveBeenCalled();
});

test('loads the bundled renderer without a development server', async () => {
  await startApp();

  expect(electron.loadFile).toHaveBeenCalledWith(
    fileURLToPath(new URL('../src/renderer/index.html', import.meta.url))
  );
  expect(electron.loadURL).not.toHaveBeenCalled();
});

test('packaged startup ignores an inherited development server URL', async () => {
  vi.stubEnv('VITE_DEV_SERVER_URL', 'http://127.0.0.1:5173');
  electron.app.isPackaged = true;
  const resources = Object.getOwnPropertyDescriptor(process, 'resourcesPath');
  if (!resources) {
    Object.defineProperty(process, 'resourcesPath', {
      configurable: true,
      value: electron.app.getPath('userData'),
    });
  }

  try {
    await startApp();
    expect(electron.loadFile).toHaveBeenCalledWith(
      fileURLToPath(new URL('../src/renderer/index.html', import.meta.url))
    );
    expect(electron.loadURL).not.toHaveBeenCalled();
  } finally {
    electron.app.isPackaged = false;
    if (!resources) {
      Reflect.deleteProperty(process, 'resourcesPath');
    }
  }
});

test('activation opens a window only when none remain', async () => {
  await startApp();
  const activate = electron.app.on.mock.calls.find(
    ([event]) => event === 'activate'
  )?.[1];
  if (!activate) {
    throw new Error('The app did not register an activation listener');
  }

  electron.BrowserWindow.getAllWindows.mockReturnValue([{}]);
  activate();
  expect(electron.BrowserWindow).toHaveBeenCalledTimes(1);

  electron.BrowserWindow.getAllWindows.mockReturnValue([]);
  activate();
  expect(electron.BrowserWindow).toHaveBeenCalledTimes(2);
});

test('activation after closing the window reopens the remembered database without registering IPC again', async () => {
  const {ActionService, databaseOperations} = await import('../src/actionService.js');
  const {FileDatabaseSettings} = await import('../src/settings.js');
  const userData = electron.app.getPath('userData');
  const path = join(userData, 'customers.db');
  const database = await databaseOperations.createDatabase(path, {
    migrationsFolder: fileURLToPath(new URL('../../db/migrations', import.meta.url)),
  });
  await database.close();
  await new FileDatabaseSettings(join(userData, 'database.json')).write(path);
  await startApp();
  const start = vi.mocked(ActionService.prototype.start);
  await start.mock.results[0]!.value;
  const service = start.mock.contexts[0] as ActionService;
  const original = service.status();
  expect(original).toMatchObject({
    available: true,
    selectedPath: path,
    session: expect.any(String),
  });
  const handlerCount = electron.ipcMain.handle.mock.calls.length;
  expect(handlerCount).toBeGreaterThan(0);
  const close = vi.spyOn(service, 'requestClose').mockImplementation(async () => {
    await service.closeUnprotectedWhenIdle();
    return {status: 'success', value: {closed: true}};
  });
  try {
    const closing = electron.windowOn.mock.calls.find(
      ([event]) => event === 'close'
    )?.[1];
    const activate = electron.app.on.mock.calls.find(
      ([event]) => event === 'activate'
    )?.[1];
    if (!closing || !activate) {
      throw new Error('Missing close or activation listener');
    }

    const event = {preventDefault: vi.fn()};
    closing(event);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(electron.close).toHaveBeenCalledOnce());
    expect(service.status()).toMatchObject({available: false, session: null});
    activate();
    expect(electron.BrowserWindow).toHaveBeenCalledTimes(2);
    expect(start).toHaveBeenCalledTimes(2);
    expect(start.mock.contexts[1]).toBe(service);
    await start.mock.results[1]!.value;
    expect(service.status()).toMatchObject({
      available: true,
      selectedPath: path,
      session: expect.any(String),
    });
    expect(service.status().session).not.toBe(original.session);
    expect(electron.ipcMain.handle).toHaveBeenCalledTimes(handlerCount);
  } finally {
    close.mockRestore();
  }
});

test('attaches sandboxed preload while rejecting unknown senders', async () => {
  await startApp();
  expect(electron.BrowserWindow).toHaveBeenCalledWith({
    width: 800,
    height: 600,
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      preload: fileURLToPath(new URL('../src/preload.cjs', import.meta.url)),
    },
  });
  const status = electron.ipcMain.handle.mock.calls.find(
    ([channel]) => channel === 'shop-things:database.status'
  )?.[1];
  expect(
    await status?.(
      {sender: {}, senderFrame: {}},
      {documentId: 'arbitrary', arguments: undefined}
    )
  ).toMatchObject({error: {code: 'UNAUTHORIZED'}});
  const closed = electron.app.on.mock.calls.find(
    ([event]) => event === 'window-all-closed'
  )?.[1];
  if (!closed) {
    throw new Error('Missing window-all-closed listener');
  }

  closed();
  expect(electron.app.quit).toHaveBeenCalledTimes(process.platform === 'darwin' ? 0 : 1);
});

test('quit waits startup and missing participant keeps the backend and window open', async () => {
  const {FileDatabaseSettings} = await import('../src/settings.js');
  const {ActionService} = await import('../src/actionService.js');
  const entered = Promise.withResolvers<void>();
  const reading = Promise.withResolvers<null>();
  const read = vi.spyOn(FileDatabaseSettings.prototype, 'readEffect').mockReturnValue(
    Effect.promise(() => {
      entered.resolve();
      return reading.promise;
    })
  );
  const close = vi.spyOn(ActionService.prototype, 'requestClose');
  try {
    await import('../src/main.ts');
    await entered.promise;
    const quitting = electron.app.on.mock.calls.find(
      ([event]) => event === 'before-quit'
    )?.[1];
    if (!quitting) {
      throw new Error('Missing shutdown listener');
    }

    const event = {preventDefault: vi.fn()};
    Reflect.apply(quitting, undefined, [event]);
    Reflect.apply(quitting, undefined, [event]);
    expect(event.preventDefault).toHaveBeenCalledTimes(2);
    await nextTurn();
    expect(close).not.toHaveBeenCalled();
    expect(electron.app.quit).not.toHaveBeenCalled();
    reading.resolve(null);
    await vi.waitFor(() => expect(electron.dialog.showMessageBox).toHaveBeenCalledOnce());
    expect(electron.dialog.showMessageBox).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'error',
        message: 'The application could not prepare this operation.',
      })
    );
    expect(electron.app.quit).not.toHaveBeenCalled();
    expect(electron.BrowserWindow).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  } finally {
    reading.resolve(null);
    read.mockRestore();
    close.mockRestore();
  }
});

test('a cancelled development quit replies to the requesting parent', async () => {
  vi.stubEnv('VITE_DEV_SERVER_URL', 'http://127.0.0.1:5173');
  const {ActionService} = await import('../src/actionService.js');
  const close = vi
    .spyOn(ActionService.prototype, 'requestClose')
    .mockResolvedValue({status: 'cancelled'});
  const descriptor = Object.getOwnPropertyDescriptor(process, 'send');
  const connected = Object.getOwnPropertyDescriptor(process, 'connected');
  const send = vi.fn(() => true);
  Object.defineProperty(process, 'send', {configurable: true, value: send});
  Object.defineProperty(process, 'connected', {configurable: true, value: true});

  const originalOn = process.on.bind(process);
  let messageListener: ((message: unknown) => void) | null = null;
  const on = vi.spyOn(process, 'on').mockImplementation((event, listener) => {
    if (event === 'message') {
      messageListener = listener;
      return process;
    }

    return Reflect.apply(originalOn, process, [event, listener]);
  });
  try {
    await startApp();
    if (!messageListener) {
      throw new Error('Missing development control listener');
    }

    const quitting = electron.app.on.mock.calls.find(
      ([event]) => event === 'before-quit'
    )?.[1];
    if (!quitting) {
      throw new Error('Missing shutdown listener');
    }

    electron.app.quit.mockImplementation(() => {
      Reflect.apply(quitting, undefined, [{preventDefault: vi.fn()}]);
    });
    Reflect.apply(messageListener, undefined, [{type: 'unrelated'}]);
    expect(electron.app.quit).not.toHaveBeenCalled();
    Reflect.apply(messageListener, undefined, [
      {type: 'shop-things:quit', requestId: 'restart-1'},
    ]);
    await vi.waitFor(() =>
      expect(send).toHaveBeenCalledExactlyOnceWith(
        {type: 'shop-things:quit-declined', requestId: 'restart-1'},
        expect.any(Function)
      )
    );
    expect(electron.app.quit).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  } finally {
    on.mockRestore();
    close.mockRestore();
    if (descriptor) {
      Object.defineProperty(process, 'send', descriptor);
    } else {
      Reflect.deleteProperty(process, 'send');
    }

    if (connected) {
      Object.defineProperty(process, 'connected', connected);
    } else {
      Reflect.deleteProperty(process, 'connected');
    }
  }
});

test('normal aborted renderer load promises do not report errors', async () => {
  const report = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    electron.loadFile.mockRejectedValue(new Error('ERR_ABORTED (-3) loading renderer'));
    await startApp();
    expect(report).not.toHaveBeenCalled();
  } finally {
    report.mockRestore();
  }
});

test('unexpected renderer load rejection reports the original error once', async () => {
  const error = new TypeError('renderer load failed');
  const report = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    electron.loadFile.mockRejectedValue(error);
    await startApp();
    expect(report).toHaveBeenCalledExactlyOnceWith(error);
  } finally {
    report.mockRestore();
  }
});
