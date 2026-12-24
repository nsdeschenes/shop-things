import type {Client, CustomerReference} from '@shop-things/contract';

import {readCustomerImportEffect} from '../../packages/electron/src/customerImport.ts';
import {runBoundary} from '../../packages/electron/src/effectBoundary.ts';
import {writeCustomerCsvEffect} from '../../packages/electron/src/files.ts';
import {fixture, success, values} from '../../packages/electron/test/backendFixture.ts';
import createPreviewClient from '../../packages/interface/src/application/preview.ts';
import {createDraftProtection} from '../../packages/interface/src/application/protection.ts';

type Customers = Client['customers'];

function label(result: {status: string; error?: {code: string}}) {
  return result.error?.code ?? result.status;
}

async function observeWrites(
  customers: Customers,
  session: string,
  first: 'edit' | 'delete' | 'invalid' | 'none',
  second: 'edit' | 'delete',
  token: 'old' | 'latest' | 'wrongSession' | 'badRevision'
) {
  const original = success(await customers.create({session, values})).reference;
  let latest = original;
  let initial = 'none';
  if (first === 'delete') {
    initial = label(await customers.delete({reference: original}));
  } else if (first !== 'none') {
    const changes = first === 'edit' ? {firstName: 'Alice'} : {customerNumber: 0};
    const update = await customers.update({reference: original, changes});
    initial = label(update);
    if (update.status === 'success') {
      latest = update.value.reference;
    }
  }

  const references: Record<typeof token, CustomerReference> = {
    old: original,
    latest,
    wrongSession: {...latest, session: 'obsolete'},
    badRevision: {...latest, revision: '0' + latest.revision},
  };
  const reference = references[token];
  const result = label(
    second === 'edit'
      ? await customers.update({reference, changes: {firstName: 'Bob'}})
      : await customers.delete({reference})
  );
  const read = await customers.get({session, id: original.id});
  if (read.status !== 'success') {
    return {initial, result, name: label(read), revision: 'deleted'};
  }

  const {customer, reference: current} = read.value;
  let revision = 'updated';
  if (current.revision === original.revision) {
    revision = 'original';
  } else if (current.revision === latest.revision) {
    revision = 'Alice';
  }

  success(await customers.delete({reference: current}));
  return {
    initial,
    result,
    name: customer.firstName,
    revision,
    pickup: customer.hasPickup,
    balance: customer.balance,
  };
}

async function observeCustomers(customers: Customers, session: string) {
  const histories: Record<string, Awaited<ReturnType<typeof observeWrites>>> = {};
  for (const first of ['edit', 'delete', 'invalid', 'none'] as const) {
    for (const second of ['edit', 'delete'] as const) {
      for (const token of ['old', 'latest', 'wrongSession', 'badRevision'] as const) {
        histories[[first, second, token].join('/')] = await observeWrites(
          customers,
          session,
          first,
          second,
          token
        );
      }
    }
  }

  for (const firstName of ['Anne', 'Smith', 'ſmith', 'Studio 01', '%_[.']) {
    success(
      await customers.create({session, values: {...values, firstName, lastName: ''}})
    );
  }

  const searches: Record<string, string> = {};
  for (const query of [
    '',
    'ANNE',
    '1',
    ' 01 ',
    '0002',
    'smith',
    'ſMITH',
    '%_[.',
    'missing',
    '5',
    '1.0',
    ' 3 ',
  ]) {
    const matches = success(await customers.list({session, query}));
    searches[query] = matches.map(row => row.customer.customerNumber).join(',');
  }

  return {histories, searches};
}

async function observeCsv(path: string) {
  const rows = [];
  for (const hasPickup of [false, true]) {
    for (const donate of [false, true]) {
      const original = {
        ...values,
        hasPickup,
        donate,
        comments: 'with, "quotes"\r\nline',
        customerNumber: 1,
      };
      const file = `${path}.${hasPickup}.${donate}.csv`;
      await runBoundary(
        writeCustomerCsvEffect(file, [{...original, id: 1, revision: '1'}])
      );
      const review = await runBoundary(readCustomerImportEffect(file, 'csv'));
      const row = review.rows[0];
      if (!row || review.rows.length !== 1) {
        throw new Error('Expected exactly one imported CSV row');
      }

      rows.push({
        original,
        returned: {...row.values, customerNumber: row.sourceCustomerNumber},
      });
    }
  }

  return rows;
}

async function observeDraft(
  edited: boolean,
  saved: boolean,
  stale: 'none' | 'request' | 'document',
  committed: boolean
) {
  let name = 'Submitted';
  let baseline = 'Old';
  let resets = 0;
  const owner = createDraftProtection(() => null);
  try {
    owner.registerEditor({
      values: () => ({name}),
      baseline: () => ({name: baseline}),
      reset() {
        name = baseline;
        resets++;
      },
    });
    const gate = Promise.withResolvers<void>();
    const failure = new Error('Save failed');
    const saving = owner.save(async () => {
      await gate.promise;
      if (!saved) {
        throw failure;
      }

      baseline = 'Submitted';
    });
    if (edited) {
      name = 'Newer';
      owner.changed();
    }

    const preparing = owner.prepare({requestId: '1', documentId: 'A'});
    const frozen = owner.getState().frozen;
    gate.resolve();
    await saving.catch(error => {
      if (error !== failure) {
        throw error;
      }
    });
    const {hasUnsavedDraft: dirty} = await preparing;
    const accepted = owner.resolve({
      requestId: stale === 'request' ? '0' : '1',
      documentId: stale === 'document' ? 'B' : 'A',
      outcome: committed ? 'committed' : 'aborted',
    });
    return {
      edited,
      saved,
      stale,
      committed,
      frozen,
      dirty,
      accepted,
      resets,
      name,
      stillFrozen: owner.getState().frozen,
    };
  } finally {
    owner.dispose();
  }
}

async function observeDrafts() {
  const outcomes = [];
  for (const edited of [false, true]) {
    for (const saved of [false, true]) {
      for (const stale of ['none', 'request', 'document'] as const) {
        for (const committed of [false, true]) {
          outcomes.push(await observeDraft(edited, saved, stale, committed));
        }
      }
    }
  }

  return outcomes;
}

async function observeDesktop() {
  const f = await fixture();
  try {
    const handlers = f.service.handlers;
    const session = success(await handlers['database.create']()).session!;
    const customers = {
      create: handlers['customers.create'],
      get: handlers['customers.get'],
      update: handlers['customers.update'],
      delete: handlers['customers.delete'],
      list: handlers['customers.list'],
      nextNumber: handlers['customers.nextNumber'],
    };
    return {
      ...(await observeCustomers(customers, session)),
      rows: await observeCsv(f.choices.csv!),
    };
  } finally {
    await f.cleanup();
  }
}

const client = createPreviewClient();
export const preview = await observeCustomers(
  client.customers,
  success(await client.database.status()).session!
);
export const desktop = await observeDesktop();
export const outcomes = await observeDrafts();
