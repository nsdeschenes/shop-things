import {act, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {expect, test, vi} from 'vitest';

import {createApplication} from '../../src/application/controller';
import createPreviewClient from '../../src/application/preview';
import {deferred} from '../deferred';
import {customerValues} from '../fixtures';
import renderRoute from '../renderRoute';

const sampleBookingName = /11:00 AM.*Jon Bell/;

const saturdayWeek = {
  startAt: new Date(2026, 10, 22).toISOString(),
  endAt: new Date(2026, 10, 29).toISOString(),
};
const sundayWeek = {
  startAt: new Date(2026, 10, 29).toISOString(),
  endAt: new Date(2026, 11, 6).toISOString(),
};

test.each([
  {search: {}, date: '2026-11-29', range: sundayWeek},
  {search: {date: '2026-11-28'}, date: '2026-11-28', range: saturdayWeek},
])(
  'refreshes the week of $date after Saturday midnight',
  async ({search, date, range}) => {
    const user = userEvent.setup();
    const client = createPreviewClient();
    client.square.status = async () => ({status: 'success', value: {configured: true}});
    const list = vi.spyOn(client.square, 'listAppointments').mockResolvedValue({
      status: 'success',
      value: [],
    });
    const application = createApplication('http://localhost/', true, {client});
    const {router} = renderRoute('/customers', application);
    expect(await screen.findByRole('heading', {name: 'No Customers Yet'})).toBeVisible();

    vi.useFakeTimers({toFake: ['Date']});
    try {
      vi.setSystemTime(new Date(2026, 10, 28, 23, 59, 59));
      await act(async () => {
        await router.navigate({to: '/appointments', search: {date: '2026-11-29'}});
      });
      expect(await screen.findByText('No appointments booked this week.')).toBeVisible();
      await act(async () => {
        await router.navigate({to: '/appointments', search});
      });
      expect(await screen.findByText('No appointments booked this week.')).toBeVisible();
      expect(screen.getByLabelText('Date')).toHaveValue('2026-11-28');

      vi.setSystemTime(new Date(2026, 10, 29, 0, 0, 1));
      await user.click(screen.getByRole('button', {name: 'Refresh'}));

      expect(list.mock.calls).toEqual([[sundayWeek], [saturdayWeek], [range]]);
      expect(screen.getByLabelText('Date')).toHaveValue(date);
      expect(router.state.location.search).toEqual(search);
    } finally {
      vi.useRealTimers();
    }
  }
);

test('uses the current local date on return and preserves explicit dates', async () => {
  const {router} = renderRoute('/customers');
  expect(await screen.findByRole('heading', {name: 'No Customers Yet'})).toBeVisible();
  vi.useFakeTimers({toFake: ['Date']});
  try {
    vi.setSystemTime(new Date(2026, 10, 28, 23, 59));
    await act(async () => {
      await router.navigate({to: '/appointments'});
    });
    expect(await screen.findByLabelText('Date')).toHaveValue('2026-11-28');

    await act(async () => {
      await router.navigate({to: '/customers'});
    });

    vi.setSystemTime(new Date(2026, 10, 29, 0, 1));
    await act(async () => {
      await router.navigate({to: '/appointments'});
    });
    expect(await screen.findByLabelText('Date')).toHaveValue('2026-11-29');
    expect(screen.getByRole('button', {name: sampleBookingName})).toBeVisible();

    await act(async () => {
      await router.navigate({to: '/appointments', search: {date: '2026-11-28'}});
    });
    expect(await screen.findByLabelText('Date')).toHaveValue('2026-11-28');
    expect(screen.getByRole('button', {name: sampleBookingName})).toBeVisible();
  } finally {
    vi.useRealTimers();
  }
});

test('connects in Settings and opens a matching Shop Things customer from a Square booking', async () => {
  const user = userEvent.setup();
  const client = createPreviewClient();
  const database = await client.database.status();
  if (database.status !== 'success' || database.value.session === null) {
    throw new Error('Expected a test database.');
  }

  const created = await client.customers.create({
    session: database.value.session,
    values: customerValues({
      firstName: 'Local',
      lastName: 'Customer',
      email: 'customer@example.com',
    }),
  });
  if (created.status !== 'success') {
    throw new Error('Expected a test customer.');
  }

  let configured = false;
  client.square.status = async () => ({status: 'success', value: {configured}});
  const save = vi.fn<typeof client.square.save>(async ({accessToken}) => {
    configured = accessToken !== null;
    return {status: 'success', value: {configured}};
  });
  client.square.save = save;
  const list = vi.fn<typeof client.square.listAppointments>(async () => ({
    status: 'success',
    value: [
      {
        id: 'square-booking',
        startAt: new Date(2026, 10, 28, 11).toISOString(),
        durationMinutes: 30,
        name: 'Square Customer',
        service: 'Fitting',
        customerEmail: ' CUSTOMER@example.com ',
      },
      {
        id: 'unmatched-booking',
        startAt: new Date(2026, 10, 28, 13).toISOString(),
        durationMinutes: 15,
        name: 'Unmatched Customer',
        service: 'Pickup',
      },
      {
        id: 'earlier-booking',
        startAt: new Date(2026, 10, 28, 9).toISOString(),
        durationMinutes: 30,
        name: 'Earlier Customer',
        service: 'Pickup',
      },
      {
        id: 'unknown-duration',
        startAt: new Date(2026, 10, 28, 10).toISOString(),
        durationMinutes: null,
        name: 'Unknown Duration Customer',
        service: 'Consultation',
      },
    ],
  }));
  client.square.listAppointments = list;
  const customers = deferred();
  const load = client.customers.list;
  const listCustomers = vi
    .spyOn(client.customers, 'list')
    .mockImplementation(async args => {
      await customers.promise;
      return load(args);
    });

  const application = createApplication('http://localhost/', true, {client});
  const {router} = renderRoute('/appointments?date=2026-11-28&view=day', application);
  expect(
    await screen.findByRole('heading', {name: 'Connect Square to view appointments'})
  ).toBeVisible();
  expect(screen.queryByLabelText('Date')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', {name: 'Refresh'})).not.toBeInTheDocument();
  expect(listCustomers).not.toHaveBeenCalled();
  await user.click(screen.getByRole('link', {name: 'Connect Square in Settings'}));
  expect(list).not.toHaveBeenCalled();
  const token = await screen.findByLabelText('Production access token');
  expect(token).toHaveAttribute('type', 'password');
  await user.type(token, 'square-test-token');
  await user.click(screen.getByRole('button', {name: 'Connect Square'}));
  expect(await screen.findByText('Square connected')).toBeVisible();
  expect(save).toHaveBeenCalledWith({accessToken: 'square-test-token'});
  expect(token).toHaveValue('');

  const search = {date: '2026-11-28', view: 'day'} as const;
  await act(async () => {
    await router.navigate({to: '/appointments', search});
  });

  expect(await screen.findByText('Square Customer')).toBeVisible();
  expect(screen.getByText('Fitting · 30 min')).toBeVisible();
  expect(screen.getByText('Unmatched Customer')).toBeVisible();
  expect(screen.getAllByText('No linked record')).toHaveLength(3);
  expect(screen.getByText('Consultation · Duration unknown')).toBeVisible();
  expect(screen.queryByText('1 hr between bookings')).not.toBeInTheDocument();
  expect(screen.queryByText('1 hr 30 min between bookings')).not.toBeInTheDocument();
  expect(screen.getByText('30 min between bookings')).toBeVisible();
  customers.resolve();
  expect(await screen.findByRole('link', {name: 'Open customer #1'})).toHaveAttribute(
    'href',
    `/customers/${created.value.customer.id}`
  );
  expect(list).toHaveBeenCalledWith(saturdayWeek);
  expect(listCustomers).toHaveBeenCalledTimes(1);

  await act(async () => {
    await router.navigate({to: '/settings/appointments'});
  });
  await user.click(await screen.findByRole('button', {name: 'Disconnect'}));
  expect(await screen.findByText('Square disconnected')).toBeVisible();
  await act(async () => {
    await router.navigate({to: '/appointments', search});
  });
  expect(
    await screen.findByRole('link', {name: 'Connect Square in Settings'})
  ).toBeVisible();
  expect(screen.queryByText('Square Customer')).not.toBeInTheDocument();
  expect(list).toHaveBeenCalledTimes(1);
  expect(listCustomers).toHaveBeenCalledTimes(1);
});
