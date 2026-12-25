import type {ImportRow} from '@shop-things/contract';
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {expect, test, vi} from 'vitest';

import CustomerImportRecord from './customerImportRecord';

test('an accepted record remains included when a peer edit clears the shared email', async () => {
  const user = userEvent.setup();
  const onResolve = vi.fn();
  const row: ImportRow = {
    recordNumber: 2,
    sourceCustomerNumber: 42,
    assignedCustomerNumber: 42,
    choice: 'include',
    collisionFields: ['email'],
    matches: [],
    values: {
      firstName: 'Anne',
      lastName: 'Smith',
      address: '',
      city: '',
      province: '',
      postalCode: '',
      phone: '',
      email: 'shared@example.com',
      stock: 0,
      balance: '0.00',
      previousBalance: '0.00',
      donate: false,
      hasPickup: false,
      comments: '',
    },
  };
  render(
    <CustomerImportRecord
      row={row}
      groups={new Map()}
      recordsByNumber={new Map([[2, row]])}
      disabled={false}
      onResolve={onResolve}
    />
  );
  await user.click(screen.getByText('Record 2: Anne Smith'));
  expect(
    await screen.findByRole('group', {name: 'Included customer for record 2'})
  ).toBeVisible();
  expect(
    screen.getByRole('region', {name: 'Customer details for record 2'})
  ).toBeVisible();
  expect(screen.getByRole('button', {name: 'Add customer', pressed: true})).toBeVisible();
  expect(screen.getByRole('textbox', {name: 'New email for record 2'})).toBeEnabled();
  await user.click(screen.getByRole('button', {name: 'Skip'}));
  expect(onResolve).toHaveBeenCalledWith(2, 'skip');
});
