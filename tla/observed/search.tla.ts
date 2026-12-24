import {desktop, preview} from './customerData.ts';

let query: string | null = null;

export function search(
  input:
    | ''
    | 'ANNE'
    | '1'
    | ' 01 '
    | '0002'
    | 'smith'
    | 'ſMITH'
    | '%_[.'
    | 'missing'
    | '5'
    | '1.0'
    | ' 3 '
) {
  if (query === null) {
    query = input;
  }
}

export function sameCustomerNumbers() {
  return (
    query === null ||
    (desktop.searches[query] !== undefined &&
      desktop.searches[query] === preview.searches[query])
  );
}
