import {redirect} from '@tanstack/react-router';
import {useSyncExternalStore} from 'react';

import type {Application, RequestScope} from './controller';

export function useCustomerRouteState(application: Application) {
  const state = useSyncExternalStore(application.subscribe, application.getState);
  const {frozen} = useSyncExternalStore(
    application.protection.subscribe,
    application.protection.getState
  );
  const session = state.database?.session ?? '';
  const available = state.database?.available === true && !state.recoveryRequired;
  const disabled = !available || state.pendingTransition || state.reconciling || frozen;
  return {state, session, available, disabled};
}

export async function waitForApplication(application: Application) {
  if (application.getState().phase !== 'loading') {
    return;
  }

  await new Promise<void>(resolve => {
    const stop = application.subscribe(() => {
      if (application.getState().phase !== 'loading') {
        stop();
        resolve();
      }
    });
  });
}

export function admitCustomerRoute({
  context: {application},
  cause,
  location,
}: {
  context: {application: Application};
  cause: 'preload' | 'enter' | 'stay';
  location: {state: object};
}) {
  const state = application.getState();
  // Staying on an admitted route retains its editor through database outages.
  if (
    cause !== 'stay' &&
    (state.phase !== 'ready' || !state.database?.available || state.recoveryRequired)
  ) {
    throw redirect({to: '/'});
  }

  const token: unknown = Reflect.get(location.state, 'customerNavigationRead');
  const scope: RequestScope = {
    navigationReadToken: typeof token === 'string' ? token : undefined,
  };
  const canRead =
    state.database?.available &&
    !state.recoveryRequired &&
    (!application.protection.getState().frozen ||
      application.protection.isNavigationReadCurrent(scope.navigationReadToken ?? ''));
  return {
    session: state.database?.session,
    readScope: canRead ? scope : undefined,
  };
}
