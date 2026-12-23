import {randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {chmod, copyFile, lstat, rm, stat, writeFile} from 'node:fs/promises';
import {basename, dirname, join} from 'node:path';

import type {CustomerData} from '@shop-things/db';
import {Effect, Exit} from 'effect';

import {NativeFailure, native, originalCause} from './effectBoundary.js';

export const legacyCustomerFields = [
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
] as const;

export const customerFields = [...legacyCustomerFields, 'hasPickup'] as const;

export function writeCustomerCsvEffect(
  destination: string,
  records: CustomerData[]
): Effect.Effect<void, NativeFailure> {
  return Effect.gen(function* () {
    function cell(value: string | number | boolean | null) {
      return `"${String(value ?? '').replaceAll('"', '""')}"`;
    }

    const text =
      [
        customerFields.map(cell).join(','),
        ...records.map(record =>
          customerFields.map(field => cell(record[field])).join(',')
        ),
      ].join('\r\n') + '\r\n';

    const temporary = temporaryPath(destination);
    yield* withTemporaryFileEffect(temporary, path =>
      Effect.gen(function* () {
        yield* native(() => writeFile(path, text, {flag: 'wx', mode: 0o600}));
        yield* native(() => copyFile(path, destination, constants.COPYFILE_EXCL));
      })
    );
  }).pipe(Effect.uninterruptible);
}

export function withTemporaryFileEffect(
  temporary: string,
  work: (path: string) => Effect.Effect<void, NativeFailure>
): Effect.Effect<void, NativeFailure> {
  return Effect.gen(function* () {
    const written = yield* Effect.exit(Effect.suspend(() => work(temporary)));
    yield* native(() => rm(temporary, {force: true}));
    if (Exit.isFailure(written)) {
      return yield* Effect.failCause(written.cause);
    }
  }).pipe(Effect.uninterruptible);
}

export function temporaryPath(destination: string): string {
  return join(dirname(destination), `.${basename(destination)}.${randomUUID()}.tmp`);
}

export function removeDatabaseFileEffect(
  path: string
): Effect.Effect<void, NativeFailure> {
  return Effect.gen(function* () {
    for (const suffix of ['', '-wal', '-shm']) {
      yield* native(() => rm(path + suffix, {force: true}));
    }
  });
}

async function requireMissingFile(path: string) {
  try {
    await lstat(path);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return;
    }

    throw error;
  }

  throw Object.assign(new Error('Destination already exists'), {code: 'EEXIST'});
}

export function copyBackupEffect(
  source: string,
  destination: string
): Effect.Effect<void, NativeFailure> {
  return Effect.gen(function* () {
    if (!(yield* native(() => stat(source))).isFile()) {
      throw new Error('The backup must be a file');
    }

    // Opening a copy next to an unrelated journal can replay or remove that journal.
    yield* native(() => requireMissingFile(destination + '-wal'));
    yield* native(() => requireMissingFile(destination + '-shm'));
    yield* native(() => copyFile(source, destination, constants.COPYFILE_EXCL));
    const copied = yield* Effect.exit(
      Effect.gen(function* () {
        yield* native(() => chmod(destination, 0o600));
        const journal = yield* Effect.exit(
          native(() =>
            copyFile(source + '-wal', destination + '-wal', constants.COPYFILE_EXCL)
          )
        );
        if (Exit.isFailure(journal)) {
          const error = originalCause(journal.cause);
          if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
            return yield* Effect.failCause(journal.cause);
          }
        }
      })
    );
    if (Exit.isFailure(copied)) {
      // A failed exclusive journal copy never gives us ownership of the other file.
      yield* native(() => rm(destination, {force: true}));
      return yield* Effect.failCause(copied.cause);
    }
  }).pipe(Effect.uninterruptible);
}
