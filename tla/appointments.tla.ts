import {
  dayEntries,
  weekDates,
} from '../packages/interface/src/components/appointments/appointmentsModel.ts';

let checked = false;
let weekValid = true;
let scheduleValid = true;

export function calendar(
  date: '2027-01-01' | '2024-02-29' | '2026-11-18',
  duration: 15 | 30 | 60 | 90 | null,
  transition: 0 | 15 | 30,
  second: 15 | 30 | 60,
  third: 60 | 90 | 120,
  reverse: boolean
) {
  if (checked) {
    return;
  }

  checked = true;
  const week = weekDates(date);
  const sunday = Date.parse(week[0]!);
  weekValid =
    week.length === 7 &&
    week.includes(date) &&
    new Date(sunday).getUTCDay() === 0 &&
    week.every((day, index) => Date.parse(day) === sunday + 86_400_000 * index);
  const start = Date.parse(date + 'T09:00:00Z');
  function appointment(
    offset: number,
    durationMinutes: number | null,
    transitionMinutes = 0
  ) {
    return {
      id: String(offset),
      name: 'A',
      service: 'B',
      startAt: new Date(start + offset * 60_000).toISOString(),
      durationMinutes,
      transitionMinutes,
    };
  }

  const day = [
    appointment(0, duration, transition),
    appointment(second, 15),
    appointment(third, 15),
    appointment(1440, 10),
  ];
  const entries = dayEntries(reverse ? day.toReversed() : day, date);
  const gaps = entries.filter(entry => 'end' in entry);
  const bookings = entries.filter(entry => 'appointment' in entry);
  const firstEnd = duration === null ? third : duration + transition;
  const expected = [
    {from: firstEnd, to: second},
    {from: Math.max(firstEnd, second + 15), to: third},
  ].filter(gap => gap.from < gap.to);
  scheduleValid =
    bookings.length === 3 &&
    bookings.every(
      (entry, index) => entry.appointment.id === String([0, second, third][index])
    ) &&
    gaps.length === expected.length &&
    expected.every(
      ({from, to}, index) =>
        gaps[index]!.start === start + from * 60_000 &&
        gaps[index]!.end === start + to * 60_000
    );
}

export function correctWeek() {
  return weekValid;
}

export function gapsAndOrder() {
  return scheduleValid;
}
