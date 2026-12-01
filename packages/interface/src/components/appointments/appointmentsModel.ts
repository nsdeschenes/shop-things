export type Appointment = {
  id: string;
  localStart: string;
  durationMinutes: number | null;
  transitionMinutes?: number;
  name: string;
  service: string;
  customerEmail?: string;
};

export function localDate(date: Date): string {
  return `${String(date.getFullYear()).padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function parseLocalDate(date: string): Date {
  const [year, month, day] = date.split('-').map(Number);
  const result = new Date(0);
  result.setFullYear(year!, month! - 1, day!);
  result.setHours(12, 0, 0, 0);
  return result;
}

export function addDays(date: string, amount: number): string {
  const next = parseLocalDate(date);
  next.setDate(next.getDate() + amount);
  return localDate(next);
}

export function weekDates(date: string): string[] {
  const sunday = addDays(date, -parseLocalDate(date).getDay());
  return Array.from({length: 7}, (_, index) => addDays(sunday, index));
}

export function sampleAppointments(weekStart: string): readonly Appointment[] {
  function mockAppointment(
    id: string,
    day: number,
    time: string,
    durationMinutes: number,
    name: string,
    service: string,
    customerEmail?: string
  ): Appointment {
    return {
      id,
      localStart: `${addDays(weekStart, day)}T${time}`,
      durationMinutes,
      name,
      service,
      customerEmail,
    };
  }

  return [
    mockAppointment(
      'mock-1',
      1,
      '11:00',
      30,
      'Jon Bell',
      'Consultation',
      'jon@example.com'
    ),
    mockAppointment(
      'mock-2',
      2,
      '14:00',
      45,
      'Priya Patel',
      'Fitting',
      'priya@example.com'
    ),
    mockAppointment(
      'mock-3',
      3,
      '09:00',
      45,
      'Amelia Hart',
      'Fitting',
      'amelia@example.com'
    ),
    mockAppointment('mock-4', 3, '10:30', 30, 'Noah Chen', 'Consultation'),
    mockAppointment(
      'mock-5',
      3,
      '13:15',
      15,
      'Priya Patel',
      'Pickup',
      'priya@example.com'
    ),
    mockAppointment(
      'mock-6',
      4,
      '10:00',
      30,
      'Amelia Hart',
      'Follow-up',
      'amelia@example.com'
    ),
    mockAppointment('mock-7', 5, '11:30', 15, 'Jon Bell', 'Pickup', 'jon@example.com'),
    mockAppointment(
      'mock-8',
      6,
      '10:00',
      45,
      'Priya Patel',
      'Fitting',
      'priya@example.com'
    ),
    mockAppointment(
      'mock-9',
      6,
      '12:00',
      15,
      'Amelia Hart',
      'Pickup',
      'amelia@example.com'
    ),
  ];
}

export function startMinutes(appointment: Appointment): number {
  const [hour, minute] = appointment.localStart.slice(11).split(':').map(Number);
  return hour! * 60 + minute!;
}

export type DayEntry =
  | {kind: 'appointment'; appointment: Appointment}
  | {kind: 'gap'; start: number; end: number};

export function dayEntries(
  appointments: readonly Appointment[],
  date: string
): DayEntry[] {
  const bookings = appointments
    .filter(booking => booking.localStart.slice(0, 10) === date)
    .toSorted((a, b) => startMinutes(a) - startMinutes(b));
  const entries: DayEntry[] = [];
  let latestEnd: number | undefined;
  let unknownEndSince: number | undefined;
  for (const appointment of bookings) {
    const start = startMinutes(appointment);
    if (unknownEndSince === undefined && latestEnd !== undefined && start > latestEnd) {
      entries.push({kind: 'gap', start: latestEnd, end: start});
    }

    entries.push({kind: 'appointment', appointment});
    if (appointment.durationMinutes === null) {
      unknownEndSince = start;
      continue;
    }

    if (unknownEndSince !== undefined && start > unknownEndSince) {
      unknownEndSince = undefined;
    }

    const occupiedUntil =
      start + appointment.durationMinutes + (appointment.transitionMinutes ?? 0);
    latestEnd = Math.max(latestEnd ?? 0, occupiedUntil);
  }

  return entries;
}

export function clockTime(minutes: number): string {
  const hour = Math.floor(minutes / 60) % 24;
  return `${hour % 12 || 12}:${String(minutes % 60).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`;
}

export function durationLabel(minutes: number): string {
  return [
    Math.floor(minutes / 60) ? `${Math.floor(minutes / 60)} hr` : '',
    minutes % 60 ? `${minutes % 60} min` : '',
  ]
    .filter(Boolean)
    .join(' ');
}
