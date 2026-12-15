import {screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {expect, test, vi} from 'vitest';

import renderRoute from '../../test/renderRoute';
import {createApplication} from '../application/controller';
import createPreviewClient from '../application/preview';

test('typing a search skips unchanged directory rows until new results arrive', async () => {
  const user = userEvent.setup();
  const client = createPreviewClient();
  const application = createApplication('http://localhost/?preview=true', false, {
    client,
  });
  const readName = vi.fn(() => 'Ada');
  client.customers.list = async ({session, query}) => {
    const record = {
      reference: {session, id: 1, revision: '1'},
      customer: {
        id: 1,
        customerNumber: 1,
        get firstName() {
          return readName();
        },
        lastName: '',
        address: '',
        city: '',
        province: 'NS',
        postalCode: '',
        phone: '',
        email: '',
        stock: 0,
        balance: '0.00',
        previousBalance: '0.00',
        comments: '',
        hasPickup: false,
        donate: false,
      },
    };
    return {status: 'success', value: query ? [] : [record]};
  };

  renderRoute('/customers', application);
  const input = await screen.findByRole('textbox', {name: 'Search customers'});
  expect(await screen.findByRole('link', {name: 'Ada'})).toBeVisible();
  readName.mockClear();
  await user.type(input, 'Grace');
  expect(input).toHaveValue('Grace');
  expect(readName).not.toHaveBeenCalled();
  await user.keyboard('{Enter}');
  expect(await screen.findByText('No Matching Customers')).toBeVisible();
});
