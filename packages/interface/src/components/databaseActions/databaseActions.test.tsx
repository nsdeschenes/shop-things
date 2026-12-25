import {Toast} from '@base-ui/react/toast';
import {render, screen, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {expect, test} from 'vitest';

import {createApplication} from '../../application/controller';
import createPreviewClient from '../../application/preview';
import Toasts from '../toasts/toasts';
import DatabaseActions from './databaseActions';

const busyLabel = /Another operation/;
test('startup gates actions, recovery names the failed file, and BUSY clears pending with dismissible guidance', async () => {
  const client = createPreviewClient();
  client.database.status = async () => ({
    status: 'success',
    value: {
      available: false,
      selectedPath: '/missing/remembered.sqlite',
      session: null,
      version: 2,
      recoveryError: {
        code: 'DATABASE_UNAVAILABLE',
        message: 'Choose a saved database or retry.',
      },
    },
  });
  client.database.retry = async () => ({
    status: 'error',
    error: {code: 'BUSY', message: 'Busy'},
  });
  const toastManager = Toast.createToastManager();
  const application = createApplication('http://localhost/', true, {
    client,
    toastManager,
  });
  render(
    <Toast.Provider toastManager={toastManager}>
      <DatabaseActions application={application} />
      <Toasts />
    </Toast.Provider>
  );
  expect(screen.queryByRole('button', {name: 'Create database'})).not.toBeInTheDocument();
  expect(screen.queryByRole('button', {name: 'Open database'})).not.toBeInTheDocument();
  await application.start();
  expect(await screen.findByRole('heading', {name: 'Recover Database'})).toBeVisible();
  expect(screen.getByRole('button', {name: 'Create database'})).toBeEnabled();
  expect(screen.getByRole('button', {name: 'Open database'})).toBeEnabled();
  expect(screen.getByText('Failed remembered file: remembered.sqlite')).toBeVisible();
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Choose a saved database or retry.'
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', {name: 'Retry remembered database'}));
  expect(
    await screen.findByRole('alertdialog', {
      hidden: true,
    })
  ).toBeVisible();
  expect(
    within(screen.getByRole('region', {name: 'Notifications'})).getByText(
      'Another operation is in progress. Try again when it finishes.'
    )
  ).toBeVisible();
  expect(screen.getByRole('button', {name: 'Retry remembered database'})).toBeEnabled();
  await user.click(
    within(screen.getByRole('region', {name: 'Notifications'})).getByRole('button', {
      hidden: true,
    })
  );
  expect(
    within(screen.getByRole('region', {name: 'Notifications'})).queryByText(busyLabel)
  ).not.toBeInTheDocument();
  application.dispose();
});
