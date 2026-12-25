import {Toast} from '@base-ui/react/toast';
import type {DatabaseState, DraftProtection} from '@shop-things/contract';
import {isCancelledError} from '@tanstack/react-query';
import {expect, test, vi} from 'vitest';

import {createApplication} from './controller';
import {customerKeys, customerListOptions, deleteCustomerOptions} from './customers';
import createPreviewClient from './preview';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return {promise, resolve};
}

function fixture() {
  const client = createPreviewClient();
  const first: DatabaseState = {
    available: true,
    selectedPath: '/customers.sqlite',
    session: 'one',
    version: 1,
  };
  let database = first;
  let notify: (state: DatabaseState) => void = ignoreState;

  function ignoreState() {}

  let protection: DraftProtection | null = null;
  let subscriptions = 0;
  client.database.status = async () => ({status: 'success', value: database});
  client.database.onStateChanged = listener => {
    subscriptions++;
    notify = listener;
    return () => {
      subscriptions--;
    };
  };

  client.drafts.registerProtection = participant => {
    protection = participant;
    return () => {
      protection = null;
    };
  };

  const toastManager = Toast.createToastManager();
  const application = createApplication('http://localhost', true, {client, toastManager});
  return {
    application,
    toastManager,
    client,
    first,
    getProtection: () => protection!,
    subscriptions: () => subscriptions,
    emit(next: DatabaseState) {
      database = next;
      notify(next);
    },
  };
}

test('approved navigation admits only reads and revokes admission when navigation fails', async () => {
  const f = fixture();
  await f.application.start();
  f.client.drafts.confirmDiscard = async () => ({
    status: 'success',
    value: {approved: true},
  });
  f.application.protection.registerEditor({
    values: () => ({name: 'Draft'}),
    baseline: () => ({name: ''}),
    reset() {},
  });
  const target = '/customers{}';
  expect(f.application.protection.navigationReadToken(target)).toBeUndefined();
  expect(await f.application.protection.blockNavigation(target)).toBe(false);
  const token = f.application.protection.navigationReadToken(target)!;
  expect(f.application.protection.navigationReadToken('/customers/1{}')).toBeUndefined();
  const scope = {navigationReadToken: token};
  let dispatched = 0;
  async function read() {
    dispatched++;
    return {status: 'success'} as const;
  }

  expect(await f.application.read('one', read)).toMatchObject({
    status: 'error',
    error: {code: 'BUSY'},
  });
  expect(await f.application.request('one', read, scope)).toMatchObject({
    status: 'error',
    error: {code: 'BUSY'},
  });
  expect(dispatched).toBe(0);
  expect(await f.application.read('one', read, scope)).toEqual({status: 'success'});
  expect(dispatched).toBe(1);
  const held = deferred<void>();
  const pending = f.application.read(
    'one',
    async () => {
      await held.promise;
      return {status: 'success'};
    },
    scope
  );
  await Promise.resolve();
  f.application.protection.navigationResolved(target, false);
  held.resolve();
  expect(await pending).toEqual({status: 'obsolete'});
  expect(f.application.protection.isNavigationReadCurrent(token)).toBe(false);
  expect(f.application.protection.isDirty()).toBe(true);
});

test('accepts notification before delayed status and cleans up stable ownership', async () => {
  const f = fixture();
  const status = deferred<Awaited<ReturnType<typeof f.client.database.status>>>();
  f.client.database.status = () => status.promise;
  const starting = f.application.start();
  expect(f.subscriptions()).toBe(1);
  f.emit({...f.first, session: 'two', version: 2});
  status.resolve({status: 'success', value: f.first});
  await starting;
  expect(f.application.getState().database?.session).toBe('two');
  const captured = f.application.captureSession('two');
  f.application.dispose();
  expect(captured.isCurrent()).toBe(false);
  expect(
    (await f.application.request('two', async () => ({status: 'success'}))).status
  ).toBe('error');
  expect(f.subscriptions()).toBe(0);
  f.emit({...f.first, session: 'three', version: 3});
  expect(f.application.getState().database?.session).toBe('two');
});

test('new same-path session clears old cache and emits once only after matching committed resolution', async () => {
  const f = fixture();
  const resets: string[] = [];
  f.application.onSessionChanged(database => {
    resets.push(database.session!);
  });
  await f.application.start();
  expect(resets).toEqual([]); // startup does not replace a nested route
  f.application.queryClient.setQueryData(customerKeys.list('one', ''), []);
  const request = {requestId: 'switch', documentId: 'document'};
  await f.getProtection().prepare(request);
  f.emit({...f.first, session: 'two', version: 2});
  expect(f.application.queryClient.getQueryData(customerKeys.list('one', ''))).toEqual(
    []
  );
  expect(resets).toEqual([]);
  f.getProtection().resolve({...request, requestId: 'obsolete', outcome: 'committed'});
  expect(resets).toEqual([]);
  f.getProtection().resolve({...request, outcome: 'committed'});
  f.emit({...f.first, session: 'two', version: 2});
  expect(resets).toEqual(['two']);
  expect(
    f.application.queryClient.getQueryData(customerKeys.list('one', ''))
  ).toBeUndefined();
  f.emit({
    available: false,
    selectedPath: f.first.selectedPath,
    session: null,
    version: 3,
  });
  expect(resets).toEqual(['two']);
});

test('session replacement waits for the file action to settle before admitting route reads', async () => {
  const f = fixture();
  await f.application.start();
  const admitted = deferred<void>();
  const release = deferred<void>();
  const next = {...f.first, session: 'two', version: 2};
  f.client.database.open = async () => {
    const request = {requestId: 'open', documentId: 'document'};
    await f.getProtection().prepare(request);
    f.emit(next);
    f.getProtection().resolve({...request, outcome: 'committed'});
    admitted.resolve();
    await release.promise;
    return {status: 'success', value: next};
  };

  const reads: Promise<unknown>[] = [];
  f.application.onSessionChanged(database => {
    reads.push(f.application.read(database.session!, async () => ({status: 'success'})));
  });
  const opening = f.application.fileAction('open');
  await admitted.promise;
  try {
    expect(reads).toHaveLength(0);
  } finally {
    release.resolve();
  }

  await opening;
  expect(reads).toHaveLength(1);
  expect(await reads[0]).toEqual({status: 'success'});
});

test('coalesces queued searches, serializes dispatch and drops prior-session success or failure', async () => {
  const f = fixture();
  await f.application.start();
  const pending = deferred<{status: 'success'; value: number}>();
  const dispatched = deferred<void>();
  const first = f.application.request('one', async () => {
    dispatched.resolve();
    return pending.promise;
  });
  await dispatched.promise;
  const calls: string[] = [];
  const oldSearch = f.application.request(
    'one',
    async () => {
      calls.push('old');
      return {status: 'success', value: []};
    },
    {coalesceKey: 'list'}
  );
  const newSearch = f.application.request(
    'one',
    async () => {
      calls.push('new');
      return {status: 'success', value: []};
    },
    {coalesceKey: 'list'}
  );
  expect(calls).toEqual([]);
  pending.resolve({status: 'success', value: 1});
  expect((await first).status).toBe('success');
  expect((await oldSearch).status).toBe('obsolete');
  expect((await newSearch).status).toBe('success');
  expect(calls).toEqual(['new']);
  for (const outcome of [
    {status: 'success', value: 2},
    {status: 'error', error: {code: 'BUSY', message: 'Busy'}},
  ]) {
    const late = deferred<typeof outcome>();
    const started = deferred<void>();
    const result = f.application.request(
      f.application.getState().database!.session!,
      async () => {
        started.resolve();
        return late.promise;
      }
    );
    await started.promise;
    const current = f.application.getState().database!;
    f.emit({
      ...current,
      session: `${current.session}-next`,
      version: current.version + 1,
    });
    late.resolve(outcome);
    expect((await result).status).toBe('obsolete');
  }
});

test('superseded in-flight query cannot cache and rejected BUSY is not retried', async () => {
  const f = fixture();
  await f.application.start();
  const late = deferred<Awaited<ReturnType<typeof f.client.customers.list>>>();
  const started = deferred<void>();
  let relevant = true;
  let calls = 0;
  f.client.customers.list = () => {
    calls++;
    started.resolve();
    return late.promise;
  };

  const result = f.application.queryClient
    .fetchQuery(
      customerListOptions(f.application, 'one', 'old', {isRelevant: () => relevant})
    )
    .catch(error => error);
  await started.promise;
  relevant = false;
  late.resolve({status: 'success', value: []});
  await result;
  expect(
    f.application.queryClient.getQueryData(customerKeys.list('one', 'old'))
  ).toBeUndefined();
  f.client.customers.list = async () => {
    calls++;
    return {status: 'error', error: {code: 'BUSY', message: 'Wait and retry.'}};
  };

  await expect(
    f.application.queryClient.fetchQuery(
      customerListOptions(f.application, 'one', 'busy')
    )
  ).rejects.toThrow('Wait and retry.');
  expect(calls).toBe(2);
});

test('gates transition immediately while admitted save settles and preserves failed or cancelled switches', async () => {
  const f = fixture();
  await f.application.start();
  const save = deferred<{status: 'success'; value: string}>();
  const admitted = deferred<void>();
  const saving = f.application.request('one', async () => {
    admitted.resolve();
    return save.promise;
  });
  await admitted.promise;
  let opened = false;
  f.client.database.open = async () => {
    opened = true;
    return {status: 'cancelled'};
  };

  const opening = f.application.transition('open');
  expect(f.application.getState().pendingTransition).toBe(true);
  expect(
    (await f.application.request('one', async () => ({status: 'success'}))).status
  ).toBe('error');
  expect(opened).toBe(false);
  save.resolve({status: 'success', value: 'saved'});
  expect((await saving).status).toBe('success');
  expect((await opening).status).toBe('cancelled');
  expect(f.application.getState().pendingTransition).toBe(false);
  expect(f.application.getState().database?.session).toBe('one');
  f.client.database.open = async () => ({
    status: 'error',
    error: {code: 'INTERNAL', message: 'Failed'},
  });
  expect((await f.application.transition('open')).status).toBe('error');
  expect(f.application.getState().database?.session).toBe('one');
});

test('reconciles unavailable errors without retrying writes or resetting retained editor state', async () => {
  const f = fixture();
  await f.application.start();
  let resets = 0;
  let calls = 0;
  f.application.onSessionChanged(() => {
    resets++;
  });
  f.client.database.status = async () => ({
    status: 'success',
    value: {
      available: false,
      selectedPath: f.first.selectedPath,
      session: null,
      version: 2,
    },
  });
  const result = await f.application.request('one', async () => {
    calls++;
    return {
      status: 'error',
      error: {code: 'DATABASE_UNAVAILABLE', message: 'Unavailable'},
    };
  });
  expect(result.status).toBe('obsolete');
  expect(f.application.getState().database?.available).toBe(false);
  expect(f.application.getState().reconciling).toBe(false);
  expect(calls).toBe(1);
  expect(resets).toBe(0);
});

test('QueryClient mutations retain backend failure state and cancel obsolete completion without success', async () => {
  const f = fixture();
  await f.application.start();
  const reference = {session: 'one', id: 1, revision: 'original'};
  let calls = 0;
  f.client.customers.delete = async () => {
    calls++;
    return {
      status: 'error',
      error: {code: 'STALE_REVISION', message: 'Saved customer changed'},
    };
  };

  const failed = f.application.queryClient
    .getMutationCache()
    .build(f.application.queryClient, deleteCustomerOptions(f.application));
  await expect(failed.execute(reference)).rejects.toThrow('Saved customer changed');
  expect(failed.state.status).toBe('error');
  expect(calls).toBe(1);
  const late = deferred<Awaited<ReturnType<typeof f.client.customers.delete>>>();
  const started = deferred<void>();
  f.client.customers.delete = () => {
    started.resolve();
    return late.promise;
  };

  let success = false;
  const mutation = f.application.queryClient
    .getMutationCache()
    .build(f.application.queryClient, {
      ...deleteCustomerOptions(f.application),
      onSuccess: () => {
        success = true;
      },
    });
  const result = mutation.execute(reference).catch(error => error);
  await started.promise;
  f.emit({...f.first, session: 'two', version: 2});
  late.resolve({status: 'success', value: {deleted: true}});
  expect(isCancelledError(await result)).toBe(true);
  expect(success).toBe(false);
});

test('failed status reconciliation keeps customer requests gated until explicit successful recovery', async () => {
  const f = fixture();
  await f.application.start();
  f.client.database.status = async () => ({
    status: 'error',
    error: {code: 'INTERNAL', message: 'Status failed'},
  });
  const stale = deferred<{
    status: 'error';
    error: {code: 'STALE_SESSION'; message: string};
  }>();
  const started = deferred<void>();
  const firstRequest = f.application.request('one', async () => {
    started.resolve();
    return stale.promise;
  });
  await started.promise;
  let queuedDispatched = false;
  const queued = f.application.request('one', async () => {
    queuedDispatched = true;
    return {status: 'success'};
  });
  stale.resolve({
    status: 'error',
    error: {code: 'STALE_SESSION', message: 'Session changed'},
  });
  await firstRequest;
  expect((await queued).status).toBe('error');
  expect(queuedDispatched).toBe(false);
  expect(f.application.getState().reconciling).toBe(false);
  expect(f.application.getState().recoveryRequired).toBe(true);
  let dispatched = false;
  const blocked = await f.application.request('one', async () => {
    dispatched = true;
    return {status: 'success'};
  });
  expect(blocked.status).toBe('error');
  expect(dispatched).toBe(false);
  f.client.database.status = async () => ({status: 'success', value: f.first});
  await f.application.reconcile();
  expect(f.application.getState().recoveryRequired).toBe(false);
  expect(
    (await f.application.request('one', async () => ({status: 'success'}))).status
  ).toBe('success');
});

test('protected customer replacement permits only its coordinated get and suppresses old-session adoption', async () => {
  const f = fixture();
  await f.application.start();
  const preview = createPreviewClient();
  const previewState = await preview.database.status();
  if (previewState.status !== 'success') {
    throw new Error('Fixture state failed');
  }

  const created = await preview.customers.create({
    session: previewState.value.session!,
    values: {
      firstName: 'Saved',
      lastName: '',
      address: '',
      city: '',
      province: '',
      postalCode: '',
      phone: '',
      email: '',
      stock: 0,
      balance: '0.00',
      previousBalance: '0.00',
      donate: false,
      hasPickup: false,
      comments: '',
    },
  });
  if (created.status !== 'success') {
    throw new Error('Fixture create failed');
  }

  const read = deferred<Awaited<ReturnType<typeof f.client.customers.get>>>();
  const started = deferred<void>();
  f.client.customers.get = () => {
    started.resolve();
    return read.promise;
  };

  const remove = vi.spyOn(f.client.customers, 'delete');
  let draft = 'Draft';
  f.application.protection.registerEditor({
    values: () => ({name: draft}),
    baseline: () => ({name: 'Saved'}),
    reset: () => {
      draft = 'Reset';
    },
  });
  f.client.drafts.confirmDiscard = async () => ({
    status: 'success',
    value: {approved: true},
  });
  let adopted = false;
  const replacement = f.application.reloadCustomer(
    {session: 'one', id: created.value.customer.id},
    () => {
      adopted = true;
    }
  );
  await started.promise;
  expect(f.application.protection.getState().frozen).toBe(true);
  expect(
    await f.application.request('one', client =>
      client.customers.delete({reference: created.value.reference})
    )
  ).toMatchObject({status: 'error', error: {code: 'BUSY'}});
  expect(remove).not.toHaveBeenCalled();
  f.emit({...f.first, version: 2, session: 'two'});
  read.resolve({status: 'success', value: created.value});
  await expect(replacement).rejects.toSatisfy(isCancelledError);
  expect(adopted).toBe(false);
  expect(draft).toBe('Draft');
  expect(f.application.protection.getState().frozen).toBe(false);
  f.application.dispose();
});

test('saved file operations gate customer dispatch and retain session while their held result settles', async () => {
  const client = createPreviewClient();
  const held = deferred<{status: 'success'; value: {path: string}}>();
  const toastManager = Toast.createToastManager();
  const notify = vi.spyOn(toastManager, 'add');
  client.database.backup = () => held.promise;
  const application = createApplication('http://localhost/?preview=true', false, {
    client,
    toastManager,
  });
  await application.start();
  const before = application.getState().database;
  if (!before?.session) {
    throw new Error('Missing session');
  }

  const saving = application.fileAction('backup');
  expect(application.getState().pendingFile).toBe('backup');
  const read = await application.request(before.session, client =>
    client.customers.list({session: before.session!, query: ''})
  );
  expect(read).toMatchObject({status: 'error', error: {code: 'BUSY'}});
  held.resolve({status: 'success', value: {path: 'Preview: backup.sqlite'}});
  await saving;
  expect(application.getState().database).toEqual(before);
  expect(application.getState().pendingFile).toBeNull();
  expect(notify).toHaveBeenCalledExactlyOnceWith({
    id: 'database-feedback',
    type: 'success',
    priority: 'low',
    timeout: 5000,
    title: 'Backup saved. Preview: backup.sqlite',
  });
  application.dispose();
});

test.each(['commit', 'prepare'] as const)(
  'queued import %s cannot dispatch after restarting with the same session',
  async operation => {
    const f = fixture();
    await f.application.start();
    const started = deferred<void>();
    const release = deferred<void>();
    const first = f.application.request('one', async () => {
      started.resolve();
      await release.promise;
      return {status: 'success'};
    });
    await started.promise;
    const dispatch = vi.spyOn(f.client.imports, operation);
    const queued =
      operation === 'commit'
        ? f.application.commitImport('one', 'review')
        : f.application.prepareImport();
    expect(f.application.getState().pendingFile).toBe(
      operation === 'commit' ? 'importSaving' : 'import'
    );
    f.application.dispose();
    await f.application.start();
    release.resolve();
    await first;
    expect(await queued).toEqual({status: 'obsolete'});
    expect(dispatch).not.toHaveBeenCalled();
    expect(f.application.getState().pendingFile).toBeNull();
    f.application.dispose();
  }
);

test.each(['STALE_SESSION', 'DATABASE_UNAVAILABLE'] as const)(
  'import preparation reconciles %s and blocks reopening while recovery is required',
  async code => {
    const f = fixture();
    await f.application.start();
    const failure = {status: 'error' as const, error: {code, message: 'Unavailable'}};
    const prepare = vi.spyOn(f.client.imports, 'prepare').mockResolvedValue(failure);
    const status = vi.spyOn(f.client.database, 'status').mockResolvedValue({
      status: 'error',
      error: {code: 'INTERNAL', message: 'Status failed'},
    });
    expect(await f.application.prepareImport()).toEqual(failure);
    expect(status).toHaveBeenCalledTimes(1);
    expect(f.application.getState().recoveryRequired).toBe(true);
    expect(await f.application.prepareImport()).toMatchObject({
      status: 'error',
      error: {code: 'DATABASE_UNAVAILABLE'},
    });
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(f.application.getState().pendingFile).toBeNull();
    f.application.dispose();
  }
);

test.each(['backup', 'export', 'import', 'prepare'] as const)(
  '%s failures cannot paint a replacement session accepted during reconciliation',
  async operation => {
    const f = fixture();
    const notify = vi.spyOn(f.toastManager, 'add');
    await f.application.start();
    const status = deferred<Awaited<ReturnType<typeof f.client.database.status>>>();
    const reconciling = deferred<void>();
    f.client.database.status = () => {
      reconciling.resolve();
      return status.promise;
    };

    async function failure() {
      return {
        status: 'error' as const,
        error: {code: 'STALE_SESSION' as const, message: 'Old file operation failure'},
      };
    }

    f.client.database.backup = failure;
    f.client.exports.csv = failure;
    f.client.imports.commit = failure;
    f.client.imports.prepare = failure;
    const pending =
      operation === 'import'
        ? f.application.commitImport('one', 'review')
        : operation === 'prepare'
          ? f.application.prepareImport()
          : f.application.fileAction(operation);
    await reconciling.promise;
    f.emit({...f.first, session: 'two', version: 2});
    status.resolve({status: 'success', value: {...f.first, session: 'two', version: 2}});
    const result = await pending;
    expect(f.application.getState().database?.session).toBe('two');
    const isImport = operation === 'import' || operation === 'prepare';
    expect(result).toEqual(isImport ? {status: 'obsolete'} : undefined);
    expect(notify).not.toHaveBeenCalled();
    expect(f.application.getState().pendingFile).toBeNull();
    f.application.dispose();
  }
);

test('a rejected request preserves the original failure and releases the renderer permit', async () => {
  const f = fixture();
  await f.application.start();
  const failure = new Error('Native transport failed');
  const release = deferred<void>();
  const started = deferred<void>();
  let calls = 0;
  const first = f.application.request('one', async () => {
    calls++;
    started.resolve();
    await release.promise;
    throw failure;
  });
  const rejected = first.catch(error => error);
  await started.promise;
  const second = f.application.request('one', async () => {
    calls++;
    return {status: 'success', value: 'next'};
  });
  release.resolve();
  expect(await rejected).toBe(failure);
  expect(await second).toEqual({status: 'success', value: 'next'});
  expect(calls).toBe(2);
  f.application.dispose();
});

test('disposal drains a sent write, drops queued reads and releases subscriptions before restart', async () => {
  const f = fixture();
  await f.application.start();
  const started = deferred<void>();
  const release = deferred<void>();
  let committed = false;
  const write = f.application.request('one', async () => {
    started.resolve();
    await release.promise;
    committed = true;
    return {status: 'success'};
  });
  await started.promise;
  let queuedCalls = 0;
  const oldRead = f.application.read('one', async () => {
    queuedCalls++;
    return {status: 'success'};
  });
  f.application.dispose();
  expect(f.subscriptions()).toBe(0);
  expect(f.getProtection()).toBeNull();
  await f.application.start();
  expect(f.subscriptions()).toBe(1);
  const currentRead = f.application.read('one', async () => {
    queuedCalls++;
    return {status: 'success', value: 'current'};
  });
  expect(committed).toBe(false);
  expect(queuedCalls).toBe(0);
  release.resolve();
  expect(await write).toEqual({status: 'obsolete'});
  expect(committed).toBe(true);
  expect(await oldRead).toEqual({status: 'obsolete'});
  expect(await currentRead).toEqual({status: 'success', value: 'current'});
  expect(queuedCalls).toBe(1);
  expect(f.application.getState().phase).toBe('ready');
  f.application.dispose();
  f.application.dispose();
  expect(f.subscriptions()).toBe(0);
});

test('reconciliation shares a failing attempt and permits a later recovery', async () => {
  const f = fixture();
  await f.application.start();
  const release = deferred<void>();
  const failure = new Error('Status transport failed');
  let calls = 0;
  f.client.database.status = async () => {
    calls++;
    await release.promise;
    throw failure;
  };

  const first = f.application.reconcile();
  const second = f.application.reconcile();
  const failures = Promise.all([
    first.catch(error => error),
    second.catch(error => error),
  ]);
  expect(calls).toBe(1);
  release.resolve();
  expect(await failures).toEqual([failure, failure]);
  expect(f.application.getState()).toMatchObject({
    reconciling: false,
    recoveryRequired: true,
  });
  f.client.database.status = async () => ({status: 'success', value: f.first});
  await f.application.reconcile();
  expect(f.application.getState().recoveryRequired).toBe(false);
  f.application.dispose();
});

test('a startup registration failure leaves the acquired subscription owned until disposal', async () => {
  const f = fixture();
  f.client.drafts.registerProtection = () => {
    throw new Error('Registration failed');
  };

  await f.application.start();
  expect(f.application.getState()).toMatchObject({
    phase: 'error',
    error: 'Could not connect to the application. Try again.',
  });
  expect(f.subscriptions()).toBe(1);
  f.application.dispose();
  expect(f.subscriptions()).toBe(0);
  f.application.dispose();
  expect(f.subscriptions()).toBe(0);
});

test('same-turn search coalescing happens before the first native dispatch', async () => {
  const f = fixture();
  await f.application.start();
  const calls: string[] = [];
  const first = f.application.read(
    'one',
    async () => {
      calls.push('first');
      return {status: 'success'};
    },
    {coalesceKey: 'list'}
  );
  const second = f.application.read(
    'one',
    async () => {
      calls.push('second');
      return {status: 'success'};
    },
    {coalesceKey: 'list'}
  );
  expect(calls).toEqual([]);
  expect(await first).toEqual({status: 'obsolete'});
  expect(await second).toEqual({status: 'success'});
  expect(calls).toEqual(['second']);
  f.application.dispose();
});
