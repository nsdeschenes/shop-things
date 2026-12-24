import {bridges} from './boundaryData.ts';

let index = -1;

export function inspect() {
  if (index + 1 < bridges.length) {
    index++;
  }
}

export function completeBridgeOnly() {
  return index < 0 || bridges[index]!.accepted === (bridges[index]!.omit === null);
}
