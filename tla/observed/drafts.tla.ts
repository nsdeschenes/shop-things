import {outcomes} from './customerData.ts';

let row: (typeof outcomes)[number] | null = null;

export function saveDuringPreparation(
  edit: boolean,
  success: boolean,
  stale: 'none' | 'document' | 'request',
  committed: boolean
) {
  if (row !== null) {
    return;
  }

  const observed = outcomes.find(
    item =>
      item.edited === edit &&
      item.saved === success &&
      item.stale === stale &&
      item.committed === committed
  );
  if (!observed) {
    throw new Error('Missing draft outcome');
  }

  row = observed;
}

export function reportsPostSaveDirtiness() {
  return row === null || (row.frozen && row.dirty === (row.edited || !row.saved));
}

export function matchingResolutionOnly() {
  return (
    row === null ||
    (row.accepted === (row.stale === 'none') && row.stillFrozen === !row.accepted)
  );
}

export function retainsAbortedDraft() {
  if (row === null) {
    return true;
  }

  return row.accepted && row.committed
    ? row.resets === 1
    : row.resets === 0 && row.name === (row.edited ? 'Newer' : 'Submitted');
}
