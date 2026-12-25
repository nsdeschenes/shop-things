/**
 * This oracle owns the Day view's booking order and gaps, from the Square list
 * response to the rendered Booked appointments panel. It covers date selection,
 * chronological ordering, and the effect of known and unknown booking lengths.
 *
 * ```text
 * /appointments?date=2026-03-08&view=day
 *   Square: 01:30 EST (30 min), 03:00 EDT → both bookings, no gap
 * /appointments?date=2026-11-01&view=day
 *   Square: 01:30 EDT (30 min), 01:30 EST → both bookings, 30 min between them
 * ```
 *
 * The fall bookings share a clock label but start an hour apart. Occupancy is
 * measured on the elapsed timeline. The local date and clock labels determine
 * where the result is displayed.
 *
 * For every valid schedule in scope, opening the day renders successfully.
 * For every valid schedule in scope, each booking starting on the selected
 * local date appears once, ordered by actual start time. The day model test
 * "groups by full local date and only shows gaps between occupied intervals"
 * supplies the date and occupancy contract.
 * For every same-day schedule with positive, known durations, the Day view
 * shows exactly the positive gaps between occupied intervals, including
 * transition time in occupancy. Decision by Nick (GitHub nsdeschenes),
 * 2026-12-03: use actual start order and elapsed gaps across clock changes.
 * For every schedule in scope with an unknown duration, gaps before that
 * booking remain visible and later gaps are suppressed for the day, as in
 * the Square-connected Day route test.
 *
 * The model labels each occupied minute and measures uncovered runs between
 * bookings. The route receives Square timestamps and the check reads booking
 * order and gap labels from the panel. Distinct bookings at the same instant
 * can be shown in either order.
 *
 * Histories sample one displayed date at a time with minute-aligned starts,
 * positive known durations, and occupied intervals ending on the local date.
 * Zero-length bookings and occupancy carried over from a prior date are
 * outside the gap laws. This file runs in America/Toronto for both transitions.
 */
import type {SquareAppointment} from '@shop-things/contract';
import {differs, oracleProperty, pass, type Observation} from '@tanstack/oracles';
import {QueryClientProvider} from '@tanstack/react-query';
import {createMemoryHistory, createRouter, RouterProvider} from '@tanstack/react-router';
import {render, screen} from '@testing-library/react';
import fc from 'fast-check';
import {afterAll, vi} from 'vitest';

import {AppearanceProvider} from '../../src/application/appearance';
import {createApplication} from '../../src/application/controller';
import createPreviewClient from '../../src/application/preview';
import {routeTree} from '../../src/routeTree.gen';

vi.stubEnv('TZ', 'America/Toronto');
afterAll(() => vi.unstubAllEnvs());

const minuteMs = 60_000;
const localCalendar = new Intl.DateTimeFormat('sv-SE', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const localClock = new Intl.DateTimeFormat('en-US', {
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});
const bases = {
  ordinary: new Date(2026, 11, 3, 9).getTime(),
  spring: Date.parse('2026-03-08T06:15:00Z'),
  fall: Date.parse('2026-11-01T05:15:00Z'),
};
const bookingArbitrary = fc.record({
  start: fc.integer({min: 0, max: 180}),
  duration: fc.option(fc.integer({min: 1, max: 90}), {nil: null}),
  transition: fc.option(fc.integer({min: 0, max: 30}), {nil: undefined}),
  nextDay: fc.boolean(),
});
const historyArbitrary = fc.record({
  day: fc.constantFrom('ordinary', 'spring', 'fall'),
  bookings: fc.array(bookingArbitrary, {maxLength: 8}),
});
type History = ReturnType<typeof historyArbitrary.generate>['value'];
type Booking = History['bookings'][number];
type Plan = {date: string; bookings: SquareAppointment[]};

function row(
  start: number,
  duration: number | null,
  transition?: number,
  nextDay = false
): Booking {
  return {start, duration, transition, nextDay};
}

function resolve(history: History): Plan {
  const base = bases[history.day];
  return {
    date: localCalendar.format(base),
    bookings: history.bookings.map((booking, index) => ({
      id: String(index),
      name: `Booking ${index}`,
      service: 'Fitting',
      startAt: new Date(
        base + (booking.start + (booking.nextDay ? 1440 : 0)) * minuteMs
      ).toISOString(),
      durationMinutes: booking.duration,
      transitionMinutes: booking.transition,
    })),
  };
}

const boundaryCases = {
  empty: {day: 'ordinary', bookings: []},
  'overlap and transition': {
    day: 'ordinary',
    bookings: [row(115, 15), row(0, 90, 15), row(30, 15), row(130, 15)],
  },
  'date and equal starts': {
    day: 'ordinary',
    bookings: [row(0, 15, undefined, true), row(60, 15), row(0, 15), row(0, 15)],
  },
  'unknown duration': {
    day: 'ordinary',
    bookings: [row(0, 15), row(30, null), row(60, 15), row(120, 15)],
  },
  'spring clock change': {day: 'spring', bookings: [row(15, 30), row(45, 30)]},
  'fall clock change': {day: 'fall', bookings: [row(15, 30), row(75, 30)]},
  'fall ordering': {day: 'fall', bookings: [row(30, 30), row(60, 30)]},
} satisfies Record<string, History>;

function reaches(history: History): string[] {
  const {day, bookings} = history;
  const onDay = bookings.filter(booking => !booking.nextDay);
  const offsets = onDay.map(booking =>
    new Date(bases[day] + booking.start * minuteMs).getTimezoneOffset()
  );
  const crossesClockChange = new Set(offsets).size > 1;
  const cases = {
    empty: bookings.length === 0,
    'overlap and transition': onDay.some(
      first =>
        first.transition &&
        onDay.some(
          second =>
            second.start > first.start &&
            second.start < first.start + (first.duration ?? 0)
        )
    ),
    'date and equal starts':
      bookings.some(booking => booking.nextDay) &&
      new Set(onDay.map(booking => booking.start)).size < onDay.length,
    'unknown duration': onDay.some(booking => booking.duration === null),
    'spring clock change': day === 'spring' && crossesClockChange,
    'fall clock change': day === 'fall' && crossesClockChange,
  };
  return Object.entries(cases)
    .filter(([, covered]) => covered)
    .map(([name]) => name);
}

const histories = {
  arbitrary: historyArbitrary,
  states: Object.keys(boundaryCases).filter(name => name !== 'fall ordering'),
  runs: 25,
  fixedSeeds: [20261203],
  bases: 1,
  constructed: Object.entries(boundaryCases).map(([name, history]) => ({
    name,
    enters: reaches(history),
    build: (): History => history,
  })),
};

// Use the local date for admission and elapsed minutes for geometry. The minute
// grid directly represents occupancy and can distinguish a shorter nested
// booking from one that extends the occupied run.
function model(plan: Plan) {
  const bookings = plan.bookings
    .filter(booking => localCalendar.format(Date.parse(booking.startAt)) === plan.date)
    .map(booking => ({...booking, start: Date.parse(booking.startAt) / minuteMs}))
    .toSorted((first, second) => first.start - second.start);
  const names = bookings.map(booking => booking.name);
  const times = new Map(bookings.map(booking => [booking.name, booking.start]));
  const unknownStart = bookings.find(booking => booking.durationMinutes === null)?.start;
  const lastStart = unknownStart ?? bookings.at(-1)?.start ?? 0;
  const occupied = new Set(
    bookings.flatMap(booking =>
      Array.from(
        {length: (booking.durationMinutes ?? 0) + (booking.transitionMinutes ?? 0)},
        (_, offset) => booking.start + offset
      )
    )
  );
  const betweenBookings = Array.from(
    {length: lastStart - (bookings[0]?.start ?? 0)},
    (_, offset) => (bookings[0]?.start ?? 0) + offset
  );
  const starts = betweenBookings.filter(
    minute => !occupied.has(minute) && occupied.has(minute - 1)
  );
  const ends = betweenBookings
    .filter(
      minute =>
        !occupied.has(minute) && (occupied.has(minute + 1) || minute + 1 === lastStart)
    )
    .map(minute => minute + 1);
  const gaps = starts.map((start, index) => {
    const end = ends[index]!;
    const minutes = end - start;
    const hours = Math.floor(minutes / 60);
    const duration = [hours && `${hours} hr`, minutes % 60 && `${minutes % 60} min`]
      .filter(Boolean)
      .join(' ');
    return {
      time: `${localClock.format(start * minuteMs)} to ${localClock.format(end * minuteMs)}`.replaceAll(
        '\u202f',
        ' '
      ),
      duration: `${duration} between bookings`,
    };
  });
  return {names, times, gaps, unknownStart};
}

// The Square responses are simulated. The route runs the real queries and
// sends the original timestamps through the Day view.
async function driver(
  history: History,
  observe: (checkpoint: string, value: unknown) => void
) {
  const plan = resolve(history);
  const client = createPreviewClient();
  client.square.status = async () => ({status: 'success', value: {configured: true}});
  client.square.listAppointments = async () => ({
    status: 'success',
    value: plan.bookings,
  });
  const application = createApplication('http://localhost/', true, {client});
  const {queryClient} = application;
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({
      initialEntries: [`/appointments?date=${plan.date}&view=day`],
    }),
    context: {queryClient, application},
    // The laws start at the rendered panel, after the pending UI.
    defaultPendingMinMs: 0,
  });
  let unmount: (() => void) | undefined;
  try {
    void application.start();
    ({unmount} = render(
      <AppearanceProvider initialPreference="system">
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </AppearanceProvider>
    ));
    const panel = await screen.findByRole(
      'region',
      {name: 'Booked appointments'},
      {timeout: 1500}
    );
    const names: (string | null)[] = [];
    const gaps: {time: string | null | undefined; duration: string}[] = [];
    for (const label of panel.querySelectorAll('strong')) {
      const text = label.textContent;
      if (text?.endsWith(' between bookings')) {
        gaps.push({time: label.previousElementSibling?.textContent, duration: text});
      } else {
        names.push(text);
      }
    }

    observe('render', 'ready');
    observe('order', names);
    observe('gaps', gaps);
  } catch (error) {
    observe('render', error);
  } finally {
    unmount?.();
    application.dispose();
    queryClient.clear();
  }
}

const decide = 'Decision by Nick (GitHub nsdeschenes), 2026-12-03';
const limits =
  'One selected date with minute-aligned starts. Zero-length bookings and cross-midnight occupancy are outside the gap laws.';
const common = {histories, driver, reached: reaches};
function expectedDay(history: History) {
  return model(resolve(history));
}

function observed(trace: readonly Observation[], checkpoint: string) {
  return trace.find(entry => entry.checkpoint === checkpoint)?.value;
}

function corrupt(checkpoint: string, value: unknown) {
  return (trace: readonly Observation[]) =>
    trace.map(entry => (entry.checkpoint === checkpoint ? {...entry, value} : entry));
}

oracleProperty({
  ...common,
  id: 'appointments-day-renders',
  owns: ['src/components/appointments/appointmentsModel.ts#dayEntries'],
  law: {
    statement:
      'For every valid schedule in scope, opening the selected day renders successfully, including an empty schedule.',
    authority: `Square appointment response contract in packages/contract/src/schemas.ts and ${decide}.`,
    limits,
  },
  model: () => 'ready',
  check: (_, trace, expected) =>
    differs(
      'render',
      'renders the selected day',
      observed(trace, 'render'),
      expected,
      String(observed(trace, 'render')).slice(0, 600)
    ) ?? pass,
  calibrations: [
    {
      name: 'render failed',
      law: 'renders the selected day',
      history: {constructed: 'empty'},
      corrupt: corrupt('render', new Error('render failed')),
    },
  ],
});

oracleProperty({
  ...common,
  id: 'appointments-day-orders-bookings',
  owns: ['src/components/appointments/appointmentsModel.ts#dayEntries'],
  law: {
    statement:
      'For every valid schedule in scope, each booking starting on the selected local date appears once, in order of actual start time.',
    authority: `Day model test groups by full local date. ${decide}: order by the original start instant.`,
    limits,
  },
  model: expectedDay,
  check: (_, trace, expected) => {
    const names = observed(trace, 'order');
    return (
      differs(
        'order',
        'books in start order',
        Array.isArray(names)
          ? names.toSorted((left, right) => String(left).localeCompare(String(right)))
          : names,
        expected.names.toSorted((left, right) => left.localeCompare(right))
      ) ??
      differs(
        'order',
        'books in start order',
        Array.isArray(names) ? names.map(name => expected.times.get(name)) : names,
        [...expected.times.values()]
      ) ??
      pass
    );
  },
  calibrations: [
    {
      name: 'swap two bookings',
      law: 'books in start order',
      history: {constructed: 'overlap and transition'},
      corrupt: corrupt('order', ['Booking 3', 'Booking 2', 'Booking 1', 'Booking 0']),
    },
  ],
});

oracleProperty({
  ...common,
  id: 'appointments-day-measures-elapsed-gaps',
  owns: ['src/components/appointments/appointmentsModel.ts#dayEntries'],
  law: {
    statement:
      'For every same-day schedule with positive, known durations, the calendar shows exactly the positive elapsed gaps between occupied intervals, including transition time in occupancy.',
    authority: `Day model test only shows gaps between occupied intervals. ${decide}: measure elapsed minutes across clock changes.`,
    limits,
  },
  model: expectedDay,
  check: (_, trace, expected) =>
    expected.unknownStart === undefined
      ? (differs(
          'gaps',
          'measures elapsed gaps',
          observed(trace, 'gaps'),
          expected.gaps
        ) ?? pass)
      : pass,
  calibrations: [
    {
      name: 'omit a positive gap',
      law: 'measures elapsed gaps',
      history: {constructed: 'overlap and transition'},
      corrupt: corrupt('gaps', []),
    },
  ],
});

oracleProperty({
  ...common,
  id: 'appointments-day-stops-gaps-at-unknown-duration',
  owns: ['src/components/appointments/appointmentsModel.ts#dayEntries'],
  law: {
    statement:
      'For every schedule in scope with an unknown duration, the calendar shows gaps it can establish before that booking and suppresses later gaps that day.',
    authority: `Square-connected Day route test and ${decide}.`,
    limits,
  },
  model: expectedDay,
  check: (_, trace, expected) =>
    expected.unknownStart === undefined
      ? pass
      : (differs(
          'gaps',
          'stops gaps at unknown duration',
          observed(trace, 'gaps'),
          expected.gaps
        ) ?? pass),
  calibrations: [
    {
      name: 'omit a gap before the unknown booking',
      law: 'stops gaps at unknown duration',
      history: {constructed: 'unknown duration'},
      corrupt: corrupt('gaps', []),
    },
  ],
});
