import {chmod, mkdtemp, rm, copyFile, mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

import {
  createDatabase,
  openExistingDatabase,
  openDatabase,
  runMigrations,
  createCustomer,
  listCustomers,
  listImportCustomers,
  schema,
  nextCustomerNumber,
  getCustomer,
  updateCustomer,
  deleteCustomer,
  backupDatabase,
} from '@shop-things/db';
import type {
  DatabaseHandle,
  CustomerChanges,
  CustomerValues,
  QueryObserver,
} from '@shop-things/db';
import {assert, expect, test} from 'vitest';
const reloadError = /reload/;
const changedError = /changed/;
const numberConflictError = /already assigned/;
const missingCustomerError = /no longer exists/;
const lockError = /busy|locked|conflict|transaction/i;
const missingFileError = /ENOENT/;
const existingFileError = /EEXIST/;
const unsupportedError = /recognized/;
const readonlyError = /writable/;
const migrationsFolder = fileURLToPath(new URL('../migrations', import.meta.url));

async function fixture(
  run: (handle: DatabaseHandle, path: string, directory: string) => Promise<void>,
  queryObserver?: QueryObserver
) {
  const directory = await mkdtemp(join(tmpdir(), 'customers-'));
  const path = join(directory, 'app.db');
  const handle = await createDatabase(path, {
    migrationsFolder,
    ...(queryObserver ? {queryObserver} : {}),
  });
  try {
    await run(handle, path, directory);
  } finally {
    await handle.close();
    await rm(directory, {recursive: true, force: true});
  }
}

test('import matching reads only ordered identities and normalized contact details', async () => {
  const queries: string[] = [];
  await fixture(
    async ({db}) => {
      await db.insert(schema.customers).values([
        {id: 1, customerNumber: 9, firstName: 'Ada', phone: '555', comments: 'Notes'},
        {id: 2, customerNumber: 3, lastName: 'Lee', email: 'lee@example.test'},
      ]);

      queries.length = 0;
      expect(await listImportCustomers(db)).toEqual([
        {
          id: 2,
          customerNumber: 3,
          firstName: '',
          lastName: 'Lee',
          phone: '',
          email: 'lee@example.test',
        },
        {
          id: 1,
          customerNumber: 9,
          firstName: 'Ada',
          lastName: '',
          phone: '555',
          email: '',
        },
      ]);
    },
    query => {
      if (query.operation === 'SELECT') {
        queries.push(query.text ?? '');
      }
    }
  );
  expect(queries).toEqual([
    expect.stringContaining(
      'SELECT "id" , "customerNumber" , "firstName" , "lastName" , "email" , "phone" FROM'
    ),
  ]);
});

test('customer workflow preserves cents, partial fields, identities and never revives revisions', async () => {
  await fixture(async ({db}) => {
    const first = await createCustomer(db, {
      firstName: ' Alice ',
      balance: '1000000000000.00',
      previousBalance: '-12.34',
      donate: true,
      hasPickup: true,
    });
    expect(first.customerNumber).toBe(1);
    expect(first.balance).toBe('1000000000000.00');
    expect(first.previousBalance).toBe('-12.34');
    expect(first.province).toBe('');
    expect(first.hasPickup).toBe(true);

    const second = await createCustomer(db, {lastName: 'Smith'});
    expect(second.customerNumber).toBe(2);
    expect(second.hasPickup).toBe(false);

    const changed = await updateCustomer(db, first, {
      balance: '0.01',
      stock: 12,
      hasPickup: false,
    });
    expect(changed.firstName).toBe(' Alice ');
    expect(changed.donate).toBe(true);
    expect(changed.hasPickup).toBe(false);
    expect((await getCustomer(db, first.id))?.hasPickup).toBe(false);

    await updateCustomer(db, changed, {balance: first.balance});
    await expect(updateCustomer(db, first, {firstName: 'Old'})).rejects.toThrow(
      reloadError
    );
    await expect(deleteCustomer(db, first)).rejects.toThrow(changedError);
    await expect(
      updateCustomer(db, second, {firstName: 'Changed', customerNumber: 1})
    ).rejects.toThrow(numberConflictError);
    expect((await getCustomer(db, second.id))?.firstName).toBe('');

    await deleteCustomer(db, second);
    const reused = await createCustomer(db, {firstName: 'Reuse'});
    expect(reused.customerNumber).toBe(2);
    expect(reused.id > second.id).toBeTruthy();
    await expect(updateCustomer(db, second, {firstName: 'Wrong'})).rejects.toThrow(
      missingCustomerError
    );
  });
});

test('deletion compares the revision as exact text', async () => {
  await fixture(async ({db}) => {
    const customer = await createCustomer(db, {firstName: 'Ada'});
    for (const revision of ['01', '1.0', '1e0']) {
      await expect(deleteCustomer(db, {...customer, revision})).rejects.toMatchObject({
        code: 'STALE_CUSTOMER',
      });
    }

    expect(await getCustomer(db, customer.id)).toEqual(customer);
    await deleteCustomer(db, customer);
    expect(await getCustomer(db, customer.id)).toBeNull();
  });
});

test('invalid writes reject every field with no changes; nullable reads do not persist defaults', async () => {
  await fixture(async ({db}) => {
    for (const invalid of [
      {},
      {firstName: ' '},
      {firstName: 'A', id: 3},
      {firstName: 'A', customerNumber: 4},
      {firstName: 1},
      {firstName: 'A', stock: -1},
      {firstName: 'A', stock: 1.5},
      {firstName: 'A', donate: 1},
      {firstName: 'A', hasPickup: 1},
      {firstName: 'A', balance: '1.234'},
      {firstName: 'A', balance: '1000000000000.01'},
      {firstName: 'A', balance: 1},
    ]) {
      await expect(createCustomer(db, invalid as CustomerValues)).rejects.toThrow();
    }

    expect(await listCustomers(db)).toStrictEqual([]);

    await db.run(
      "insert into customers (firstName, customerNumber) values ('Nullable', 1)"
    );
    const [row] = await listCustomers(db);
    assert.isOk(row);
    expect(row.customerNumber).toBe(1);
    expect(row.balance).toBe('0.00');
    expect(row.donate).toBe(false);
    expect(
      await db.all('select lastName, donate, customerNumber from customers')
    ).toStrictEqual([{lastName: null, donate: null, customerNumber: 1}]);

    for (const invalid of [
      {firstName: '', lastName: ' '},
      {firstName: 'Altered', balance: 'no'},
      {customerNumber: 0},
      {customerNumber: -1},
      {customerNumber: 1.5},
      {customerNumber: Number.MAX_SAFE_INTEGER + 1},
      {customerNumber: undefined},
      {customerNumber: '2'},
      {customerNumber: null},
      {stock: Number.MAX_SAFE_INTEGER + 1},
      {donate: 'true'},
      {hasPickup: 'true'},
      {revision: '3'},
      {unknown: true},
    ]) {
      await expect(updateCustomer(db, row, invalid as CustomerChanges)).rejects.toThrow();
      expect(await getCustomer(db, row.id)).toStrictEqual(row);
    }

    const assigned = await updateCustomer(db, row, {customerNumber: 3});
    expect(assigned.customerNumber).toBe(3);
  });
});

test('SQL search treats wildcard characters literally and orders by customer number', async () => {
  await fixture(async ({db}) => {
    await createCustomer(db, {firstName: 'Zed', lastName: 'smith'});
    const alice = await createCustomer(db, {firstName: 'Alice', lastName: 'Smith'});
    await createCustomer(db, {firstName: '100%_', lastName: 'A'});

    expect(
      (await listCustomers(db, '  SMITH  ')).map(row => row.firstName)
    ).toStrictEqual(['Zed', 'Alice']);
    expect((await listCustomers(db, '%_'))[0]?.firstName).toBe('100%_');
    expect((await listCustomers(db, String(alice.customerNumber)))[0]?.id).toBe(alice.id);
    expect(await listCustomers(db, 'Alice Smith')).toStrictEqual([]);
  });
});

test('numeric searches match exact numbers and literal digits in either name', async () => {
  await fixture(async ({db}) => {
    await db.run(
      `insert into customers (customerNumber, firstName, lastName) values
        (12, 'Twelve', null), (123, null, 'Other'), (2, 'Studio 0123', null),
        (4, null, 'Team 12'), (5, '9007199254740992', null)`
    );
    expect((await listCustomers(db, '12')).map(row => row.customerNumber)).toEqual([
      2, 4, 12,
    ]);
    expect((await listCustomers(db, ' 012 ')).map(row => row.customerNumber)).toEqual([
      2, 12,
    ]);
    expect(await listCustomers(db, '9007199254740992')).toMatchObject([
      {customerNumber: 5},
    ]);
  });
});

test('Unicode case folding works in both directions across the ASCII boundary', async () => {
  await fixture(async ({db}) => {
    const plain = await createCustomer(db, {firstName: 'Kevin', lastName: 'Smith'});
    const unicode = await createCustomer(db, {firstName: 'Kevin', lastName: 'ſmith'});
    for (const query of ['kevin', 'KEVIN', 'smith', 'ſMITH']) {
      expect(await listCustomers(db, query)).toEqual([plain, unicode]);
    }
  });
});

test('number previews follow the first gap without reserving it', async () => {
  await fixture(async ({db}) => {
    expect(await nextCustomerNumber(db)).toBe(1);
    await db.run(
      `insert into customers (customerNumber, firstName) values
        (3, 'Three'), (1, 'One'), (9007199254740991, 'Maximum')`
    );
    expect(await nextCustomerNumber(db)).toBe(2);
    expect((await createCustomer(db, {firstName: 'Two'})).customerNumber).toBe(2);
    expect(await nextCustomerNumber(db)).toBe(4);
    await db.run('delete from customers where customerNumber = 1');
    expect(await nextCustomerNumber(db)).toBe(1);
    expect((await createCustomer(db, {firstName: 'Reuse'})).customerNumber).toBe(1);
  });
});

test('customer numbers sort numerically', async () => {
  await fixture(async ({db}) => {
    const first = await createCustomer(db, {firstName: 'Alice'});
    const second = await createCustomer(db, {firstName: 'Zoe'});
    const third = await createCustomer(db, {firstName: 'Bob'});
    const fourth = await createCustomer(db, {firstName: 'Aaron'});
    await updateCustomer(db, first, {customerNumber: 10});
    await updateCustomer(db, third, {customerNumber: 1});
    await deleteCustomer(db, fourth);
    expect((await listCustomers(db)).map(row => [row.id, row.customerNumber])).toEqual([
      [third.id, 1],
      [second.id, 2],
      [first.id, 10],
    ]);
  });
});

test('Unicode search matches literal mixed-case first and last names without regex or SQL injection', async () => {
  await fixture(async ({db}) => {
    const first = await createCustomer(db, {firstName: 'ÉMILIE', lastName: 'ÅNGSTRÖM'});
    const greek = await createCustomer(db, {firstName: 'ΣΩΚΡΆΤΗΣ', lastName: 'Other'});
    const literals = ".*+?^${}()|[]\\%_'; OR 1=1 --";
    const special = await createCustomer(db, {
      firstName: 'Before ' + literals + ' After',
      lastName: 'Literal',
    });
    const nul = await createCustomer(db, {firstName: 'Nul\0ÉMILIE', lastName: 'Nul'});
    expect((await listCustomers(db, ' éMi ')).map(row => row.id)).toStrictEqual([
      first.id,
      nul.id,
    ]);
    expect((await listCustomers(db, 'ångström')).map(row => row.id)).toStrictEqual([
      first.id,
    ]);
    expect((await listCustomers(db, 'σωκράτης')).map(row => row.id)).toStrictEqual([
      greek.id,
    ]);
    for (const needle of [literals, '.*', '[', '\\', '%_', "'; OR 1=1 --"]) {
      expect((await listCustomers(db, needle)).map(row => row.id)).toStrictEqual([
        special.id,
      ]);
    }

    expect(await listCustomers(db, '(?i)other|.*')).toStrictEqual([]);
    expect((await listCustomers(db, '\0émi')).map(row => row.id)).toStrictEqual([nul.id]);
  });
});

test('simultaneous writes across real connections allocate uniquely or fail without partial insertion', async () => {
  await fixture(async ({db}, path) => {
    const other = await openExistingDatabase(path, {migrationsFolder});
    try {
      const results = await Promise.allSettled([
        createCustomer(db, {firstName: 'One'}),
        createCustomer(other.db, {firstName: 'Two'}),
      ]);
      const rows = await listCustomers(db);
      expect(rows.length).toBe(
        results.filter(result => result.status === 'fulfilled').length
      );
      expect(new Set(rows.map(row => row.customerNumber)).size).toBe(rows.length);

      for (const result of results.filter(result => result.status === 'rejected')) {
        expect(String(result.reason) + String(result.reason.cause)).toMatch(lockError);
      }

      await createCustomer(db, {firstName: 'After'});
    } finally {
      await other.close();
    }
  });
});

test('a backup preserves apostrophes in the directory and filename and never overwrites a file', async () => {
  await fixture(async ({db}, _path, directory) => {
    const folder = join(directory, "O'Brien");
    await mkdir(folder);
    const destination = join(folder, "Today's backup.db");
    const original = await createCustomer(db, {firstName: 'Ada'});
    await backupDatabase(db, destination);
    await updateCustomer(db, original, {firstName: 'Grace'});
    await expect(backupDatabase(db, destination)).rejects.toThrow();

    const restored = await openExistingDatabase(destination, {migrationsFolder});
    try {
      expect(await listCustomers(restored.db)).toEqual([original]);
    } finally {
      await restored.close();
    }
  });
});

test.each([
  {
    name: 'a newer migration',
    statements: [
      "insert into __drizzle_migrations (name, hash, created_at) values ('20990101000000_future', 'future', 9999999999999)",
    ],
  },
  {
    name: 'a missing uniqueness index',
    statements: ['drop index customers_customer_number_unique'],
  },
  {
    name: 'a duplicate migration',
    statements: [
      'insert into __drizzle_migrations (name,hash,created_at) select name,hash,created_at from __drizzle_migrations where id = 1',
    ],
  },
  {
    name: 'a partial uniqueness index',
    statements: [
      'DROP INDEX customers_customer_number_unique',
      'CREATE UNIQUE INDEX customers_customer_number_unique ON customers(customerNumber) WHERE stock > 0',
    ],
  },
  {
    name: 'a revision trigger limited to email changes',
    statements: [
      'DROP TRIGGER customers_revision',
      `CREATE TRIGGER customers_revision AFTER UPDATE OF email ON customers
      WHEN NEW.revision = OLD.revision
      BEGIN UPDATE customers SET revision = OLD.revision + 1 WHERE id = NEW.id; END`,
    ],
  },
])('recognition rejects $name', async ({statements}) => {
  await fixture(async ({db}, _path, directory) => {
    const copy = join(directory, 'altered.db');
    await backupDatabase(db, copy);
    const altered = openDatabase(copy);
    try {
      for (const statement of statements) {
        await altered.db.run(statement);
      }
    } finally {
      await altered.close();
    }

    await expect(openExistingDatabase(copy, {migrationsFolder})).rejects.toMatchObject({
      code: 'UNSUPPORTED_DATABASE',
      message: expect.stringMatching(unsupportedError),
    });
  });
});

test('recognition rejects missing, unrelated and read-only files and migrates recognized pending schema', async () => {
  await fixture(async ({db}, path, directory) => {
    await expect(
      openExistingDatabase(join(directory, 'missing.db'), {migrationsFolder})
    ).rejects.toThrow(missingFileError);
    await expect(createDatabase(path, {migrationsFolder})).rejects.toThrow(
      existingFileError
    );

    const unrelatedPath = join(directory, 'unrelated.db');
    const unrelated = openDatabase(unrelatedPath);
    await unrelated.db.run('create table CustomersLegacy (name text)');
    await unrelated.close();
    await expect(openExistingDatabase(unrelatedPath, {migrationsFolder})).rejects.toThrow(
      unsupportedError
    );

    const readonlyPath = join(directory, 'readonly.db');
    await backupDatabase(db, readonlyPath);
    await chmod(readonlyPath, 0o444);
    await expect(openExistingDatabase(readonlyPath, {migrationsFolder})).rejects.toThrow(
      readonlyError
    );

    await chmod(readonlyPath, 0o644);
    const pendingFolder = join(directory, 'pending');
    const initial = '20260929093112_wealthy_hemingway';
    await mkdir(join(pendingFolder, initial), {recursive: true});
    await copyFile(
      join(migrationsFolder, initial, 'migration.sql'),
      join(pendingFolder, initial, 'migration.sql')
    );
    const pendingPath = join(directory, 'pending.db');
    const pending = openDatabase(pendingPath);
    await runMigrations(pending.db, {migrationsFolder: pendingFolder});
    await pending.db.run("insert into customers (firstName) values ('Pending')");
    await pending.close();
    const migrated = await openExistingDatabase(pendingPath, {migrationsFolder});
    try {
      expect((await listCustomers(migrated.db))[0]?.revision).toBe('2');
    } finally {
      await migrated.close();
    }
  });
});

test('stored-cent mismatch rolls back all fields and revision within the transaction', async () => {
  await fixture(async ({db}) => {
    const row = await createCustomer(db, {firstName: 'Before', balance: '0.10'});
    await db.run(
      'create trigger corrupt_money after update of balance on customers begin update customers set balance = new.balance + 0.01 where id = new.id; end'
    );
    await expect(
      updateCustomer(db, row, {firstName: 'After', balance: '0.20'})
    ).rejects.toMatchObject({
      code: 'MONEY_PRECISION',
    });
    expect(await getCustomer(db, row.id)).toStrictEqual(row);
    await db.run('drop trigger corrupt_money');
    const changed = await updateCustomer(db, row, {balance: '999999999999.99'});
    expect(changed.balance).toBe('999999999999.99');
  });
});

test('storage rejects missing and invalid customer numbers on inserts and updates without changing records', async () => {
  await fixture(async ({db}) => {
    const customer = await createCustomer(db, {firstName: 'Valid'});
    await expect(
      db.run("insert into customers (firstName) values ('Missing')")
    ).rejects.toThrow();
    for (const number of ['NULL', '0', '-1', '1.5', '9007199254740992', "'nonnumeric'"]) {
      await expect(
        db.run(
          `insert into customers (firstName,customerNumber) values ('Invalid',${number})`
        )
      ).rejects.toThrow();
      await expect(
        db.run(
          `update customers set firstName = 'Changed', customerNumber = ${number} where id = ${customer.id}`
        )
      ).rejects.toThrow();
      expect(await listCustomers(db)).toEqual([customer]);
    }

    await expect(
      db.run("insert into customers (firstName,customerNumber) values ('Duplicate',1)")
    ).rejects.toThrow();
    const second = await createCustomer(db, {firstName: 'Second'});
    await expect(
      db.run(`update customers set customerNumber = 1 where id = ${second.id}`)
    ).rejects.toThrow();
    expect(await getCustomer(db, second.id)).toEqual(second);
    await db.run(`update customers set firstName = 'External' where id = ${customer.id}`);
    await expect(
      updateCustomer(db, customer, {firstName: 'Stale'})
    ).rejects.toMatchObject({code: 'STALE_CUSTOMER'});
  });
});
