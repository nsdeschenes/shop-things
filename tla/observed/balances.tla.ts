import {balances} from './boundaryData.ts';

let index = -1;

export function store() {
  if (index + 1 < balances.length) {
    index++;
  }
}

export function centsSurvive() {
  return index < 0 || balances[index]!.stored === balances[index]!.expected;
}
