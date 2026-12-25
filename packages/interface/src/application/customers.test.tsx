import type {Client, CustomerReference} from '@shop-things/contract';
import {CancelledError, MutationObserver} from '@tanstack/react-query';
import {act, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {expect, test} from 'vitest';

import {deferred} from '../../test/deferred';
import {customerValues, installDatabaseEmitter} from '../../test/fixtures';
import {renderStartedRoute} from '../../test/renderRoute';
import {type Application, createApplication} from './controller';
import {
  createCustomerOptions,
  deleteCustomerOptions,
  customerKeys,
  customerListOptions,
  refreshSavedCustomers,
  updateCustomerOptions,
} from './customers';
import createPreviewClient from './preview';

const operations = ['create', 'update', 'delete'] as const;

function startHeldMutation(
  client: Client,
  application: Application,
  operation: (typeof operations)[number],
  session: string,
  reference: CustomerReference,
  firstName: string
) {
  const {promise: held, resolve: release} = deferred<void>();
  const {promise: dispatched, resolve: started} = deferred<void>();

  function holdResponse<Args, Result>(write: (args: Args) => Promise<Result>) {
    return async (args: Args) => {
      const result = await write(args);
      started();
      await held;
      return result;
    };
  }

  client.customers.create = holdResponse(client.customers.create);
  client.customers.update = holdResponse(client.customers.update);
  client.customers.delete = holdResponse(client.customers.delete);

  // Save's draft guard blocks navigation while pending. Exercise the same mutation
  // options with an already mounted list to verify shared completion ownership.
  const {queryClient} = application;
  const pending =
    operation === 'create'
      ? new MutationObserver(
          queryClient,
          createCustomerOptions(application, session)
        ).mutate(customerValues({firstName}))
      : operation === 'delete'
        ? new MutationObserver(queryClient, deleteCustomerOptions(application)).mutate(
            reference
          )
        : new MutationObserver(queryClient, updateCustomerOptions(application)).mutate({
            reference,
            changes: {firstName},
          });
  return {dispatched, release, pending};
}

test.each(operations)(
  'a delayed %s refreshes the visible list when its response settles',
  async operation => {
    const client = createPreviewClient();
    const application = createApplication('http://localhost/?preview=true', false, {
      client,
    });
    await application.start();
    const session = application.getState().database!.session!;
    const initial = await client.customers.create({
      session,
      values: customerValues({firstName: 'Original'}),
    });
    if (initial.status !== 'success') {
      throw new Error('Preview create failed');
    }

    renderStartedRoute('/customers', application);
    await screen.findByRole('link', {name: 'Original'});
    const {dispatched, release, pending} = startHeldMutation(
      client,
      application,
      operation,
      session,
      initial.value.reference,
      'Saved'
    );
    await dispatched;
    expect(screen.getByRole('link', {name: 'Original'})).toBeVisible();
    expect(screen.queryByRole('link', {name: 'Saved'})).not.toBeInTheDocument();
    await act(async () => {
      release();
      await pending;
    });
    const expectedResult =
      operation === 'delete'
        ? await screen.findByRole('heading', {name: 'No Customers Yet'})
        : await screen.findByRole('link', {name: 'Saved'});
    expect(expectedResult).toBeVisible();
    const resultCount = {create: '2 results', update: '1 result', delete: '0 results'};
    expect(screen.getByText(resultCount[operation])).toBeVisible();
  }
);

test('a failed edit preserves the draft and existing list after discarding', async () => {
  const user = userEvent.setup();
  const client = createPreviewClient(() =>
    application.protection.confirmPreviewDiscard()
  );
  const application = createApplication('http://localhost/?preview=true', false, {
    client,
  });
  await application.start();
  const session = application.getState().database!.session!;
  await client.customers.create({
    session,
    values: customerValues({firstName: 'Original'}),
  });
  let writes = 0;
  client.customers.update = async () => {
    writes++;
    return {status: 'error', error: {code: 'INTERNAL', message: 'Save failed'}};
  };

  const {router} = renderStartedRoute('/customers', application);
  await user.click(await screen.findByRole('link', {name: 'Original'}));
  const name = await screen.findByRole('textbox', {name: 'First name'});
  await user.clear(name);
  await user.type(name, 'Unsaved');
  await user.click(screen.getByRole('button', {name: 'Save'}));
  expect(await screen.findByText('Save failed')).toBeVisible();
  expect(name).toHaveValue('Unsaved');
  expect(router.state.location.pathname).toBe('/customers/1');
  await user.click(screen.getByRole('link', {name: 'Back to customers'}));
  await user.click(await screen.findByRole('button', {name: 'Discard'}));
  expect(await screen.findByRole('link', {name: 'Original'})).toBeVisible();
  expect(screen.queryByRole('link', {name: 'Unsaved'})).not.toBeInTheDocument();
  expect(writes).toBe(1);
});

test.each(operations)(
  'an obsolete %s cannot repaint or navigate the replacement session',
  async operation => {
    const user = userEvent.setup();
    const client = createPreviewClient();
    const notify = installDatabaseEmitter(client);
    const application = createApplication('http://localhost/?preview=true', false, {
      client,
    });
    await application.start();
    const database = application.getState().database!;
    const initial = await client.customers.create({
      session: database.session!,
      values: customerValues({firstName: 'Original'}),
    });
    if (initial.status !== 'success') {
      throw new Error('Preview create failed');
    }

    const {router} = renderStartedRoute('/customers', application);
    await screen.findByRole('link', {name: 'Original'});
    const {dispatched, release, pending} = startHeldMutation(
      client,
      application,
      operation,
      database.session!,
      initial.value.reference,
      'Old session save'
    );
    const settled = pending.catch(failure => failure);
    await dispatched;
    const replacement = createPreviewClient();
    const status = await replacement.database.status();
    if (status.status !== 'success') {
      throw new Error('Replacement preview failed');
    }

    await replacement.customers.create({
      session: status.value.session!,
      values: customerValues({firstName: 'Replacement'}),
    });
    client.customers = replacement.customers;
    await act(async () => {
      notify({...status.value, version: database.version + 1});
      release();
      expect(await settled).toBeInstanceOf(CancelledError);
    });
    expect(await screen.findByRole('link', {name: 'Replacement'})).toBeVisible();
    expect(router.state.location.pathname).toBe('/customers');
    const obsoleteName = operation === 'delete' ? 'Original' : 'Old session save';
    expect(screen.queryByRole('link', {name: obsoleteName})).not.toBeInTheDocument();
    await user.click(screen.getByRole('link', {name: 'Replacement'}));
    expect(await screen.findByRole('heading', {name: 'Replacement'})).toBeVisible();
  }
);

test('import refresh reconciles saved caches without overwriting an editor draft or another session', async () => {
  const client = createPreviewClient();
  const application = createApplication('http://localhost/?preview=true', false, {
    client,
  });
  await application.start();
  const session = application.getState().database!.session!;
  const initial = await client.customers.create({
    session,
    values: customerValues({firstName: 'Original'}),
  });
  if (initial.status !== 'success') {
    throw new Error('Preview create failed');
  }

  await application.queryClient.fetchQuery(customerListOptions(application, session, ''));
  application.queryClient.setQueryData(customerKeys.list(session, 'Original'), [
    initial.value,
  ]);
  application.queryClient.setQueryData(customerKeys.list('another', ''), []);
  renderStartedRoute('/customers/1', application);
  const name = await screen.findByRole('textbox', {name: 'First name'});
  await userEvent.clear(name);
  await userEvent.type(name, 'Unsaved draft');
  const imported = await client.customers.create({
    session,
    values: customerValues({firstName: 'Imported'}),
  });
  if (imported.status !== 'success') {
    throw new Error('Preview create failed');
  }

  await act(async () => {
    expect(await refreshSavedCustomers(application, session)).toBe(true);
  });
  expect(name).toHaveValue('Unsaved draft');
  expect(application.protection.isDirty()).toBe(true);
  expect(application.queryClient.getQueryData(customerKeys.list(session, ''))).toEqual([
    initial.value,
    imported.value,
  ]);
  expect(
    application.queryClient.getQueryState(customerKeys.detail(session, 1))?.isInvalidated
  ).toBe(true);
  expect(
    application.queryClient.getQueryState(customerKeys.list(session, 'Original'))
      ?.isInvalidated
  ).toBe(true);
  expect(application.queryClient.getQueryData(customerKeys.list('another', ''))).toEqual(
    []
  );
  expect(
    application.queryClient.getQueryState(customerKeys.list('another', ''))?.isInvalidated
  ).toBe(false);
});
