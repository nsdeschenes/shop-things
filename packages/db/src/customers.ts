import {and, eq, exists, inArray, min, ne, notInArray, or, sql} from 'drizzle-orm';
import {castToText} from 'drizzle-orm/sqlite-core';
import {Effect} from 'effect';

import type {AppDatabase} from './database.js';
import {attempt, DatabaseError, DatabaseNativeError, native} from './failure.js';
import type {DatabaseFailure} from './failure.js';
import {customers} from './schema.js';
import {transaction} from './transaction.js';

const textFields = [
  'firstName',
  'lastName',
  'address',
  'city',
  'province',
  'postalCode',
  'phone',
  'email',
  'comments',
] as const;

const customerDefaults = {
  firstName: '',
  lastName: '',
  address: '',
  city: '',
  province: '',
  postalCode: '',
  phone: '',
  email: '',
  comments: '',
  stock: 0,
  balance: 0,
  previousBalance: 0,
  donate: false,
};

export interface CustomerValues {
  firstName?: string;
  lastName?: string;
  address?: string;
  city?: string;
  province?: string;
  postalCode?: string;
  phone?: string;
  email?: string;
  comments?: string;
  stock?: number;
  balance?: string;
  previousBalance?: string;
  donate?: boolean;
  hasPickup?: boolean;
}

export interface CustomerChanges extends CustomerValues {
  customerNumber?: number;
}

type Row = typeof customers.$inferSelect;

export type CustomerData = Omit<
  typeof customers.$inferSelect,
  | 'revision'
  | 'balance'
  | 'previousBalance'
  | 'donate'
  | (typeof textFields)[number]
  | 'stock'
> & {
  revision: string;
  balance: string;
  previousBalance: string;
  donate: boolean;
  stock: number;
} & Record<(typeof textFields)[number], string>;

export interface CustomerRevision {
  id: number;
  revision: string;
}

const decimalMoneyPattern = /^-?\d+(?:\.\d{1,2})?$/;
const minusPattern = /^-/;
const customerNumberPattern = /^\d+$/;
const ascii = /^\p{ASCII}+$/u;
const foldsToAscii = /^\p{ASCII}+$/iu;
const regexMetacharacters = /[.*+?^${}()|[\]\\]/g;

function moneyCents(value: unknown): bigint {
  if (typeof value !== 'string' || !decimalMoneyPattern.test(value)) {
    throw new DatabaseError(
      'VALIDATION',
      'Money must be decimal text with at most two decimal places'
    );
  }

  const negative = value.startsWith('-');
  const [whole = '', fraction = ''] = value.replace(minusPattern, '').split('.');
  const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
  if (cents > 100000000000000n) {
    throw new DatabaseError('VALIDATION', 'Money exceeds one trillion');
  }

  return negative ? -cents : cents;
}

function money(value: unknown): number {
  return Number(moneyCents(value)) / 100;
}

function normalizedText(row: Row): Record<(typeof textFields)[number], string> {
  return Object.fromEntries(textFields.map(field => [field, row[field] ?? ''])) as Record<
    (typeof textFields)[number],
    string
  >;
}

function normalize(row: Row): CustomerData {
  return {
    ...row,
    ...normalizedText(row),
    stock: row.stock ?? customerDefaults.stock,
    balance: (row.balance ?? customerDefaults.balance).toFixed(2),
    previousBalance: (row.previousBalance ?? customerDefaults.previousBalance).toFixed(2),
    donate: row.donate ?? customerDefaults.donate,
    revision: String(row.revision),
  };
}

function validateText(key: string, value: unknown) {
  if (typeof value !== 'string') {
    throw new DatabaseError('VALIDATION', `${key} must be text`);
  }
}

function validateWholeNumber(key: string, value: unknown, minimum: number) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) {
    throw new DatabaseError('VALIDATION', `${key} must be a safe whole number`);
  }
}

function validateBoolean(label: string, value: unknown) {
  if (typeof value !== 'boolean') {
    throw new DatabaseError('VALIDATION', `${label} must be boolean`);
  }
}

const customerFieldValidators = new Map<string, (key: string, value: unknown) => void>([
  ...textFields.map(field => [field, validateText] as const),
  ['stock', (key, value) => validateWholeNumber(key, value, 0)],
  ['customerNumber', (key, value) => validateWholeNumber(key, value, 1)],
  ['donate', (_, value) => validateBoolean('Donate', value)],
  ['hasPickup', (_, value) => validateBoolean('Has pickup', value)],
  ['balance', (_, value) => money(value)],
  ['previousBalance', (_, value) => money(value)],
]);

function storedMoney(balance: string | undefined, previousBalance: string | undefined) {
  return {
    ...(balance !== undefined ? {balance: money(balance)} : {}),
    ...(previousBalance !== undefined ? {previousBalance: money(previousBalance)} : {}),
  };
}

function validate(values: CustomerChanges, creation: boolean) {
  if (!values || typeof values !== 'object' || Array.isArray(values)) {
    throw new DatabaseError('VALIDATION', 'Customer values must be an object');
  }

  for (const [key, value] of Object.entries(values)) {
    const validateField = customerFieldValidators.get(key);
    if (!validateField || (creation && key === 'customerNumber')) {
      throw new DatabaseError('VALIDATION', `Unknown customer field: ${key}`);
    }

    validateField(key, value);
  }

  const {balance, previousBalance, ...rest} = values;
  return {...rest, ...storedMoney(balance, previousBalance)};
}

function requireName(values: {firstName?: string | null; lastName?: string | null}) {
  if (!values.firstName?.trim() && !values.lastName?.trim()) {
    throw new DatabaseError('VALIDATION', 'A first or last name is required');
  }
}

function verifyMoney(row: Row, values: CustomerValues) {
  for (const key of ['balance', 'previousBalance'] as const) {
    if (
      values[key] !== undefined &&
      BigInt(Math.round((row[key] ?? 0) * 100)) !== moneyCents(values[key])
    ) {
      throw new DatabaseError(
        'MONEY_PRECISION',
        'Stored money did not preserve entered cents'
      );
    }
  }
}

function persistedCustomer(
  db: AppDatabase,
  id: number,
  values: CustomerValues,
  missingMessage: string
): Effect.Effect<CustomerData, DatabaseFailure> {
  return Effect.gen(function* () {
    const [stored] = yield* native(() =>
      db.select().from(customers).where(eq(customers.id, id))
    );
    if (!stored) {
      return yield* attempt(() => {
        throw new Error(missingMessage);
      });
    }

    yield* attempt(() => verifyMoney(stored, values));
    return normalize(stored);
  });
}

function translateError(error: DatabaseFailure): DatabaseFailure {
  const original = error instanceof DatabaseNativeError ? error.cause : error;
  if (
    (
      String(original) + (original instanceof Error ? String(original.cause) : '')
    ).includes('UNIQUE constraint failed: customers.customerNumber')
  ) {
    return new DatabaseError(
      'CUSTOMER_NUMBER_CONFLICT',
      'Customer number is already assigned'
    );
  }

  return error;
}

function customerSearch(needle: string) {
  if (!needle) {
    return undefined;
  }

  const digits = customerNumberPattern.test(needle);
  const pattern = '(?i)' + needle.replace(regexMetacharacters, '\\$&');

  function matchesName(field: 'firstName' | 'lastName') {
    const column = customers[field];
    if (digits) {
      return sql`instr(${column}, ${needle})`;
    }

    // Turso LOWER folds ASCII only. Reserve the expensive Unicode REGEXP for
    // names whose UTF-8 byte count differs from their character count.
    const matches = sql`${column} regexp ${pattern}`;
    const unicodeMatch = and(
      ne(sql`octet_length(${column})`, sql`length(${column})`),
      matches
    );
    if (!ascii.test(needle)) {
      // Some non-ASCII queries (e.g. K and ſ) also match entirely ASCII names.
      return foldsToAscii.test(needle) ? matches : unicodeMatch;
    }

    return or(sql`instr(lower(${column}), ${needle.toLowerCase()})`, unicodeMatch);
  }

  return or(
    matchesName('firstName'),
    matchesName('lastName'),
    digits && Number.isSafeInteger(Number(needle))
      ? eq(customers.customerNumber, Number(needle))
      : undefined
  );
}

export function listCustomers(
  db: AppDatabase,
  query: string | {customerNumber: number} = ''
): Effect.Effect<CustomerData[], DatabaseFailure> {
  return Effect.gen(function* () {
    const rows = yield* native(() =>
      db
        .select()
        .from(customers)
        .where(
          typeof query === 'string'
            ? customerSearch(query.trim())
            : eq(customers.customerNumber, query.customerNumber)
        )
        .orderBy(customers.customerNumber, customers.id)
    );
    return rows.map(normalize);
  });
}

export type ImportCustomer = Pick<
  CustomerData,
  'id' | 'customerNumber' | 'firstName' | 'lastName' | 'email' | 'phone'
>;

export function listImportCustomers(
  db: AppDatabase
): Effect.Effect<ImportCustomer[], DatabaseFailure> {
  const {id, customerNumber, firstName, lastName, email, phone} = customers;
  return Effect.gen(function* () {
    const rows = yield* native(() =>
      db
        .select({id, customerNumber, firstName, lastName, email, phone})
        .from(customers)
        .orderBy(customerNumber, id)
    );
    return rows.map(row => ({
      ...row,
      firstName: row.firstName ?? '',
      lastName: row.lastName ?? '',
      email: row.email ?? '',
      phone: row.phone ?? '',
    }));
  });
}

export function getCustomer(
  db: AppDatabase,
  id: number
): Effect.Effect<CustomerData | null, DatabaseFailure> {
  return Effect.gen(function* () {
    const [row] = yield* native(() =>
      db.select().from(customers).where(eq(customers.id, id))
    );
    return row ? normalize(row) : null;
  });
}

function increment(column: typeof customers.customerNumber | typeof customers.revision) {
  return sql<number>`${column} + 1`;
}

function nextCustomerNumberQuery(db: AppDatabase) {
  const {customerNumber} = customers;
  const assigned = db.select({customerNumber}).from(customers);
  const successor = increment(customerNumber);
  const firstNumberAssigned = exists(
    db.select({customerNumber}).from(customers).where(eq(customerNumber, 1))
  );
  return db
    .select({candidate: sql`coalesce(${min(successor)}, 1)`.mapWith(Number)})
    .from(customers)
    .where(and(firstNumberAssigned, notInArray(successor, assigned)));
}

export function nextCustomerNumber(
  db: AppDatabase
): Effect.Effect<number, DatabaseFailure> {
  return native(async () => {
    const row = await nextCustomerNumberQuery(db).get();
    if (!row) {
      throw new Error('Customer number query returned no row');
    }

    return row.candidate;
  });
}

export function createCustomer(
  db: AppDatabase,
  values: CustomerValues
): Effect.Effect<CustomerData, DatabaseFailure> {
  return Effect.gen(function* () {
    const parsed = yield* attempt(() => validate(values, true));
    yield* attempt(() => requireName(values));
    return yield* transaction(
      db,
      Effect.gen(function* () {
        const [row] = yield* native(() =>
          db
            .insert(customers)
            .values({
              ...customerDefaults,
              ...parsed,
              customerNumber: sql`${nextCustomerNumberQuery(db)}`,
            })
            .returning({id: customers.id})
        );
        if (!row) {
          return yield* attempt(() => {
            throw new Error('Customer insert returned no row');
          });
        }

        return yield* persistedCustomer(
          db,
          row.id,
          values,
          'Customer insert was not persisted'
        );
      })
    ).pipe(Effect.mapError(translateError));
  });
}

// Keep each multi-row statement below 999 bind parameters, even with every field set.
const importChunkSize = 50;

function importValues(value: CustomerChanges) {
  const parsed = validate(value, false);
  requireName(value);
  if (value.customerNumber === undefined) {
    throw new DatabaseError('VALIDATION', 'An import customer number is required');
  }

  return {...customerDefaults, ...parsed, customerNumber: value.customerNumber};
}

function importChunk(db: AppDatabase, values: CustomerChanges[]) {
  return Effect.gen(function* () {
    const rows = yield* attempt(() => values.map(importValues));
    const inserted = yield* native(() =>
      db.insert(customers).values(rows).returning({id: customers.id})
    );
    if (inserted.length !== rows.length) {
      return yield* attempt(() => {
        throw new Error('Customer import returned fewer rows than expected');
      });
    }

    // Read after triggers have run. Neither RETURNING nor IN guarantees plan order.
    const ids = inserted.map(row => row.id);
    const stored = yield* native(() =>
      db.select().from(customers).where(inArray(customers.id, ids))
    );
    const byNumber = new Map(stored.map(row => [row.customerNumber, row]));
    return yield* attempt(() =>
      rows.map(({customerNumber}, index) => {
        const row = byNumber.get(customerNumber);
        if (!row) {
          throw new Error('Imported customer was not persisted');
        }

        verifyMoney(row, values[index]!);
        return normalize(row);
      })
    );
  });
}

export function importCustomerBatch(
  db: AppDatabase,
  plan: (saved: CustomerData[]) => CustomerChanges[] | null
): Effect.Effect<CustomerData[] | null, DatabaseFailure> {
  return transaction(
    db,
    Effect.gen(function* () {
      const saved = yield* listCustomers(db);
      const values = yield* attempt(() => plan(saved));
      if (values === null) {
        return null;
      }

      const added: CustomerData[] = [];
      for (let offset = 0; offset < values.length; offset += importChunkSize) {
        const chunk = values.slice(offset, offset + importChunkSize);
        added.push(...(yield* importChunk(db, chunk)));
      }

      return added;
    }),
    {
      behavior: 'immediate',
      rollbackResult: result => result === null,
      retryRollbackFailure: true,
    }
  ).pipe(Effect.mapError(translateError));
}

export function updateCustomer(
  db: AppDatabase,
  reference: CustomerRevision,
  changes: CustomerChanges
): Effect.Effect<CustomerData, DatabaseFailure> {
  return Effect.gen(function* () {
    const parsed = yield* attempt(() => validate(changes, false));
    return yield* transaction(
      db,
      Effect.gen(function* () {
        const [old] = yield* native(() =>
          db
            .select({
              revision: customers.revision,
              firstName: customers.firstName,
              lastName: customers.lastName,
            })
            .from(customers)
            .where(eq(customers.id, reference.id))
        );
        if (!old) {
          return yield* Effect.fail(
            new DatabaseError('NOT_FOUND', 'Customer no longer exists')
          );
        }

        if (String(old.revision) !== reference.revision) {
          return yield* Effect.fail(
            new DatabaseError('STALE_CUSTOMER', 'Customer changed; reload before editing')
          );
        }

        yield* attempt(() => requireName({...old, ...changes}));
        const [row] = yield* native(() =>
          db
            .update(customers)
            .set({...parsed, revision: increment(customers.revision)})
            .where(
              and(eq(customers.id, reference.id), eq(customers.revision, old.revision))
            )
            .returning({id: customers.id})
        );
        if (!row) {
          return yield* Effect.fail(
            new DatabaseError('STALE_CUSTOMER', 'Customer changed; reload before editing')
          );
        }

        return yield* persistedCustomer(
          db,
          row.id,
          changes,
          'Customer update was not persisted'
        );
      })
    ).pipe(Effect.mapError(translateError));
  });
}

export function deleteCustomer(
  db: AppDatabase,
  reference: CustomerRevision
): Effect.Effect<void, DatabaseFailure> {
  return Effect.gen(function* () {
    const rows = yield* native(() =>
      db
        .delete(customers)
        .where(
          and(
            eq(customers.id, reference.id),
            eq(sql.param(reference.revision), castToText(customers.revision))
          )
        )
        .returning({id: customers.id})
    );
    if (!rows.length) {
      yield* Effect.fail(
        new DatabaseError(
          (yield* getCustomer(db, reference.id)) ? 'STALE_CUSTOMER' : 'NOT_FOUND',
          'Customer changed or no longer exists'
        )
      );
    }
  });
}
