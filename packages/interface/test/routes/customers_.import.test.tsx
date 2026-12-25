import type {DatabaseState, ImportReview} from '@shop-things/contract';
import {act, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {expect, test, vi} from 'vitest';

import {createApplication} from '../../src/application/controller';
import {customerKeys} from '../../src/application/customers';
import createPreviewClient from '../../src/application/preview';
import renderRoute from '../renderRoute';

const numberingExplanation = /Unused source customer numbers are reserved first/;
const recordLabelPattern = /^Record \d+: Anne Smith$/;
const importNumberExplanation =
  /imports this record using the customer number shown above/;
const importDecisionExplanation = /includes this record in the import/;

const review: ImportReview = {
  importId: 'chosen',
  session: 'preview',
  fileName: 'customers.csv',
  status: 'ready',
  rows: [
    {
      recordNumber: 1,
      matches: [],
      choice: 'include',
      sourceCustomerNumber: 42,
      assignedCustomerNumber: 42,
      values: {
        firstName: 'Anne',
        lastName: 'Smith',
        address: '',
        city: '',
        province: '',
        postalCode: '',
        phone: '',
        email: '',
        stock: 0,
        balance: '12.34',
        previousBalance: '0.00',
        donate: false,
        hasPickup: false,
        comments: 'Notes',
      },
    },
  ],
  matchGroups: [],
  diagnostics: [],
  sourceRecordCount: 1,
  includedCount: 1,
  skippedCount: 0,
  unresolvedCount: 0,
  choicesResolved: true,
  invalidRecordCount: 0,
  omittedDiagnosticCount: 0,
  numberChangeCount: 0,
};

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => {
    resolve = done;
  });
  return {promise, resolve};
}

function fixture(selected = review, replacement?: ImportReview) {
  const client = createPreviewClient();
  client.imports.prepare = vi.fn<typeof client.imports.prepare>(async args => ({
    status: 'success',
    value: {...(replacement ?? selected), session: args.session},
  }));
  client.imports.review = vi.fn<typeof client.imports.review>(async args => {
    const file = replacement?.importId === args.importId ? replacement : selected;
    return {status: 'success', value: {...file, session: args.session}};
  });
  client.drafts.confirmDiscard = vi.fn<typeof client.drafts.confirmDiscard>(async () => ({
    status: 'success',
    value: {approved: true},
  }));
  return {
    client,
    application: createApplication('http://localhost/?preview=true', false, {client}),
  };
}

test('shows a selected file and inspectable rows; cancel returns without a discard prompt', async () => {
  const f = fixture();
  renderRoute('/customers/import?importId=chosen', f.application);
  expect(await screen.findByText('Selected file: customers.csv')).toBeVisible();
  expect(screen.getByRole('status')).toHaveTextContent('1 source records');
  await userEvent.click(screen.getByText('Record 1: Anne Smith'));
  expect(screen.getByText('Source customer number: 42')).toBeVisible();
  expect(screen.getByText('Assigned customer number: 42')).toBeVisible();
  expect(screen.getByRole('status')).toHaveTextContent('0 customer numbers will change');
  expect(screen.getByText(numberingExplanation)).not.toBeVisible();
  await userEvent.click(screen.getByText('How customer numbers are assigned'));
  expect(screen.getByText(numberingExplanation)).toBeVisible();
  await userEvent.click(screen.getByRole('button', {name: 'Cancel'}));
  expect(await screen.findByRole('heading', {name: 'Customers'})).toBeVisible();
  expect(f.client.drafts.confirmDiscard).not.toHaveBeenCalled();
});

test('shows rejected record diagnostics, omitted details and file replacement', async () => {
  const f = fixture(
    {
      ...review,
      status: 'rejected',
      rows: [],
      invalidRecordCount: 25,
      omittedDiagnosticCount: 3,
      diagnostics: [{recordNumber: 2, column: 'stock', reason: 'Enter a whole number.'}],
    },
    {...review, importId: 'fixed', fileName: 'fixed.csv'}
  );
  renderRoute('/customers/import?importId=chosen', f.application);
  expect(await screen.findByRole('alert')).toHaveTextContent(
    '25 invalid customer records'
  );
  expect(screen.getByText('Record 2, stock: Enter a whole number.')).toBeVisible();
  expect(
    screen.getByText('3 additional details omitted. Showing the first 100 errors.')
  ).toBeVisible();
  await userEvent.click(screen.getByRole('button', {name: 'Choose another file'}));
  expect(f.client.imports.prepare).toHaveBeenCalledTimes(1);
  expect(await screen.findByText('Selected file: fixed.csv')).toBeVisible();
  expect(screen.getByText('Record 1: Anne Smith')).toBeVisible();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(
    screen.queryByText('Record 2, stock: Enter a whole number.')
  ).not.toBeInTheDocument();
});

test('replacing a file clears backup feedback and unapplied edits on overlapping records', async () => {
  const row = {
    ...review.rows[0]!,
    choice: 'add' as const,
    collisionFields: ['email' as const],
    values: {...review.rows[0]!.values, email: 'original@example.com'},
  };
  const f = fixture(
    {...review, rows: [row]},
    {
      ...review,
      importId: 'other',
      fileName: 'other.csv',
      rows: [{...row, values: {...row.values, firstName: 'Jane'}}],
    }
  );
  f.client.imports.commit = async () => ({status: 'cancelled'});
  renderRoute('/customers/import?importId=chosen', f.application);
  await userEvent.click(await screen.findByRole('button', {name: 'Add 1 customers'}));
  expect(await screen.findByRole('alert')).toHaveTextContent('Backup cancelled.');
  await userEvent.click(screen.getByText('Record 1: Anne Smith'));
  const email = await screen.findByRole('textbox', {name: 'New email for record 1'});
  await userEvent.clear(email);
  await userEvent.type(email, 'draft@example.com');
  await userEvent.click(screen.getByRole('button', {name: 'Choose another file'}));
  expect(await screen.findByText('Selected file: other.csv')).toBeVisible();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(
    screen.queryByRole('textbox', {name: 'New email for record 1'})
  ).not.toBeInTheDocument();
  await userEvent.click(screen.getByText('Record 1: Jane Smith'));
  expect(
    await screen.findByRole('textbox', {name: 'New email for record 1'})
  ).toHaveValue('original@example.com');
});

test('keeps an editor draft on picker cancellation, guard cancellation and failed review loading', async () => {
  const f = fixture();
  const {router} = renderRoute('/customers/new', f.application);
  const firstName = await screen.findByRole('textbox', {name: 'First name'});
  await userEvent.type(firstName, 'Draft');
  f.client.imports.prepare = async () => ({status: 'cancelled'});
  await act(async () => {
    expect(await f.application.prepareImport()).toEqual({status: 'cancelled'});
  });
  expect(firstName).toHaveValue('Draft');
  expect(f.client.drafts.confirmDiscard).not.toHaveBeenCalled();
  vi.mocked(f.client.drafts.confirmDiscard).mockResolvedValueOnce({status: 'cancelled'});
  await act(async () => {
    void router.navigate({to: '/customers/import', search: {importId: 'chosen'}});
  });
  await waitFor(() => expect(f.client.drafts.confirmDiscard).toHaveBeenCalledTimes(1));
  expect(f.application.protection.getState().frozen).toBe(false);
  expect(f.client.imports.review).not.toHaveBeenCalled();
  expect(screen.getByRole('textbox', {name: 'First name'})).toHaveValue('Draft');
  vi.mocked(f.client.imports.review).mockResolvedValueOnce({
    status: 'error',
    error: {code: 'INTERNAL', message: 'Review failed'},
  });
  await act(async () => {
    void router.navigate({to: '/customers/import', search: {importId: 'chosen'}});
  });
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Navigation did not finish. Your edits are retained. Try again.'
  );
  expect(f.client.drafts.confirmDiscard).toHaveBeenCalledTimes(2);
  expect(f.client.imports.review).toHaveBeenCalledWith({
    session: f.application.getState().database?.session,
    importId: 'chosen',
  });
  expect(router.state.location.pathname).toBe('/customers/new');
  const retained = screen.getByRole('textbox', {name: 'First name'});
  expect(retained).toHaveValue('Draft');
  expect(retained).toBeEnabled();
  expect(f.application.protection.isDirty()).toBe(true);
});

test('discards only after review loads successfully', async () => {
  const f = fixture();
  const held = deferred();
  vi.mocked(f.client.imports.review).mockImplementationOnce(async ({session}) => {
    await held.promise;
    return {status: 'success', value: {...review, session}};
  });
  const {router} = renderRoute('/customers/new', f.application);
  await userEvent.type(await screen.findByRole('textbox', {name: 'First name'}), 'Draft');
  await act(async () => {
    void router.navigate({to: '/customers/import', search: {importId: 'chosen'}});
  });
  await waitFor(() => expect(f.client.imports.review).toHaveBeenCalledOnce());
  expect(f.application.protection.getState()).toMatchObject({dirty: true, frozen: true});
  const frozen = screen.getByRole('textbox', {name: 'First name'});
  expect(frozen).toHaveValue('Draft');
  expect(frozen).toBeDisabled();
  await act(async () => held.resolve());
  expect(await screen.findByText('Selected file: customers.csv')).toBeVisible();
  expect(f.client.imports.review).toHaveBeenCalledOnce();
  expect(f.application.protection.isDirty()).toBe(false);
});

test('shows blank and conflicting source numbers beside their planned replacements', async () => {
  const f = fixture({
    ...review,
    numberChangeCount: 2,
    sourceRecordCount: 3,
    includedCount: 3,
    rows: [
      {...review.rows[0]!, sourceCustomerNumber: null, assignedCustomerNumber: 2},
      {
        ...review.rows[0]!,
        recordNumber: 2,
        sourceCustomerNumber: 1,
        assignedCustomerNumber: 1,
      },
      {
        ...review.rows[0]!,
        recordNumber: 3,
        sourceCustomerNumber: 1,
        assignedCustomerNumber: 3,
      },
    ],
  });
  renderRoute('/customers/import?importId=chosen', f.application);
  await screen.findByText('Selected file: customers.csv');
  expect(screen.getByRole('status')).toHaveTextContent('2 customer numbers will change');
  await userEvent.click(screen.getByText('Record 1: Anne Smith'));
  expect(screen.getByText('Source customer number: Blank')).toBeVisible();
  expect(screen.getByText('Assigned customer number: 2')).toBeVisible();
  await userEvent.click(screen.getByText('Record 3: Anne Smith'));
  expect(screen.getByText('Assigned customer number: 3')).toBeVisible();
});

test('puts unresolved records first while preserving record numbers and order within each group', async () => {
  const flagged: ImportReview = {
    ...review,
    sourceRecordCount: 4,
    includedCount: 1,
    skippedCount: 1,
    unresolvedCount: 2,
    choicesResolved: false,
    rows: [
      {...review.rows[0]!, recordNumber: 1, choice: 'include'},
      {...review.rows[0]!, recordNumber: 2, choice: 'unresolved', matches: ['email']},
      {...review.rows[0]!, recordNumber: 3, choice: 'skip'},
      {...review.rows[0]!, recordNumber: 4, choice: 'unresolved', matches: ['email']},
    ],
  };
  const f = fixture(flagged);
  renderRoute('/customers/import?importId=chosen', f.application);
  await screen.findByText('Selected file: customers.csv');
  expect(screen.getAllByText(recordLabelPattern).map(row => row.textContent)).toEqual([
    'Record 2: Anne Smith',
    'Record 4: Anne Smith',
    'Record 1: Anne Smith',
    'Record 3: Anne Smith',
  ]);
  expect(screen.getAllByText('Needs review')).toHaveLength(2);
});

test('shows all match reasons and targets with fresh explicit choices and backend counts', async () => {
  const flagged: ImportReview = {
    ...review,
    includedCount: 0,
    unresolvedCount: 1,
    choicesResolved: false,
    rows: [
      {...review.rows[0]!, choice: 'unresolved', matches: ['name', 'email', 'phone']},
    ],
    matchGroups: [
      {
        id: 'name',
        reason: 'name',
        targets: [
          {kind: 'csv', recordNumber: 1},
          {kind: 'csv', recordNumber: 2},
        ],
      },
      {
        id: 'email',
        reason: 'email',
        targets: [
          {kind: 'csv', recordNumber: 1},
          {
            kind: 'customer',
            id: 7,
            customerNumber: 99,
            firstName: 'Saved',
            lastName: 'Customer',
          },
        ],
      },
      {
        id: 'phone',
        reason: 'phone',
        targets: [
          {kind: 'csv', recordNumber: 1},
          {kind: 'csv', recordNumber: 3},
        ],
      },
    ],
  };
  const f = fixture(flagged);
  f.client.imports.resolve = vi.fn<typeof f.client.imports.resolve>(async args => ({
    status: 'success',
    value: {
      ...flagged,
      session: args.session,
      rows: [
        {...flagged.rows[0]!, choice: 'choice' in args ? args.choice : 'unresolved'},
      ],
      includedCount: 'choice' in args && args.choice === 'add' ? 1 : 0,
      skippedCount: 'choice' in args && args.choice === 'skip' ? 1 : 0,
      unresolvedCount: 0,
      choicesResolved: true,
    },
  }));
  renderRoute('/customers/import?importId=chosen', f.application);
  await screen.findByText('Selected file: customers.csv');
  expect(screen.getByRole('status')).toHaveTextContent('1 unresolved possible matches');
  expect(screen.queryByRole('button', {name: 'Add anyway'})).not.toBeInTheDocument();
  await userEvent.click(screen.getByText('Record 1: Anne Smith'));
  expect(await screen.findByText('CSV record 2')).toBeVisible();
  expect(screen.getByText('Saved customer 99: Saved Customer')).toBeVisible();
  expect(screen.getByText('Matching name:')).toBeVisible();
  expect(screen.getByText('Matching email:')).toBeVisible();
  expect(screen.getByText('Matching phone:')).toBeVisible();
  const add = screen.getByRole('button', {name: 'Add anyway'});
  const skip = screen.getByRole('button', {name: 'Skip'});
  expect(add).toHaveAttribute('aria-pressed', 'false');
  expect(skip).toHaveAttribute('aria-pressed', 'false');
  await userEvent.click(skip);
  await waitFor(() => expect(skip).toHaveAttribute('aria-pressed', 'true'));
  expect(screen.getByRole('status')).toHaveTextContent('1 skipped. 0 unresolved');
  expect(f.client.imports.resolve).toHaveBeenCalledWith({
    session: f.application.getState().database?.session,
    importId: 'chosen',
    recordNumber: 1,
    choice: 'skip',
  });
  await userEvent.click(add);
  await waitFor(() => expect(add).toHaveAttribute('aria-pressed', 'true'));
  expect(screen.getByRole('status')).toHaveTextContent('1 customers to add');
});

test('explains a shared email and identifies the other CSV customer before choosing', async () => {
  const flagged: ImportReview = {
    ...review,
    sourceRecordCount: 2,
    unresolvedCount: 2,
    includedCount: 0,
    choicesResolved: false,
    rows: [
      {
        ...review.rows[0]!,
        choice: 'unresolved',
        matches: ['email'],
        values: {...review.rows[0]!.values, email: 'anne@example.com'},
      },
      {
        ...review.rows[0]!,
        recordNumber: 2,
        sourceCustomerNumber: 43,
        assignedCustomerNumber: null,
        choice: 'unresolved',
        matches: ['email'],
        values: {
          ...review.rows[0]!.values,
          firstName: 'Annie',
          email: 'ANNE@example.com',
        },
      },
    ],
    matchGroups: [
      {
        id: 'email',
        reason: 'email',
        targets: [
          {kind: 'csv', recordNumber: 1},
          {kind: 'csv', recordNumber: 2},
        ],
      },
    ],
  };
  const f = fixture(flagged);
  const confirmedRecords = new Map<number, 'add' | 'skip'>();
  let editedEmail = 'anne@example.com';
  f.client.imports.resolve = vi.fn<typeof f.client.imports.resolve>(async args => {
    if ('choice' in args) {
      confirmedRecords.set(args.recordNumber, args.choice);
    } else {
      editedEmail = args.value;
      confirmedRecords.delete(args.recordNumber);
    }

    return {
      status: 'success',
      value: {
        ...flagged,
        session: args.session,
        matchGroups: [],
        unresolvedCount: 2 - confirmedRecords.size,
        includedCount: [...confirmedRecords.values()].filter(choice => choice === 'add')
          .length,
        skippedCount: [...confirmedRecords.values()].filter(choice => choice === 'skip')
          .length,
        choicesResolved: confirmedRecords.size === 2,
        rows: flagged.rows.map(row => ({
          ...row,
          choice: confirmedRecords.get(row.recordNumber) ?? 'unresolved',
          matches: [],
          editedFields: row.recordNumber === 1 ? ['email'] : undefined,
          collisionFields: ['email'],
          proposedCustomerNumber: confirmedRecords.has(row.recordNumber)
            ? undefined
            : (row.sourceCustomerNumber ?? undefined),
          assignedCustomerNumber:
            confirmedRecords.get(row.recordNumber) === 'add'
              ? row.sourceCustomerNumber
              : null,
          values:
            row.recordNumber === 1 ? {...row.values, email: editedEmail} : row.values,
        })),
      },
    };
  });
  renderRoute('/customers/import?importId=chosen', f.application);
  await userEvent.click(await screen.findByText('Record 1: Anne Smith'));
  const matches = within(
    screen.getByRole('group', {name: 'Possible matches for record 1'})
  );
  expect(matches.getByText('anne@example.com')).toBeVisible();
  expect(
    matches.getByText(
      'The email addresses match; capitalization and surrounding spaces are ignored.'
    )
  ).toBeVisible();
  const otherCustomer = matches.getAllByRole('listitem')[1];
  expect(otherCustomer).toHaveTextContent('Annie Smith');
  expect(otherCustomer).toHaveTextContent('ANNE@example.com');
  expect(matches.getByText(importDecisionExplanation)).toHaveTextContent(
    'Skip leaves this record out of the import.'
  );
  const input = matches.getByRole('textbox', {name: 'New email for record 1'});
  await userEvent.clear(input);
  await userEvent.type(input, 'new@example.com');
  await userEvent.click(matches.getByRole('button', {name: 'Apply change'}));
  expect(f.client.imports.resolve).toHaveBeenCalledWith({
    session: f.application.getState().database?.session,
    importId: 'chosen',
    recordNumber: 1,
    field: 'email',
    value: 'new@example.com',
  });
  await waitFor(() =>
    expect(screen.getAllByText('Awaiting confirmation')).toHaveLength(2)
  );
  expect(screen.getByRole('button', {name: 'Add 0 customers'})).toBeDisabled();
  const updatedDetails = within(
    screen.getByRole('region', {name: 'Updated customer details for record 1'})
  );
  expect(updatedDetails.getByText('new@example.com')).toBeVisible();
  expect(updatedDetails.getByText('email · Updated')).toBeVisible();
  expect(updatedDetails.queryByText('anne@example.com')).not.toBeInTheDocument();
  const correction = screen.getByRole('textbox', {name: 'New email for record 1'});
  expect(correction).toHaveValue('new@example.com');
  await userEvent.clear(correction);
  await userEvent.type(correction, 'corrected@example.com');
  await userEvent.click(screen.getByRole('button', {name: 'Apply change'}));
  await waitFor(() =>
    expect(updatedDetails.getByText('corrected@example.com')).toBeVisible()
  );
  await userEvent.click(screen.getByRole('button', {name: 'Confirm and add'}));
  await waitFor(() =>
    expect(screen.getByRole('button', {name: 'Add 1 customers'})).toBeDisabled()
  );
  await userEvent.click(screen.getByText('Record 2: Annie Smith'));
  expect(screen.getByRole('textbox', {name: 'New email for record 2'})).toHaveValue(
    'ANNE@example.com'
  );
  expect(
    screen.getByText(
      'No email or phone collision remains. The matching record was edited. Confirm whether to add this customer or skip it.'
    )
  ).toBeVisible();
  expect(screen.getByText('No collision')).toBeVisible();
  expect(
    within(screen.getByRole('group', {name: 'Confirm customer for record 2'})).getByText(
      importNumberExplanation
    )
  ).toHaveTextContent(
    'Add customer imports this record using the customer number shown above. Skip leaves this record out of the import.'
  );
  expect(screen.getByText('If added: customer #43 (same as CSV)')).toBeVisible();
  expect(
    screen.getByText('If added, customer number 43 will be kept from the CSV.')
  ).toBeVisible();
  expect(screen.getByRole('status')).toHaveTextContent(
    '0 unresolved possible matches. 1 awaiting confirmation.'
  );
  await userEvent.click(screen.getByRole('button', {name: 'Add customer'}));
  await waitFor(() =>
    expect(screen.getByRole('button', {name: 'Add 2 customers'})).toBeEnabled()
  );
  expect(f.client.imports.resolve).toHaveBeenLastCalledWith({
    session: f.application.getState().database?.session,
    importId: 'chosen',
    recordNumber: 2,
    choice: 'add',
  });
  expect(screen.getByText('corrected@example.com')).toBeVisible();
});

test('gates Add on choices and included totals; prevents duplicate clicks and cancellation during commit', async () => {
  const f = fixture();
  let finish!: () => void;
  const held = new Promise<void>(resolve => {
    finish = resolve;
  });
  f.client.imports.commit = vi.fn<typeof f.client.imports.commit>(async args => {
    await held;
    return {
      status: 'success',
      value: {kind: 'committed', session: args.session, addedCount: 1, skippedCount: 0},
    };
  });
  renderRoute('/customers/import?importId=chosen', f.application);
  const add = await screen.findByRole('button', {name: 'Add 1 customers'});
  await userEvent.dblClick(add);
  expect(f.client.imports.commit).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('button', {name: 'Cancel'})).toBeDisabled();
  expect(screen.getByRole('button', {name: 'Choose another file'})).toBeDisabled();
  expect(add).toBeDisabled();
  await act(async () => {
    finish();
  });
  expect(await screen.findByRole('heading', {name: 'Customers'})).toBeVisible();
});

test('disables Add when every record was skipped', async () => {
  const f = fixture({
    ...review,
    rows: [{...review.rows[0]!, choice: 'skip', assignedCustomerNumber: null}],
    includedCount: 0,
    skippedCount: 1,
  });
  renderRoute('/customers/import?importId=chosen', f.application);
  expect(await screen.findByRole('button', {name: 'Add 0 customers'})).toBeDisabled();
});

test('reopening an abandoned import checks for eviction before showing Add', async () => {
  const f = fixture();
  const {router} = renderRoute('/customers/import?importId=chosen', f.application);
  await screen.findByRole('button', {name: 'Add 1 customers'});
  await act(async () => {
    await router.navigate({to: '/customers'});
  });
  await screen.findByRole('heading', {name: 'Customers'});
  vi.mocked(f.client.imports.review).mockResolvedValueOnce({
    status: 'error',
    error: {code: 'STALE_SESSION', message: 'This import expired.'},
  });
  await act(async () => router.history.back());
  expect(await screen.findByText('This import expired.')).toBeVisible();
  expect(screen.queryByRole('button', {name: 'Add 1 customers'})).not.toBeInTheDocument();
});

test('a completed import leaves history and cannot reopen from a fresh cached review', async () => {
  const f = fixture();
  f.client.imports.commit = async ({session}) => ({
    status: 'success',
    value: {kind: 'committed', session, addedCount: 1, skippedCount: 0},
  });
  const {router} = renderRoute('/settings/database', f.application);
  await screen.findByRole('heading', {name: 'Database Settings'});
  const destination = {to: '/customers/import', search: {importId: 'chosen'}} as const;
  await act(async () => {
    await router.navigate(destination);
  });
  await userEvent.click(await screen.findByRole('button', {name: 'Add 1 customers'}));
  await screen.findByRole('heading', {name: 'Customers'});
  const held = deferred();
  vi.mocked(f.client.imports.review).mockImplementation(async () => {
    await held.promise;
    return {
      status: 'error',
      error: {code: 'STALE_SESSION', message: 'This import expired.'},
    };
  });
  await act(async () => router.history.back());
  expect(await screen.findByRole('heading', {name: 'Database Settings'})).toBeVisible();
  await act(async () => {
    void router.navigate(destination);
  });
  await waitFor(() => expect(f.client.imports.review).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole('button', {name: 'Add 1 customers'})).not.toBeInTheDocument();
  await act(async () => held.resolve());
  expect(await screen.findByText('This import expired.')).toBeVisible();
  expect(screen.queryByRole('button', {name: 'Add 1 customers'})).not.toBeInTheDocument();
});

test('a late list refresh updates the cache without leaving Settings', async () => {
  const f = fixture();
  const held = deferred();
  f.client.imports.commit = async ({session}) => ({
    status: 'success',
    value: {kind: 'committed', session, addedCount: 1, skippedCount: 0},
  });
  f.client.customers.list = vi.fn<typeof f.client.customers.list>(async () => {
    await held.promise;
    return {status: 'success', value: []};
  });
  const {router} = renderRoute('/customers/import?importId=chosen', f.application);
  await userEvent.click(await screen.findByRole('button', {name: 'Add 1 customers'}));
  await waitFor(() => expect(f.client.customers.list).toHaveBeenCalledOnce());
  const session = f.application.getState().database!.session!;
  await userEvent.click(screen.getByRole('link', {name: 'Database settings'}));
  await screen.findByRole('heading', {name: 'Database Settings'});
  await act(async () => held.resolve());
  await waitFor(() =>
    expect(
      f.application.queryClient.getQueryData(customerKeys.list(session, ''))
    ).toEqual([])
  );
  expect(router.state.location.pathname).toBe('/settings/database');
  expect(screen.getByRole('heading', {name: 'Database Settings'})).toBeVisible();
});

test('retries only saved-view refresh after repeated failures, blocks duplicates and uses actual totals', async () => {
  const f = fixture();
  const successToast = vi.spyOn(f.application.toasts, 'success');
  f.client.imports.commit = vi.fn<typeof f.client.imports.commit>(async args => ({
    status: 'success',
    value: {kind: 'committed', session: args.session, addedCount: 1, skippedCount: 2},
  }));
  const failedRead = {
    status: 'error' as const,
    error: {code: 'INTERNAL' as const, message: 'Read failed'},
  };
  let finish!: () => void;
  const held = new Promise<void>(resolve => {
    finish = resolve;
  });
  f.client.customers.list = vi
    .fn<typeof f.client.customers.list>()
    .mockResolvedValueOnce(failedRead)
    .mockResolvedValueOnce(failedRead)
    .mockImplementationOnce(async () => {
      await held;
      return {status: 'success', value: []};
    });
  renderRoute('/customers/import?importId=chosen', f.application);
  await userEvent.click(await screen.findByRole('button', {name: 'Add 1 customers'}));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Customers were added, but the customer list could not be refreshed.'
  );
  expect(screen.getByRole('status')).toHaveTextContent('1 customers added. 2 skipped.');
  expect(screen.queryByRole('button', {name: 'Add 1 customers'})).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', {name: 'Retry refresh'}));
  expect(await screen.findByRole('alert')).toHaveTextContent('could not be refreshed');
  expect(screen.getByRole('status')).toHaveTextContent('1 customers added. 2 skipped.');
  await userEvent.dblClick(screen.getByRole('button', {name: 'Retry refresh'}));
  expect(f.client.customers.list).toHaveBeenCalledTimes(3);
  expect(screen.getByText('Refreshing saved customers...')).toBeVisible();
  expect(screen.getByRole('button', {name: 'Cancel'})).toBeDisabled();
  await act(async () => {
    finish();
  });
  expect(await screen.findByRole('heading', {name: 'Customers'})).toBeVisible();
  await waitFor(() =>
    expect(successToast).toHaveBeenCalledWith({title: '1 customers added. 2 skipped.'})
  );
  expect(f.client.imports.commit).toHaveBeenCalledTimes(1);
  expect(f.client.imports.prepare).not.toHaveBeenCalled();
});

test('ignores a successful refresh response from a replaced session', async () => {
  const f = fixture();
  const successToast = vi.spyOn(f.application.toasts, 'success');
  const database = await f.client.database.status();
  if (database.status !== 'success') {
    throw new Error('Preview database failed');
  }

  const initial = await f.client.customers.create({
    session: database.value.session!,
    values: review.rows[0]!.values,
  });
  if (initial.status !== 'success') {
    throw new Error('Preview create failed');
  }

  let notify!: (state: DatabaseState) => void;
  f.client.database.onStateChanged = listener => {
    notify = listener;
    return () => {};
  };

  f.client.imports.commit = vi.fn<typeof f.client.imports.commit>(async args => ({
    status: 'success',
    value: {kind: 'committed', session: args.session, addedCount: 1, skippedCount: 0},
  }));
  let finish!: () => void;
  const held = new Promise<void>(resolve => {
    finish = resolve;
  });
  f.client.customers.list = vi
    .fn<typeof f.client.customers.list>(async () => ({status: 'success', value: []}))
    .mockResolvedValueOnce({
      status: 'error',
      error: {code: 'INTERNAL', message: 'Read failed'},
    })
    .mockImplementationOnce(async () => {
      await held;
      return {status: 'success', value: [initial.value]};
    });
  const {router} = renderRoute('/customers/import?importId=chosen', f.application);
  await userEvent.click(await screen.findByRole('button', {name: 'Add 1 customers'}));
  await userEvent.click(await screen.findByRole('button', {name: 'Retry refresh'}));
  const oldSession = f.application.getState().database!.session!;
  await act(async () => {
    notify({
      available: true,
      selectedPath: '/replacement.sqlite',
      session: 'replacement',
      version: 2,
    });
    finish();
  });
  await waitFor(() =>
    expect(screen.queryByText('Refreshing saved customers...')).not.toBeInTheDocument()
  );
  expect(await screen.findByRole('heading', {name: 'Customers'})).toBeVisible();
  expect(router.state.location.pathname).toBe('/customers');
  expect(
    f.application.queryClient.getQueryData(customerKeys.list('replacement', ''))
  ).toEqual([]);
  expect(successToast).not.toHaveBeenCalled();
  expect(screen.queryByRole('link', {name: 'Anne Smith'})).not.toBeInTheDocument();
  expect(
    f.application.queryClient.getQueryData(customerKeys.list(oldSession, ''))
  ).toBeUndefined();
  expect(f.client.imports.commit).toHaveBeenCalledTimes(1);
});

test('retains review after backup cancellation and reports revised plans before another Add', async () => {
  const f = fixture();
  f.client.imports.commit = vi
    .fn<typeof f.client.imports.commit>()
    .mockResolvedValueOnce({status: 'cancelled'})
    .mockImplementationOnce(async args => ({
      status: 'success',
      value: {
        kind: 'changed',
        review: {
          ...review,
          session: args.session,
          numberChangeCount: 1,
          rows: [{...review.rows[0]!, assignedCustomerNumber: 2}],
        },
      },
    }));
  renderRoute('/customers/import?importId=chosen', f.application);
  await userEvent.click(await screen.findByRole('button', {name: 'Add 1 customers'}));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Backup cancelled. No customers were added.'
  );
  await userEvent.click(screen.getByRole('button', {name: 'Add 1 customers'}));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Saved customers changed. Review the updated plan'
  );
  expect(screen.getByRole('status')).toHaveTextContent('1 customer numbers will change');
});

test('gates refresh retry until a failed status check recovers in the same session', async () => {
  const f = fixture();
  f.client.imports.commit = vi.fn<typeof f.client.imports.commit>(async args => ({
    status: 'success',
    value: {kind: 'committed', session: args.session, addedCount: 1, skippedCount: 0},
  }));
  f.client.customers.list = vi
    .fn<typeof f.client.customers.list>(async () => ({status: 'success', value: []}))
    .mockResolvedValueOnce({
      status: 'error',
      error: {code: 'DATABASE_UNAVAILABLE', message: 'Destination unavailable.'},
    });
  renderRoute('/customers/import?importId=chosen', f.application);
  const add = await screen.findByRole('button', {name: 'Add 1 customers'});
  const database = f.application.getState().database!;
  f.client.database.status = vi
    .fn<typeof f.client.database.status>()
    .mockResolvedValueOnce({
      status: 'error',
      error: {code: 'INTERNAL', message: 'Status check failed.'},
    })
    .mockResolvedValueOnce({
      status: 'success',
      value: {
        ...database,
        selectedPath: '/customers.sqlite',
        version: database.version + 1,
      },
    });
  await userEvent.click(add);
  expect(await screen.findByRole('button', {name: 'Retry refresh'})).toBeDisabled();
  expect(await screen.findByText('Status check failed.')).toBeVisible();
  await userEvent.click(screen.getByRole('button', {name: 'Check database status'}));
  expect(
    screen.queryByRole('button', {name: 'Check database status'})
  ).not.toBeInTheDocument();
  const retry = screen.getByRole('button', {name: 'Retry refresh'});
  expect(retry).toBeEnabled();
  await userEvent.click(retry);
  expect(await screen.findByRole('heading', {name: 'Customers'})).toBeVisible();
  expect(f.client.imports.commit).toHaveBeenCalledTimes(1);
  expect(f.client.customers.list).toHaveBeenCalledTimes(2);
});

test('shows revised numbering and counts, retains unaffected choices, and gates Add on fresh matches', async () => {
  const group = {
    id: 'name',
    reason: 'name' as const,
    targets: [
      {kind: 'csv' as const, recordNumber: 1},
      {
        kind: 'customer' as const,
        id: 7,
        customerNumber: 42,
        firstName: 'Anne',
        lastName: 'Smith',
      },
    ],
  };
  const initial: ImportReview = {
    ...review,
    sourceRecordCount: 2,
    includedCount: 1,
    skippedCount: 1,
    rows: [
      {...review.rows[0]!, matches: ['name'], choice: 'add'},
      {
        ...review.rows[0]!,
        recordNumber: 2,
        matches: ['other'],
        choice: 'skip',
        assignedCustomerNumber: null,
      },
    ],
    matchGroups: [
      group,
      {
        ...group,
        id: 'other',
        targets: [
          {kind: 'csv', recordNumber: 2},
          {
            kind: 'customer',
            id: 8,
            customerNumber: 43,
            firstName: 'Other',
            lastName: 'Smith',
          },
        ],
      },
    ],
  };
  const revised: ImportReview = {
    ...initial,
    includedCount: 0,
    unresolvedCount: 1,
    choicesResolved: false,
    rows: [
      {...initial.rows[0]!, choice: 'unresolved', assignedCustomerNumber: null},
      initial.rows[1]!,
    ],
    matchGroups: [
      {
        ...group,
        targets: [
          ...group.targets,
          {
            kind: 'customer',
            id: 9,
            customerNumber: 44,
            firstName: 'Anne',
            lastName: 'Smith',
          },
        ],
      },
      initial.matchGroups[1]!,
    ],
  };
  const f = fixture(initial);
  f.client.imports.commit = vi.fn<typeof f.client.imports.commit>(async args => ({
    status: 'success',
    value: {kind: 'changed', review: {...revised, session: args.session}},
  }));
  f.client.imports.resolve = vi.fn<typeof f.client.imports.resolve>(async args => ({
    status: 'success',
    value: {
      ...revised,
      session: args.session,
      includedCount: 1,
      unresolvedCount: 0,
      choicesResolved: true,
      numberChangeCount: 1,
      rows: [
        {
          ...revised.rows[0]!,
          choice: 'choice' in args ? args.choice : 'unresolved',
          assignedCustomerNumber: 1,
        },
        revised.rows[1]!,
      ],
    },
  }));
  renderRoute('/customers/import?importId=chosen', f.application);
  await userEvent.click(await screen.findByRole('button', {name: 'Add 1 customers'}));
  await screen.findByText(
    'Saved customers changed. Review the updated plan before adding customers.'
  );
  expect(
    screen.getAllByText('Source to assigned number: 42 → Not included')
  ).toHaveLength(2);
  await userEvent.click(screen.getByText('Record 1: Anne Smith'));
  await userEvent.click(screen.getByText('Record 2: Anne Smith'));
  expect(screen.getByText('Saved customer 44: Anne Smith')).toBeVisible();
  expect(screen.getByRole('status')).toHaveTextContent(
    '0 customers to add. 1 skipped. 1 unresolved'
  );
  expect(screen.getByRole('button', {name: 'Add 0 customers'})).toBeDisabled();
  expect(screen.getAllByRole('button', {name: 'Add anyway'})[0]).toHaveAttribute(
    'aria-pressed',
    'false'
  );
  expect(screen.getAllByRole('button', {name: 'Skip'})[1]).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await userEvent.click(screen.getAllByRole('button', {name: 'Add anyway'})[0]!);
  expect(await screen.findByText('Assigned customer number: 1')).toBeVisible();
  expect(screen.getByRole('status')).toHaveTextContent('1 customer numbers will change');
  expect(screen.getByRole('button', {name: 'Add 1 customers'})).toBeEnabled();
  expect(f.client.imports.commit).toHaveBeenCalledOnce();
});

async function finishRevisedPlanAfter(change: 'replacement' | 'outage') {
  const f = fixture();
  const held = deferred();
  f.client.customers.list = vi.fn<typeof f.client.customers.list>(async () => ({
    status: 'success',
    value: [],
  }));
  f.client.imports.commit = vi.fn<typeof f.client.imports.commit>(async args => {
    await held.promise;
    return {
      status: 'success',
      value: {
        kind: 'changed',
        review: {
          ...review,
          session: args.session,
          numberChangeCount: 1,
          rows: [{...review.rows[0]!, assignedCustomerNumber: 2}],
        },
      },
    };
  });

  const {router} = renderRoute('/customers/import?importId=chosen', f.application);
  await userEvent.click(await screen.findByRole('button', {name: 'Add 1 customers'}));
  await waitFor(() => expect(f.client.imports.commit).toHaveBeenCalledOnce());
  const prior = f.application.getState().database!;
  await act(async () => {
    f.client.database.status = async () => ({
      status: 'success',
      value: {
        available: change === 'replacement',
        selectedPath: '/customers.sqlite',
        session: change === 'replacement' ? 'replacement' : null,
        version: prior.version + 1,
      },
    });
    await f.application.reconcile();
    held.resolve();
  });
  await waitFor(() => expect(f.application.getState().pendingFile).toBeNull());
  return {f, router, prior};
}

test('ignores a late revised plan after destination session replacement', async () => {
  const {f, router, prior} = await finishRevisedPlanAfter('replacement');
  expect(await screen.findByRole('heading', {name: 'Customers'})).toBeVisible();
  expect(router.state.location.pathname).toBe('/customers');
  expect(f.client.customers.list).toHaveBeenCalledWith({
    session: 'replacement',
    query: '',
  });
  expect(
    f.application.queryClient.getQueryData(['imports', prior.session, 'chosen'])
  ).toEqual({...review, session: prior.session});
  expect(
    f.application.queryClient.getQueryData(['imports', 'replacement', 'chosen'])
  ).toBeUndefined();
});

test('an outage suppresses late plan feedback and reopening returns to Customers', async () => {
  const {f, router, prior} = await finishRevisedPlanAfter('outage');
  expect(
    await screen.findByText('The database is unavailable. Your review is retained.')
  ).toBeVisible();
  expect(screen.getByRole('button', {name: 'Add 1 customers'})).toBeDisabled();
  expect(
    screen.queryByText(
      'Saved customers changed. Review the updated plan before adding customers.'
    )
  ).not.toBeInTheDocument();
  f.client.database.status = async () => ({
    status: 'success',
    value: {
      available: true,
      selectedPath: '/customers.sqlite',
      session: 'replacement',
      version: prior.version + 2,
    },
  });
  await userEvent.click(screen.getByRole('button', {name: 'Check database status'}));
  expect(await screen.findByRole('heading', {name: 'Customers'})).toBeVisible();
  expect(router.state.location.pathname).toBe('/customers');
  expect(f.client.customers.list).toHaveBeenCalledWith({
    session: 'replacement',
    query: '',
  });
});

test('retains review choices through BUSY and a failed status check, then allows same-session retry', async () => {
  const selected: ImportReview = {
    ...review,
    rows: [{...review.rows[0]!, choice: 'add', matches: ['name']}],
    matchGroups: [
      {
        id: 'name',
        reason: 'name',
        targets: [
          {kind: 'csv', recordNumber: 1},
          {
            kind: 'customer',
            id: 7,
            customerNumber: 8,
            firstName: 'Anne',
            lastName: 'Smith',
          },
        ],
      },
    ],
  };
  const f = fixture(selected);
  f.client.imports.commit = vi
    .fn<typeof f.client.imports.commit>()
    .mockResolvedValueOnce({
      status: 'error',
      error: {code: 'BUSY', message: 'Another operation is running.'},
    })
    .mockResolvedValueOnce({
      status: 'error',
      error: {code: 'DATABASE_UNAVAILABLE', message: 'Destination unavailable.'},
    })
    .mockResolvedValueOnce({status: 'cancelled'});
  renderRoute('/customers/import?importId=chosen', f.application);
  await userEvent.click(await screen.findByText('Record 1: Anne Smith'));
  const choice = screen.getByRole('button', {name: 'Add anyway'});
  const prior = f.application.getState().database!;
  await userEvent.click(screen.getByRole('button', {name: 'Add 1 customers'}));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Another operation is running.'
  );
  expect(choice).toHaveAttribute('aria-pressed', 'true');
  f.client.database.status = async () => ({
    status: 'error',
    error: {code: 'INTERNAL', message: 'Status check failed.'},
  });
  await userEvent.click(screen.getByRole('button', {name: 'Add 1 customers'}));
  expect(await screen.findByText('Destination unavailable.')).toBeVisible();
  expect(choice).toHaveAttribute('aria-pressed', 'true');
  expect(choice).toBeDisabled();
  expect(screen.getByRole('button', {name: 'Add 1 customers'})).toBeDisabled();
  f.client.database.status = async () => ({
    status: 'success',
    value: {...prior, selectedPath: '/customers.sqlite', version: prior.version + 1},
  });
  await userEvent.click(screen.getByRole('button', {name: 'Check database status'}));
  expect(choice).toHaveAttribute('aria-pressed', 'true');
  await userEvent.click(screen.getByRole('button', {name: 'Add 1 customers'}));
  expect(
    await screen.findByText('Backup cancelled. No customers were added.')
  ).toBeVisible();
  expect(f.client.imports.commit).toHaveBeenCalledTimes(3);
});
