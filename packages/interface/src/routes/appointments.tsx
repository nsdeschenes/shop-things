import {queryOptions, useQuery} from '@tanstack/react-query';
import {createFileRoute} from '@tanstack/react-router';
import {useSyncExternalStore} from 'react';
import {z} from 'zod';

import {customerListOptions} from '../application/customers';
import Appointments, {type LinkedCustomer} from '../components/appointments/appointments';
import {
  localDate,
  sampleAppointments,
  weekDates,
} from '../components/appointments/appointmentsModel';

export const appointmentsSearchSchema = z.object({
  date: z.iso.date().optional().catch(undefined),
  view: z.enum(['week', 'day']).optional().catch(undefined),
});
export type AppointmentsSearch = z.infer<typeof appointmentsSearchSchema>;

function sampleAppointmentsOptions(weekStart: string) {
  return queryOptions({
    queryKey: ['appointments', 'sample', weekStart],
    queryFn: () => Promise.resolve(sampleAppointments(weekStart)),
    initialData: () => sampleAppointments(weekStart),
    staleTime: Infinity,
  });
}

export const Route = createFileRoute('/appointments')({
  validateSearch: appointmentsSearchSchema,
  component: AppointmentsRoute,
});

function AppointmentsRoute() {
  const {application} = Route.useRouteContext();
  const state = useSyncExternalStore(application.subscribe, application.getState);
  const protection = useSyncExternalStore(
    application.protection.subscribe,
    application.protection.getState
  );
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const today = localDate(new Date());
  const appointments = useQuery(sampleAppointmentsOptions(weekDates(today)[0]!));
  const session = state.database?.session ?? '';
  const canLink =
    state.database?.available === true &&
    !state.recoveryRequired &&
    !state.pendingFile &&
    !state.pendingTransition &&
    !state.reconciling &&
    !protection.frozen;
  const query = useQuery({
    ...customerListOptions(application, session, ''),
    enabled: canLink,
  });
  const customers = new Map<string, LinkedCustomer>();
  const duplicates = new Set<string>();
  if (canLink && query.data) {
    for (const {customer} of query.data) {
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
  }

  return (
    <Appointments
      date={search.date ?? today}
      view={search.view ?? 'week'}
      customers={customers}
      appointments={appointments.data}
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
