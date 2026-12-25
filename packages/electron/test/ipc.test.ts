import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import type {DraftRequest, DatabaseState} from '@shop-things/contract';
import {createClient, applyNewerDatabaseState} from '@shop-things/contract/client';
import type {ClientObservation} from '@shop-things/contract/client';
import {actions, defaultTelemetrySampling} from '@shop-things/contract/schemas';
import {assert, expect, test, vi} from 'vitest';

import {ActionService} from '../src/actionService.js';
import {DraftCoordinator} from '../src/draftCoordinator.js';
import {registerIpc} from '../src/ipc.js';
import type {ApprovedDocument, IpcSender, MainIpc, IpcOptions} from '../src/ipc.js';
import {controls} from '../src/ipcWire.js';
import {createPreloadBridge} from '../src/preloadBridge.js';
import {FileTelemetrySettings} from '../src/telemetrySettings.js';

function fixture(
  telemetrySettings?: FileTelemetrySettings,
  ready?: () => Promise<void>,
  observeAction?: IpcOptions['observeAction'],
  square?: IpcOptions['square']
) {
  const handlers = new Map<
    string,
    (event: IpcSender, ...payloads: unknown[]) => unknown
  >();
  const mainListeners = new Map<
    string,
    (event: IpcSender, ...payloads: unknown[]) => void
  >();
  const rendererListeners = new Map<
    string,
    Set<(event: unknown, payload: unknown) => void>
  >();
  const changes = new Set<() => void>();
  const frame = {url: 'http://127.0.0.1:5173/'};
  const sent: {channel: string; payload: unknown}[] = [];
  const rawEvent = {sender: 'private Electron event'};
  const sender = {
    mainFrame: frame,
    isDestroyed: () => false,
    send(channel: string, payload: unknown) {
      sent.push({channel, payload});
      for (const listener of rendererListeners.get(channel) ?? []) {
        listener(rawEvent, payload);
      }
    },
  };
  let document: ApprovedDocument | null = {
    documentId: 'document-1',
    frame,
    url: frame.url,
    webContents: sender,
  };
  const event: IpcSender = {sender, senderFrame: frame};
  const ipc: MainIpc = {
    handle: (channel, listener) => {
      handlers.set(channel, listener);
    },
    removeHandler: channel => {
      handlers.delete(channel);
    },
    on: (channel, listener) => {
      mainListeners.set(channel, listener);
    },
    removeListener: channel => {
      mainListeners.delete(channel);
    },
  };
  const drafts = new DraftCoordinator(100);
  const service = new ActionService({
    migrationsFolder: 'unused',
    settings: {read: async () => null, write: async () => {}},
    dialogs: {
      createDatabase: async () => null,
      openDatabase: async () => null,
      importCsv: async () => null,
      exportCsv: async () => null,
      backupDatabase: async () => null,
      restoreSource: async () => null,
      restoreDestination: async () => null,
      confirmDiscard: async () => true,
    },
    drafts,
  });
  const stop = registerIpc({
    ipc,
    ...(telemetrySettings ? {telemetrySettings} : {}),
    ...(ready ? {ready} : {}),
    ...(observeAction ? {observeAction} : {}),
    ...(square ? {square} : {}),
    service,
    drafts,
    currentDocument: () => document,
    onDocumentChanged(callback) {
      changes.add(callback);
      return () => {
        changes.delete(callback);
      };
    },
  });
  async function invoke(channel: string, ...payloads: unknown[]) {
    const handler = handlers.get(channel);
    if (!handler) {
      throw new Error('Missing test handler');
    }

    return handler(event, ...payloads);
  }

  function send(channel: string, payload: unknown) {
    mainListeners.get(channel)?.(event, payload);
  }

  const renderer = {
    invoke,
    send,
    on(channel: string, callback: (event: unknown, payload: unknown) => void) {
      const listeners = rendererListeners.get(channel) ?? new Set();
      listeners.add(callback);
      rendererListeners.set(channel, listeners);
    },
    removeListener(
      channel: string,
      callback: (event: unknown, payload: unknown) => void
    ) {
      rendererListeners.get(channel)?.delete(callback);
    },
  };
  return {
    handlers,
    mainListeners,
    rendererListeners,
    changes,
    frame,
    sender,
    sent,
    event,
    service,
    drafts,
    stop,
    invoke,
    send,
    renderer,
    invalidate() {
      document = null;
      for (const callback of changes) {
        callback();
      }
    },
    replaceDocument() {
      document = {documentId: 'document-2', frame, url: frame.url, webContents: sender};
      for (const callback of changes) {
        callback();
      }
    },
  };
}

async function settle() {
  for (let i = 0; i < 10; i++) {
    await Promise.resolve();
  }
}

test('Square works before database readiness and requires authorized validated requests', async () => {
  const writes: unknown[] = [];
  const ranges: unknown[] = [];
  const current = fixture(undefined, () => new Promise<void>(() => {}), undefined, {
    status: async () => ({status: 'success', value: {configured: false}}),
    save: async args => {
      writes.push(args);
      return {status: 'success', value: {configured: args.accessToken !== null}};
    },
    listAppointments: async args => {
      ranges.push(args);
      return {
        status: 'success',
        value: [
          {
            id: 'booking',
            startAt: '2026-12-01T10:00:00.000Z',
            durationMinutes: 30,
            name: 'Ada',
            service: 'Consultation',
          },
        ],
      };
    },
  });
  try {
    const client = createPreloadBridge(current.renderer);
    expect(await client.square.status()).toEqual({
      status: 'success',
      value: {configured: false},
    });
    expect(await client.square.save({accessToken: 'TOKEN'})).toEqual({
      status: 'success',
      value: {configured: true},
    });
    const range = {
      startAt: '2026-12-01T00:00:00.000Z',
      endAt: '2026-12-02T00:00:00.000Z',
    };
    expect(await client.square.listAppointments(range)).toEqual({
      status: 'success',
      value: [
        {
          id: 'booking',
          startAt: '2026-12-01T10:00:00.000Z',
          durationMinutes: 30,
          name: 'Ada',
          service: 'Consultation',
        },
      ],
    });
    expect(
      await current.invoke('shop-things:square.save', {
        documentId: 'document-1',
        arguments: {accessToken: 'INVALID TOKEN'},
      })
    ).toMatchObject({status: 'error', error: {code: 'VALIDATION'}});
    expect(
      await current.invoke('shop-things:square.listAppointments', {
        documentId: 'document-1',
        arguments: {...range, endAt: range.startAt},
      })
    ).toMatchObject({status: 'error', error: {code: 'VALIDATION'}});
    current.replaceDocument();
    expect(
      await current.invoke('shop-things:square.save', {
        documentId: 'document-1',
        arguments: {accessToken: null},
      })
    ).toMatchObject({status: 'error', error: {code: 'UNAUTHORIZED'}});
    expect(writes).toEqual([{accessToken: 'TOKEN'}]);
    expect(ranges).toEqual([range]);
  } finally {
    current.stop();
  }
});

test('main observes only approved customer argument attributes after authorization and validation', async () => {
  const observations: {name: string; attributes: unknown}[] = [];
  const f = fixture(undefined, undefined, async (name, operation, attributes) => {
    observations.push({name, attributes});
    return operation();
  });
  try {
    const payload = {
      documentId: 'document-1',
      arguments: {
        reference: {session: 'PRIVATE_SESSION', id: 1, revision: 'PRIVATE_REVISION'},
        changes: {stock: 0, balance: '-1.2', donate: false, email: 'PRIVATE_EMAIL'},
      },
    };
    expect(await f.invoke('shop-things:customers.update', payload)).toMatchObject({
      error: {code: 'DATABASE_UNAVAILABLE'},
    });
    expect(observations).toEqual([
      {name: 'customers.update', attributes: {stock: 0, balance: '-1.20', donate: false}},
    ]);
    expect(
      await f.invoke('shop-things:customers.update', {
        ...payload,
        arguments: {...payload.arguments, changes: {stock: -1}},
      })
    ).toMatchObject({error: {code: 'VALIDATION'}});
    f.invalidate();
    expect(await f.invoke('shop-things:customers.update', payload)).toMatchObject({
      error: {code: 'UNAUTHORIZED'},
    });
    expect(observations).toHaveLength(1);
  } finally {
    f.stop();
  }
});

test('complete named action surface denies wrong sender/frame/document and malformed input before service', async () => {
  const f = fixture();
  let calls = 0;
  const original = f.service.handlers['customers.list'];
  f.service.handlers['customers.list'] = async args => {
    calls++;
    return original(args);
  };

  expect(new Set(f.handlers.keys())).toEqual(
    new Set([
      ...Object.keys(actions).map(name => `shop-things:${name}`),
      controls.handshake,
      controls.stateSubscribe,
      controls.draftRegister,
    ])
  );
  const payload = {documentId: 'document-1', arguments: {session: 's', query: ''}};
  for (const event of [
    {sender: {}, senderFrame: f.frame},
    {sender: f.sender, senderFrame: {}},
    {sender: f.sender, senderFrame: null},
  ]) {
    expect(
      await f.handlers.get('shop-things:customers.list')?.(event, payload)
    ).toMatchObject({
      status: 'error',
      error: {code: 'UNAUTHORIZED'},
    });
  }

  f.frame.url = 'http://evil.invalid/';
  expect(await f.invoke('shop-things:customers.list', payload)).toMatchObject({
    error: {code: 'UNAUTHORIZED'},
  });
  f.frame.url = 'http://127.0.0.1:5173/';
  expect(
    await f.invoke('shop-things:customers.list', {...payload, documentId: 'old'})
  ).toMatchObject({error: {code: 'UNAUTHORIZED'}});
  expect(
    await f.invoke('shop-things:customers.list', {
      ...payload,
      arguments: {session: 's', query: '', sql: 'drop'},
    })
  ).toMatchObject({error: {code: 'VALIDATION'}});
  expect(await f.invoke('shop-things:customers.list', payload, 'extra')).toMatchObject({
    error: {code: 'VALIDATION'},
  });
  expect(calls).toBe(0);
  expect(await f.invoke('shop-things:customers.list', payload)).toMatchObject({
    error: {code: 'DATABASE_UNAVAILABLE'},
  });
  expect(calls).toBe(1);
  f.replaceDocument();
  expect(await f.invoke('shop-things:customers.list', payload)).toMatchObject({
    error: {code: 'UNAUTHORIZED'},
  });
  expect(calls).toBe(1);
  f.stop();
  expect(f.handlers.size).toBe(0);
  expect(f.mainListeners.size).toBe(0);
  expect(f.changes.size).toBe(0);
});
test('malformed serialized results and thrown native errors become safe outcomes', async () => {
  const f = fixture();
  Reflect.set(f.service.handlers, 'customers.list', async () => ({
    status: 'success',
    value: [{privateRow: true}],
  }));
  const result = await f.invoke('shop-things:customers.list', {
    documentId: 'document-1',
    arguments: {session: 's', query: ''},
  });
  expect(result).toEqual({
    status: 'error',
    error: {code: 'INTERNAL', message: 'The application could not complete the request.'},
  });
  Reflect.set(f.service.handlers, 'customers.list', async () => {
    throw new Error('native stack/database path');
  });
  expect(
    await f.invoke('shop-things:customers.list', {
      documentId: 'document-1',
      arguments: {session: 's', query: ''},
    })
  ).toEqual(result);
  f.stop();
});
test('injected named bridge validates payload-only versioned state and removes subscriptions', async () => {
  const f = fixture();
  let id = 0;
  const bridge = createPreloadBridge(f.renderer, () => `subscription-${++id}`);
  const direct = vi.fn();
  const stopDirect = bridge.database.onStateChanged(direct);
  const client = createClient(bridge);
  let state: DatabaseState | null = null;
  const stop = client.database.onStateChanged(incoming => {
    state = applyNewerDatabaseState(state, incoming);
  });
  const initial = await client.database.status();
  assert(initial.status === 'success');
  expect(initial.value.version).toBe(0);
  f.sender.send(controls.stateChanged, {
    subscriptionId: 'subscription-1',
    state: {...initial.value, version: 2, available: 'invalid'},
  });
  expect(direct).not.toHaveBeenCalled();
  await f.service.closeUnprotected();
  expect(direct).toHaveBeenCalledExactlyOnceWith(f.service.status());
  expect(state).toMatchObject({version: 1});
  state = applyNewerDatabaseState(state, initial.value);
  expect(state).toMatchObject({version: 1});
  stopDirect();
  stop();
  await settle();
  expect(f.rendererListeners.get(controls.stateChanged)?.size).toBe(0);
  const count = f.sent.length;
  await f.service.closeUnprotected();
  expect(f.sent.length).toBe(count);
  f.stop();
});

test.each(['rejected', 'malformed'] as const)(
  'preload preserves sanitized %s IPC faults for the client observer without changing outcomes',
  async failure => {
    const f = fixture();
    const observations: ClientObservation[] = [];
    const invoke = f.renderer.invoke;
    f.renderer.invoke = async (channel, ...payloads) => {
      if (channel === 'shop-things:customers.get') {
        if (failure === 'rejected') {
          throw new Error('PRIVATE_SENTINEL_transport');
        }

        return {status: 'success', value: 'PRIVATE_SENTINEL_response'};
      }

      return invoke(channel, ...payloads);
    };

    const client = createClient(createPreloadBridge(f.renderer), observation => {
      observations.push(observation);
    });
    try {
      expect(await client.customers.get({session: 's', id: 1})).toEqual({
        status: 'error',
        error: {
          code: 'INTERNAL',
          message: 'The application could not complete the request.',
        },
      });
      expect(observations).toHaveLength(1);
      expect(observations[0]).toMatchObject({
        action: 'customers.get',
        outcome: 'error',
        fault: {kind: 'transport', error: {message: 'The application transport failed.'}},
      });
      expect(await client.customers.list({session: 's', query: ''})).toMatchObject({
        status: 'error',
        error: {code: 'DATABASE_UNAVAILABLE'},
      });
      expect(observations[1]).toMatchObject({
        action: 'customers.list',
        outcome: 'error',
        errorCode: 'DATABASE_UNAVAILABLE',
      });
      expect(observations[1]?.fault).toBeUndefined();
    } finally {
      f.stop();
    }
  }
);
test('draft controls bypass admission and enforce document/registration/request correlation', async () => {
  const f = fixture();
  f.send(controls.draftRegister, {
    documentId: 'document-1',
    registrationId: 'registration',
  });
  const preparation = f.drafts.prepare();
  const requestValue = f.sent.find(
    entry => entry.channel === controls.draftPrepare
  )?.payload;
  if (
    typeof requestValue !== 'object' ||
    requestValue === null ||
    !('request' in requestValue)
  ) {
    throw new Error('No preparation request');
  }

  const request = requestValue.request;
  // Test malformed/unauthorized boundary payloads against a real pending coordinator.
  const {draftRequestSchema} = await import('@shop-things/contract/schemas');
  const parsed: DraftRequest = draftRequestSchema.parse(request);
  const invalid = {
    documentId: 'document-1',
    registrationId: 'registration',
    reply: {...parsed, hasUnsavedDraft: false},
  };
  f.mainListeners.get(controls.draftReply)?.({sender: {}, senderFrame: f.frame}, invalid);
  f.send(controls.draftReply, {...invalid, documentId: 'old'});
  f.send(controls.draftReply, {...invalid, registrationId: 'other'});
  f.send(controls.draftReply, {
    ...invalid,
    reply: {...invalid.reply, requestId: 'late'},
  });
  f.send(controls.draftReply, {
    ...invalid,
    reply: {...parsed, hasUnsavedDraft: true},
  });
  const lease = await preparation;
  expect(lease.hasUnsavedDraft).toBe(true);
  f.send(controls.draftReply, invalid);
  lease.assertCurrent();
  f.invalidate();
  expect(() => lease.assertCurrent()).toThrow('The prepared editor document changed');
  f.stop();
});

test('document invalidation aborts a pending preparation before its timeout', async ({
  onTestFinished,
}) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const f = fixture();
  f.send(controls.draftRegister, {
    documentId: 'document-1',
    registrationId: 'registration',
  });
  const preparation = f.drafts.prepare();
  expect(f.sent.at(-1)?.channel).toBe(controls.draftPrepare);
  f.invalidate();
  await expect(preparation).rejects.toThrow(
    'The editor did not complete draft preparation'
  );
  f.stop();
});

test('preload draft callbacks receive validated payloads and rejected preparation aborts safely', async ({
  onTestFinished,
}) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const f = fixture();
  const send = vi.spyOn(f.renderer, 'send');
  const bridge = createPreloadBridge(f.renderer, () => 'registration');
  const resolutions: unknown[] = [];
  let prepares = 0;
  const stop = bridge.drafts.registerProtection({
    prepare: async request => {
      prepares++;
      return {...request, hasUnsavedDraft: false};
    },
    resolve: value => {
      resolutions.push(value);
    },
  });
  await settle();
  f.sender.send(controls.draftPrepare, {
    registrationId: 'registration',
    request: {documentId: 'document-1'},
  });
  await settle();
  expect(prepares).toBe(0);
  expect(send).not.toHaveBeenCalled();
  const lease = await f.drafts.prepare();
  expect(prepares).toBe(1);
  lease.finish('committed');
  expect(resolutions).toHaveLength(1);
  expect(resolutions[0]).toMatchObject({outcome: 'committed', documentId: 'document-1'});
  stop();
  await settle();
  expect(f.rendererListeners.get(controls.draftPrepare)?.size).toBe(0);
  expect(f.rendererListeners.get(controls.draftResolve)?.size).toBe(0);
  await expect(f.drafts.prepare()).rejects.toThrow(
    'The current editor cannot prepare a protected transition'
  );
  const prepare = vi.fn(async (_request: DraftRequest) => {
    throw new Error('private error');
  });
  const unregister = createClient(bridge).drafts.registerProtection({
    prepare,
    resolve: () => {},
  });
  await settle();
  await expect(f.drafts.prepare()).rejects.toThrow(
    'The editor did not complete draft preparation'
  );
  expect(prepare).toHaveBeenCalledTimes(1);
  const request = prepare.mock.calls[0]![0];
  expect(request).toMatchObject({
    documentId: 'document-1',
    requestId: expect.any(String),
  });
  expect(send).toHaveBeenLastCalledWith(controls.draftFailure, {
    ...request,
    registrationId: 'registration',
  });
  unregister();
  f.stop();
});

test('authorized monitoring settings bypass held database readiness and retain exact action trust', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'settings-ipc-'));
  const settings = new FileTelemetrySettings(join(directory, 'telemetry.json'));
  const current = fixture(settings, () => new Promise(() => {}));
  const client = createClient(createPreloadBridge(current.renderer));
  try {
    expect(await client.telemetry.status()).toMatchObject({
      status: 'success',
      value: {activeEnabled: false},
    });
    expect(
      await client.telemetry.save({
        dsn: 'http://public@localhost:9000/1',
        sampling: {errors: 25, traces: 0, logs: 50, metrics: 10},
      })
    ).toMatchObject({
      status: 'success',
      value: {
        restartRequired: true,
        activeEnabled: false,
        savedSampling: {errors: 25, traces: 0, logs: 50, metrics: 10},
        activeSampling: defaultTelemetrySampling,
      },
    });
    expect(
      await client.telemetry.save({
        dsn: null,
        sampling: {...defaultTelemetrySampling, errors: 101, traces: 0},
      })
    ).toMatchObject({status: 'error', error: {code: 'VALIDATION'}});
    expect(settings.status().savedSampling).toEqual({
      errors: 25,
      traces: 0,
      logs: 50,
      metrics: 10,
    });
    expect(
      await current.invoke('shop-things:telemetry.save', {
        documentId: 'document-1',
        arguments: {dsn: null},
        extra: true,
      })
    ).toMatchObject({error: {code: 'UNAUTHORIZED'}});
    current.replaceDocument();
    expect(
      await current.invoke('shop-things:telemetry.status', {
        documentId: 'document-1',
        arguments: undefined,
      })
    ).toMatchObject({error: {code: 'UNAUTHORIZED'}});
    expect(settings.status().savedDsn).toBe('http://public@localhost:9000/1');
  } finally {
    current.stop();
    await rm(directory, {recursive: true, force: true});
  }
});
