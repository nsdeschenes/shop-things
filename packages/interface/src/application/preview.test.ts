import {expect, test} from 'vitest';

import createPreviewClient from './preview';

test('temporary canonical records normalize decimal strings and retain opaque revision checks', async () => {
  const client = createPreviewClient();
  const status = await client.database.status();
  if (status.status !== 'success' || !status.value.session) {
    throw new Error('Missing preview session');
  }

  const session = status.value.session;
  const values = {
    firstName: 'Temporary',
    lastName: '',
    address: '',
    city: '',
    province: '',
    postalCode: '',
    phone: '',
    email: '',
    stock: 0,
    balance: '-0001.2',
    previousBalance: '000.0',
    donate: false,
    hasPickup: false,
    comments: '',
  };
  const created = await client.customers.create({session, values});
  expect(created).toMatchObject({
    status: 'success',
    value: {
      customer: {id: 1, customerNumber: 1, balance: '-1.20', previousBalance: '0.00'},
    },
  });
  if (created.status !== 'success') {
    throw new Error('Preview create failed');
  }

  const loaded = await client.customers.get({session, id: 1});
  if (loaded.status !== 'success') {
    throw new Error('Preview get failed');
  }

  for (const changes of [{firstName: undefined}, {email: undefined}]) {
    expect(
      await client.customers.update({reference: created.value.reference, changes})
    ).toMatchObject({status: 'error', error: {code: 'VALIDATION'}});
  }

  expect(await client.customers.get({session, id: 1})).toEqual(loaded);
  const originalRevision = loaded.value.reference.revision;
  const saved = await client.customers.update({
    reference: created.value.reference,
    changes: {firstName: 'Updated'},
  });
  if (saved.status !== 'success') {
    throw new Error('Preview update failed');
  }

  expect(loaded.value.reference.revision).toBe(originalRevision);
  expect(loaded.value.customer.firstName).toBe('Temporary');
  expect(
    await client.customers.update({
      reference: loaded.value.reference,
      changes: {firstName: 'Stale'},
    })
  ).toMatchObject({status: 'error', error: {code: 'STALE_REVISION'}});
  expect(await client.customers.list({session, query: '1'})).toMatchObject({
    status: 'success',
    value: [{customer: {id: 1}}],
  });
  expect(saved.value.reference.revision).not.toBe(created.value.reference.revision);
  expect(
    await client.customers.delete({reference: created.value.reference})
  ).toMatchObject({status: 'error', error: {code: 'STALE_REVISION'}});
  expect(await client.customers.delete({reference: saved.value.reference})).toEqual({
    status: 'success',
    value: {deleted: true},
  });
  expect(await client.customers.create({session, values})).toMatchObject({
    status: 'success',
    value: {customer: {customerNumber: 1}},
  });
  expect(await client.customers.get({session, id: 1})).toMatchObject({
    status: 'error',
    error: {code: 'CUSTOMER_DELETED'},
  });
});

async function previewNames(names: string[]) {
  const client = createPreviewClient();
  const state = await client.database.status();
  if (state.status !== 'success' || !state.value.session) {
    throw new Error('Missing session');
  }

  const session = state.value.session;
  for (const firstName of names) {
    await client.customers.create({
      session,
      values: {
        firstName,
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
  }

  return async (query: string) => {
    const result = await client.customers.list({session, query});
    if (result.status !== 'success') {
      throw new Error('Preview list failed');
    }

    return result.value.map(record => record.customer.firstName);
  };
}

test('preview searches names case-insensitively, treats punctuation literally, and finds numbers', async () => {
  const list = await previewNames(['Zoe', 'alice', 'Alina', '[literal]', '.*']);
  expect(await list(' ALI ')).toEqual(['alice', 'Alina']);
  expect(await list('[')).toEqual(['[literal]']);
  expect(await list('.*')).toEqual(['.*']);
  expect(await list('1')).toEqual(['Zoe']);
  expect(await list('missing')).toEqual([]);
});

test('preview matches decimal numbers and literal digits like desktop search', async () => {
  const list = await previewNames(['Anne', 'Smith', 'Studio 01']);
  expect(await list(' 01 ')).toEqual(['Anne', 'Studio 01']);
  expect(await list('0002')).toEqual(['Smith']);
  expect(await list('1.0')).toEqual([]);
  expect(await list('1e0')).toEqual([]);
});

test('preview folds Unicode names in both directions and keeps queries literal', async () => {
  const list = await previewNames(['Smith', 'ſmith', 'Kevin', 'Kevin', '[x].*']);
  for (const query of ['smith', 'ſMITH']) {
    expect(await list(query)).toEqual(['Smith', 'ſmith']);
  }

  for (const query of ['kevin', 'KEVIN']) {
    expect(await list(query)).toEqual(['Kevin', 'Kevin']);
  }

  expect(await list('[x].*')).toEqual(['[x].*']);
});

test('preview orders by numeric customer number rather than name', async () => {
  const names = [
    'Zoe',
    'alice',
    'Alice',
    'Bob',
    'Eve',
    'Dan',
    'Gus',
    'Fred',
    'Ian',
    'Hal',
    'Ken',
    'Jay',
  ];
  const list = await previewNames(names);
  expect(await list('')).toEqual(names);
});

test('preview rejects invalid and duplicate number edits without changing saved customers', async () => {
  const client = createPreviewClient();
  const state = await client.database.status();
  if (state.status !== 'success' || !state.value.session) {
    throw new Error('Missing session');
  }

  const session = state.value.session;
  const values = {
    firstName: 'Numbered',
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
  };
  const first = await client.customers.create({session, values});
  const second = await client.customers.create({session, values});
  if (first.status !== 'success' || second.status !== 'success') {
    throw new Error('Create failed');
  }

  for (const customerNumber of [
    undefined,
    null,
    0,
    -1,
    1.5,
    Number.MAX_SAFE_INTEGER + 1,
    '3',
    2,
  ]) {
    const result = await client.customers.update({
      reference: first.value.reference,
      // @ts-expect-error Invalid runtime input must be rejected.
      changes: {customerNumber, firstName: 'Rejected'},
    });
    expect(result).toMatchObject({status: 'error', error: {code: 'VALIDATION'}});
    expect(await client.customers.get({session, id: first.value.customer.id})).toEqual(
      first
    );
  }

  const renumbered = await client.customers.update({
    reference: first.value.reference,
    changes: {customerNumber: 10},
  });
  expect(renumbered).toMatchObject({
    status: 'success',
    value: {customer: {customerNumber: 10}},
  });
  expect(await client.customers.nextNumber({session})).toEqual({
    status: 'success',
    value: 1,
  });
  const third = await client.customers.create({session, values});
  expect(third).toMatchObject({
    status: 'success',
    value: {customer: {customerNumber: 1}},
  });
  expect(await client.customers.list({session, query: ''})).toMatchObject({
    status: 'success',
    value: [
      {customer: {customerNumber: 1}},
      {customer: {customerNumber: 2}},
      {customer: {customerNumber: 10}},
    ],
  });
});
