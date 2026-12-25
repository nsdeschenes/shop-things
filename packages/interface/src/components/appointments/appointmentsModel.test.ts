import {describe, expect, it} from 'vitest';

import {
  dayEntries,
  durationLabel,
  weekDates,
  type Appointment,
} from './appointmentsModel';

function appointment(
  id: string,
  localStart: string,
  durationMinutes: number
): Appointment {
  return {
    id,
    startAt: new Date(localStart).toISOString(),
    durationMinutes,
    name: 'Test customer',
    service: 'Fitting',
  };
}

describe('appointment dates and gaps', () => {
  it('labels a known zero-minute duration', () => {
    expect(durationLabel(0)).toBe('0 min');
  });

  it('keeps Sunday through Saturday together across a month and year boundary', () => {
    expect(weekDates('2027-01-01')).toEqual([
      '2026-12-27',
      '2026-12-28',
      '2026-12-29',
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
    ]);
  });

  it('groups by full local date and only shows gaps between occupied intervals', () => {
    const bookings = [
      appointment('nested', '2026-11-18T09:30', 15),
      appointment('later', '2026-11-18T11:00', 30),
      {...appointment('long', '2026-11-18T09:00', 90), transitionMinutes: 15},
      appointment('other-week', '2026-11-25T10:00', 30),
      appointment('adjacent', '2026-11-18T11:30', 30),
    ];
    const entries = dayEntries(bookings, '2026-11-18');
    expect(entries).toEqual([
      {appointment: bookings[2]},
      {appointment: bookings[0]},
      {
        start: Date.parse('2026-11-18T10:45'),
        end: Date.parse('2026-11-18T11:00'),
      },
      {appointment: bookings[1]},
      {appointment: bookings[4]},
    ]);
    expect(dayEntries(bookings, '2026-12-18')).toEqual([]);
  });
});
