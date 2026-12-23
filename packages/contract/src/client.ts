import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';
import type {z} from 'zod';

import type {
  ShopThingsBridge,
  Client,
  DatabaseState,
  DraftRequest,
  ActionName,
  ErrorCode,
} from './index.js';
import {customerArgumentAttributes} from './monitoring.js';
import {
  actions,
  databaseStateSchema,
  draftRequestSchema,
  draftReplySchema,
  draftResolutionSchema,
} from './schemas.js';

const internalError = {
  status: 'error',
  error: {code: 'INTERNAL', message: 'The application could not complete the request.'},
} as const;

export type ClientObservation = Readonly<{
  action: ActionName;
  durationMs: number;
  outcome: 'success' | 'cancelled' | 'error';
  errorCode?: ErrorCode;
  attributes: Readonly<Record<string, string | number | boolean>>;
  fault?: {kind: 'transport'; error: unknown} | {kind: 'invalid-result'};
}>;
export type ClientObserver = (observation: ClientObservation) => void;

function validatedCall<
  A,
  R extends z.ZodType<{
    status: 'success' | 'cancelled' | 'error';
    error?: {code: ErrorCode};
  }>,
>(
  definition: {arguments: z.ZodType<A>; result: R},
  call: (args: A) => Promise<unknown>,
  action: ActionName,
  observer?: ClientObserver
) {
  return (args: A): Promise<z.output<R>> =>
    Effect.runPromise(
      Effect.gen(function* () {
        const started = performance.now();
        const parsed = definition.arguments.safeParse(args);
        let attributes: ClientObservation['attributes'] = {};
        let fault: ClientObservation['fault'];
        let result: z.output<R>;
        if (!parsed.success) {
          result = definition.result.parse({
            status: 'error',
            error: {code: 'VALIDATION', message: 'Invalid request arguments.'},
          });
        } else {
          attributes = Object.freeze(customerArgumentAttributes(action, parsed.data));
          const response = yield* Effect.result(
            Effect.tryPromise({
              try: () => call(parsed.data),
              catch: (error): NonNullable<ClientObservation['fault']> => ({
                kind: 'transport',
                error,
              }),
            }).pipe(
              Effect.flatMap(payload =>
                Effect.try({
                  try: () => definition.result.safeParse(payload),
                  catch: (error): NonNullable<ClientObservation['fault']> => ({
                    kind: 'transport',
                    error,
                  }),
                })
              ),
              Effect.flatMap(decoded =>
                decoded.success
                  ? Effect.succeed(decoded.data)
                  : Effect.fail({kind: 'invalid-result'} as const)
              )
            )
          );
          if (Result.isFailure(response)) {
            fault = response.failure;
            result = definition.result.parse(internalError);
          } else {
            result = response.success;
          }
        }

        yield* Effect.try(() =>
          observer?.({
            action,
            durationMs: performance.now() - started,
            outcome: result.status,
            attributes,
            ...(result.error ? {errorCode: result.error.code} : {}),
            ...(fault ? {fault} : {}),
          })
        ).pipe(Effect.ignore);
        return result;
      })
    );
}

export function createClient(
  bridge: ShopThingsBridge,
  observer?: ClientObserver
): Client {
  function observed<
    A,
    R extends z.ZodType<{
      status: 'success' | 'cancelled' | 'error';
      error?: {code: ErrorCode};
    }>,
  >(
    name: ActionName,
    definition: {arguments: z.ZodType<A>; result: R},
    call: (args: A) => Promise<unknown>
  ) {
    return validatedCall(definition, call, name, observer);
  }

  return {
    square: {
      status: () =>
        observed('square.status', actions['square.status'], () => bridge.square.status())(
          undefined
        ),
      save: observed('square.save', actions['square.save'], args =>
        bridge.square.save(args)
      ),
      listAppointments: observed(
        'square.listAppointments',
        actions['square.listAppointments'],
        args => bridge.square.listAppointments(args)
      ),
    },
    telemetry: {
      status: () =>
        observed('telemetry.status', actions['telemetry.status'], () =>
          bridge.telemetry.status()
        )(undefined),
      save: observed('telemetry.save', actions['telemetry.save'], args =>
        bridge.telemetry.save(args)
      ),
    },
    customers: {
      list: observed('customers.list', actions['customers.list'], args =>
        bridge.customers.list(args)
      ),
      nextNumber: observed(
        'customers.nextNumber',
        actions['customers.nextNumber'],
        args => bridge.customers.nextNumber(args)
      ),
      get: observed('customers.get', actions['customers.get'], args =>
        bridge.customers.get(args)
      ),
      create: observed('customers.create', actions['customers.create'], args =>
        bridge.customers.create(args)
      ),
      update: observed('customers.update', actions['customers.update'], args =>
        bridge.customers.update(args)
      ),
      delete: observed('customers.delete', actions['customers.delete'], args =>
        bridge.customers.delete(args)
      ),
    },
    database: {
      status: () =>
        observed('database.status', actions['database.status'], () =>
          bridge.database.status()
        )(undefined),
      retry: () =>
        observed('database.retry', actions['database.retry'], () =>
          bridge.database.retry()
        )(undefined),
      create: () =>
        observed('database.create', actions['database.create'], () =>
          bridge.database.create()
        )(undefined),
      open: () =>
        observed('database.open', actions['database.open'], () => bridge.database.open())(
          undefined
        ),
      backup: observed('database.backup', actions['database.backup'], args =>
        bridge.database.backup(args)
      ),
      restore: () =>
        observed('database.restore', actions['database.restore'], () =>
          bridge.database.restore()
        )(undefined),
      onStateChanged(callback) {
        let subscribed = true;
        const unsubscribe = bridge.database.onStateChanged(payload => {
          const parsed = databaseStateSchema.safeParse(payload);
          if (subscribed && parsed.success) {
            callback(parsed.data);
          }
        });
        return () => {
          if (subscribed) {
            subscribed = false;
            unsubscribe();
          }
        };
      },
    },
    imports: {
      commit: observed('imports.commit', actions['imports.commit'], args =>
        bridge.imports.commit(args)
      ),
      prepare: observed('imports.prepare', actions['imports.prepare'], args =>
        bridge.imports.prepare(args)
      ),
      review: observed('imports.review', actions['imports.review'], args =>
        bridge.imports.review(args)
      ),
      resolve: observed('imports.resolve', actions['imports.resolve'], args =>
        bridge.imports.resolve(args)
      ),
    },
    exports: {
      csv: observed('exports.csv', actions['exports.csv'], args =>
        bridge.exports.csv(args)
      ),
    },
    drafts: {
      confirmDiscard: () =>
        observed('drafts.confirmDiscard', actions['drafts.confirmDiscard'], () =>
          bridge.drafts.confirmDiscard()
        )(undefined),
      registerProtection(protection) {
        let subscribed = true;
        let pending: DraftRequest | null = null;
        const unsubscribe = bridge.drafts.registerProtection({
          async prepare(payload) {
            if (!subscribed) {
              throw new Error('Draft protection is unavailable.');
            }

            const request = draftRequestSchema.parse(payload);
            pending = request;
            const reply = draftReplySchema.parse(await protection.prepare(request));
            if (
              !subscribed ||
              pending !== request ||
              reply.requestId !== request.requestId ||
              reply.documentId !== request.documentId
            ) {
              throw new Error('Draft reply does not match request.');
            }

            return reply;
          },
          resolve(payload) {
            const parsed = draftResolutionSchema.safeParse(payload);
            if (
              subscribed &&
              parsed.success &&
              pending !== null &&
              parsed.data.requestId === pending.requestId &&
              parsed.data.documentId === pending.documentId
            ) {
              pending = null;
              protection.resolve(parsed.data);
            }
          },
        });
        return () => {
          if (subscribed) {
            subscribed = false;
            unsubscribe();
          }
        };
      },
    },
  };
}

export function getClient(observer?: ClientObserver): Client {
  const candidate = Reflect.get(globalThis, 'window');
  const bridge: unknown =
    typeof candidate === 'object' && candidate !== null
      ? Reflect.get(candidate, 'shopThings')
      : undefined;
  if (!isBridge(bridge)) {
    throw new Error('Shop Things preload bridge is unavailable.');
  }

  return createClient(bridge, observer);
}

function isBridge(value: unknown): value is ShopThingsBridge {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const groups = {
    telemetry: ['status', 'save'],
    square: ['status', 'save', 'listAppointments'],
    customers: ['list', 'nextNumber', 'get', 'create', 'update', 'delete'],
    database: [
      'status',
      'retry',
      'create',
      'open',
      'backup',
      'restore',
      'onStateChanged',
    ],
    imports: ['prepare', 'review', 'resolve', 'commit'],
    exports: ['csv'],
    drafts: ['confirmDiscard', 'registerProtection'],
  };

  return Object.entries(groups).every(([name, methods]) => {
    const group: unknown = Reflect.get(value, name);
    return (
      typeof group === 'object' &&
      group !== null &&
      methods.every(method => typeof Reflect.get(group, method) === 'function')
    );
  });
}

export function applyNewerDatabaseState(
  current: DatabaseState | null,
  incoming: DatabaseState
): DatabaseState {
  return current === null || incoming.version > current.version ? incoming : current;
}
