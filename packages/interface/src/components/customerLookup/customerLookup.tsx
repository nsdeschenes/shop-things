import * as stylex from '@stylexjs/stylex';
import {isCancelledError} from '@tanstack/react-query';
import {useRouter} from '@tanstack/react-router';
import {useEffect, useRef, useState, useSyncExternalStore} from 'react';

import {
  customerDatabaseAvailable,
  databaseFileActionsBlocked,
} from '../../application/availability';
import type {Application} from '../../application/controller';
import {customerKeys, customerListOptions} from '../../application/customers';
import {spacing} from '../../styles/spacing.stylex';
import Button from '../button/button';
import Input from '../input/input';

type LookupState = {status: 'idle'} | {status: 'loading'};

const decimalDigits = /^\d+$/;
function parseCustomerNumber(input: string): number | undefined {
  const text = input.trim();
  const number = Number(text);
  if (decimalDigits.test(text) && Number.isSafeInteger(number) && number > 0) {
    return number;
  }
}

const styles = stylex.create({
  controls: {gap: spacing.space6, alignItems: 'center', display: 'flex'},
  input: {width: 160},
});

export default function CustomerLookup({application}: {application: Application}) {
  const state = useSyncExternalStore(application.subscribe, application.getState);
  const protection = useSyncExternalStore(
    application.protection.subscribe,
    application.protection.getState
  );
  const router = useRouter();
  const [customerNumber, setCustomerNumber] = useState('');
  const [lookup, setLookup] = useState<LookupState>({status: 'idle'});
  const mounted = useRef(false);
  const submitting = useRef(false);
  const disabled =
    !customerDatabaseAvailable(state) || databaseFileActionsBlocked(state, protection);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  function reportLookupFailure(description: string) {
    application.toasts.error({title: 'Could not open customer', description});
  }

  function lookupSession() {
    if (!disabled && !submitting.current) {
      return state.database?.session;
    }
  }

  async function openCustomer() {
    const session = lookupSession();
    if (!session) {
      return;
    }

    const number = parseCustomerNumber(customerNumber);
    if (number === undefined) {
      reportLookupFailure('Enter a positive whole customer number.');
      return;
    }

    const captured = application.captureSession(session);
    function isRelevant() {
      return mounted.current && captured.isCurrent();
    }

    submitting.current = true;
    setLookup({status: 'loading'});
    try {
      const record = await findCustomerByNumber(session, number, isRelevant);
      if (isRelevant()) {
        void openLookupResult(record, number, isRelevant);
      }
    } catch (failure) {
      if (isRelevant() && !isCancelledError(failure)) {
        reportLookupFailure('Could not open the customer. Try again.');
      }
    } finally {
      submitting.current = false;
      if (mounted.current) {
        setLookup({status: 'idle'});
      }
    }
  }

  async function findCustomerByNumber(
    session: string,
    number: number,
    isRelevant: () => boolean
  ) {
    const options = customerListOptions(application, session, String(number), {
      isRelevant,
      coalesceKey: 'customers:header-lookup',
    });
    const customers = await application.queryClient.fetchQuery({
      staleTime: 0,
      retry: options.retry,
      meta: options.meta,
      queryKey: [...customerKeys.session(session), 'lookup', String(number)],
      queryFn: context => options.queryFn!({...context, queryKey: options.queryKey}),
    });
    return customers.find(value => value.customer.customerNumber === number);
  }

  async function openLookupResult(
    record: Awaited<ReturnType<typeof findCustomerByNumber>>,
    number: number,
    isRelevant: () => boolean
  ) {
    if (!record) {
      reportLookupFailure(`Customer number ${number} was not found.`);
      return;
    }

    try {
      await router.navigate({
        to: '/customers/$customerId',
        params: {customerId: String(record.customer.id)},
      });
    } catch {
      if (isRelevant()) {
        reportLookupFailure('Could not open the customer. Try again.');
      }
    }
  }

  return (
    <form
      {...stylex.props(styles.controls)}
      onSubmit={event => {
        event.preventDefault();
        void openCustomer();
      }}
    >
      <div {...stylex.props(styles.input)}>
        <Input
          aria-label="Go to customer number"
          placeholder="Customer number"
          inputMode="numeric"
          value={customerNumber}
          disabled={disabled}
          readOnly={lookup.status === 'loading'}
          onValueChange={setCustomerNumber}
        />
      </div>
      <Button type="submit" disabled={disabled} busy={lookup.status === 'loading'}>
        Go
      </Button>
    </form>
  );
}
