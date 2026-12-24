import {
  customerDatabaseAvailable,
  customerRequestsPaused,
  databaseFileActionsBlocked,
} from '../packages/interface/src/application/availability.ts';

let checked = false;
let correct = true;

export function check(
  phase: 'ready' | 'loading' | 'error',
  available: boolean,
  recoveryRequired: boolean,
  pendingFile: null | 'import',
  pendingTransition: boolean,
  reconciling: boolean,
  refreshingCustomers: boolean,
  saving: boolean,
  frozen: boolean
) {
  if (checked) {
    return;
  }

  checked = true;
  const state = {
    mode: 'live' as const,
    phase,
    database: {
      available,
      selectedPath: available ? 'A' : null,
      session: available ? 'live' : null,
      version: 1,
    },
    error: null,
    refreshError: null,
    recoveryRequired,
    pendingFile,
    pendingTransition,
    reconciling,
    refreshingCustomers,
  };
  const paused = pendingTransition || pendingFile !== null || reconciling;
  const blocked = phase !== 'ready' || paused || saving || frozen || refreshingCustomers;
  correct =
    customerRequestsPaused(state) === paused &&
    customerDatabaseAvailable(state) === (available && !recoveryRequired) &&
    databaseFileActionsBlocked(state, {saving, frozen}) === blocked;
}

export function pauseAndBlockAsRequired() {
  return correct;
}
