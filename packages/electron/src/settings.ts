import {randomUUID} from 'node:crypto';
import {mkdir, readFile, rename, rm, writeFile} from 'node:fs/promises';
import {dirname, isAbsolute} from 'node:path';

import {Effect, Exit} from 'effect';

import {NativeFailure, originalCause, native, runBoundary} from './effectBoundary.js';
import {withTemporaryFileEffect} from './files.js';

export interface DatabaseSettings {
  read(): Promise<string | null>;
  write(path: string | null): Promise<void>;
  readEffect?(): Effect.Effect<string | null, NativeFailure>;
  writeEffect?(path: string | null): Effect.Effect<void, NativeFailure>;
}

function parseRememberedPath(json: string): string {
  const value: unknown = JSON.parse(json);
  if (
    typeof value !== 'object' ||
    value === null ||
    !('path' in value) ||
    typeof value.path !== 'string' ||
    !isAbsolute(value.path)
  ) {
    throw new Error('Remembered database settings are invalid');
  }

  return value.path;
}

export class FileDatabaseSettings implements DatabaseSettings {
  constructor(private readonly settingsPath: string) {}

  read(): Promise<string | null> {
    return runBoundary(this.readEffect());
  }
  write(path: string | null): Promise<void> {
    return runBoundary(this.writeEffect(path));
  }

  readEffect(): Effect.Effect<string | null, NativeFailure> {
    return Effect.gen({self: this}, function* () {
      const read = yield* Effect.exit(native(() => readFile(this.settingsPath, 'utf8')));
      if (Exit.isFailure(read)) {
        const error = originalCause(read.cause);
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
          return null;
        }

        return yield* Effect.failCause(read.cause);
      }

      return parseRememberedPath(read.value);
    });
  }

  writeEffect(path: string | null): Effect.Effect<void, NativeFailure> {
    if (path === null) {
      return native(() => rm(this.settingsPath, {force: true}));
    }

    return Effect.gen({self: this}, function* () {
      yield* native(() => mkdir(dirname(this.settingsPath), {recursive: true}));
      const temporary = `${this.settingsPath}.${randomUUID()}.tmp`;
      yield* withTemporaryFileEffect(temporary, pathToWrite =>
        Effect.gen({self: this}, function* () {
          yield* native(() =>
            writeFile(pathToWrite, JSON.stringify({path}), {flag: 'wx', mode: 0o600})
          );
          yield* native(() => rename(pathToWrite, this.settingsPath));
        })
      );
    }).pipe(Effect.uninterruptible);
  }
}
