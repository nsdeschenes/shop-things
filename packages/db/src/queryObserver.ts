import type {Database, Transaction} from '@tursodatabase/database';

import {safeQueryDetails} from './queryTelemetry.js';
import type {QueryObserver, SafeQueryDetails, QueryMethod} from './queryTelemetry.js';

type Statement = Awaited<ReturnType<Database['prepare']>>;
const executionMethods = new Set(['run', 'all', 'get']);

type Method = (...args: unknown[]) => unknown;

function methodFacade<T extends object>(
  target: T,
  wrap: (method: Method, property: PropertyKey, facade: T) => Method
): T {
  const methods = new Map<PropertyKey, Method>();
  const facade = new Proxy(target, {
    get(target, property) {
      const value = Reflect.get(target, property, target);
      if (typeof value !== 'function' || property === 'constructor') {
        return value;
      }

      if (!methods.has(property)) {
        methods.set(property, wrap(value as Method, property, facade));
      }

      return methods.get(property);
    },
  });
  return facade;
}

export function observeQueries(client: Database, observer: QueryObserver): Database {
  async function execute<T>(
    details: SafeQueryDetails,
    work: () => T | Promise<T>
  ): Promise<T> {
    let finish: ReturnType<QueryObserver>;
    try {
      finish = observer(Object.freeze(details));
    } catch {}

    const start = performance.now();
    let outcome: 'success' | 'error' = 'error';
    try {
      const result = await work();
      outcome = 'success';
      return result;
    } finally {
      const durationMs = Math.max(0, performance.now() - start);
      try {
        finish?.(Object.freeze({outcome, durationMs}));
      } catch {}
    }
  }

  function statementFacade(statement: Statement, source: unknown): Statement {
    const details = safeQueryDetails(source, 'run');
    return methodFacade(statement, (method, property, facade) => {
      if (executionMethods.has(String(property))) {
        return (...args: unknown[]) =>
          execute({...details, method: property as QueryMethod}, () =>
            Reflect.apply(method, statement, args)
          );
      }

      return (...args: unknown[]) => {
        const result = Reflect.apply(method, statement, args);
        return result === statement ? facade : result;
      };
    });
  }

  function observeConnection<T extends Database | Transaction>(connection: T): T {
    return methodFacade(connection, (method, property, facade) => {
      if (executionMethods.has(String(property)) || property === 'exec') {
        return (source: unknown, ...args: unknown[]) =>
          execute(safeQueryDetails(source, property as QueryMethod), () =>
            Reflect.apply(method, connection, [source, ...args])
          );
      }

      if (property === 'prepare') {
        return (source: unknown, ...args: unknown[]) => {
          const result = Reflect.apply(method, connection, [source, ...args]) as
            | Statement
            | Promise<Statement>;
          return result instanceof Promise
            ? result.then(statement => statementFacade(statement, source))
            : statementFacade(result, source);
        };
      }

      if (property === 'transactionAsync') {
        return (callback: unknown) => {
          if (typeof callback !== 'function' || callback.length === 0) {
            return Reflect.apply(method, facade, [callback]);
          }

          // Turso runs transaction boundaries outside the callback.
          return Reflect.apply(method, facade, [
            (transaction: Transaction, ...args: unknown[]) =>
              Reflect.apply(callback, undefined, [
                observeConnection(transaction),
                ...args,
              ]),
          ]);
        };
      }

      return (...args: unknown[]) =>
        Reflect.apply(method, property === 'transaction' ? facade : connection, args);
    });
  }

  return observeConnection(client);
}
