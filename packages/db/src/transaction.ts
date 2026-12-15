import {sql} from 'drizzle-orm';
import {Effect} from 'effect';
import type {Cause} from 'effect';

import type {AppDatabase} from './database.js';
import {native} from './failure.js';
import type {DatabaseFailure} from './failure.js';

export interface TransactionOptions<A> {
  behavior?: 'deferred' | 'immediate';
  rollbackResult?: (result: A) => boolean;
  retryRollbackFailure?: boolean;
}

export function transaction<A>(
  db: AppDatabase,
  body: Effect.Effect<A, DatabaseFailure>,
  {
    behavior = 'deferred',
    rollbackResult = () => false,
    retryRollbackFailure = false,
  }: TransactionOptions<A> = {}
): Effect.Effect<A, DatabaseFailure> {
  return Effect.uninterruptibleMask(restore =>
    Effect.gen(function* () {
      const begin = behavior === 'immediate' ? sql`BEGIN IMMEDIATE` : sql`BEGIN`;
      yield* native(() => db.run(begin));
      const rollback = native(() => db.run(sql`ROLLBACK`));
      const rollbackAfterFailure = Effect.catchCause(
        (cause: Cause.Cause<DatabaseFailure>) =>
          rollback.pipe(Effect.flatMap(() => Effect.failCause(cause)))
      );
      const result = yield* restore(body).pipe(rollbackAfterFailure);
      if (rollbackResult(result)) {
        yield* retryRollbackFailure ? rollback.pipe(rollbackAfterFailure) : rollback;
      } else {
        yield* native(() => db.run(sql`COMMIT`)).pipe(rollbackAfterFailure);
      }

      return result;
    })
  );
}
