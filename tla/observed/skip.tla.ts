import {imports} from './boundaryData.ts';

let choice = '';
let deleted = false;
let reviewed = false;
let skipped = false;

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
  if (choice === '' || reviewed) {
    return;
  }

  skipped = imports.find(
    row => row.choice === choice && row.deleted === deleted
  )!.skipped;
  reviewed = true;
}

export function noReinclusionWithoutChoice() {
  return !reviewed || skipped === (choice === 'skip');
}
