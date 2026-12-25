import {constants} from 'node:fs';
import {access, open, stat, unlink} from 'node:fs/promises';
import {dirname, isAbsolute} from 'node:path';

import {and, eq, inArray, sql} from 'drizzle-orm';
import {migrate} from 'drizzle-orm/tursodatabase/migrator';
import {Cause, Effect, Exit} from 'effect';

import {openDatabase} from './database.js';
import type {AppDatabase, DatabaseHandle, OpenDatabaseOptions} from './database.js';
import {attempt, DatabaseError, native} from './failure.js';
import type {DatabaseFailure} from './failure.js';
import {
  indexInfo,
  indexList,
  migrationHistory,
  sqliteMaster,
  tableInfo,
} from './metadata.js';
import {customers} from './schema.js';
import {transaction} from './transaction.js';

const initialMigration = '20260929093112_wealthy_hemingway';
const integrityMigration = '20260929120000_customer_integrity';
const phoneMigration = '20261001005150_rename_home_phone';
const numberMigration = '20261006232551_required_customer_numbers';
const pickupMigration = '20261119095557_customer_pickup';
const supportedMigrations = [
  initialMigration,
  integrityMigration,
  phoneMigration,
  numberMigration,
  pickupMigration,
];
const expectedColumns = [
  'id',
  'customerNumber',
  'firstName',
  'lastName',
  'address',
  'city',
  'province',
  'postalCode',
  'phone',
  'email',
  'stock',
  'balance',
  'previousBalance',
  'donate',
  'comments',
];

type CustomerColumn = typeof tableInfo.$inferSelect;

function customerColumnType(name: string): string {
  if (['balance', 'previousBalance'].includes(name)) {
    return 'real';
  }

  if (
    ['id', 'customerNumber', 'stock', 'donate', 'revision', 'hasPickup'].includes(name)
  ) {
    return 'integer';
  }

  return 'text';
}

function validateCustomerColumns(columns: CustomerColumn[], names: string[]): void {
  const expected = [
    ...expectedColumns.map(name =>
      name === 'phone' && !names.includes(phoneMigration) ? 'homePhone' : name
    ),
    ...(names.includes(integrityMigration) ? ['revision'] : []),
    ...(names.includes(pickupMigration) ? ['hasPickup'] : []),
  ];

  if (
    columns.length !== expected.length ||
    expected.some(name => !columns.some(column => column.name === name)) ||
    !columns.some(
      column =>
        column.name === 'id' && column.type.toLowerCase() === 'integer' && column.pk === 1
    )
  ) {
    throw new Error('Unsupported customer schema');
  }

  for (const column of columns) {
    if (column.type.toLowerCase() !== customerColumnType(column.name)) {
      throw new Error('Unsupported column type');
    }
  }
}

const revisionTrigger = `create trigger customers_revision after update on customers
when new.revision = old.revision
begin update customers set revision = old.revision + 1 where id = new.id; end`.replaceAll(
  /\s+/g,
  ' '
);

function recognizeCustomerIntegrity(
  db: AppDatabase,
  columns: CustomerColumn[]
): Effect.Effect<void, DatabaseFailure> {
  return Effect.gen(function* () {
    if (columns.find(column => column.name === 'revision')?.notnull !== 1) {
      throw new Error('Missing revision constraint');
    }

    const indexName = 'customers_customer_number_unique';
    const index = yield* native(() =>
      db
        .select({name: indexList.name})
        .from(indexList)
        .where(
          and(
            eq(indexList.arg, 'customers'),
            eq(indexList.name, indexName),
            eq(indexList.unique, 1),
            eq(indexList.partial, 0)
          )
        )
        .get()
    );
    if (!index) {
      throw new Error('Missing customer uniqueness');
    }

    const indexedColumns = yield* native(() =>
      db
        .select({name: indexInfo.name})
        .from(indexInfo)
        .where(eq(indexInfo.arg, indexName))
    );

    if (indexedColumns.length !== 1 || indexedColumns[0]?.name !== 'customerNumber') {
      throw new Error('Incorrect uniqueness index');
    }

    const triggers = yield* native(() =>
      db
        .select({sql: sqliteMaster.sql})
        .from(sqliteMaster)
        .where(
          and(
            eq(sqliteMaster.type, 'trigger'),
            eq(sqliteMaster.name, 'customers_revision')
          )
        )
    );

    const definition = triggers[0]?.sql?.replaceAll(/\s+/g, ' ').trim().toLowerCase();
    if (triggers.length !== 1 || definition !== revisionTrigger) {
      throw new Error('Missing revision trigger');
    }
  });
}

function recognizeCustomerNumber(db: AppDatabase, columns: CustomerColumn[]) {
  return Effect.gen(function* () {
    const table = yield* native(() =>
      db
        .select({sql: sqliteMaster.sql})
        .from(sqliteMaster)
        .where(and(eq(sqliteMaster.type, 'table'), eq(sqliteMaster.name, 'customers')))
        .get()
    );
    const sql = table?.sql;
    if (
      columns.find(column => column.name === 'customerNumber')?.notnull !== 1 ||
      !sql?.includes('customers_customer_number_valid') ||
      !sql.includes('9007199254740991') ||
      !sql
        .replaceAll(/\s/g, '')
        .toLowerCase()
        .includes(
          'typeof("customernumber")=\'integer\'and"customernumber"between1and9007199254740991'
        )
    ) {
      throw new Error('Missing customer number constraint');
    }
  });
}

function validatePickupColumn(columns: CustomerColumn[]) {
  const pickup = columns.find(column => column.name === 'hasPickup');
  if (pickup?.notnull !== 1 || String(pickup.dflt_value) !== '0') {
    throw new Error('Missing pickup default or constraint');
  }
}

function recognizedMigrations(names: string[]): boolean {
  return (
    names.length > 0 && names.every((name, index) => name === supportedMigrations[index])
  );
}

export function recognizeDatabase(db: AppDatabase): Effect.Effect<void, DatabaseFailure> {
  return Effect.gen(function* () {
    const migrations = yield* native(() =>
      db
        .select({name: migrationHistory.name})
        .from(migrationHistory)
        .orderBy(migrationHistory.id)
    );
    const names = migrations.map(row => row.name);

    if (!recognizedMigrations(names)) {
      throw new Error('Unsupported migration history');
    }

    const columns = yield* native(() =>
      db.select().from(tableInfo).where(eq(tableInfo.arg, 'customers'))
    );
    validateCustomerColumns(columns, names);

    if (names.includes(integrityMigration)) {
      yield* recognizeCustomerIntegrity(db, columns);
    }

    if (names.includes(numberMigration)) {
      yield* recognizeCustomerNumber(db, columns);
    }

    if (names.includes(pickupMigration)) {
      validatePickupColumn(columns);
    }

    const tables = yield* native(() =>
      db
        .select({name: sqliteMaster.name})
        .from(sqliteMaster)
        .where(eq(sqliteMaster.type, 'table'))
    );

    if (
      tables.some(
        ({name}) =>
          name !== 'customers' &&
          name !== '__drizzle_migrations' &&
          !name.startsWith('sqlite_') &&
          !name.startsWith('__turso_internal_')
      )
    ) {
      throw new Error('Unrelated tables');
    }
  }).pipe(
    Effect.catchCause(cause =>
      Cause.hasInterrupts(cause)
        ? Effect.failCause(cause)
        : Effect.fail(
            new DatabaseError(
              'UNSUPPORTED_DATABASE',
              'Select a recognized application database with a supported schema'
            )
          )
    )
  );
}

function writableFile(path: string): Effect.Effect<void, DatabaseFailure> {
  return Effect.gen(function* () {
    if (!isAbsolute(path)) {
      return yield* Effect.fail(
        new DatabaseError('VALIDATION', 'Database path must be absolute')
      );
    }

    const info = yield* native(() => stat(path));
    if (!info.isFile()) {
      return yield* Effect.fail(
        new DatabaseError('UNSUPPORTED_DATABASE', 'Database must be a regular file')
      );
    }

    if ((info.mode & 0o222) === 0) {
      return yield* Effect.fail(
        new DatabaseError('READ_ONLY', 'Open a writable database copy')
      );
    }

    yield* native(() => access(path, constants.R_OK | constants.W_OK)).pipe(
      Effect.flatMap(() => native(() => access(dirname(path), constants.W_OK))),
      Effect.mapError(
        () => new DatabaseError('READ_ONLY', 'Open a writable database copy')
      )
    );
  });
}

export function runMigrations(
  db: AppDatabase,
  {migrationsFolder}: {migrationsFolder: string}
): Effect.Effect<void, DatabaseFailure> {
  return Effect.gen(function* () {
    if (!isAbsolute(migrationsFolder)) {
      return yield* attempt(() => {
        throw new Error('migrationsFolder must be an absolute path');
      });
    }

    yield* native(() => migrate(db, {migrationsFolder}));
  });
}

export function openExistingDatabase(
  path: string,
  options: OpenDatabaseOptions & {migrationsFolder: string}
): Effect.Effect<DatabaseHandle, DatabaseFailure> {
  return Effect.gen(function* () {
    yield* writableFile(path);
    return yield* Effect.uninterruptibleMask(restore =>
      Effect.gen(function* () {
        const handle = yield* attempt(() => openDatabase(path, options));
        yield* restore(
          Effect.gen(function* () {
            yield* recognizeDatabase(handle.db);
            yield* runMigrations(handle.db, options);
            yield* transaction(
              handle.db,
              native(() =>
                handle.db
                  .update(customers)
                  .set({revision: customers.revision})
                  .where(inArray(customers.id, []))
              ),
              {behavior: 'immediate', rollbackResult: () => true}
            );
          })
        ).pipe(
          Effect.catchCause(cause =>
            native(async () => handle.close()).pipe(
              Effect.flatMap(() => Effect.failCause(cause))
            )
          )
        );
        return handle;
      })
    );
  });
}

export function createDatabase(
  path: string,
  options: OpenDatabaseOptions & {migrationsFolder: string}
): Effect.Effect<DatabaseHandle, DatabaseFailure> {
  return Effect.gen(function* () {
    if (!isAbsolute(path)) {
      return yield* Effect.fail(
        new DatabaseError('VALIDATION', 'Database path must be absolute')
      );
    }

    return yield* Effect.uninterruptibleMask(restore =>
      Effect.gen(function* () {
        const file = yield* native(() => open(path, 'wx'));
        let candidate: DatabaseHandle | undefined;

        const initialized = yield* Effect.exit(
          Effect.gen(function* () {
            yield* native(() => file.close());
            candidate = yield* attempt(() => openDatabase(path, options));
            yield* restore(runMigrations(candidate.db, options));
            return candidate;
          })
        );

        if (Exit.isSuccess(initialized)) {
          return initialized.value;
        }

        const handle = candidate;
        const closed = yield* Effect.exit(
          handle === undefined ? Effect.void : native(async () => handle.close())
        );
        const removed = yield* Effect.exit(native(() => unlink(path)));

        if (Exit.isFailure(closed)) {
          return yield* Effect.failCause(closed.cause);
        }

        if (Exit.isFailure(removed)) {
          return yield* Effect.failCause(removed.cause);
        }

        return yield* Effect.failCause(initialized.cause);
      })
    );
  });
}

export function backupDatabase(
  db: AppDatabase,
  destination: string
): Effect.Effect<void, DatabaseFailure> {
  return Effect.gen(function* () {
    if (!isAbsolute(destination)) {
      return yield* Effect.fail(
        new DatabaseError('VALIDATION', 'Backup path must be absolute')
      );
    }

    if (destination.includes('\0')) {
      return yield* Effect.fail(new DatabaseError('VALIDATION', 'Invalid backup path'));
    }

    // Turso requires a literal and keeps doubled apostrophes in single-quoted paths.
    yield* native(() => db.run(sql`VACUUM INTO ${sql.identifier(destination)}`));
  });
}
