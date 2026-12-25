import {CalendarDaysIcon} from '@heroicons/react/24/outline';
import * as stylex from '@stylexjs/stylex';
import {Link} from '@tanstack/react-router';
import {useState, type ReactNode} from 'react';

import {colors} from '../../styles/colors.stylex';
import {controls} from '../../styles/controls.stylex';
import {radii} from '../../styles/radii.stylex';
import {spacing} from '../../styles/spacing.stylex';
import {typography} from '../../styles/typography.stylex';
import Button from '../button/button';
import buttonStyles from '../button/buttonStyles';
import inputStyles from '../input/inputStyles';
import PageShell from '../pageShell/pageShell';
import {
  addDays,
  clockTime,
  dayEntries,
  durationLabel,
  localDate,
  parseLocalDate,
  weekDates,
  type Appointment,
} from './appointmentsModel';

export type LinkedCustomer = {id: number; customerNumber: number};
export type AppointmentsProps = {
  date: string;
  view: 'week' | 'day';
  onChange: (next: {date: string; view: 'week' | 'day'}) => void;
  customers: ReadonlyMap<string, LinkedCustomer> | undefined;
  preview: boolean;
  week: {
    appointments: readonly Appointment[] | undefined;
    error: string | undefined;
    loading: boolean;
    canRefresh: boolean;
    needsSetup: boolean;
    connectionLink: ReactNode;
    refreshing: boolean;
    lastRefreshedAt: number;
    onRefresh: () => void;
  };
};

const dateInputPattern = /^\d{4}-\d{2}-\d{2}$/;
const refreshTimeFormat = new Intl.DateTimeFormat('en-CA', {timeStyle: 'medium'});

const styles = stylex.create({
  setup: {
    borderColor: colors.border,
    borderRadius: radii.large,
    borderStyle: 'solid',
    borderWidth: controls.borderWidth,
    paddingBlock: 40,
    paddingInline: spacing.space24,
    backgroundColor: colors.surface,
  },
  setupIcon: {
    color: colors.primary,
    height: 28,
    marginBottom: spacing.space12,
    width: 28,
  },
  setupTitle: {
    fontSize: typography.fontSizeHeading,
    fontWeight: typography.fontWeightSemibold,
    marginBottom: spacing.space8,
  },
  setupDescription: {
    color: colors.textMuted,
    fontSize: typography.fontSizeBody,
    lineHeight: 1.6,
    marginBottom: spacing.space20,
    maxWidth: '48ch',
  },
  toolbar: {
    gap: 8,
    alignItems: 'center',
    display: 'flex',
    flexWrap: 'wrap',
    marginBottom: 16,
  },
  modes: {gap: 6, display: 'flex'},
  muted: {color: colors.textMuted, fontSize: 14},
  date: {width: 160},
  range: {fontSize: 20, fontWeight: typography.fontWeightSemibold, marginBottom: 14},
  scroll: {overflowX: 'auto'},
  week: {gap: 8, display: 'grid', gridTemplateColumns: 'repeat(7, minmax(132px, 1fr))'},
  day: {
    borderColor: colors.border,
    borderRadius: 6,
    borderStyle: 'solid',
    borderWidth: 1,
    overflow: 'hidden',
    backgroundColor: colors.surface,
    minHeight: 320,
  },
  dayTitle: {margin: 0, fontSize: 14},
  dayButton: {
    padding: 12,
    borderWidth: 0,
    backgroundColor: {
      default: colors.tableHeaderBackground,
      ':hover': colors.surfaceHover,
    },
    color: colors.text,
    cursor: 'pointer',
    display: 'block',
    fontWeight: typography.fontWeightSemibold,
    outlineColor: colors.focusRing,
    outlineOffset: -3,
    textAlign: 'left',
    width: '100%',
  },
  selectedDay: {
    backgroundColor: {default: colors.primary, ':hover': colors.primaryHover},
    color: colors.onPrimary,
  },
  booking: {
    margin: 6,
    padding: 9,
    borderColor: colors.border,
    borderRadius: 4,
    borderStyle: 'solid',
    borderWidth: 1,
    gap: 4,
    backgroundColor: {default: colors.successBackground, ':hover': colors.surfaceHover},
    color: colors.text,
    cursor: 'pointer',
    display: 'grid',
    fontSize: 13,
    outlineColor: colors.focusRing,
    overflowWrap: 'anywhere',
    textAlign: 'left',
    borderLeftColor: colors.primary,
    borderLeftWidth: 3,
    width: 'calc(100% - 12px)',
  },
  selectedBooking: {
    outlineColor: colors.primary,
    outlineOffset: -2,
    outlineStyle: 'solid',
    outlineWidth: 2,
  },
  time: {
    fontVariantNumeric: 'tabular-nums',
    fontWeight: typography.fontWeightSemibold,
    whiteSpace: 'nowrap',
  },
  panel: {
    borderColor: colors.border,
    borderRadius: 6,
    borderStyle: 'solid',
    borderWidth: 1,
    overflow: 'hidden',
    backgroundColor: colors.surface,
    marginTop: 14,
  },
  panelTitle: {
    margin: 0,
    padding: 14,
    backgroundColor: colors.tableHeaderBackground,
    fontSize: 16,
    fontWeight: typography.fontWeightSemibold,
  },
  row: {
    padding: 16,
    gap: 12,
    alignItems: 'center',
    display: 'grid',
    gridTemplateColumns: {
      default: '110px minmax(0, 1fr) auto',
      '@media (max-width: 600px)': '90px minmax(0, 1fr)',
    },
    borderTopColor: colors.border,
    borderTopStyle: 'solid',
    borderTopWidth: 1,
  },
  customer: {
    gridColumn: {default: 'auto', '@media (max-width: 600px)': '2'},
    fontSize: 14,
  },
  link: {
    color: colors.primary,
    fontWeight: typography.fontWeightSemibold,
    textUnderlineOffset: 3,
  },
  details: {gap: 4, display: 'grid'},
  gap: {
    padding: 14,
    gap: 12,
    backgroundColor: colors.pageBackground,
    color: colors.textMuted,
    display: 'flex',
    flexWrap: 'wrap',
    fontSize: 14,
    borderTopColor: colors.border,
    borderTopStyle: 'dashed',
    borderTopWidth: 1,
  },
  empty: {padding: 18, color: colors.textMuted, fontSize: 14},
  picker: {gap: 8, display: 'flex', flexWrap: 'wrap', marginBottom: 14},
  note: {color: colors.textMuted, fontSize: 14, marginTop: 14},
});

function dateLabel(date: string, options: Intl.DateTimeFormatOptions) {
  return parseLocalDate(date).toLocaleDateString('en-CA', options);
}

function AppointmentRow({
  appointment,
  customers,
}: {
  appointment: Appointment;
  customers: AppointmentsProps['customers'];
}) {
  const email = appointment.customerEmail?.trim().toLowerCase();
  const customer = email ? customers?.get(email) : undefined;
  const lookingUp = email && customers === undefined;
  return (
    <div {...stylex.props(styles.row)}>
      <span {...stylex.props(styles.time)}>
        {clockTime(Date.parse(appointment.startAt))}
      </span>
      <div {...stylex.props(styles.details)}>
        <strong>{appointment.name}</strong>
        <span {...stylex.props(styles.muted)}>
          {appointment.service} ·{' '}
          {appointment.durationMinutes === null
            ? 'Duration unknown'
            : durationLabel(appointment.durationMinutes)}
        </span>
      </div>
      <span {...stylex.props(styles.customer)}>
        {customer ? (
          <Link
            to="/customers/$customerId"
            params={{customerId: String(customer.id)}}
            {...stylex.props(styles.link)}
          >
            Open customer #{customer.customerNumber}
          </Link>
        ) : lookingUp ? null : (
          <span {...stylex.props(styles.muted)}>No linked record</span>
        )}
      </span>
    </div>
  );
}

type ScheduleProps = {
  date: string;
  appointments: readonly Appointment[];
  customers: AppointmentsProps['customers'];
  onChooseDay: (day: string) => void;
};

function WeekSchedule({
  date,
  appointments,
  customers,
  selectedId,
  onChooseDay,
  onSelect,
}: ScheduleProps & {
  selectedId: string | undefined;
  onSelect: (appointmentId: string, day: string) => void;
}) {
  const days = weekDates(date);
  const byDate = new Map<string, Appointment[]>(days.map(day => [day, []]));
  const visible: Appointment[] = [];
  for (const appointment of appointments) {
    const bookings = byDate.get(localDate(new Date(appointment.startAt)));
    if (bookings) {
      bookings.push(appointment);
      visible.push(appointment);
    }
  }

  const selected =
    visible.find(appointment => appointment.id === selectedId) ??
    byDate.get(date)?.[0] ??
    visible[0];

  return (
    <>
      <h2 {...stylex.props(styles.range)}>
        {`${dateLabel(days[0]!, {month: 'long', day: 'numeric'})} – ${dateLabel(days[6]!, {month: 'long', day: 'numeric', year: 'numeric'})}`}
      </h2>
      <div {...stylex.props(styles.scroll)}>
        <div {...stylex.props(styles.week)}>
          {days.map(day => {
            const bookings = byDate.get(day) ?? [];
            return (
              <section key={day} {...stylex.props(styles.day)}>
                <h3 {...stylex.props(styles.dayTitle)}>
                  <button
                    type="button"
                    aria-label={`View ${dateLabel(day, {weekday: 'long', month: 'long', day: 'numeric'})}`}
                    {...stylex.props(
                      styles.dayButton,
                      day === date && styles.selectedDay
                    )}
                    onClick={() => onChooseDay(day)}
                  >
                    {dateLabel(day, {weekday: 'short', day: 'numeric'})}
                  </button>
                </h3>
                {bookings.length === 0 ? (
                  <p {...stylex.props(styles.empty)}>No bookings</p>
                ) : (
                  bookings.map(appointment => (
                    <button
                      type="button"
                      key={appointment.id}
                      aria-pressed={selected?.id === appointment.id}
                      {...stylex.props(
                        styles.booking,
                        selected?.id === appointment.id && styles.selectedBooking
                      )}
                      onClick={() => onSelect(appointment.id, day)}
                    >
                      <span {...stylex.props(styles.time)}>
                        {clockTime(Date.parse(appointment.startAt))}
                      </span>
                      <strong>{appointment.name}</strong>
                      <span>{appointment.service}</span>
                    </button>
                  ))
                )}
              </section>
            );
          })}
        </div>
      </div>
      <section {...stylex.props(styles.panel)} aria-label="Selected appointment">
        <h3 {...stylex.props(styles.panelTitle)}>
          {selected
            ? dateLabel(localDate(new Date(selected.startAt)), {
                weekday: 'long',
                month: 'long',
                day: 'numeric',
              })
            : 'Booked appointments'}
        </h3>
        {selected ? (
          <AppointmentRow appointment={selected} customers={customers} />
        ) : (
          <p {...stylex.props(styles.empty)}>No appointments booked this week.</p>
        )}
      </section>
    </>
  );
}

function DaySchedule({date, appointments, customers, onChooseDay}: ScheduleProps) {
  const days = weekDates(date);
  const entries = dayEntries(appointments, date);

  return (
    <>
      <h2 {...stylex.props(styles.range)}>
        {dateLabel(date, {
          weekday: 'long',
          month: 'long',
          day: 'numeric',
          year: 'numeric',
        })}
      </h2>
      <nav aria-label="Choose day" {...stylex.props(styles.picker)}>
        {days.map(day => (
          <Button
            key={day}
            aria-pressed={day === date}
            variant={day === date ? 'primary' : 'secondary'}
            onClick={() => onChooseDay(day)}
          >
            {dateLabel(day, {weekday: 'short', day: 'numeric'})}
          </Button>
        ))}
      </nav>
      <section {...stylex.props(styles.panel)} aria-label="Booked appointments">
        <h3 {...stylex.props(styles.panelTitle)}>Booked appointments</h3>
        {entries.length === 0 ? (
          <p {...stylex.props(styles.empty)}>No appointments booked this day.</p>
        ) : (
          entries.map(entry =>
            'appointment' in entry ? (
              <AppointmentRow
                key={entry.appointment.id}
                appointment={entry.appointment}
                customers={customers}
              />
            ) : (
              <div key={`gap-${entry.start}`} {...stylex.props(styles.gap)}>
                <span>
                  {clockTime(entry.start)} to {clockTime(entry.end)}
                </span>
                <strong>
                  {durationLabel(Math.floor((entry.end - entry.start) / 60_000))} between
                  bookings
                </strong>
              </div>
            )
          )
        )}
      </section>
      <p {...stylex.props(styles.note)}>
        Gaps reflect the bookings shown. They may include time blocked in Square.
      </p>
    </>
  );
}

export default function Appointments({
  date,
  view,
  onChange,
  customers,
  preview,
  week,
}: AppointmentsProps) {
  const {
    appointments,
    error,
    loading,
    canRefresh,
    needsSetup,
    connectionLink,
    refreshing,
    lastRefreshedAt,
    onRefresh,
  } = week;
  const [selectedId, setSelectedId] = useState<string>();
  if (needsSetup) {
    return <AppointmentsSetup />;
  }

  function changeDate(next: string) {
    onChange({date: next, view});
  }

  return (
    <PageShell
      title="Appointments"
      actions={
        <AppointmentViewActions
          date={date}
          view={view}
          canRefresh={canRefresh}
          refreshing={refreshing}
          onChange={onChange}
          onRefresh={onRefresh}
        />
      }
    >
      <AppointmentDateControls
        date={date}
        view={view}
        preview={preview}
        lastRefreshedAt={lastRefreshedAt}
        loaded={Boolean(appointments)}
        onChange={changeDate}
      />
      {connectionLink}
      {error && <p role="alert">{error}</p>}
      {loading && !appointments && <p role="status">Loading appointments…</p>}
      {appointments &&
        (view === 'week' ? (
          <WeekSchedule
            date={date}
            appointments={appointments}
            customers={customers}
            selectedId={selectedId}
            onChooseDay={day => onChange({date: day, view: 'day'})}
            onSelect={(appointmentId, day) => {
              setSelectedId(appointmentId);
              changeDate(day);
            }}
          />
        ) : (
          <DaySchedule
            date={date}
            appointments={appointments}
            customers={customers}
            onChooseDay={changeDate}
          />
        ))}
    </PageShell>
  );
}

function AppointmentViewActions({
  date,
  view,
  canRefresh,
  refreshing,
  onChange,
  onRefresh,
}: Pick<AppointmentsProps, 'date' | 'view' | 'onChange'> &
  Pick<AppointmentsProps['week'], 'canRefresh' | 'refreshing' | 'onRefresh'>) {
  return (
    <div {...stylex.props(styles.modes)}>
      <Button
        aria-pressed={view === 'week'}
        variant={view === 'week' ? 'primary' : 'secondary'}
        onClick={() => onChange({date, view: 'week'})}
      >
        Week
      </Button>
      <Button
        aria-pressed={view === 'day'}
        variant={view === 'day' ? 'primary' : 'secondary'}
        onClick={() => onChange({date, view: 'day'})}
      >
        Day
      </Button>
      <Button disabled={!canRefresh} busy={refreshing} onClick={onRefresh}>
        Refresh
      </Button>
    </div>
  );
}

function AppointmentDateControls({
  date,
  view,
  preview,
  lastRefreshedAt,
  loaded,
  onChange,
}: Pick<AppointmentsProps, 'date' | 'view' | 'preview'> & {
  lastRefreshedAt: number;
  loaded: boolean;
  onChange: (date: string) => void;
}) {
  const dateStep = view === 'week' ? 7 : 1;
  return (
    <div {...stylex.props(styles.toolbar)}>
      <Button
        aria-label={`Previous ${view}`}
        onClick={() => onChange(addDays(date, -dateStep))}
      >
        ←
      </Button>
      <Button
        aria-label={`Next ${view}`}
        onClick={() => onChange(addDays(date, dateStep))}
      >
        →
      </Button>
      <label htmlFor="appointments-date">Date</label>
      <input
        id="appointments-date"
        type="date"
        value={date}
        {...stylex.props(inputStyles.input, styles.date)}
        onChange={event => {
          if (dateInputPattern.test(event.target.value)) {
            onChange(event.target.value);
          }
        }}
      />
      {preview && (
        <span {...stylex.props(styles.muted)}>Square · Sample appointments</span>
      )}
      {lastRefreshedAt > 0 && loaded && (
        <span role="status" {...stylex.props(styles.muted)}>
          Last refreshed at {refreshTimeFormat.format(lastRefreshedAt)}
        </span>
      )}
    </div>
  );
}

function AppointmentsSetup() {
  return (
    <PageShell title="Appointments">
      <section {...stylex.props(styles.setup)}>
        <CalendarDaysIcon aria-hidden="true" {...stylex.props(styles.setupIcon)} />
        <h2 {...stylex.props(styles.setupTitle)}>Connect Square to view appointments</h2>
        <p {...stylex.props(styles.setupDescription)}>
          Add your Square production access token in Settings to see booked appointments
          in Shop Things.
        </p>
        <Link
          to="/settings/appointments"
          {...stylex.props(buttonStyles.base, buttonStyles.primary)}
        >
          Connect Square in Settings
        </Link>
      </section>
    </PageShell>
  );
}
