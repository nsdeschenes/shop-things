import type {ShopThingsBridge, DraftRequest} from '@shop-things/contract';
import {
  actions,
  databaseStateSchema,
  draftRequestSchema,
  draftReplySchema,
  draftResolutionSchema,
} from '@shop-things/contract/schemas';

import {controls, isRecord, isToken} from './ipcWire.js';
import type {Validator} from './ipcWire.js';

export interface RendererIpc {
  invoke(channel: string, ...payloads: unknown[]): Promise<unknown>;
  send(channel: string, payload: unknown): void;
  on(channel: string, callback: (event: unknown, payload: unknown) => void): unknown;
  removeListener(
    channel: string,
    callback: (event: unknown, payload: unknown) => void
  ): unknown;
}

function matchingDraftReply(value: unknown, requestId: string, documentId: string) {
  const reply = draftReplySchema.parse(value);
  if (reply.requestId !== requestId || reply.documentId !== documentId) {
    throw new Error('Mismatched draft reply.');
  }

  return reply;
}

export function createPreloadBridge(
  ipc: RendererIpc,
  nextId: () => string = () => crypto.randomUUID()
): ShopThingsBridge {
  let document: Promise<string> | null = null;

  const registrations = new Set<Promise<void>>();

  function getDocument(): Promise<string> {
    document ??= (async () => {
      // Renderer scripts can execute before dom-ready grants authorization.
      // Retry only the same main-owned handshake; never change its trust policy.
      for (let attempt = 0; attempt < 20; attempt++) {
        const value = await ipc.invoke(controls.handshake);
        if (isToken(value)) {
          return value;
        }

        await new Promise(resolve => setTimeout(resolve, 50));
      }

      throw new Error('The renderer document is unavailable.');
    })().catch(error => {
      document = null;
      throw error;
    });
    return document;
  }

  function register(
    channel: string,
    unregisterChannel: string,
    payload: Record<string, string>,
    removeListeners: () => void
  ) {
    const ready = getDocument().then(async documentId => {
      if (
        registrations.has(ready) &&
        (await ipc.invoke(channel, {documentId, ...payload})) !== true
      ) {
        throw new Error('The renderer registration is unavailable.');
      }
    });
    registrations.add(ready);
    // Retain failures until the owner disposes this registration and retries.
    void ready.catch(() => {});
    return () => {
      if (!registrations.delete(ready)) {
        return;
      }

      removeListeners();
      void getDocument()
        .then(documentId => ipc.send(unregisterChannel, {documentId, ...payload}))
        .catch(() => {});
    };
  }

  function call<A, R>(
    name: string,
    definition: {arguments: Validator<A>; result: Validator<R>}
  ) {
    return async (args: A): Promise<R> => {
      try {
        if (!name.startsWith('telemetry.')) {
          await Promise.all(registrations);
        }

        const result = definition.result.safeParse(
          await ipc.invoke(`shop-things:${name}`, {
            documentId: await getDocument(),
            arguments: args,
          })
        );
        if (result.success) {
          return result.data;
        }
      } catch {
        /* Transport failures never expose native details. */
      }

      throw new Error('The application transport failed.');
    };
  }

  return {
    square: {
      status: () => call('square.status', actions['square.status'])(undefined),
      save: call('square.save', actions['square.save']),
      listAppointments: call(
        'square.listAppointments',
        actions['square.listAppointments']
      ),
    },
    telemetry: {
      status: () => call('telemetry.status', actions['telemetry.status'])(undefined),
      save: call('telemetry.save', actions['telemetry.save']),
    },
    customers: {
      list: call('customers.list', actions['customers.list']),
      nextNumber: call('customers.nextNumber', actions['customers.nextNumber']),
      get: call('customers.get', actions['customers.get']),
      create: call('customers.create', actions['customers.create']),
      update: call('customers.update', actions['customers.update']),
      delete: call('customers.delete', actions['customers.delete']),
    },
    database: {
      status: () => call('database.status', actions['database.status'])(undefined),
      retry: () => call('database.retry', actions['database.retry'])(undefined),
      create: () => call('database.create', actions['database.create'])(undefined),
      open: () => call('database.open', actions['database.open'])(undefined),
      backup: call('database.backup', actions['database.backup']),
      restore: () => call('database.restore', actions['database.restore'])(undefined),
      onStateChanged(callback) {
        const subscriptionId = nextId();
        let active = true;
        function listener(_event: unknown, payload: unknown) {
          if (
            !active ||
            !isRecord(payload, ['subscriptionId', 'state']) ||
            payload.subscriptionId !== subscriptionId
          ) {
            return;
          }

          const state = databaseStateSchema.safeParse(payload.state);
          if (state.success) {
            callback(state.data);
          }
        }

        ipc.on(controls.stateChanged, listener);
        return register(
          controls.stateSubscribe,
          controls.stateUnsubscribe,
          {subscriptionId},
          () => {
            active = false;
            ipc.removeListener(controls.stateChanged, listener);
          }
        );
      },
    },
    imports: {
      commit: call('imports.commit', actions['imports.commit']),
      prepare: call('imports.prepare', actions['imports.prepare']),
      review: call('imports.review', actions['imports.review']),
      resolve: call('imports.resolve', actions['imports.resolve']),
    },
    exports: {csv: call('exports.csv', actions['exports.csv'])},
    drafts: {
      confirmDiscard: () =>
        call('drafts.confirmDiscard', actions['drafts.confirmDiscard'])(undefined),
      registerProtection(protection) {
        const registrationId = nextId();
        let active = true;
        let pending: DraftRequest | null = null;
        function canReply(request: DraftRequest) {
          return active && pending === request;
        }

        function prepare(_event: unknown, payload: unknown) {
          if (
            !active ||
            !isRecord(payload, ['registrationId', 'request']) ||
            payload.registrationId !== registrationId
          ) {
            return;
          }

          const request = draftRequestSchema.safeParse(payload.request);
          if (!request.success) {
            return;
          }

          void (async () => {
            const documentId = await getDocument();
            if (!active || request.data.documentId !== documentId) {
              return;
            }

            const prepared = request.data;
            pending = prepared;
            try {
              const reply = matchingDraftReply(
                await protection.prepare(prepared),
                prepared.requestId,
                documentId
              );
              if (canReply(prepared)) {
                ipc.send(controls.draftReply, {documentId, registrationId, reply});
              }
            } catch {
              if (canReply(prepared)) {
                ipc.send(controls.draftFailure, {
                  documentId,
                  registrationId,
                  requestId: request.data.requestId,
                });
              }
            }
          })().catch(() => {});
        }

        function resolve(_event: unknown, payload: unknown) {
          if (
            !active ||
            !isRecord(payload, ['registrationId', 'resolution']) ||
            payload.registrationId !== registrationId
          ) {
            return;
          }

          const resolution = draftResolutionSchema.safeParse(payload.resolution);
          if (
            resolution.success &&
            pending !== null &&
            resolution.data.requestId === pending.requestId &&
            resolution.data.documentId === pending.documentId
          ) {
            pending = null;
            protection.resolve(resolution.data);
          }
        }

        ipc.on(controls.draftPrepare, prepare);
        ipc.on(controls.draftResolve, resolve);
        return register(
          controls.draftRegister,
          controls.draftUnregister,
          {registrationId},
          () => {
            active = false;
            ipc.removeListener(controls.draftPrepare, prepare);
            ipc.removeListener(controls.draftResolve, resolve);
          }
        );
      },
    },
  };
}
