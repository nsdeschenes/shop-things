import {act, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {expect, test, vi} from 'vitest';

import {customerValues} from '../../test/fixtures';
import renderRoute from '../../test/renderRoute';
import {createApplication} from '../application/controller';
import {customerKeys} from '../application/customers';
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
        ...customerValues({province: 'NS'}),
        get firstName() {
          return readName();
        },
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

test.each([
  [' Ada  Lee ', 'Ada  Lee', 'Ada  Lee  '],
  ['Ada', 'ADA', 'ada'],
])('reuses results for variants of "%s"', async (first, second, last) => {
  const client = createPreviewClient();
  const application = createApplication('http://localhost/?preview=true', false, {
    client,
  });
  const {router} = renderRoute('/customers', application);
  const input = await screen.findByRole('textbox', {name: 'Search customers'});
  const session = application.getState().database!.session!;
  const read = vi.spyOn(client.customers, 'list');

  for (const q of [first, second, last]) {
    await act(async () => {
      await router.navigate({to: '/customers', search: {q}});
    });
    expect(input).toHaveValue(q);
  }

  expect(read).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledWith({session, query: first.trim()});
  expect(customerKeys.list(session, first)).toEqual(customerKeys.list(session, second));

  await userEvent.click(screen.getByRole('button', {name: 'Refresh customers'}));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  expect(input).toHaveValue(last);
});

test('keeps distinct Unicode spellings in the customer search cache', () => {
  expect(customerKeys.list('session', 'İpek')).not.toEqual(
    customerKeys.list('session', 'i\u0307pek')
  );
});
