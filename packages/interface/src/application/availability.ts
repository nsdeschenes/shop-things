import type {ApplicationState} from './controller';

export function databaseTransitionPending(state: ApplicationState) {
  return state.pendingTransition || state.reconciling;
}

export function customerRequestsPaused(state: ApplicationState) {
  return Boolean(state.pendingFile) || databaseTransitionPending(state);
}

export function draftOperationPending({
  frozen,
  saving,
}: {
  frozen: boolean;
  saving: boolean;
}) {
  return frozen || saving;
}

export function databaseFileActionsBlocked(
  state: ApplicationState,
  protection: {frozen: boolean; saving: boolean}
) {
  return (
    state.phase !== 'ready' ||
    state.refreshingCustomers ||
    customerRequestsPaused(state) ||
    draftOperationPending(protection)
  );
}

export function customerDatabaseAvailable(state: ApplicationState) {
  return state.database?.available === true && !state.recoveryRequired;
}

export function readyCustomerDatabase(state: ApplicationState) {
  return state.phase === 'ready' && state.database?.available ? state.database : null;
}

export function databaseSetupVisible(state: ApplicationState) {
  return state.phase === 'ready' && !state.database?.available;
}
