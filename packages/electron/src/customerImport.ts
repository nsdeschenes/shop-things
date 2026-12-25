import {randomUUID} from 'node:crypto';
import {open} from 'node:fs/promises';
import {basename} from 'node:path';

import type {ImportReview, ImportRow} from '@shop-things/contract';
import {Effect, Exit} from 'effect';

import {NativeFailure, native} from './effectBoundary.js';
import {customerFields, legacyCustomerFields} from './files.js';

type CsvRecord = Record<(typeof legacyCustomerFields)[number], string> & {
  hasPickup?: string;
};

const digitsPattern = /^\d+$/;
const moneyPattern = /^-?\d+(?:\.\d{1,2})?$/;
const minusPattern = /^-/;
const maxBytes = 10485760;

function readQuotedCell(text: string, start: number): {value: string; end: number} {
  let position = start + 1;
  let value = '';
  while (true) {
    const quote = text.indexOf('"', position);
    if (quote === -1) {
      throw new Error('A quoted cell is missing its closing quote.');
    }

    if (text[quote + 1] !== '"') {
      return {value: value + text.slice(position, quote), end: quote + 1};
    }

    value += text.slice(position, quote + 1);
    position = quote + 2;
  }
}

function skipRecordEndings(text: string, position: number) {
  while (position < text.length) {
    if (text[position] === '\n') {
      position++;
    } else if (text[position] === '\r') {
      if (text[position + 1] !== '\n') {
        throw new Error('Use LF or CRLF record endings.');
      }

      position += 2;
    } else {
      break;
    }
  }

  return position;
}

function readCsvRecord(text: string, position: number, width: number) {
  const cells: string[] = [];
  const unquotedCell = /[^,"\r\n]*/y;
  while (true) {
    if (text[position] === '"') {
      const {value, end} = readQuotedCell(text, position);
      cells.push(value);
      position = end;
    } else {
      unquotedCell.lastIndex = position;
      cells.push(unquotedCell.exec(text)![0]);
      position = unquotedCell.lastIndex;
    }

    if (text[position] !== ',' || cells.length === width) {
      break;
    }

    position++;
  }

  const delimiter = text[position];
  if (delimiter !== undefined && !['\n', '\r', ','].includes(delimiter)) {
    throw new Error('Malformed CSV quoting.');
  }

  return {cells, end: position, overflow: delimiter === ','};
}

function validHeader(cells: string[]) {
  const fields = cells.includes('hasPickup') ? customerFields : legacyCustomerFields;
  return cells.length === fields.length && fields.every(field => cells.includes(field));
}

function parseCsv(text: string) {
  const records: string[][] = [];
  let position = skipRecordEndings(text, 0);
  if (position === text.length) {
    return {header: undefined, records};
  }

  const first = readCsvRecord(text, position, customerFields.length);
  const header = first.cells;
  if (first.overflow || !validHeader(header)) {
    return {
      column: 'header',
      recordNumber: null,
      reason:
        'Use each exported column name exactly once. Only hasPickup may be omitted.',
    };
  }

  position = skipRecordEndings(text, first.end);
  while (position < text.length) {
    if (records.length === 10_000) {
      throw new Error('Files must contain at most 10,000 customer records.');
    }

    const record = readCsvRecord(text, position, header.length);
    if (record.overflow || record.cells.length !== header.length) {
      return {
        column: 'file',
        recordNumber: records.length + 1,
        reason: `Each customer record must contain exactly ${header.length} cells.`,
      };
    }

    records.push(record.cells);
    position = skipRecordEndings(text, record.end);
  }

  return {header, records};
}

function readCsvFile(path: string) {
  return Effect.gen(function* () {
    const file = yield* native(() => open(path, 'r'));
    const read = yield* Effect.exit(
      Effect.gen(function* () {
        if ((yield* native(() => file.stat())).size > maxBytes) {
          return null;
        }

        const bytes = Buffer.alloc(maxBytes + 1);
        let size = 0;
        while (size < bytes.length) {
          const result = yield* native(() =>
            file.read(bytes, size, bytes.length - size, null)
          );
          if (!result.bytesRead) {
            break;
          }

          size += result.bytesRead;
        }

        return size > maxBytes ? null : bytes.subarray(0, size);
      })
    );
    yield* native(() => file.close());
    if (Exit.isFailure(read)) {
      return yield* Effect.failCause(read.cause);
    }

    return read.value;
  });
}

function csvErrorReason(error: unknown): string {
  if (error instanceof TypeError) {
    return 'The file must contain valid UTF-8 text.';
  }

  return error instanceof Error ? error.message : 'Malformed CSV.';
}

function reviewRecords(review: ImportReview, header: string[], records: string[][]) {
  let detailCount = 0;
  records.forEach((cells, index) => {
    const recordNumber = index + 1;
    const source = Object.fromEntries(
      header.map((field, position) => [field, cells[position]])
    ) as CsvRecord;
    let invalid = false;
    function diagnostic(column: string, reason: string) {
      invalid = true;
      detailCount++;
      if (review.diagnostics.length < 100) {
        review.diagnostics.push({recordNumber, column, reason});
      }
    }

    function integer(column: 'customerNumber' | 'stock') {
      const value = source[column];
      if (value === '') {
        return column === 'stock' ? 0 : null;
      }

      const number = Number(value);
      if (
        !digitsPattern.test(value) ||
        !Number.isSafeInteger(number) ||
        number < (column === 'stock' ? 0 : 1)
      ) {
        diagnostic(
          column,
          'Enter decimal digits for a safe whole number' +
            (column === 'customerNumber'
              ? ' greater than zero, or leave empty.'
              : ' zero or greater.')
        );
      }

      return number;
    }

    function money(column: 'balance' | 'previousBalance') {
      const value = source[column];
      if (value === '') {
        return '0.00';
      }

      if (!moneyPattern.test(value)) {
        diagnostic(column, 'Enter decimal money with at most two decimal places.');
      } else {
        const [whole = '', fraction = ''] = value.replace(minusPattern, '').split('.');
        const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
        if (cents > 100000000000000n) {
          diagnostic(column, 'Money must not exceed one trillion in absolute value.');
        } else if (
          BigInt(
            Math.round((Number(value.startsWith('-') ? -cents : cents) / 100) * 100)
          ) !== (value.startsWith('-') ? -cents : cents)
        ) {
          diagnostic(column, 'Money must preserve the entered cents exactly.');
        }
      }

      return value;
    }

    function booleanField(column: 'donate' | 'hasPickup') {
      const value = source[column];
      if (value === undefined) {
        return false;
      }

      if (!['true', 'false', '1', '0'].includes(value)) {
        diagnostic(column, 'Use exactly true, false, 1, or 0.');
      }

      return value === 'true' || value === '1';
    }

    if (!source.firstName.trim() && !source.lastName.trim()) {
      diagnostic('firstName', 'Enter a first or last name.');
    }

    const sourceCustomerNumber = integer('customerNumber');
    const stock = integer('stock') ?? 0;
    const balance = money('balance');
    const previousBalance = money('previousBalance');

    const values: ImportRow['values'] = {
      firstName: source.firstName,
      lastName: source.lastName,
      address: source.address,
      city: source.city,
      province: source.province,
      postalCode: source.postalCode,
      phone: source.phone,
      email: source.email,
      comments: source.comments,
      stock,
      balance,
      previousBalance,
      donate: booleanField('donate'),
      hasPickup: booleanField('hasPickup'),
    };
    if (invalid) {
      review.invalidRecordCount++;
    } else {
      review.rows.push({
        recordNumber,
        sourceCustomerNumber,
        assignedCustomerNumber: null,
        values,
        matches: [],
        choice: 'include',
      });
    }
  });
  review.omittedDiagnosticCount = detailCount - review.diagnostics.length;
  if (review.invalidRecordCount) {
    review.status = 'rejected';
    review.rows = [];
  } else if (review.rows.length) {
    review.status = 'ready';
  }
}

export function readCustomerImportEffect(
  path: string,
  session: string
): Effect.Effect<ImportReview, NativeFailure> {
  return Effect.gen(function* () {
    const review: ImportReview = {
      importId: randomUUID(),
      session,
      fileName: basename(path),
      status: 'empty',
      rows: [],
      matchGroups: [],
      diagnostics: [],
      sourceRecordCount: 0,
      includedCount: 0,
      skippedCount: 0,
      unresolvedCount: 0,
      choicesResolved: true,
      invalidRecordCount: 0,
      omittedDiagnosticCount: 0,
      numberChangeCount: 0,
    };
    function reject(reason: string, recordNumber: number | null = null, column = 'file') {
      review.status = 'rejected';
      review.rows = [];
      review.diagnostics = [{recordNumber, column, reason}];
      return review;
    }

    const bytes = yield* readCsvFile(path);
    if (bytes === null) {
      return reject('Files must be 10 MiB or smaller.');
    }

    let parsed: ReturnType<typeof parseCsv>;
    try {
      parsed = parseCsv(new TextDecoder('utf-8', {fatal: true}).decode(bytes));
    } catch (error) {
      return reject(csvErrorReason(error));
    }

    if (parsed.reason !== undefined) {
      return reject(parsed.reason, parsed.recordNumber, parsed.column);
    }

    if (parsed.header) {
      review.sourceRecordCount = parsed.records.length;
      reviewRecords(review, parsed.header, parsed.records);
    }

    return review;
  }).pipe(Effect.uninterruptible);
}
