import {desktop, preview} from './customerData.ts';

let mode = '';
let first = '';
let history: (typeof preview.histories)[string] | null = null;
let expectedResult = '';
let expectedName = '';
let expectedRevision = '';

export function writerA(
  platform: 'preview' | 'desktop',
  operation: 'none' | 'edit' | 'delete' | 'invalid'
) {
  if (!mode) {
    mode = platform;
    first = operation;
  }
}

function writeResult(ref: string) {
  if (ref === 'wrongSession') {
    return 'STALE_SESSION';
  }

  if (first === 'delete') {
    return 'CUSTOMER_DELETED';
  }

  if (ref === 'badRevision' || (first === 'edit' && ref === 'old')) {
    return 'STALE_REVISION';
  }

  return 'success';
}

export function writerB(
  operation: 'edit' | 'delete',
  ref: 'old' | 'latest' | 'wrongSession' | 'badRevision'
) {
  if (!mode || history !== null) {
    return;
  }

  const key = [first, operation, ref].join('/');
  const observed = (mode === 'preview' ? preview : desktop).histories[key];
  if (!observed) {
    throw new Error('Missing customer history');
  }

  history = observed;
  expectedResult = writeResult(ref);
  if (first === 'delete' || (expectedResult === 'success' && operation === 'delete')) {
    expectedName = 'CUSTOMER_DELETED';
    expectedRevision = 'deleted';
  } else if (expectedResult === 'success') {
    expectedName = 'Bob';
    expectedRevision = 'updated';
  } else {
    expectedName = first === 'edit' ? 'Alice' : 'Anne';
    expectedRevision = first === 'edit' ? 'Alice' : 'original';
  }
}

export function outcomeMatches() {
  const initial =
    first === 'invalid' ? 'VALIDATION' : first === 'none' ? 'none' : 'success';
  return (
    history === null || (history.initial === initial && history.result === expectedResult)
  );
}

export function noStaleWriteOrRevival() {
  return (
    history === null ||
    (history.name === expectedName && history.revision === expectedRevision)
  );
}

export function preservesOtherFields() {
  return (
    history === null ||
    expectedRevision === 'deleted' ||
    (history.balance === '12.34' && history.pickup === false)
  );
}
