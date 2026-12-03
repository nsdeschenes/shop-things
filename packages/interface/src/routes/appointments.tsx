import type {CustomerRecord} from '@shop-things/contract';
import {queryOptions, useQuery} from '@tanstack/react-query';
import {createFileRoute, Link} from '@tanstack/react-router';
import {useSyncExternalStore} from 'react';
import {z} from 'zod';

import type {Application, ApplicationState} from '../application/controller';
import {customerListOptions} from '../application/customers';
import {squareAppointmentsKey, squareStatusOptions} from '../application/square';
import Appointments, {type LinkedCustomer} from '../components/appointments/appointments';
import {
  addDays,
  localDate,
  parseLocalDate,
  sampleAppointments,
  weekDates,
} from '../components/appointments/appointmentsModel';

export const appointmentsSearchSchema = z.object({
  date: z.iso.date().optional().catch(undefined),
  view: z.enum(['week', 'day']).optional().catch(undefined),
});
export type AppointmentsSearch = z.infer<typeof appointmentsSearchSchema>;

function localMidnight(date: string): string {
  const time = parseLocalDate(date);
  time.setHours(0, 0, 0, 0);
  return time.toISOString();
}

function appointmentsOptions(
  application: Application,
  weekStart: string,
  preview: boolean
) {
  return queryOptions({
    queryKey: [...squareAppointmentsKey, preview, weekStart],
    queryFn: async () => {
      if (preview) {
        return sampleAppointments(weekStart);
      }

      const result = await application.getClient()?.square.listAppointments({
        startAt: localMidnight(weekStart),
        endAt: localMidnight(addDays(weekStart, 7)),
      });
      if (result?.status !== 'success') {
        throw new Error(
          result?.status === 'error'
            ? result.error.message
            : 'Could not load appointments.'
        );
      }

      return result.value.map(({startAt, ...appointment}) => {
        const start = new Date(startAt);
        const hours = String(start.getHours()).padStart(2, '0');
        const minutes = String(start.getMinutes()).padStart(2, '0');
        return {...appointment, localStart: `${localDate(start)}T${hours}:${minutes}`};
      });
    },
    initialData: preview ? () => sampleAppointments(weekStart) : undefined,
    staleTime: preview ? Infinity : 30_000,
    retry: false,
  });
}

export const Route = createFileRoute('/appointments')({
  validateSearch: appointmentsSearchSchema,
  component: AppointmentsRoute,
});

function linkedCustomers(records: readonly CustomerRecord[] = []) {
  const customers = new Map<string, LinkedCustomer>();
  const duplicates = new Set<string>();
  for (const {customer} of records) {
    const email = customer.email.trim().toLowerCase();
    if (!email) {
      continue;
    }

    if (customers.has(email)) {
      duplicates.add(email);
    }

    customers.set(email, {
      id: customer.id,
      customerNumber: customer.customerNumber,
    });
  }

  for (const email of duplicates) {
    customers.delete(email);
  }

  return customers;
}

function useLinkedCustomers(
  application: Application,
  state: ApplicationState,
  frozen: boolean
) {
  const session = state.database?.session ?? '';
  const canLink =
    state.database?.available === true &&
    !state.recoveryRequired &&
    !state.pendingFile &&
    !state.pendingTransition &&
    !state.reconciling &&
    !frozen;
  const query = useQuery({
    ...customerListOptions(application, session, ''),
    enabled: canLink,
  });

  return linkedCustomers(canLink ? query.data : undefined);
}

function AppointmentsRoute() {
  const {application} = Route.useRouteContext();
  const state = useSyncExternalStore(application.subscribe, application.getState);
  const protection = useSyncExternalStore(
    application.protection.subscribe,
    application.protection.getState
  );
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const date = search.date ?? localDate(new Date());
  const preview = state.mode === 'preview';
  const square = useQuery({
    ...squareStatusOptions(application),
    enabled: !preview,
  });
  const connected = preview || square.data?.configured === true;
  const appointments = useQuery({
    ...appointmentsOptions(application, weekDates(date)[0]!, preview),
    enabled: connected,
  });
  const customers = useLinkedCustomers(application, state, protection.frozen);

  return (
    <Appointments
      date={date}
      view={search.view ?? 'week'}
      customers={customers}
      appointments={connected ? appointments.data : undefined}
      preview={preview}
      error={square.error?.message ?? appointments.error?.message}
      loading={square.isLoading || appointments.isLoading}
      canRefresh={connected}
      needsSetup={!preview && !square.isError && square.data?.configured === false}
      connectionLink={
        !preview && square.isError ? (
          <Link to="/settings/appointments">Open Square Settings</Link>
        ) : undefined
      }
      refreshing={appointments.isFetching}
      lastRefreshedAt={appointments.dataUpdatedAt}
      onRefresh={() => {
        void appointments.refetch();
      }}
      onChange={next => {
        void navigate({search: next, replace: true});
      }}
    />
  );
}
