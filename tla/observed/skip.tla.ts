import {imports} from './boundaryData.ts';

let choice = '';
let deleted = false;
let reviewed = false;

export function decide(action: 'skip' | 'add') {
  if (choice === '') {
    choice = action;
  }
}

export function deleteSavedCustomer() {
  if (choice !== '' && !reviewed) {
    deleted = true;
  }
}

export function recheck() {
  if (choice !== '') {
    reviewed = true;
  }
}

export function noReinclusionWithoutChoice() {
  if (!reviewed) {
    return true;
  }

  const result = imports.find(row => row.choice === choice && row.deleted === deleted)!;
  const skip = choice === 'skip';
  if (result.kind === 'changed') {
    return (result.firstChoice === 'skip') === skip;
  }

  const {imported, skippedCount} = result;
  return (
    skippedCount === (skip ? 1 : 0) &&
    imported.length === (skip ? 1 : 2) &&
    imported.some(row => row.customerNumber === 3 && row.firstName === 'Included') &&
    imported.some(row => row.customerNumber === 2 && row.firstName === 'Matched') !== skip
  );
}
