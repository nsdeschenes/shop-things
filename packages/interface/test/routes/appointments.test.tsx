import {act, screen} from '@testing-library/react';
import {expect, test, vi} from 'vitest';

import renderRoute from '../renderRoute';

const sampleBookingName = /11:00 AM.*Jon Bell/;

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
