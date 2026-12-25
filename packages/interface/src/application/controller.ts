import type {ToastManager} from '@base-ui/react/toast';
import type {
  Client,
  ContractError,
  DatabaseState,
  DraftRequest,
} from '@shop-things/contract';
import {applyNewerDatabaseState, getClient} from '@shop-things/contract/client';
import {QueryClient} from '@tanstack/react-query';
import {Cause, Deferred, Effect, Exit, Scope, Semaphore} from 'effect';

import {
  customerRequestsPaused,
  databaseFileActionsBlocked,
  draftOperationPending,
} from './availability';
import {customerKeys} from './customers';
import {nativePromise, nextMicrotask} from './effects';
import createPreviewClient from './preview';
import {createDraftProtection} from './protection';
import toastManager, {createToasts} from './toasts';

export interface ApplicationState {
  mode: 'live' | 'preview' | 'unavailable';
  phase: 'loading' | 'ready' | 'error';
  database: DatabaseState | null;
  error: string | null;
  pendingTransition: boolean;
  reconciling: boolean;
  recoveryRequired: boolean;
  pendingFile: string | null;
  refreshingCustomers: boolean;
  refreshError: string | null;
}

export interface RequestScope {
  signal?: AbortSignal;
  isRelevant?: () => boolean;
  coalesceKey?: string;
  onSuperseded?: () => void;
  navigationReadToken?: string;
}

declare module '@tanstack/react-query' {
  interface Register {
    queryMeta: Record<string, unknown> & {requestScope?: RequestScope};
  }
}

const obsolete = {status: 'obsolete'} as const;
const unavailable = {
  status: 'error',
  error: {
    code: 'DATABASE_UNAVAILABLE',
    message: 'Wait for an available database before trying again.',
  },
} as const;
const busy = {
  status: 'error',
  error: {
    code: 'BUSY',
    message: 'Wait for the current operation to finish, then try again.',
  },
} as const;

type RequestResult =
  | {status: 'success' | 'cancelled' | 'obsolete'}
  | {status: 'error'; error: ContractError};

function requiresDatabaseRecovery(result: RequestResult) {
  return (
    result.status === 'error' &&
    (result.error.code === 'STALE_SESSION' ||
      result.error.code === 'DATABASE_UNAVAILABLE')
  );
}

const fileActionSuccess = {
  create: 'Database created.',
  open: 'Database opened.',
  retry: 'Database opened.',
  restore: 'Database restored.',
  backup: 'Backup saved.',
  export: 'Customers exported.',
} as const;

interface RendererCoordinator {
  generation: number;
  scope: Scope.Closeable;
  semaphore: Semaphore.Semaphore;
  reconciliation: Deferred.Deferred<void, unknown> | null;
  searches: Map<string, {cancel?: () => void}>;
}

export function createApplication(
  url: string,
  attached = Reflect.has(window, 'shopThings'),
  options: {client?: Client; toastManager?: ToastManager} = {}
) {
  const notifications = options.toastManager ?? toastManager;
  const toasts = createToasts(notifications);
  const mode = attached
    ? 'live'
    : new URL(url).searchParams.get('preview') === 'true'
      ? 'preview'
      : 'unavailable';
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false},
      mutations: {retry: false},
    },
  });
  let client: Client | null = options.client ?? null;
  const protection = createDraftProtection(() => client);
  let state: ApplicationState = {
    mode,
    phase: 'loading',
    database: null,
    error: null,
    pendingTransition: false,
    reconciling: false,
    recoveryRequired: false,
    pendingFile: null,
    refreshingCustomers: false,
    refreshError: null,
  };
  const coordinator: RendererCoordinator = {
    scope: Scope.makeUnsafe(),
    generation: 0,
    semaphore: Semaphore.makeUnsafe(1),
    reconciliation: null,
    searches: new Map(),
  };
  let protectionRequest: DraftRequest | null = null;
  let pendingSessionChange: {
    database: DatabaseState;
    previousSession: string | null;
  } | null = null;
  let lastAvailableSession: string | null = null;
  const listeners = new Set<() => void>();
  const refreshListeners = new Set<() => Promise<void>>();
  const sessionListeners = new Set<(database: DatabaseState) => void>();

  function publish(next: ApplicationState) {
    state = next;
    for (const listener of listeners) {
      listener();
    }
  }

  function flushSessionChange() {
    if (
      !pendingSessionChange ||
      protectionRequest ||
      state.pendingTransition ||
      state.pendingFile
    ) {
      return;
    }

    const {database, previousSession} = pendingSessionChange;
    pendingSessionChange = null;
    if (previousSession !== null) {
      const filter = {queryKey: customerKeys.session(previousSession)};
      void queryClient.cancelQueries(filter);
      queryClient.removeQueries(filter);
    }

    for (const listener of sessionListeners) {
      listener(database);
    }
  }

  function acceptDatabase(database: DatabaseState) {
    const previous = state.database;
    const accepted = applyNewerDatabaseState(previous, database);
    if (accepted === previous) {
      return;
    }

    publish({
      ...state,
      database: accepted,
      refreshError: previous?.session === accepted.session ? state.refreshError : null,
    });
    if (
      previous !== null &&
      accepted.available &&
      previous.session !== accepted.session
    ) {
      pendingSessionChange = {database: accepted, previousSession: lastAvailableSession};
      flushSessionChange();
    }

    if (accepted.available) {
      lastAvailableSession = accepted.session;
    }
  }

  function isCurrentSession(session: string) {
    return (
      state.phase === 'ready' &&
      state.database?.available === true &&
      state.database.session === session
    );
  }

  function isCurrentAttempt(attempt: number, session: string) {
    return attempt === coordinator.generation && isCurrentSession(session);
  }

  function serialize<T, E>(operation: Effect.Effect<T, E>) {
    return coordinator.semaphore.withPermit(
      nextMicrotask.pipe(Effect.andThen(operation))
    );
  }

  function reconcile() {
    return Effect.suspend(() => {
      if (coordinator.reconciliation) {
        return Deferred.await(coordinator.reconciliation);
      }

      const pending = Deferred.makeUnsafe<void, unknown>();
      coordinator.reconciliation = pending;
      const attempt = coordinator.generation;
      publish({...state, reconciling: true, recoveryRequired: true});
      return Effect.gen(function* () {
        const result = yield* nativePromise(
          () => client?.database.status() ?? Promise.resolve(undefined)
        );
        if (attempt !== coordinator.generation) {
          return;
        }

        if (result?.status === 'success') {
          acceptDatabase(result.value);
          publish({...state, recoveryRequired: false, error: null});
        } else {
          publish({
            ...state,
            error:
              result?.status === 'error'
                ? result.error.message
                : 'Could not check the database. Try again.',
          });
        }
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (attempt === coordinator.generation) {
              coordinator.reconciliation = null;
              publish({...state, reconciling: false});
            }
          })
        ),
        Effect.onExit(exit => Effect.sync(() => Deferred.doneUnsafe(pending, exit)))
      );
    });
  }

  function reconcileRequestResult<T extends RequestResult>(
    result: T,
    relevant: () => boolean
  ) {
    return Effect.gen(function* () {
      if (!relevant()) {
        return obsolete;
      }

      if (requiresDatabaseRecovery(result)) {
        yield* reconcile();
        if (!relevant()) {
          return obsolete;
        }
      }

      return result;
    });
  }

  function requestsBlocked(navigationReadCurrent?: () => boolean) {
    return (
      customerRequestsPaused(state) ||
      protectionRequest ||
      (protection.getState().frozen && !navigationReadCurrent?.())
    );
  }

  function coordinatedRequest<T extends RequestResult>(
    session: string,
    operation: (client: Client) => Promise<T>,
    scope: RequestScope = {},
    navigationReadCurrent?: () => boolean
  ) {
    return Effect.gen(function* () {
      if (!isCurrentSession(session) || !client || state.recoveryRequired) {
        return unavailable;
      }

      if (requestsBlocked(navigationReadCurrent)) {
        return busy;
      }

      const attempt = coordinator.generation;
      const token = {cancel: scope.onSuperseded};
      if (scope.coalesceKey) {
        const previous = coordinator.searches.get(scope.coalesceKey);
        coordinator.searches.set(scope.coalesceKey, token);
        previous?.cancel?.();
      }

      function ownsSearch() {
        return (
          !scope.coalesceKey || coordinator.searches.get(scope.coalesceKey) === token
        );
      }

      function relevant() {
        return (
          isCurrentAttempt(attempt, session) &&
          !scope.signal?.aborted &&
          (scope.isRelevant?.() ?? true) &&
          (!navigationReadCurrent || navigationReadCurrent()) &&
          ownsSearch()
        );
      }

      return yield* serialize(
        Effect.gen(function* () {
          if (!relevant()) {
            return obsolete;
          }

          if (state.recoveryRequired) {
            return unavailable;
          }

          if (requestsBlocked(navigationReadCurrent)) {
            return busy;
          }

          const result = yield* nativePromise(() => operation(client!));
          return yield* reconcileRequestResult(result, relevant);
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              if (scope.coalesceKey && ownsSearch()) {
                coordinator.searches.delete(scope.coalesceKey);
              }
            })
          )
        )
      );
    });
  }

  function request<T extends RequestResult>(
    session: string,
    operation: (client: Client) => Promise<T>,
    scope: RequestScope = {}
  ) {
    return Effect.runPromise(coordinatedRequest(session, operation, scope));
  }

  function refreshCustomers() {
    return Effect.gen(function* () {
      const session = state.database?.session;
      const draft = protection.getState();
      if (
        !session ||
        !isCurrentSession(session) ||
        state.recoveryRequired ||
        databaseFileActionsBlocked(state, draft) ||
        protection.isDirty()
      ) {
        return;
      }

      const generation = coordinator.generation;

      publish({...state, refreshingCustomers: true, refreshError: null});
      notifications.close('customer-refresh');
      return yield* Effect.gen(function* () {
        const filter = {queryKey: customerKeys.session(session)};
        yield* nativePromise(() => queryClient.cancelQueries(filter));
        yield* nativePromise(() =>
          queryClient.invalidateQueries({...filter, refetchType: 'none'})
        );
        let failure: unknown;
        function attempt(work: () => Promise<void>) {
          return nativePromise(work).pipe(
            Effect.catchCause(cause =>
              Effect.sync(() => {
                failure ??= Cause.squash(cause);
              })
            )
          );
        }

        for (const query of queryClient
          .getQueryCache()
          .findAll({...filter, type: 'active'})) {
          if (!isCurrentAttempt(generation, session)) {
            return;
          }

          yield* attempt(() =>
            queryClient.refetchQueries(
              {queryKey: query.queryKey, exact: true, type: 'active'},
              {throwOnError: true}
            )
          );
        }

        if (!isCurrentAttempt(generation, session)) {
          return;
        }

        for (const listener of refreshListeners) {
          if (!isCurrentAttempt(generation, session)) {
            return;
          }

          yield* attempt(listener);
        }

        if (failure) {
          throw failure;
        }
      }).pipe(
        Effect.catchCause(cause =>
          Effect.sync(() => {
            const failure = Cause.squash(cause);
            if (isCurrentAttempt(generation, session)) {
              const message =
                failure instanceof Error
                  ? failure.message
                  : 'Could not refresh customers. Try again.';
              publish({...state, refreshError: message});
              toasts.error({
                id: 'customer-refresh',
                title: 'Could not refresh customers',
                description: message,
              });
            }
          })
        ),
        Effect.ensuring(
          Effect.sync(() => {
            if (generation === coordinator.generation) {
              publish({...state, refreshingCustomers: false});
            }
          })
        )
      );
    });
  }

  function transition(action: 'create' | 'open' | 'restore' | 'retry') {
    return Effect.gen(function* () {
      if (!client || state.phase !== 'ready') {
        return unavailable;
      }

      if (
        state.pendingTransition ||
        state.refreshingCustomers ||
        state.reconciling ||
        protectionRequest ||
        protection.getState().frozen
      ) {
        return busy;
      }

      const attempt = coordinator.generation;
      publish({...state, pendingTransition: true, error: null});
      return yield* serialize(
        Effect.gen(function* () {
          if (attempt !== coordinator.generation) {
            return obsolete;
          }

          const result = yield* nativePromise(() => client!.database[action]());
          if (attempt !== coordinator.generation) {
            return obsolete;
          }

          if (result.status === 'success') {
            acceptDatabase(result.value);
            publish({...state, recoveryRequired: false, error: null});
          }

          return result;
        })
      ).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (attempt === coordinator.generation) {
              publish({...state, pendingTransition: false});
              flushSessionChange();
            }
          })
        )
      );
    });
  }

  function importBlocked() {
    return (
      state.refreshingCustomers ||
      customerRequestsPaused(state) ||
      protectionRequest !== null ||
      draftOperationPending(protection.getState())
    );
  }

  function finishFileOperation(attempt: number) {
    return Effect.sync(() => {
      if (attempt === coordinator.generation) {
        publish({...state, pendingFile: null});
        flushSessionChange();
      }
    });
  }

  function sessionFileOperation<T extends RequestResult>(
    session: string | null | undefined,
    attempt: number,
    operation: (client: Client, session: string) => Promise<T>
  ) {
    return serialize(
      Effect.gen(function* () {
        if (attempt !== coordinator.generation) {
          return obsolete;
        }

        if (!session || !client || !isCurrentSession(session) || state.recoveryRequired) {
          return unavailable;
        }

        const result = yield* nativePromise(() => operation(client!, session));
        return yield* reconcileRequestResult(result, () =>
          isCurrentAttempt(attempt, session)
        );
      })
    );
  }

  function fileAction(action: keyof typeof fileActionSuccess) {
    return Effect.gen(function* () {
      if (databaseFileActionsBlocked(state, protection.getState())) {
        return;
      }

      const attempt = coordinator.generation;
      notifications.close('database-feedback');

      publish({...state, pendingFile: action});
      return yield* Effect.gen(function* () {
        const session = state.database?.session;
        const result =
          action === 'backup' || action === 'export'
            ? yield* sessionFileOperation(session, attempt, (client, session) =>
                action === 'backup'
                  ? client.database.backup({session})
                  : client.exports.csv({session})
              )
            : yield* transition(action);
        if (attempt !== coordinator.generation) {
          return;
        }

        if (result.status === 'error') {
          toasts.error({
            id: 'database-feedback',
            title:
              result.error.code === 'BUSY'
                ? 'Another operation is in progress. Try again when it finishes.'
                : result.error.message,
          });
        } else if (result.status === 'success') {
          const destination = 'path' in result.value ? ` ${result.value.path}` : '';
          toasts.success({
            id: 'database-feedback',
            title: fileActionSuccess[action] + destination,
          });
        }
      }).pipe(
        Effect.catchCause(() =>
          Effect.sync(() => {
            if (attempt === coordinator.generation) {
              toasts.error({
                id: 'database-feedback',
                title:
                  'The operation could not finish. Check the file and folder permissions, then try again.',
              });
            }
          })
        ),
        Effect.ensuring(finishFileOperation(attempt))
      );
    });
  }

  function dispose() {
    return Effect.gen(function* () {
      coordinator.generation++;
      notifications.close('database-feedback');
      notifications.close('customer-refresh');

      yield* Scope.close(coordinator.scope, Exit.void);
      coordinator.scope = Scope.makeUnsafe();
      protectionRequest = null;
      protection.dispose();
      pendingSessionChange = null;
      coordinator.reconciliation = null;
      coordinator.searches.clear();
      publish({
        ...state,
        phase: 'loading',
        pendingFile: null,
        refreshingCustomers: false,
        refreshError: null,
        pendingTransition: false,
        reconciling: false,
      });
    });
  }

  function start() {
    return Effect.gen(function* () {
      yield* dispose();
      const attempt = coordinator.generation;
      if (mode === 'unavailable') {
        publish({...state, phase: 'error'});
        return;
      }

      publish({...state, error: null});
      return yield* Effect.gen(function* () {
        client ??=
          mode === 'live'
            ? getClient()
            : createPreviewClient(protection.confirmPreviewDiscard);
        const stopState = client.database.onStateChanged(database => {
          if (attempt === coordinator.generation) {
            acceptDatabase(database);
          }
        });
        yield* Scope.addFinalizer(coordinator.scope, Effect.sync(stopState));
        const stopProtection = client.drafts.registerProtection({
          prepare: request =>
            Effect.runPromise(
              Effect.suspend(() => {
                if (protectionRequest) {
                  throw new Error('Another preparation is active.');
                }

                protectionRequest = request;
                return protection.effects.prepare(request);
              })
            ),
          resolve: resolution => {
            if (
              protectionRequest?.requestId !== resolution.requestId ||
              protectionRequest.documentId !== resolution.documentId
            ) {
              return;
            }

            protection.resolve(resolution);
            protectionRequest = null;
            if (resolution.outcome === 'committed') {
              flushSessionChange();
            } else {
              pendingSessionChange = null;
            }
          },
        });
        yield* Scope.addFinalizer(coordinator.scope, Effect.sync(stopProtection));
        const result = yield* nativePromise(() => client!.database.status());
        if (attempt !== coordinator.generation) {
          return;
        }

        if (result.status !== 'success') {
          return yield* Effect.fail(result);
        }

        acceptDatabase(result.value);
        publish({...state, phase: 'ready', recoveryRequired: false});
      }).pipe(
        Effect.catchCause(() =>
          Effect.sync(() => {
            if (attempt === coordinator.generation) {
              publish({
                ...state,
                phase: 'error',
                error: 'Could not connect to the application. Try again.',
              });
            }
          })
        )
      );
    });
  }

  return {
    queryClient,
    protection,
    toasts,
    getState: () => state,
    getClient: () => client,
    captureSession(session: string) {
      const attempt = coordinator.generation;
      return {
        session,
        isCurrent: () => isCurrentAttempt(attempt, session),
      };
    },
    request,
    read<T extends RequestResult>(
      session: string,
      operation: (client: Client) => Promise<T>,
      scope: RequestScope = {}
    ) {
      const token = scope.navigationReadToken;
      const admitted =
        token && protection.isNavigationReadCurrent(token)
          ? () => protection.isNavigationReadCurrent(token)
          : undefined;
      return Effect.runPromise(coordinatedRequest(session, operation, scope, admitted));
    },
    commitImport(session: string, importId: string) {
      return Effect.runPromise(
        Effect.gen(function* () {
          if (importBlocked()) {
            return busy;
          }

          const attempt = coordinator.generation;
          publish({...state, pendingFile: 'importSaving'});
          return yield* sessionFileOperation(session, attempt, client =>
            client.imports.commit({session, importId})
          ).pipe(Effect.ensuring(finishFileOperation(attempt)));
        })
      );
    },
    prepareImport() {
      return Effect.runPromise(
        Effect.gen(function* () {
          const session = state.database?.session;
          if (!session || importBlocked()) {
            return busy;
          }

          const attempt = coordinator.generation;
          publish({...state, pendingFile: 'import'});
          return yield* sessionFileOperation(session, attempt, client =>
            client.imports.prepare({session})
          ).pipe(Effect.ensuring(finishFileOperation(attempt)));
        })
      );
    },
    fileAction: (action: Parameters<typeof fileAction>[0]) =>
      Effect.runPromise(fileAction(action)),
    refreshCustomers: () => Effect.runPromise(refreshCustomers()),
    onCustomersRefreshed(listener: () => Promise<void>) {
      refreshListeners.add(listener);
      return () => {
        refreshListeners.delete(listener);
      };
    },
    transition: (action: Parameters<typeof transition>[0]) =>
      Effect.runPromise(transition(action)),
    reconcile: () => Effect.runPromise(reconcile()),
    subscribe(this: void, listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    onSessionChanged(listener: (database: DatabaseState) => void) {
      sessionListeners.add(listener);
      return () => {
        sessionListeners.delete(listener);
      };
    },
    start: () => Effect.runPromise(start()),
    dispose: () => Effect.runSync(dispose()),
  };
}

export type Application = ReturnType<typeof createApplication>;
