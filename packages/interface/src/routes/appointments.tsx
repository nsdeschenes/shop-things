import type {CustomerRecord} from '@shop-things/contract';
import {queryOptions, useQuery} from '@tanstack/react-query';
import {createFileRoute, Link} from '@tanstack/react-router';
import {useState, useSyncExternalStore} from 'react';
import {z} from 'zod';

import {
  customerDatabaseAvailable,
  customerRequestsPaused,
} from '../application/availability';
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

const appointmentsSearchSchema = z.object({
  date: z.iso.date().optional().catch(undefined),
  view: z.enum(['week', 'day']).optional().catch(undefined),
});
export type AppointmentsSearch = z.infer<typeof appointmentsSearchSchema>;

function localMidnight(date: string): string {
  const time = parseLocalDate(date);
  time.setHours(0, 0, 0, 0);
  return time.toISOString();
}

function appointmentsOptions(application: Application, date: string, preview: boolean) {
  const weekStart = weekDates(date)[0]!;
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

      return result.value;
    },
    initialData: preview ? () => sampleAppointments(weekStart) : undefined,
    staleTime: preview ? Infinity : 30_000,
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
  enabled: boolean
) {
  const session = state.database?.session ?? '';
  const canLink =
    enabled && customerDatabaseAvailable(state) && !customerRequestsPaused(state);
  const query = useQuery({
    ...customerListOptions(application, session, ''),
    enabled: canLink,
  });

  if (canLink && query.isLoading) {
    return undefined;
  }

  return linkedCustomers(canLink ? query.data : undefined);
}

function appointmentConnectionSettings(
  preview: boolean,
  status: {isError: boolean; data: {configured: boolean} | undefined}
) {
  if (preview) {
    return {needsSetup: false, connectionLink: undefined};
  }

  if (status.isError) {
    return {
      needsSetup: false,
      connectionLink: <Link to="/settings/appointments">Open Square Settings</Link>,
    };
  }

  return {needsSetup: status.data?.configured === false, connectionLink: undefined};
}

function useAppointmentWeek(
  application: Application,
  selectedDate: string | undefined,
  preview: boolean
) {
  const [today, setToday] = useState(() => localDate(new Date()));
  const date = selectedDate ?? today;
  const square = useQuery({
    ...squareStatusOptions(application),
    enabled: !preview,
  });
  const connected = preview || square.data?.configured === true;
  const appointments = useQuery({
    ...appointmentsOptions(application, date, preview),
    enabled: connected,
  });
  return {
    date,
    connected,
    ...appointmentConnectionSettings(preview, square),
    appointments: connected ? appointments.data : undefined,
    error: square.error?.message ?? appointments.error?.message,
    loading: square.isLoading || appointments.isLoading,
    canRefresh: connected,
    refreshing: appointments.isFetching,
    lastRefreshedAt: appointments.dataUpdatedAt,
    onRefresh: () => {
      const now = localDate(new Date());
      const {queryKey} = appointmentsOptions(application, selectedDate ?? now, preview);
      void application.queryClient.invalidateQueries({queryKey, exact: true});
      setToday(now);
    },
  };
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
  const preview = state.mode === 'preview';
  const week = useAppointmentWeek(application, search.date, preview);
  const customers = useLinkedCustomers(
    application,
    state,
    week.connected && !protection.frozen
  );

  return (
    <Appointments
      date={week.date}
      view={search.view ?? 'week'}
      customers={customers}
      preview={preview}
      week={week}
      onChange={next => {
        void navigate({search: next, replace: true});
      }}
    />
  );
}
