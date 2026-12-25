import {applyNewerDatabaseState, getClient} from '../../packages/contract/src/client.ts';
import {actions} from '../../packages/contract/src/schemas.ts';
import {runBoundary} from '../../packages/electron/src/effectBoundary.ts';
import {writeCustomerCsvEffect} from '../../packages/electron/src/files.ts';
import {createPreloadBridge} from '../../packages/electron/src/preloadBridge.ts';
import {fixture, success, values} from '../../packages/electron/test/backendFixture.ts';
import createPreviewClient from '../../packages/interface/src/application/preview.ts';
import {createDraftProtection} from '../../packages/interface/src/application/protection.ts';

function acceptsBridge(omit: string | null) {
  const shopThings = createPreloadBridge({
    invoke: async () => undefined,
    send: () => undefined,
    on: () => undefined,
    removeListener: () => undefined,
  });
  if (omit) {
    const [group, method] = omit.split('.');
    if (
      !group ||
      !method ||
      !Reflect.deleteProperty(Reflect.get(shopThings, group), method)
    ) {
      throw new Error(`Could not omit ${omit}`);
    }
  }

  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {configurable: true, value: {shopThings}});
  try {
    getClient();
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('bridge is unavailable')) {
      return false;
    }

    throw error;
  } finally {
    if (previous) {
      Object.defineProperty(globalThis, 'window', previous);
    } else {
      Reflect.deleteProperty(globalThis, 'window');
    }
  }
}

export const bridges = [
  null,
  ...Object.keys(actions),
  'drafts.registerProtection',
  'database.onStateChanged',
].map(omit => ({omit, accepted: acceptsBridge(omit)}));

const states = [0, 1, 2, 3].flatMap(version =>
  [false, true].map(available => ({
    version,
    available,
    selectedPath: available ? 'A' : null,
    session: available ? 'live' : null,
  }))
);

export const deliveries = [null, ...states].flatMap(previous =>
  states.map(incoming => ({
    previous,
    incoming,
    current: applyNewerDatabaseState(previous, incoming),
  }))
);

async function recordBalances() {
  const f = await fixture();
  try {
    const handlers = f.service.handlers;
    const session = success(await handlers['database.create']()).session!;
    const rows = [];
    for (const [amount, expected] of [
      ['0', '0.00'],
      ['-0.00', '0.00'],
      ['0.01', '0.01'],
      ['-0.01', '-0.01'],
      ['0001.2', '1.20'],
      ['123456.78', '123456.78'],
      ['999999999999.99', '999999999999.99'],
      ['-999999999999.99', '-999999999999.99'],
      ['1000000000000', '1000000000000.00'],
      ['-1000000000000', '-1000000000000.00'],
    ] as const) {
      const saved = success(
        await handlers['customers.create']({
          session,
          values: {...values, balance: amount},
        })
      );
      rows.push({amount, expected, stored: saved.customer.balance});
    }

    return rows;
  } finally {
    await f.cleanup();
  }
}

export const balances = await recordBalances();

async function importChoice(choice: 'skip' | 'add', deleted: boolean) {
  const f = await fixture();
  try {
    const handlers = f.service.handlers;
    const session = success(await handlers['database.create']()).session!;
    const {customer, reference} = success(
      await handlers['customers.create']({
        session,
        values: {...values, email: 'shared@example.test'},
      })
    );
    const row = {...customer, revision: reference.revision};
    await runBoundary(
      writeCustomerCsvEffect(f.choices.csv!, [
        {...row, customerNumber: 2, firstName: 'Matched'},
        {...row, customerNumber: 3, email: '', firstName: 'Included'},
      ])
    );
    const {importId} = success(await handlers['imports.prepare']({session}));
    const args = {session, importId};
    success(await handlers['imports.resolve']({...args, recordNumber: 1, choice}));
    if (deleted) {
      success(await handlers['customers.delete']({reference}));
    }

    const result = success(await handlers['imports.commit'](args));
    const {kind} = result;
    if (kind === 'changed') {
      return {choice, deleted, kind, firstChoice: result.review.rows[0]!.choice};
    }

    const saved = success(await handlers['customers.list']({session, query: ''}));
    const imported = saved
      .filter(record => record.customer.id !== customer.id)
      .map(({customer: {customerNumber, firstName}}) => ({customerNumber, firstName}));
    return {choice, deleted, kind, skippedCount: result.skippedCount, imported};
  } finally {
    await f.cleanup();
  }
}

export const imports = [
  await importChoice('skip', false),
  await importChoice('skip', true),
  await importChoice('add', false),
  await importChoice('add', true),
];

async function observeNavigation(
  approved: boolean,
  load: string,
  destination: string,
  target: string,
  committed: boolean
) {
  const preview = createPreviewClient(async () => approved);
  const protection = createDraftProtection(() => preview);
  let name = 'Unsaved';
  protection.registerEditor({
    values: () => ({name}),
    baseline: () => ({name: 'Saved'}),
    reset() {
      name = 'Saved';
    },
  });
  try {
    const blocked = await protection.blockNavigation('A');
    if (load) {
      protection.navigationLoaded(load, destination);
    }

    const before = {name, token: Boolean(protection.navigationReadToken('A'))};
    protection.navigationResolved(target, committed);
    const after = {name, token: Boolean(protection.navigationReadToken('A'))};
    return {approved, load, destination, target, committed, blocked, before, after};
  } finally {
    protection.dispose();
  }
}

async function recordNavigation() {
  const rows = [];
  for (const approved of [false, true]) {
    for (const [load, destination] of [
      ['', ''],
      ['A', 'A'],
      ['A', 'redirect'],
      ['other', 'A'],
      ['other', 'redirect'],
    ] as const) {
      for (const target of ['A', 'other', 'redirect']) {
        for (const committed of [false, true]) {
          rows.push(
            await observeNavigation(approved, load, destination, target, committed)
          );
        }
      }
    }
  }

  return rows;
}

export const navigation = await recordNavigation();
