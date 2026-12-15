import type {CustomerRecord} from '@shop-things/contract';
import * as stylex from '@stylexjs/stylex';
import {useDebouncedCallback} from '@tanstack/react-pacer';
import {isCancelledError, useQuery, type UseQueryResult} from '@tanstack/react-query';
import {
  createFileRoute,
  Link,
  useLocation,
  useRouter,
  useRouterState,
} from '@tanstack/react-router';
import {memo, useEffect, useRef, useState} from 'react';
import {z} from 'zod';

import {customerListOptions} from '../application/customers';
import {admitCustomerRoute, useCustomerRouteState} from '../application/routing';
import Button from '../components/button/button';
import buttonStyles from '../components/button/buttonStyles';
import {
  CustomerRouteError,
  CustomerRoutePending,
} from '../components/customerRouteFeedback/customerRouteFeedback';
import Input from '../components/input/input';
import inputStyles from '../components/input/inputStyles';
import LoadingSpinner from '../components/loadingSpinner/loadingSpinner';
import PageShell from '../components/pageShell/pageShell';
import {breakpoints} from '../styles/breakpoints.stylex';
import {colors} from '../styles/colors.stylex';
import {controls} from '../styles/controls.stylex';
import {radii} from '../styles/radii.stylex';
import {spacing} from '../styles/spacing.stylex';
import {typography} from '../styles/typography.stylex';

const customerSearchSchema = z.object({
  q: z.string().optional().catch(undefined),
  hasPickup: z.boolean().optional().catch(undefined),
});
type CustomerSearch = z.infer<typeof customerSearchSchema>;

export const Route = createFileRoute('/customers')({
  validateSearch: customerSearchSchema,
  loaderDeps: ({search}) => ({q: search.q ?? ''}),
  beforeLoad: admitCustomerRoute,
  loader: async ({
    context: {application, queryClient, session, readScope},
    deps,
    preload,
  }) => {
    if (session && readScope) {
      await queryClient.fetchQuery(
        customerListOptions(application, session, deps.q, {
          ...readScope,
          coalesceKey: preload ? 'customers:preload:list' : 'customers:list',
        })
      );
    }
  },
  pendingComponent: CustomerRoutePending,
  pendingMs: Infinity,
  errorComponent: CustomerRouteError,
  component: RouteComponent,
});

const styles = stylex.create({
  searchLabel: {
    display: 'block',
    fontWeight: typography.fontWeightBold,
    marginBottom: spacing.space6,
  },
  search: {
    gap: spacing.space12,
    alignItems: 'end',
    display: 'grid',
    gridTemplateColumns: {
      default: 'minmax(0, 1fr) 150px 112px',
      [breakpoints.compact]: 'minmax(0, 1fr) auto',
    },
  },
  searchField: {gridColumn: {default: 'auto', [breakpoints.compact]: '1 / -1'}},
  count: {marginBlock: spacing.space8, color: colors.textMuted, textAlign: 'right'},
  empty: {
    borderColor: colors.border,
    borderRadius: radii.large,
    borderStyle: 'solid',
    borderWidth: controls.borderWidth,
    paddingBlock: 52,
    paddingInline: {default: 40, [breakpoints.compact]: spacing.space20},
    backgroundColor: colors.surface,
  },
  emptyTitle: {fontSize: typography.fontSizeHeading, marginBottom: spacing.space20},
  directory: {
    margin: 0,
    padding: 0,
    borderColor: colors.border,
    borderRadius: radii.panel,
    borderStyle: 'solid',
    borderWidth: controls.borderWidth,
    overflow: 'hidden',
    backgroundColor: colors.surface,
    listStyleType: 'none',
  },
  customerLink: {
    gap: spacing.space20,
    paddingBlock: spacing.space20,
    paddingInline: spacing.space22,
    textDecoration: 'none',
    alignItems: 'center',
    backgroundColor: {default: colors.surface, ':hover': colors.rowHover},
    color: colors.text,
    display: 'grid',
    gridTemplateColumns: {
      default: 'minmax(180px, 2fr) minmax(150px, 1.2fr) 85px 100px 70px',
      [breakpoints.columns]: 'minmax(0, 1fr) 70px',
    },
    outlineColor: colors.focusRing,
    outlineOffset: -3,
    borderBottomColor: colors.border,
    borderBottomStyle: 'solid',
    borderBottomWidth: controls.borderWidth,
  },
  name: {
    fontSize: 25,
    fontWeight: typography.fontWeightRegular,
    overflowWrap: 'anywhere',
  },
  detail: {
    color: colors.textMuted,
    display: 'block',
    fontSize: typography.fontSizeSmall,
    marginTop: spacing.space4,
  },
  secondary: {display: {default: 'block', [breakpoints.columns]: 'none'}},
  amount: {
    display: {default: 'block', [breakpoints.columns]: 'none'},
    textAlign: 'right',
  },
  open: {
    color: colors.primary,
    fontWeight: typography.fontWeightSemibold,
    textAlign: 'right',
  },
});

function useCustomerSearch(routeSearch: CustomerSearch, disabled: boolean) {
  const navigate = Route.useNavigate();
  const router = useRouter();
  const [draftSearch, setDraftSearch] = useState<CustomerSearch>(routeSearch);
  const intendedSearch = useRef<CustomerSearch>(routeSearch);

  function changeSearch(next: CustomerSearch) {
    intendedSearch.current = next;
    setDraftSearch(next);
  }

  useEffect(
    () =>
      router.subscribe('onBeforeNavigate', ({toLocation}) => {
        if (toLocation.pathname === '/customers') {
          const next = customerSearchSchema.parse(toLocation.search);
          intendedSearch.current = next;
          setDraftSearch(next);
        }
      }),
    [router]
  );

  function submitSearch() {
    if (!disabled && router.latestLocation.pathname === '/customers') {
      const current = router.latestLocation.search;
      const next = intendedSearch.current;
      if (next.q !== current.q || next.hasPickup !== current.hasPickup) {
        void navigate({search: next, replace: true});
      }
    }
  }

  const search = useDebouncedCallback(
    (value: string) => {
      if (value === (intendedSearch.current.q ?? '')) {
        submitSearch();
      }
    },
    {wait: 250, enabled: !disabled}
  );

  return {
    draftSearch,
    changeQuery: (value: string) => {
      changeSearch({...intendedSearch.current, q: value || undefined});
      search(value);
    },
    changePickup: (hasPickup: boolean | undefined) => {
      changeSearch({...intendedSearch.current, hasPickup});
      submitSearch();
    },
    submitSearch,
    clearSearch: () => {
      changeSearch({});
      void navigate({search: {}, replace: true});
    },
  };
}

function RouteComponent() {
  const {application} = Route.useRouteContext();
  const {
    state,
    session,
    available,
    disabled: customerActionsDisabled,
  } = useCustomerRouteState(application);
  const routeSearch = Route.useSearch();
  const {q = ''} = routeSearch;
  const searching = useRouterState({
    select: router => router.isLoading && router.location.pathname === '/customers',
  });
  const location = useLocation();
  const notice = Reflect.get(location.state, 'customerNotice');
  const fileOperationPending = Boolean(state.pendingFile);
  const disabled = customerActionsDisabled || fileOperationPending;
  const customers = useQuery({
    ...customerListOptions(application, session, q),
    enabled: !disabled,
  });
  const search = useCustomerSearch(routeSearch, disabled);
  const hasPickup = search.draftSearch.hasPickup;
  const unavailableMessage = available
    ? undefined
    : (state.error ??
      'The database is unavailable. Open or retry the database to continue.');
  const filtered = Boolean(q) || hasPickup !== undefined;

  return (
    <PageShell
      title="Customers"
      actions={
        disabled ? (
          <Button variant="primary" disabled>
            Add customer
          </Button>
        ) : (
          <Link
            to="/customers/new"
            {...stylex.props(buttonStyles.base, buttonStyles.primary)}
          >
            Add customer
          </Link>
        )
      }
    >
      {notice === 'Customer deleted.' && <p role="status">{notice}</p>}
      <CustomerSearchControls search={search} disabled={disabled} filtered={filtered} />
      <CustomerResults
        customers={customers}
        hasPickup={hasPickup}
        filtered={filtered}
        disabled={disabled}
        searching={searching}
        hideLoading={fileOperationPending || state.refreshingCustomers}
        unavailableMessage={unavailableMessage}
      />
    </PageShell>
  );
}

function CustomerSearchControls({
  search,
  disabled,
  filtered,
}: {
  search: ReturnType<typeof useCustomerSearch>;
  disabled: boolean;
  filtered: boolean;
}) {
  const {draftSearch, changeQuery, changePickup, submitSearch, clearSearch} = search;
  const input = draftSearch.q ?? '';

  return (
    <div {...stylex.props(styles.search)}>
      <div {...stylex.props(styles.searchField)}>
        <label htmlFor="search-customers" {...stylex.props(styles.searchLabel)}>
          Search customers
        </label>
        <Input
          id="search-customers"
          name="search"
          value={input}
          disabled={disabled}
          placeholder="Name or customer number"
          onValueChange={changeQuery}
          onKeyDown={event => {
            if (event.key === 'Enter') {
              event.preventDefault();
              submitSearch();
            }
          }}
        />
      </div>
      <div>
        <label htmlFor="filter-pickup" {...stylex.props(styles.searchLabel)}>
          Filter
        </label>
        <select
          id="filter-pickup"
          disabled={disabled}
          value={draftSearch.hasPickup === undefined ? '' : String(draftSearch.hasPickup)}
          onChange={event => {
            const value = event.target.value;
            changePickup(value === '' ? undefined : value === 'true');
          }}
          {...stylex.props(inputStyles.input)}
        >
          <option value="">All customers</option>
          <option value="true">Has pickup</option>
          <option value="false">No pickup</option>
        </select>
      </div>
      <Button disabled={disabled || (!input && !filtered)} onClick={clearSearch}>
        Clear
      </Button>
    </div>
  );
}

function CustomerResults({
  customers,
  hasPickup,
  filtered,
  disabled,
  searching,
  hideLoading,
  unavailableMessage,
}: {
  customers: UseQueryResult<readonly CustomerRecord[]>;
  hasPickup: boolean | undefined;
  filtered: boolean;
  disabled: boolean;
  searching: boolean;
  hideLoading: boolean;
  unavailableMessage: string | undefined;
}) {
  if (unavailableMessage !== undefined) {
    return <p role="alert">{unavailableMessage}</p>;
  }

  if (searching || customers.isPending || isCancelledError(customers.error)) {
    return hideLoading ? null : <LoadingSpinner label="Loading customers…" />;
  }

  if (customers.isError && !customers.data) {
    return (
      <section role="alert">
        <p>{customers.error.message}</p>
        <Button
          disabled={disabled}
          onClick={() => {
            void customers.refetch();
          }}
        >
          Retry
        </Button>
      </section>
    );
  }

  return (
    <CustomerDirectory
      records={customers.data}
      hasPickup={hasPickup}
      filtered={filtered}
      disabled={disabled}
    />
  );
}

// Editing the search draft leaves the displayed records unchanged until navigation.
const CustomerDirectory = memo(function CustomerDirectory({
  records,
  hasPickup,
  filtered,
  disabled,
}: {
  records: readonly CustomerRecord[];
  hasPickup: boolean | undefined;
  filtered: boolean;
  disabled: boolean;
}) {
  const rows =
    hasPickup === undefined
      ? records
      : records.filter(({customer}) => customer.hasPickup === hasPickup);
  const [emptyTitle, emptyDescription] = filtered
    ? ['No Matching Customers', 'Try a different search or filter.']
    : ['No Customers Yet', 'Add your first customer to start keeping records.'];

  return (
    <>
      <p {...stylex.props(styles.count)}>
        {rows.length} {rows.length === 1 ? 'result' : 'results'}
      </p>
      {rows.length === 0 ? (
        <section {...stylex.props(styles.empty)}>
          <h2 {...stylex.props(styles.emptyTitle)}>{emptyTitle}</h2>
          <p>{emptyDescription}</p>
        </section>
      ) : (
        <ul aria-label="Customers" {...stylex.props(styles.directory)}>
          {rows.map(({customer}) => (
            <li key={customer.id}>
              <Link
                to="/customers/$customerId"
                params={{customerId: String(customer.id)}}
                disabled={disabled}
                aria-label={`${customer.firstName} ${customer.lastName}`.trim()}
                aria-describedby={`customer-number-${customer.id} customer-pickup-${customer.id} customer-contact-${customer.id} customer-stock-${customer.id} customer-balance-${customer.id}`}
                {...stylex.props(styles.customerLink)}
              >
                <span>
                  <span {...stylex.props(styles.name)}>
                    {customer.firstName} {customer.lastName}
                  </span>
                  <span
                    id={`customer-number-${customer.id}`}
                    {...stylex.props(styles.detail)}
                  >
                    Customer {customer.customerNumber}
                  </span>
                  <span
                    id={`customer-pickup-${customer.id}`}
                    {...stylex.props(styles.detail)}
                  >
                    {customer.hasPickup ? 'Has pickup' : 'No pickup'}
                  </span>
                </span>
                <span
                  id={`customer-contact-${customer.id}`}
                  {...stylex.props(styles.secondary)}
                >
                  {customer.phone}
                  <span {...stylex.props(styles.detail)}>{customer.city}</span>
                </span>
                <span
                  id={`customer-stock-${customer.id}`}
                  {...stylex.props(styles.amount)}
                >
                  {customer.stock}
                  <span {...stylex.props(styles.detail)}>In stock</span>
                </span>
                <span
                  id={`customer-balance-${customer.id}`}
                  {...stylex.props(styles.amount)}
                >
                  ${customer.balance}
                  <span {...stylex.props(styles.detail)}>Balance</span>
                </span>
                <span {...stylex.props(styles.open)}>Open</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
});
