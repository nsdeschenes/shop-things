import {readFile, writeFile} from 'node:fs/promises';

import {afterEach, expect, it} from 'vitest';

import {DraftCoordinator} from '../src/draftCoordinator.js';
import {fixture, success, values} from './backendFixture.js';

const header = [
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
function cell(value: unknown) {
  return `"${String(value).replaceAll('"', '""')}"`;
}

const source = {customerNumber: '', ...values};
function csv(rows: object[], columns = header) {
  return [
    columns.map(cell).join(','),
    ...rows.map(row => columns.map(column => cell(Reflect.get(row, column))).join(',')),
  ].join('\r\n');
}

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
});
async function setup() {
  const f = await fixture();
  cleanup = f.cleanup;
  const session = success(await f.service.handlers['database.create']()).session!;
  return {
    ...f,
    session,
    async prepare(text: string | Uint8Array) {
      await writeFile(f.choices.csv!, text);
      const result = success(await f.service.handlers['imports.prepare']({session}));
      expect(
        success(await f.service.handlers['customers.list']({session, query: ''}))
      ).toEqual([]);
      return result;
    },
  };
}

it('preserves reordered exported text, BOM, quoted commas, quotes and embedded newlines without writing', async () => {
  const f = await setup();
  const row = {
    ...source,
    customerNumber: '00042',
    firstName: ' Éloïse ',
    phone: 'anything',
    comments: 'line 1, "quoted"\nline 2\r\nline 3',
  };
  const review = await f.prepare(
    '\uFEFF\r\n' + csv([row], header.toReversed()) + '\r\n\r\n'
  );
  expect(review.status).toBe('ready');
  expect(review.rows).toEqual([
    {
      recordNumber: 1,
      matches: [],
      choice: 'include',
      sourceCustomerNumber: 42,
      assignedCustomerNumber: 42,
      values: {
        ...values,
        firstName: row.firstName,
        phone: row.phone,
        comments: row.comments,
      },
    },
  ]);
  expect(
    success(
      await f.service.handlers['imports.review']({
        session: f.session,
        importId: review.importId,
      })
    )
  ).toEqual(review);
});

it.each([true, false])('round trips pickup %s without database IDs', async hasPickup => {
  const customer = {...values, hasPickup};
  const f = await setup();
  const saved = success(
    await f.service.handlers['customers.create']({session: f.session, values: customer})
  );
  success(await f.service.handlers['exports.csv']({session: f.session}));
  const exported = await readFile(f.choices.csv!, 'utf8');
  expect(exported.split('\r\n')[0]).toBe([...header, 'hasPickup'].map(cell).join(','));
  const review = success(
    await f.service.handlers['imports.prepare']({session: f.session})
  );
  expect(review.rows[0]?.values).toEqual(customer);
  expect(review.rows[0]?.sourceCustomerNumber).toBe(saved.customer.customerNumber);
  expect(
    success(await f.service.handlers['customers.list']({session: f.session, query: ''}))
  ).toEqual([saved]);
});

it.each(['', '\r\n\n', csv([])])(
  'reports empty input without customers: %j',
  async text => {
    const f = await setup();
    expect((await f.prepare(text)).status).toBe('empty');
  }
);

const invalidUtf8 = Buffer.from(csv([{...source, firstName: 'Invalid'}]));
invalidUtf8[invalidUtf8.indexOf('Invalid')] = 0xff;
const headerReason =
  'Use each exported column name exactly once. Only hasPickup may be omitted.';
const withPickup = [...header, 'hasPickup'];
const validCsv = csv([source]);

it.each([
  {text: invalidUtf8, column: 'file', reason: 'The file must contain valid UTF-8 text.'},
  {text: 'wrong,header', column: 'header', reason: headerReason},
  {
    text: csv([], [...header.slice(0, -1), 'firstName']),
    column: 'header',
    reason: headerReason,
  },
  {text: csv([], ['id', ...header]), column: 'header', reason: headerReason},
  {
    text: csv([], [' customerNumber', ...header.slice(1)]),
    column: 'header',
    reason: headerReason,
  },
  {
    text: validCsv.slice(0, -1),
    column: 'file',
    reason: 'A quoted cell is missing its closing quote.',
  },
  {
    text: validCsv.slice(0, validCsv.lastIndexOf(',')),
    column: 'file',
    recordNumber: 1,
    reason: 'Each customer record must contain exactly 14 cells.',
  },
  {text: validCsv + 'x', column: 'file', reason: 'Malformed CSV quoting.'},
  {
    text: validCsv.replace('\r\n', '\r'),
    column: 'file',
    reason: 'Use LF or CRLF record endings.',
  },
  {
    text: validCsv.replace(csv([]), csv([], withPickup)),
    column: 'file',
    recordNumber: 1,
    reason: 'Each customer record must contain exactly 15 cells.',
  },
])(
  'rejects invalid CSV before field review: $reason ($#)',
  async ({text, column, reason, recordNumber = null}) => {
    const f = await setup();
    const review = await f.prepare(text);
    expect(review.status).toBe('rejected');
    expect(review.rows).toEqual([]);
    expect(review.diagnostics).toEqual([{column, reason, recordNumber}]);
  }
);

it('stops at the column limit before reading another cell', async () => {
  const f = await setup();
  const extra = ',"unclosed';
  expect((await f.prepare(csv([], withPickup) + extra)).diagnostics).toEqual([
    {column: 'header', reason: headerReason, recordNumber: null},
  ]);
  for (const columns of [header, withPickup]) {
    const text = csv([{...source, comments: 'line 1\nline 2'}, source], columns);
    expect((await f.prepare(text + extra)).diagnostics).toEqual([
      {
        column: 'file',
        recordNumber: 2,
        reason: `Each customer record must contain exactly ${columns.length} cells.`,
      },
    ]);
  }
});

it('rejects file and customer-record limits', async () => {
  const f = await setup();
  expect((await f.prepare(Buffer.alloc(10485761))).diagnostics[0]?.reason).toContain(
    '10 MiB'
  );
  expect(
    (await f.prepare(csv(Array.from<object>({length: 10001}).fill(source))))
      .diagnostics[0]?.reason
  ).toContain('10,000');
  const atLimit =
    csv(
      Array.from<object>({length: 10000}).fill({
        ...source,
        email: 'shared@example.test',
        comments: 'line 1\nline 2',
      })
    ) + '\r\n\n';
  expect((await f.prepare(atLimit + '"unclosed')).diagnostics).toEqual([
    {
      column: 'file',
      recordNumber: null,
      reason: 'Files must contain at most 10,000 customer records.',
    },
  ]);
  const largest = await f.prepare(atLimit);
  expect(largest.rows).toHaveLength(10000);
  expect(largest.matchGroups).toHaveLength(1);
  expect(largest.matchGroups[0]?.targets).toHaveLength(10000);
  expect(largest.rows.every(row => row.matches.length === 1)).toBe(true);
  expect(largest.unresolvedCount).toBe(10000);
});

it.each([
  ['customerNumber', ' '],
  ['customerNumber', '0'],
  ['customerNumber', '9007199254740992'],
  ['stock', ' '],
  ['stock', '-1'],
  ['stock', '1e2'],
  ['stock', '+1'],
  ['balance', '1.001'],
  ['balance', '1000000000000.01'],
  ['balance', ' 1'],
  ['balance', '$1'],
  ['previousBalance', '1,000'],
  ['donate', ''],
  ['donate', 'TRUE'],
  ['donate', '2'],
])('rejects invalid %s value %j', async (column, value) => {
  const f = await setup();
  const review = await f.prepare(csv([{...source, [column]: value}]));
  expect(review.status).toBe('rejected');
  expect(review.invalidRecordCount).toBe(1);
  expect(review.diagnostics.some(detail => detail.column === column)).toBe(true);
});

it.each([
  {text: 'true', value: true},
  {text: 'false', value: false},
  {text: '1', value: true},
  {text: '0', value: false},
])('imports donate $text as $value', async ({text, value}) => {
  const f = await setup();
  const review = await f.prepare(csv([{...source, donate: text}]));
  expect(review.status).toBe('ready');
  expect(review.rows[0]?.values.donate).toBe(value);
});

it('accepts reordered pickup values and rejects invalid cells', async () => {
  const f = await setup();
  const columns = ['hasPickup', ...header];
  const review = await f.prepare(
    csv(
      [
        {...source, hasPickup: '1'},
        {...source, hasPickup: '0'},
      ],
      columns
    )
  );
  expect(review.rows.map(row => row.values.hasPickup)).toEqual([true, false]);
  const invalid = await f.prepare(csv([{...source, hasPickup: 'yes'}], columns));
  expect(invalid.status).toBe('rejected');
  expect(invalid.diagnostics).toEqual([
    {recordNumber: 1, column: 'hasPickup', reason: 'Use exactly true, false, 1, or 0.'},
  ]);
});

it('accepts numeric boundaries and valid lexical alternatives', async () => {
  const f = await setup();
  const review = await f.prepare(
    csv([
      {
        ...source,
        customerNumber: '9007199254740991',
        stock: '9007199254740991',
        balance: '-1000000000000',
        previousBalance: '-0.0',
        donate: 'true',
      },
      {...source, stock: '0000', balance: '00012.3'},
    ])
  );
  expect(review.status).toBe('ready');
  expect(review.rows).toMatchObject([
    {
      sourceCustomerNumber: Number.MAX_SAFE_INTEGER,
      assignedCustomerNumber: Number.MAX_SAFE_INTEGER,
      values: {
        stock: Number.MAX_SAFE_INTEGER,
        balance: '-1000000000000',
        previousBalance: '-0.0',
      },
    },
    {values: {stock: 0, balance: '00012.3'}},
  ]);
});

it('rejects the whole file and truncates details while counting invalid records once', async () => {
  const f = await setup();
  const invalid = {
    ...source,
    firstName: ' \n',
    lastName: '',
    stock: '-1',
    balance: 'invalid',
    previousBalance: 'invalid',
    donate: '',
  };
  const review = await f.prepare(
    csv([source, ...Array.from<object>({length: 30}).fill(invalid)])
  );
  expect(review.status).toBe('rejected');
  expect(review.rows).toEqual([]);
  expect(review.invalidRecordCount).toBe(30);
  expect(review.diagnostics).toHaveLength(100);
  expect(review.omittedDiagnosticCount).toBe(50);
  expect(review.diagnostics[0]?.recordNumber).toBe(2);
  expect((await f.prepare(csv([]) + '\n' + ','.repeat(13))).invalidRecordCount).toBe(1);
});

it('cancels the picker and releases admission during review; reopening expires preparation', async () => {
  const f = await setup();
  const review = await f.prepare(csv([source]));
  f.choices.csv = null;
  expect(await f.service.handlers['imports.prepare']({session: f.session})).toEqual({
    status: 'cancelled',
  });
  f.choices.open = f.choices.create;
  const drafts = new DraftCoordinator();
  const participant = {
    documentId: 'test',
    prepare(request: Parameters<typeof drafts.reply>[1]) {
      drafts.reply(participant, {...Object(request), hasUnsavedDraft: false});
    },
    resolve() {},
  };
  drafts.register(participant);
  f.options.drafts = drafts;
  const session = success(await f.service.handlers['database.open']()).session!;
  expect(
    await f.service.handlers['imports.review']({
      session: f.session,
      importId: review.importId,
    })
  ).toMatchObject({status: 'error', error: {code: 'STALE_SESSION'}});
  expect(
    await f.service.handlers['imports.review']({session, importId: review.importId})
  ).toMatchObject({
    status: 'error',
    error: {
      code: 'STALE_SESSION',
      message: 'This import expired. Choose the file again.',
    },
  });
  expect(
    success(await f.service.handlers['customers.list']({session, query: ''}))
  ).toEqual([]);
});

it.each([
  {savedNumbers: [], sourceNumbers: ['', '1', '1'], assigned: [2, 1, 3], changes: 2},
  {savedNumbers: [1, 3], sourceNumbers: ['', '2', '3'], assigned: [4, 2, 5], changes: 2},
  {savedNumbers: [], sourceNumbers: ['42', '87'], assigned: [42, 87], changes: 0},
])('previews batch numbers without changing saved customers: $assigned', async plan => {
  const f = await setup();
  for (const customerNumber of plan.savedNumbers) {
    const saved = success(
      await f.service.handlers['customers.create']({session: f.session, values})
    );
    if (saved.customer.customerNumber !== customerNumber) {
      success(
        await f.service.handlers['customers.update']({
          reference: saved.reference,
          changes: {customerNumber},
        })
      );
    }
  }

  const before = success(
    await f.service.handlers['customers.list']({session: f.session, query: ''})
  );
  await writeFile(
    f.choices.csv!,
    csv(
      plan.sourceNumbers.map((customerNumber, index) => ({
        ...source,
        firstName: `Number ${index}`,
        email: '',
        phone: '',
        customerNumber,
      }))
    )
  );
  const prepared = success(
    await f.service.handlers['imports.prepare']({session: f.session})
  );
  const review = success(
    await f.service.handlers['imports.review']({
      session: f.session,
      importId: prepared.importId,
    })
  );
  expect(review.rows.map(row => row.assignedCustomerNumber)).toEqual(plan.assigned);
  expect(review.numberChangeCount).toBe(plan.changes);
  expect(review).toEqual(prepared);
  expect(
    success(await f.service.handlers['customers.list']({session: f.session, query: ''}))
  ).toEqual(before);
});

it('groups normalized CSV matches by signal and requires an explicit choice for every flagged row', async () => {
  const f = await setup();
  const review = await f.prepare(
    csv([
      {
        ...source,
        firstName: ' ANNE ',
        lastName: '',
        email: ' Shared@Example.test ',
        phone: '(902) 555-0100',
      },
      {
        ...source,
        firstName: 'anne',
        lastName: '',
        email: 'shared@example.TEST',
        phone: '902.555.0100',
      },
      {...source, firstName: 'Anne', lastName: 'Different'},
      {...source, firstName: '', lastName: 'SMITH'},
      {...source, firstName: '', lastName: ' smith '},
    ])
  );
  expect(review.matchGroups.map(group => group.reason)).toEqual(['email', 'phone']);
  expect(review.rows.map(row => row.matches.length)).toEqual([2, 2, 0, 0, 0]);
  expect(review.rows.map(row => row.choice)).toEqual([
    'unresolved',
    'unresolved',
    'include',
    'include',
    'include',
  ]);
  expect(review).toMatchObject({
    sourceRecordCount: 5,
    includedCount: 3,
    skippedCount: 0,
    unresolvedCount: 2,
    choicesResolved: false,
  });
  const args = {session: f.session, importId: review.importId};
  const skipped = success(
    await f.service.handlers['imports.resolve']({
      ...args,
      recordNumber: 1,
      choice: 'skip',
    })
  );
  expect(skipped.rows[0]).toMatchObject({recordNumber: 1, choice: 'skip'});
  expect(skipped).toMatchObject({includedCount: 3, skippedCount: 1, unresolvedCount: 1});
  for (const recordNumber of [2]) {
    success(
      await f.service.handlers['imports.resolve']({...args, recordNumber, choice: 'add'})
    );
  }

  const resolved = success(await f.service.handlers['imports.review'](args));
  expect(resolved).toMatchObject({
    includedCount: 4,
    skippedCount: 1,
    unresolvedCount: 0,
    choicesResolved: true,
  });
  expect(
    await f.service.handlers['imports.resolve']({
      ...args,
      recordNumber: 3,
      choice: 'skip',
    })
  ).toMatchObject({status: 'error', error: {code: 'VALIDATION'}});
  expect(
    await f.service.handlers['imports.resolve']({
      ...args,
      recordNumber: 999,
      choice: 'add',
    })
  ).toMatchObject({status: 'error', error: {code: 'VALIDATION'}});
  expect(
    success(await f.service.handlers['customers.list']({session: f.session, query: ''}))
  ).toEqual([]);
});

it('identifies saved matches without treating blank contacts or numbers as matching and resets choices on repeated imports', async () => {
  const f = await setup();
  const saved = success(
    await f.service.handlers['customers.create']({
      session: f.session,
      values: {...values, email: ' Saved@example.test ', phone: '+1 (902) 555-0100'},
    })
  );
  await writeFile(
    f.choices.csv!,
    csv([
      {
        ...source,
        customerNumber: saved.customer.customerNumber,
        firstName: 'anne',
        lastName: ' smith ',
        email: 'saved@EXAMPLE.test',
        phone: '1-902-555-0100',
      },
      {
        ...source,
        customerNumber: saved.customer.customerNumber,
        firstName: 'Anne',
        lastName: 'Different',
        email: ' ',
        phone: '---',
      },
    ])
  );
  const review = success(
    await f.service.handlers['imports.prepare']({session: f.session})
  );
  expect(review.matchGroups.map(group => group.reason)).toEqual(['email', 'phone']);
  const groupIds = review.matchGroups.map(group => group.id);
  expect(new Set(groupIds).size).toBe(2);
  expect(review.rows.map(row => row.matches)).toEqual([groupIds, []]);
  for (const group of review.matchGroups) {
    expect(group.targets).toContainEqual({
      kind: 'customer',
      id: saved.customer.id,
      customerNumber: saved.customer.customerNumber,
      firstName: saved.customer.firstName,
      lastName: saved.customer.lastName,
    });
  }

  success(
    await f.service.handlers['imports.resolve']({
      session: f.session,
      importId: review.importId,
      recordNumber: 1,
      choice: 'add',
    })
  );
  const repeated = success(
    await f.service.handlers['imports.prepare']({session: f.session})
  );
  expect(repeated.rows[0]?.choice).toBe('unresolved');
  expect(repeated.unresolvedCount).toBe(1);
  expect(
    success(await f.service.handlers['customers.list']({session: f.session, query: ''}))
  ).toEqual([saved]);
});

it('replans numbers when skipped rows relinquish reservations and consume no allocation', async () => {
  const f = await setup();
  let review = await f.prepare(
    csv([
      {...source, email: 'shared@example.test', customerNumber: '1'},
      {...source, email: 'shared@example.test', customerNumber: '1'},
      {...source, email: 'shared@example.test', customerNumber: ''},
      {...source, email: 'shared@example.test', customerNumber: ''},
    ])
  );
  expect(review.rows.map(row => row.assignedCustomerNumber)).toEqual([
    null,
    null,
    null,
    null,
  ]);
  for (const recordNumber of [1, 2, 3, 4]) {
    review = success(
      await f.service.handlers['imports.resolve']({
        session: f.session,
        importId: review.importId,
        recordNumber,
        choice: 'add',
      })
    );
  }

  expect(review.rows.map(row => row.assignedCustomerNumber)).toEqual([1, 2, 3, 4]);
  for (const recordNumber of [1, 3]) {
    review = success(
      await f.service.handlers['imports.resolve']({
        session: f.session,
        importId: review.importId,
        recordNumber,
        choice: 'skip',
      })
    );
  }

  expect(review.rows.map(row => row.assignedCustomerNumber)).toEqual([null, 1, null, 2]);
  expect(review).toMatchObject({
    includedCount: 2,
    skippedCount: 2,
    unresolvedCount: 0,
    numberChangeCount: 1,
  });
  expect(
    success(await f.service.handlers['customers.list']({session: f.session, query: ''}))
  ).toEqual([]);
});

it('keeps the eight latest reviews for back navigation and expires older imports', async () => {
  const f = await setup();
  const first = await f.prepare(csv([source]));
  const second = await f.prepare(csv([{...source, firstName: 'Mary'}]));
  for (let index = 0; index < 7; index++) {
    await f.prepare(csv([source]));
  }

  function review(importId: string) {
    return f.service.handlers['imports.review']({session: f.session, importId});
  }

  expect(await review(first.importId)).toMatchObject({
    status: 'error',
    error: {
      code: 'STALE_SESSION',
      message: 'This import expired. Choose the file again.',
    },
  });
  expect(success(await review(second.importId))).toEqual(second);
});
