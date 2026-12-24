import {deliveries} from './boundaryData.ts';

let current: {version: number; available: boolean} | null = null;
let highest = -1;
let lastCorrect = true;

export function deliver(version: 0 | 1 | 2 | 3, available: boolean) {
  const prior = current;
  const delivery = deliveries.find(
    ({previous, incoming}) =>
      previous?.version === prior?.version &&
      previous?.available === prior?.available &&
      incoming.version === version &&
      incoming.available === available
  )!;
  current = delivery.current;
  lastCorrect = current.available === (version > highest ? available : prior!.available);
  highest = Math.max(highest, version);
}

export function neverRegresses() {
  return current === null ? highest === -1 : current.version === highest;
}

export function staleCannotReplace() {
  return lastCorrect;
}
