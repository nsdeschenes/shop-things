import {EventEmitter} from 'node:events';
import {fileURLToPath} from 'node:url';

import {beforeEach, expect, test, vi} from 'vitest';

// Electron APIs require a desktop runtime; mock that boundary and run the real entry point.
const electron = vi.hoisted(() => {
  const loadURL = vi.fn();
  const loadFile = vi.fn();
  return {
    app: {
      whenReady: vi.fn<() => Promise<void>>(),
      on: vi.fn<(event: string, listener: () => void) => void>(),
      quit: vi.fn(),
      getPath: vi.fn(() => '/tmp/shop-things-main-test-empty-settings'),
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
          on: vi.fn(),
          close: vi.fn(),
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
  };
});

vi.mock('electron', () => electron);

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  vi.stubEnv('VITE_DEV_SERVER_URL', '');
  electron.app.whenReady.mockResolvedValue(undefined);
  electron.app.getVersion.mockReturnValue('1.0.0');
  electron.loadURL.mockResolvedValue(undefined);
  electron.loadFile.mockResolvedValue(undefined);
  electron.app.getPath.mockReturnValue('/tmp/shop-things-main-test-empty-settings');
  electron.BrowserWindow.getAllWindows.mockReturnValue([]);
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
  closed?.();
  expect(electron.app.quit).toHaveBeenCalledTimes(process.platform === 'darwin' ? 0 : 1);
});

test('quit waits startup and missing participant keeps the backend and window open', async () => {
  const {FileDatabaseSettings} = await import('../src/settings.js');
  const {ActionService} = await import('../src/actionService.js');
  let complete!: (value: null) => void;
  const reading = new Promise<null>(resolve => {
    complete = resolve;
  });
  const read = vi.spyOn(FileDatabaseSettings.prototype, 'read').mockReturnValue(reading);
  const close = vi.spyOn(ActionService.prototype, 'requestClose');
  try {
    await import('../src/main.ts');
    await vi.waitFor(() => expect(electron.ipcMain.handle).toHaveBeenCalled());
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
    expect(electron.app.quit).not.toHaveBeenCalled();
    complete(null);
    await vi.waitFor(() => expect(close).toHaveBeenCalled());
    expect(electron.app.quit).not.toHaveBeenCalled();
    expect(electron.BrowserWindow).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  } finally {
    complete(null);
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
