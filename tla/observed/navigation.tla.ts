import {navigation} from './boundaryData.ts';

let index = -1;
let resolved = false;

export function navigate() {
  if (index + 1 === navigation.length) {
    return;
  }

  index++;
  const {approved, load, destination, target} = navigation[index]!;
  resolved = approved && (target === 'A' || (load === 'A' && target === destination));
}

export function retainUntilCommit() {
  if (index < 0) {
    return true;
  }

  const {approved, blocked, before, after, committed} = navigation[index]!;
  return (
    blocked === !approved &&
    before.name === 'Unsaved' &&
    after.name === (resolved && committed ? 'Saved' : 'Unsaved')
  );
}

export function tokenOnlyDuringApprovedLoad() {
  if (index < 0) {
    return true;
  }

  const {approved, before, after} = navigation[index]!;
  return before.token === approved && after.token === (approved && !resolved);
}
