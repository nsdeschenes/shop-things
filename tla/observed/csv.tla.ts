import {desktop} from './customerData.ts';

let phase = 'original';
let pickup = false;
let donate = false;
let importedPickup = false;
let otherFields = true;

export function exportCsv(hasPickup: boolean, donation: boolean) {
  if (phase === 'original') {
    pickup = hasPickup;
    donate = donation;
    phase = 'exported';
  }
}

export function importCsv() {
  if (phase !== 'exported') {
    return;
  }

  const pair = desktop.rows.find(
    row => row.original.hasPickup === pickup && row.original.donate === donate
  );
  if (!pair) {
    throw new Error('Missing CSV round trip');
  }

  importedPickup = pair.returned.hasPickup;
  const fields = Object.keys(pair.original) as (keyof typeof pair.original)[];
  otherFields = fields.every(
    key => key === 'hasPickup' || pair.original[key] === pair.returned[key]
  );
  phase = 'review';
}

export function pickupSurvives() {
  return phase !== 'review' || pickup === importedPickup;
}

export function otherFieldsSurvive() {
  return otherFields;
}
