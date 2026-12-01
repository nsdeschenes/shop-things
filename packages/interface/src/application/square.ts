import {queryOptions} from '@tanstack/react-query';

import type {Application} from './controller';

export const squareAppointmentsKey = ['square', 'appointments'] as const;

export function squareStatusOptions(application: Application) {
  return queryOptions({
    queryKey: ['square', 'status'],
    queryFn: async () => {
      const result = await application.getClient()?.square.status();
      if (result?.status === 'success') {
        return result.value;
      }

      throw new Error(
        result?.status === 'error'
          ? result.error.message
          : 'Could not check the Square connection.'
      );
    },
    staleTime: 30_000,
    retry: false,
  });
}
