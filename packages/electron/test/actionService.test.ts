import {chmod, readFile} from 'node:fs/promises';
import {join} from 'node:path';

import type {DraftRequest, DraftResolution} from '@shop-things/contract';
import {createDatabase, openDatabase} from '@shop-things/db';
import {expect, test} from 'vitest';

import {ActionService, databaseOperations} from '../src/actionService.js';
import {DraftCoordinator} from '../src/draftCoordinator.js';
import {
  createDatabaseWithCloseObserver,
  fixture,
  migrationsFolder,
  success,
  values,
} from './backendFixture.js';

test('remembered missing file recovery never creates a replacement and Retry recovers', async () => {
  const f = await fixture();
  try {
    const remembered = join(f.directory, 'missing.db');
    await f.settings.write(remembered);
    await f.service.start();
    expect(f.service.status()).toMatchObject({
      available: false,
      selectedPath: remembered,
      session: null,
      recoveryError: {code: 'DATABASE_UNAVAILABLE'},
    });
    await expect(readFile(remembered)).rejects.toMatchObject({code: 'ENOENT'});
    const initialized = await createDatabase(remembered, {migrationsFolder});
    await initialized.close();
    const recovered = success(await f.service.handlers['database.retry']());
    expect(recovered.available).toBe(true);
    expect(recovered.version).toBe(2);
    expect(recovered.recoveryError).toBeUndefined();
  } finally {
    await f.cleanup();
  }
});

test('cancelled selection, unsupported/read-only candidates and failed persistence keep state safe', async () => {
  const f = await fixture();
  try {
    f.choices.create = null;
    expect(await f.service.handlers['database.create']()).toEqual({status: 'cancelled'});
    const invalid = join(f.directory, 'unrelated.db');
    const handle = openDatabase(invalid);
    await handle.db.run('create table unrelated(id integer)');
    await handle.close();
    f.choices.open = invalid;
    expect(await f.service.handlers['database.open']()).toMatchObject({
      status: 'error',
      error: {code: 'DATABASE_UNAVAILABLE'},
    });
    const valid = join(f.directory, 'valid.db');
    const recognized = await createDatabase(valid, {migrationsFolder});
    await recognized.close();
    await chmod(valid, 0o444);
    f.choices.open = valid;
    expect(await f.service.handlers['database.open']()).toMatchObject({
      status: 'error',
      error: {message: expect.stringContaining('writable')},
    });
    await chmod(valid, 0o600);
    let candidateClosed = false;
    const failing = new ActionService({
      ...f.options,
      settings: {
        read: async () => null,
        write: async () => {
          throw new Error('secret settings path');
        },
      },
      database: {
        ...databaseOperations,
        openExistingDatabase: async (...args) => {
          const candidate = await databaseOperations.openExistingDatabase(...args);
          return {
            ...candidate,
            close: () => {
              candidateClosed = true;
              return candidate.close();
            },
          };
        },
      },
    });
    expect(await failing.handlers['database.open']()).toMatchObject({
      status: 'error',
      error: {code: 'DATABASE_UNAVAILABLE'},
    });
    expect(candidateClosed).toBe(true);
    expect(failing.status().available).toBe(false);
    await failing.closeUnprotected();
    expect(await f.settings.read()).toBeNull();
  } finally {
    await f.cleanup();
  }
});

test('exact customer number lookup excludes name matches and checks the session', async () => {
  const f = await fixture();
  try {
    const handlers = f.service.handlers;
    const session = success(await handlers['database.create']()).session!;
    const named = success(
      await handlers['customers.create']({
        session,
        values: {...values, firstName: 'Studio 29'},
      })
    );
    const target = success(await handlers['customers.create']({session, values}));
    const list = handlers['customers.list'];
    expect(success(await list({session, query: '2'}))).toEqual([named, target]);
    const lookup = {session, query: '2', exactNumber: true};
    expect(success(await list(lookup))).toEqual([target]);
    expect(success(await list({...lookup, query: '29'}))).toEqual([]);
    expect(await list({...lookup, session: 'obsolete'})).toMatchObject({
      status: 'error',
      error: {code: 'STALE_SESSION'},
    });
  } finally {
    await f.cleanup();
  }
});

test('one operation is admitted while status bypasses the gate and internal errors stay safe', async () => {
  const f = await fixture();
  const {promise: pending, resolve: release} = Promise.withResolvers<void>();
  const {promise: started, resolve: reached} = Promise.withResolvers<void>();
  const service = new ActionService({
    ...f.options,
    database: {
      ...databaseOperations,
      listCustomers: async (...args) => {
        reached();
        await pending;
        return databaseOperations.listCustomers(...args);
      },
      createCustomer: async () => {
        throw new Error('native secret stack');
      },
    },
  });
  try {
    const state = success(await service.handlers['database.create']());
    const call = service.handlers['customers.list']({session: state.session!, query: ''});
    await started;
    expect(
      await service.handlers['customers.create']({session: state.session!, values})
    ).toMatchObject({status: 'error', error: {code: 'BUSY'}});
    expect(success(await service.handlers['database.status']())).toEqual(state);
    release();
    expect(success(await call)).toEqual([]);
    expect(
      await service.handlers['customers.create']({session: state.session!, values})
    ).toEqual({
      status: 'error',
      error: {
        code: 'INTERNAL',
        message:
          'The operation failed. Check the file and folder permissions, then try again.',
      },
    });
  } finally {
    release();
    await service.closeUnprotected();
    await f.cleanup();
  }
});

test('closeUnprotectedWhenIdle waits for admitted work and closes once without renderer coordination', async () => {
  const f = await fixture();
  let closed = 0;
  const {promise: pending, resolve: release} = Promise.withResolvers<void>();
  const {promise: entered, resolve: reached} = Promise.withResolvers<void>();
  const service = new ActionService({
    ...f.options,
    database: {
      ...databaseOperations,
      createDatabase: createDatabaseWithCloseObserver(() => {
        closed++;
      }),
      listCustomers: async (...args) => {
        reached();
        await pending;
        return databaseOperations.listCustomers(...args);
      },
    },
  });
  try {
    const state = success(await service.handlers['database.create']());
    const read = service.handlers['customers.list']({session: state.session!, query: ''});
    await entered;
    const closing = service.closeUnprotectedWhenIdle();
    expect(service.closeUnprotectedWhenIdle()).toBe(closing);
    expect(closed).toBe(0);
    expect(
      await service.handlers['customers.create']({session: state.session!, values})
    ).toMatchObject({error: {code: 'BUSY'}});
    release();
    expect(success(await read)).toEqual([]);
    await closing;
    expect(closed).toBe(1);
    expect(service.status()).toMatchObject({
      available: false,
      version: state.version + 1,
    });
  } finally {
    release();
    await service.closeUnprotectedWhenIdle();
    await f.cleanup();
  }
});

test.each([
  {kind: 'close', held: 'preparation'},
  {kind: 'close', held: 'confirmation'},
  {kind: 'reload', held: 'preparation'},
  {kind: 'reload', held: 'confirmation'},
] as const)(
  'unprotected close refuses protected $kind during $held and Stay preserves the database and draft',
  async ({kind, held}) => {
    const drafts = new DraftCoordinator();
    const preparation = Promise.withResolvers<DraftRequest>();
    const confirmation = Promise.withResolvers<void>();
    const stay = Promise.withResolvers<boolean>();
    const resolutions: DraftResolution[] = [];
    let holdPreparation = false;
    let dirty = false;
    let draft = '';
    let frozen = false;
    let closed = 0;
    let reloads = 0;
    const participant = {
      documentId: 'document',
      prepare(request: DraftRequest) {
        frozen = true;
        if (holdPreparation) {
          preparation.resolve(request);
        } else {
          drafts.reply(participant, {...request, hasUnsavedDraft: dirty});
        }
      },
      resolve(resolution: DraftResolution) {
        resolutions.push(resolution);
        frozen = false;
        if (resolution.outcome === 'committed') {
          draft = '';
        }
      },
    };
    const unregister = drafts.register(participant);
    const f = await fixture();
    const service = new ActionService({
      ...f.options,
      drafts,
      dialogs: {
        ...f.options.dialogs,
        confirmDiscard: async () => {
          confirmation.resolve();
          return stay.promise;
        },
      },
      database: {
        ...databaseOperations,
        createDatabase: createDatabaseWithCloseObserver(() => {
          closed++;
        }),
      },
    });
    let protectedRequest: Promise<unknown> | undefined;
    let request: DraftRequest | undefined;
    try {
      const state = success(await service.handlers['database.create']());
      resolutions.length = 0;
      dirty = true;
      draft = 'unsaved';
      holdPreparation = held === 'preparation';
      protectedRequest =
        kind === 'close'
          ? service.requestClose()
          : service.requestReload(() => {
              reloads++;
            });
      if (held === 'preparation') {
        request = await preparation.promise;
      } else {
        await confirmation.promise;
      }

      await expect(service.closeUnprotectedWhenIdle()).rejects.toMatchObject({
        code: 'BUSY',
      });
      expect(closed).toBe(0);
      expect(service.status()).toEqual(state);
      expect({draft, frozen, resolutions}).toEqual({
        draft: 'unsaved',
        frozen: true,
        resolutions: [],
      });
      expect(
        await service.handlers['customers.create']({session: state.session!, values})
      ).toMatchObject({status: 'error', error: {code: 'BUSY'}});

      holdPreparation = false;
      if (request) {
        drafts.reply(participant, {...request, hasUnsavedDraft: true});
      }

      stay.resolve(false);
      expect(await protectedRequest).toEqual({status: 'cancelled'});
      expect({draft, frozen, closed, reloads}).toEqual({
        draft: 'unsaved',
        frozen: false,
        closed: 0,
        reloads: 0,
      });
      expect(resolutions).toEqual([
        {requestId: expect.any(String), documentId: 'document', outcome: 'aborted'},
      ]);
      expect(service.status()).toEqual(state);
      expect(
        success(
          await service.handlers['customers.create']({session: state.session!, values})
        ).customer.firstName
      ).toBe('Anne');
      expect(await service.requestReload(() => {})).toEqual({status: 'cancelled'});
      expect(resolutions.map(resolution => resolution.outcome)).toEqual([
        'aborted',
        'aborted',
      ]);
      expect(draft).toBe('unsaved');
    } finally {
      holdPreparation = false;
      if (request) {
        drafts.reply(participant, {...request, hasUnsavedDraft: true});
      }

      stay.resolve(false);
      await protectedRequest;
      await service.closeUnprotected();
      unregister();
      await f.cleanup();
    }
  }
);
