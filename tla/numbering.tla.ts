import {numberCustomerImportRows} from '../packages/electron/src/customerImportNumbers.ts';

let checked = false;
let unique = true;
let preserved = true;
let countCorrect = true;
let omitted = true;

function expectedNumber(
  requested: number | null,
  taken: number[],
  reserved: Set<number | null>
) {
  if (requested !== null && !taken.includes(requested)) {
    return requested;
  }

  return [1, 2, 3, 4, 5].find(n => !taken.includes(n) && !reserved.has(n));
}

export function allocate(
  a: null | 1 | 2 | 3,
  b: null | 1 | 2 | 3,
  c: null | 1 | 2 | 3,
  saved: 0 | 1 | 2 | 3,
  mask: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7
) {
  if (checked) {
    return;
  }

  checked = true;
  const rows = [a, b, c].map((sourceCustomerNumber, index) => ({
    recordNumber: index + 1,
    sourceCustomerNumber,
    assignedCustomerNumber: null,
    choice: 'include' as const,
    matches: [],
    values: {
      firstName: 'Anne',
      lastName: 'Smith',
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
  }));
  const included = new Set(
    rows.filter((_, index) => mask & (1 << index)).map(row => row.recordNumber)
  );
  const taken: number[] = saved ? [saved] : [];
  const plan = numberCustomerImportRows(rows, taken, included);
  const reserved = new Set<number | null>(
    rows
      .filter(row => included.has(row.recordNumber))
      .map(row => row.sourceCustomerNumber)
  );
  let changes = 0;
  for (const [index, row] of rows.entries()) {
    const assigned = plan.rows[index]!.assignedCustomerNumber;
    if (!included.has(row.recordNumber)) {
      omitted &&= assigned === null;
      continue;
    }

    if (assigned === null || assigned < 1 || taken.includes(assigned)) {
      unique = false;
      continue;
    }

    const requested = row.sourceCustomerNumber;
    preserved &&= assigned === expectedNumber(requested, taken, reserved);
    changes += Number(assigned !== requested);

    taken.push(assigned);
  }

  countCorrect = changes === plan.numberChangeCount;
}

export function noDuplicateNumber() {
  return unique;
}

export function reservesThenUsesFirstGap() {
  return preserved;
}

export function skipsHaveNoNumber() {
  return omitted;
}

export function accurateChangeCount() {
  return countCorrect;
}
