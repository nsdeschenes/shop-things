import type {
  Client,
  ContractError,
  CreateCustomerInput,
  CustomerReference,
  CustomerRecord,
  UpdateCustomerInput,
} from '@shop-things/contract';
import {CancelledError, mutationOptions, queryOptions} from '@tanstack/react-query';
import type {QueryFunctionContext} from '@tanstack/react-query';

import type {Application, RequestScope} from './controller';

export class CustomerRequestError extends Error {
  readonly error: ContractError;

  constructor(error: ContractError) {
    super(error.message);
    this.error = error;
  }
}

const asciiUppercase = /[A-Z]/g;

function searchKey(query: string) {
  // Unicode lowercasing can conflate distinct searches, such as İ and i plus a dot.
  return query.trim().replace(asciiUppercase, letter => letter.toLowerCase());
}

export const customerKeys = {
  session: (session: string) => ['customers', session] as const,
  lists: (session: string) => ['customers', session, 'list'] as const,
  list: (session: string, query: string) =>
    ['customers', session, 'list', searchKey(query)] as const,
  nextNumber: (session: string) => ['customers', session, 'nextNumber'] as const,
  detail: (session: string, id: number) => ['customers', session, 'detail', id] as const,
};

type CustomerResult<T> =
  | {status: 'success'; value: T}
  | {status: 'error'; error: ContractError}
  | {status: 'cancelled'}
  | {status: 'obsolete'};

function unwrap<T>(result: CustomerResult<T>): T {
  if (result.status === 'success') {
    return result.value;
  }

  if (result.status === 'error') {
    throw new CustomerRequestError(result.error);
  }

  // IPC is already dispatched when cancellation becomes observable. Never cache its result.
  throw new CancelledError({silent: true, revert: true});
}

function defineCustomerRead<Input, Result, const Key extends readonly unknown[]>(read: {
  key: (session: string, input: Input) => Key;
  operation: (
    client: Client,
    session: string,
    input: Input
  ) => Promise<CustomerResult<Result>>;
  defaultCoalesceKey?: string;
}) {
  return (
    application: Application,
    session: string,
    input: Input,
    scope: RequestScope = {}
  ) =>
    queryOptions({
      staleTime: Infinity,
      queryKey: read.key(session, input),
      // Scope controls request lifetime, not saved customer cache identity.
      meta: {requestScope: scope},
      queryFn: async ({
        client: queryClient,
        queryKey,
        signal,
        meta,
      }: QueryFunctionContext) =>
        unwrap(
          await application.read(
            session,
            client => read.operation(client, session, input),
            {
              ...meta?.requestScope,
              signal,
              coalesceKey: meta?.requestScope?.coalesceKey ?? read.defaultCoalesceKey,
              // A later return to this key must not reuse the superseded promise.
              onSuperseded: () => {
                if (!signal.aborted) {
                  void queryClient.cancelQueries({queryKey, exact: true});
                }
              },
            }
          )
        ),
    });
}

export const customerListOptions = defineCustomerRead({
  key: customerKeys.list,
  operation: (client, session, query) =>
    client.customers.list({session, query: query.trim()}),
  defaultCoalesceKey: 'customers:list',
});

export const customerDetailOptions = defineCustomerRead({
  key: customerKeys.detail,
  operation: (client, session, id) => client.customers.get({session, id}),
});

export const customerLookupOptions = defineCustomerRead({
  key: (session, query: string) =>
    [...customerKeys.session(session), 'lookup', query] as const,
  operation: (client, session, query) =>
    client.customers.list({session, query, exactNumber: true}),
  defaultCoalesceKey: 'customers:header-lookup',
});

export function nextCustomerNumberOptions(application: Application, session: string) {
  return queryOptions({
    queryKey: customerKeys.nextNumber(session),
    // A preview doesn't reserve the number. Fetch a fresh one for each new form.
    staleTime: 0,
    gcTime: 0,
    queryFn: async ({signal}) =>
      unwrap(
        await application.read(
          session,
          client => client.customers.nextNumber({session}),
          {
            signal,
          }
        )
      ),
  });
}

// Invalidate only saved data; editor drafts remain owned by draft protection.
export async function refreshSavedCustomers(application: Application, session: string) {
  const captured = application.captureSession(session);
  if (!captured.isCurrent()) {
    return false;
  }

  await application.queryClient.invalidateQueries({
    queryKey: customerKeys.session(session),
    refetchType: 'none',
  });
  if (!captured.isCurrent()) {
    return false;
  }

  await application.queryClient.fetchQuery(customerListOptions(application, session, ''));
  return captured.isCurrent();
}

async function adoptSavedCustomer(
  application: Application,
  record: CustomerRecord,
  captured: ReturnType<Application['captureSession']>
) {
  if (!captured.isCurrent()) {
    return;
  }

  application.queryClient.setQueryData(
    customerKeys.detail(captured.session, record.customer.id),
    record
  );
  await application.queryClient.invalidateQueries({
    queryKey: customerKeys.lists(captured.session),
  });
}

// Consumers suppress CancelledError feedback and check captureSession().isCurrent()
// immediately before draft resets or success navigation.
export function createCustomerOptions(application: Application, session: string) {
  return mutationOptions({
    onMutate: () => application.captureSession(session),
    onSuccess: (record, _values, captured) =>
      adoptSavedCustomer(application, record, captured),
    mutationFn: async (values: CreateCustomerInput) =>
      unwrap(
        await application.request(session, client =>
          client.customers.create({session, values})
        )
      ),
  });
}

export function updateCustomerOptions(application: Application) {
  return mutationOptions({
    onMutate: ({reference}) => application.captureSession(reference.session),
    onSuccess: (record, _values, captured) =>
      adoptSavedCustomer(application, record, captured),
    mutationFn: async ({
      reference,
      changes,
    }: {
      reference: CustomerReference;
      changes: UpdateCustomerInput;
    }) =>
      unwrap(
        await application.request(reference.session, client =>
          client.customers.update({reference, changes})
        )
      ),
  });
}

export function deleteCustomerOptions(application: Application) {
  return mutationOptions({
    onMutate: reference => application.captureSession(reference.session),
    onSuccess: async (_result, reference, captured) => {
      if (!captured.isCurrent()) {
        return;
      }

      application.queryClient.removeQueries({
        queryKey: customerKeys.detail(captured.session, reference.id),
      });
      await application.queryClient.invalidateQueries({
        queryKey: customerKeys.lists(captured.session),
      });
    },
    mutationFn: async (reference: CustomerReference) =>
      unwrap(
        await application.request(reference.session, client =>
          client.customers.delete({reference})
        )
      ),
  });
}
