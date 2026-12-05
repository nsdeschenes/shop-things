import {Field} from '@base-ui/react/field';
import {Form} from '@base-ui/react/form';
import {ArrowLeftIcon} from '@heroicons/react/24/outline';
import type {CustomerRecord} from '@shop-things/contract';
import {createCustomerInputSchema} from '@shop-things/contract/schemas';
import * as stylex from '@stylexjs/stylex';
import {useStore} from '@tanstack/react-form';
import {
  isCancelledError,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import {Link, useNavigate} from '@tanstack/react-router';
import {useEffect, useId, useMemo, useRef, useState, useSyncExternalStore} from 'react';
import type {ReactNode} from 'react';

import {
  customerDatabaseAvailable,
  databaseTransitionPending,
} from '../../application/availability';
import type {Application, ApplicationState} from '../../application/controller';
import {
  createCustomerOptions,
  customerListOptions,
  customerDetailOptions,
  updateCustomerOptions,
  customerKeys,
  CustomerRequestError,
} from '../../application/customers';
import useDraftProtection from '../../application/useDraftProtection';
import customerFormOptions from '../../forms/customerFormOptions';
import useAppForm from '../../forms/useAppForm';
import {breakpoints} from '../../styles/breakpoints.stylex';
import {colors} from '../../styles/colors.stylex';
import {controls} from '../../styles/controls.stylex';
import {radii} from '../../styles/radii.stylex';
import {spacing} from '../../styles/spacing.stylex';
import {typography} from '../../styles/typography.stylex';
import Button from '../button/button';
import buttonStyles from '../button/buttonStyles';
import DeleteCustomer from '../deleteCustomer/deleteCustomer';
import fieldStyles from '../formFields/fieldStyles';
import Input from '../input/input';
import PageShell from '../pageShell/pageShell';

const identityFields = [
  {name: 'firstName', label: 'First name', inputMode: 'text'},
  {name: 'lastName', label: 'Last name', inputMode: 'text'},
  {name: 'phone', label: 'Phone', inputMode: 'tel'},
  {name: 'email', label: 'Email', inputMode: 'email'},
  {name: 'address', label: 'Address', inputMode: 'text'},
  {name: 'city', label: 'City', inputMode: 'text'},
  {name: 'province', label: 'Province', inputMode: 'text'},
  {name: 'postalCode', label: 'Postal code', inputMode: 'text'},
] as const;

const balanceFields = [
  {name: 'stock', label: 'Items in stock', inputMode: 'numeric'},
  {name: 'previousBalance', label: 'Previous balance ($)', inputMode: 'decimal'},
  {name: 'balance', label: 'Balance ($)', inputMode: 'decimal'},
] as const;

const styles = stylex.create({
  form: {
    padding: {default: spacing.space22, [breakpoints.compact]: spacing.space16},
    borderColor: colors.border,
    borderRadius: radii.panel,
    borderStyle: 'solid',
    borderWidth: controls.borderWidth,
    backgroundColor: colors.surface,
  },
  column: {gap: spacing.space18, display: 'flex', flexDirection: 'column', minWidth: 0},
  topSections: {
    gap: 32,
    alignItems: 'start',
    display: 'grid',
    gridTemplateColumns: {
      default: 'minmax(0, 1.4fr) minmax(0, 1fr)',
      [breakpoints.columns]: '1fr',
    },
  },
  fieldset: {padding: 0, borderWidth: 0, minWidth: 0},
  legend: {
    padding: 0,
    fontSize: typography.fontSizeLarge,
    fontWeight: typography.fontWeightSemibold,
    marginBottom: spacing.space16,
  },
  grid: {
    gap: spacing.space12,
    display: 'grid',
    gridTemplateColumns: {
      default: 'repeat(2, minmax(0, 1fr))',
      [breakpoints.compact]: '1fr',
    },
  },
  wide: {gridColumn: {default: 'span 2', [breakpoints.compact]: 'auto'}},
  help: {
    color: colors.textMuted,
    fontSize: typography.fontSizeSmall,
    marginTop: spacing.space10,
  },
  fieldHelp: {marginTop: 0},
  actions: {gap: spacing.space10, display: 'flex', flexWrap: 'wrap'},
  backIcon: {height: 16, width: 16},
  saveStatus: {
    overflow: 'hidden',
    clipPath: 'inset(50%)',
    position: 'absolute',
    whiteSpace: 'nowrap',
    height: 1,
    width: 1,
  },
});

function focusInvalidField() {
  setTimeout(
    () =>
      document
        .querySelector<HTMLElement>(
          '[aria-invalid="true"] input, input[aria-invalid="true"]'
        )
        ?.focus(),
    0
  );
}

export type CustomerFormProps = {
  application: Application;
  session: string;
  initialRecord?: CustomerRecord;
  onSaved?: () => void;
};

function useCustomerDraft({
  application,
  session,
  initialRecord,
  onSaved,
}: CustomerFormProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const create = useMutation(createCustomerOptions(application, session));
  const update = useMutation(updateCustomerOptions(application));
  const [savedRecord, setSavedRecord] = useState<CustomerRecord | null>(
    initialRecord ?? null
  );
  const [error, setError] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<'stale' | 'deleted' | null>(null);
  const [defaults, setDefaults] = useState(
    () => customerFormOptions(initialRecord?.customer).defaultValues
  );
  const draftRef = useRef({
    baseline: defaults,
    saved: initialRecord
      ? structuredClone(initialRecord)
      : (null as CustomerRecord | null),
    submitting: false,
  });
  function reportSaveFailure(failure: unknown, submitted: typeof defaults) {
    const requestError = failure instanceof CustomerRequestError ? failure.error : null;
    if (
      requestError?.code === 'STALE_REVISION' ||
      requestError?.code === 'CUSTOMER_DELETED'
    ) {
      setBlocked(requestError.code === 'CUSTOMER_DELETED' ? 'deleted' : 'stale');
      void queryClient.invalidateQueries({
        queryKey: customerKeys.session(session),
        refetchType: 'none',
      });
    }

    applyFieldErrors(requestError?.fieldErrors, submitted);
    reportSaveErrorMessage(failure);
  }

  function applyFieldErrors(
    fields: Record<string, string> | undefined,
    submitted: typeof defaults
  ) {
    for (const [name, message] of Object.entries(fields ?? {})) {
      if (name in submitted) {
        form.setFieldMeta(name as keyof typeof submitted, previous => ({
          ...previous,
          errorMap: {...previous.errorMap, onSubmit: {message}},
        }));
      }
    }
  }

  function reportSaveErrorMessage(failure: unknown) {
    const message =
      failure instanceof Error
        ? failure.message
        : 'Could not save the customer. Try again.';
    setError(message);
    application.toasts.error({title: 'Could not save customer', description: message});
  }

  const form = useAppForm({
    ...customerFormOptions(initialRecord?.customer),
    defaultValues: defaults,
    onSubmitInvalid: () => {
      application.toasts.error({
        title: 'Could not save customer',
        description: 'Check the highlighted fields and try again.',
      });
      focusInvalidField();
    },
    onSubmit: async ({value}) => {
      if (
        blocked ||
        application.getState().refreshingCustomers ||
        draftRef.current.submitting ||
        application.protection.getState().frozen
      ) {
        return;
      }

      draftRef.current.submitting = true;
      const submitted = {...value};
      const captured = application.captureSession(session);
      let completed: CustomerRecord | null = null;
      setError(null);
      try {
        await application.protection.save(async () => {
          try {
            const {customerNumber, ...editable} = submitted;
            const values = createCustomerInputSchema.parse({
              ...editable,
              stock: Number(submitted.stock),
            });
            const result = draftRef.current.saved
              ? await update.mutateAsync({
                  reference: draftRef.current.saved.reference,
                  changes: initialRecord
                    ? {...values, customerNumber: Number(customerNumber)}
                    : values,
                })
              : await create.mutateAsync(values);
            if (!captured.isCurrent()) {
              return;
            }

            draftRef.current.saved = result;
            setSavedRecord(result);
            draftRef.current.baseline = submitted;
            application.protection.changed();
            completed = result;
          } catch (failure) {
            if (captured.isCurrent() && !isCancelledError(failure)) {
              reportSaveFailure(failure, submitted);
            }

            throw failure;
          }
        });
        const navigationState = application.getState();
        if (
          completed &&
          canNavigateAfterCustomerSave(navigationState) &&
          captured.isCurrent()
        ) {
          application.protection.navigateAfterSave(() => {
            onSaved?.();
            application.toasts.success({title: 'Customer saved'});
            void navigate({to: '/customers'});
          });
        }
      } catch {
        // Save feedback is settled inside the tracked renderer work.
      } finally {
        draftRef.current.submitting = false;
      }
    },
  });
  const {protection, submitting} = useCustomerDraftEditor(application, form, draftRef);
  const pending = submitting || create.isPending || update.isPending || protection.saving;

  useCustomerDraftRefresh({
    application,
    queryClient,
    session,
    draftRef,
    form,
    setSavedRecord,
    setDefaults,
    setBlocked,
    setError,
  });

  function onDeleted() {
    form.reset(draftRef.current.baseline);
    application.protection.changed();
    void navigate({
      to: '/customers',
      state: previous => ({...previous, customerNotice: 'Customer deleted.'}),
    });
  }

  return {
    form,
    protection,
    savedRecord,
    blocked,
    setBlocked,
    error,
    setError,
    pending,
    onDeleted,
  };
}

function canNavigateAfterCustomerSave(state: ApplicationState) {
  return !databaseTransitionPending(state) && !state.recoveryRequired;
}

function useCustomerDraftEditor(
  application: Application,
  form: ReturnType<typeof useCustomerDraft>['form'],
  draftRef: {current: {baseline: ReturnType<typeof customerFormOptions>['defaultValues']}}
): {protection: ReturnType<typeof useDraftProtection>; submitting: boolean} {
  const editor = useMemo(
    () => ({
      values: () => form.store.state.values,
      baseline: () => draftRef.current.baseline,
      reset: () => {
        form.reset(draftRef.current.baseline);
        void form.validate('mount');
      },
    }),
    [draftRef, form]
  );
  const protection = useDraftProtection(application, editor);
  useEffect(() => {
    const subscription = form.store.subscribe(() => application.protection.changed());
    return () => subscription.unsubscribe();
  }, [application, form]);
  const submitting = useStore(form.store, state => state.isSubmitting);
  return {protection, submitting};
}

function customerWasDeleted(failure: unknown) {
  return (
    failure instanceof CustomerRequestError && failure.error.code === 'CUSTOMER_DELETED'
  );
}

function canAdoptRefresh(application: Application, isCurrent: boolean) {
  return isCurrent && !application.protection.isDirty();
}

function requireSuccessfulActiveQuery(
  queryClient: ReturnType<typeof useQueryClient>,
  session: string,
  id: number
) {
  const queryKey = customerKeys.detail(session, id);
  const refreshed = queryClient.getQueryState<CustomerRecord>(queryKey);
  if (
    refreshed?.status === 'error' &&
    queryClient.getQueryCache().find({queryKey, exact: true})?.isActive()
  ) {
    throw refreshed.error;
  }
}

function customerRefreshError(failure: unknown) {
  return failure instanceof Error
    ? failure.message
    : 'Could not refresh the customer. Try again.';
}

function useCustomerDraftRefresh({
  application,
  queryClient,
  session,
  draftRef,
  form,
  setSavedRecord,
  setDefaults,
  setBlocked,
  setError,
}: {
  application: Application;
  queryClient: ReturnType<typeof useQueryClient>;
  session: string;
  draftRef: {
    current: {
      baseline: ReturnType<typeof customerFormOptions>['defaultValues'];
      saved: CustomerRecord | null;
    };
  };
  form: ReturnType<typeof useCustomerDraft>['form'];
  setSavedRecord: (value: CustomerRecord) => void;
  setDefaults: (value: ReturnType<typeof customerFormOptions>['defaultValues']) => void;
  setBlocked: (value: 'deleted' | null) => void;
  setError: (value: string | null) => void;
}) {
  useEffect(
    () =>
      application.onCustomersRefreshed(async () => {
        const reference = draftRef.current.saved?.reference;
        if (!reference || application.protection.isDirty()) {
          return;
        }

        const captured = application.captureSession(session);
        try {
          requireSuccessfulActiveQuery(queryClient, session, reference.id);
          const record = await queryClient.fetchQuery(
            customerDetailOptions(application, session, reference.id)
          );
          if (!canAdoptRefresh(application, captured.isCurrent())) {
            return;
          }

          const baseline = customerFormOptions(record.customer).defaultValues;
          draftRef.current.saved = record;
          draftRef.current.baseline = baseline;
          setSavedRecord(record);
          setDefaults(baseline);
          form.reset(baseline);
          void form.validate('mount');
          setBlocked(null);
          setError(null);
          application.protection.changed();
        } catch (failure) {
          if (captured.isCurrent() && !isCancelledError(failure)) {
            if (customerWasDeleted(failure)) {
              setBlocked('deleted');
            }

            setError(customerRefreshError(failure));
          }

          throw failure;
        }
      }),
    [
      application,
      draftRef,
      form,
      queryClient,
      session,
      setBlocked,
      setDefaults,
      setError,
      setSavedRecord,
    ]
  );
}

function customerFormAvailability(
  state: ApplicationState,
  session: string,
  {registered, frozen}: ReturnType<typeof useDraftProtection>,
  saving: boolean
) {
  const unavailable =
    !customerDatabaseAvailable(state) || state.database?.session !== session;
  const recoveryDisabled = databaseTransitionPending(state) || frozen;
  const disabled =
    unavailable || recoveryDisabled || saving || state.refreshingCustomers || !registered;
  return {unavailable, recoveryDisabled, disabled};
}

function CustomerFieldset({
  legend,
  disabled,
  help,
  children,
}: {
  legend: string;
  disabled: boolean;
  help?: string;
  children: ReactNode;
}) {
  return (
    <fieldset disabled={disabled} {...stylex.props(styles.fieldset)}>
      <legend {...stylex.props(styles.legend)}>{legend}</legend>
      <div {...stylex.props(styles.grid)}>{children}</div>
      {help && <p {...stylex.props(styles.help)}>{help}</p>}
    </fieldset>
  );
}

function CustomerFormFields({
  form,
  disabled,
  readOnly,
  editing,
  customerNumber,
}: {
  form: ReturnType<typeof useCustomerDraft>['form'];
  disabled: boolean;
  readOnly: boolean;
  editing: boolean;
  customerNumber: string;
}) {
  const writeDisabled = disabled || readOnly;
  return (
    <div {...stylex.props(styles.topSections)}>
      <div {...stylex.props(styles.column)}>
        <CustomerFieldset
          legend="Contact details"
          disabled={disabled}
          help="Enter a first name, a last name, or both for a customer."
        >
          {identityFields.map(config => (
            <form.AppField key={config.name} name={config.name}>
              {field =>
                config.name === 'province' ? (
                  <field.ProvinceField disabled={writeDisabled} />
                ) : (
                  <field.TextField
                    readOnly={readOnly}
                    label={config.label}
                    inputMode={config.inputMode}
                    uppercase={config.name === 'postalCode'}
                    style={
                      config.name === 'address' || config.name === 'postalCode'
                        ? styles.wide
                        : undefined
                    }
                  />
                )
              }
            </form.AppField>
          ))}
        </CustomerFieldset>
      </div>
      <div {...stylex.props(styles.column)}>
        <CustomerFieldset
          legend="Account details"
          disabled={disabled}
          help="Enter balances manually. Negative amounts are allowed; use at most two decimal places for new values."
        >
          {editing ? (
            <form.AppField name="customerNumber">
              {field => (
                <field.TextField
                  readOnly={readOnly}
                  label="Customer number"
                  inputMode="numeric"
                />
              )}
            </form.AppField>
          ) : (
            <Field.Root disabled {...stylex.props(fieldStyles.field)}>
              <Field.Label {...stylex.props(fieldStyles.label)}>
                Customer number
              </Field.Label>
              <Input disabled value={customerNumber} />
              <Field.Description {...stylex.props(styles.help, styles.fieldHelp)}>
                Automatically assigned when you save.
              </Field.Description>
            </Field.Root>
          )}
          {balanceFields.map(config => (
            <form.AppField key={config.name} name={config.name}>
              {field => (
                <field.TextField
                  readOnly={readOnly}
                  label={config.label}
                  inputMode={config.inputMode}
                />
              )}
            </form.AppField>
          ))}
        </CustomerFieldset>

        <CustomerFieldset legend="Pickup and donation" disabled={writeDisabled}>
          <form.AppField name="donate">
            {field => <field.CheckboxField disabled={writeDisabled} label="Donate" />}
          </form.AppField>
          <form.AppField name="hasPickup">
            {field => (
              <field.CheckboxField
                disabled={writeDisabled}
                label="Has items to pick up"
              />
            )}
          </form.AppField>
        </CustomerFieldset>

        <form.AppField name="comments">
          {field => (
            <field.TextareaField
              disabled={disabled}
              readOnly={readOnly}
              label="Comments"
            />
          )}
        </form.AppField>
      </div>
    </div>
  );
}

function CustomerDraftFeedback({
  pending,
  error,
  blocked,
}: Pick<ReturnType<typeof useCustomerDraft>, 'pending' | 'error' | 'blocked'>) {
  return (
    <>
      {pending && (
        <p role="status" {...stylex.props(styles.saveStatus)}>
          Saving customer…
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {blocked === 'stale' && (
        <p>
          The saved customer changed. Discard your edits, then refresh before saving
          again.
        </p>
      )}
      {blocked === 'deleted' && (
        <p>This customer no longer exists. Your edits are retained for copying.</p>
      )}
    </>
  );
}

export default function CustomerForm(props: CustomerFormProps) {
  const {application, session, initialRecord} = props;
  const formId = useId();
  const state = useSyncExternalStore(application.subscribe, application.getState);
  const {
    form,
    protection,
    savedRecord,
    blocked,
    setBlocked,
    error,
    setError,
    pending,
    onDeleted,
  } = useCustomerDraft(props);
  const {unavailable, recoveryDisabled, disabled} = customerFormAvailability(
    state,
    session,
    protection,
    pending
  );
  const customerList = useQuery({
    ...customerListOptions(application, session, ''),
    staleTime: 0,
    enabled: !initialRecord && !unavailable,
  });
  const nextCustomerNumber = useMemo(
    () => nextUnusedCustomerNumber(customerList.data),
    [customerList.data]
  );
  const deleted = blocked === 'deleted';
  const saveDisabled = disabled || blocked !== null;
  const editing = Boolean(initialRecord);
  const customerNumber = String(
    savedRecord?.customer.customerNumber ?? nextCustomerNumber
  );
  useFocusInvalidField(error, disabled);

  return (
    <PageShell
      title={customerFormTitle(deleted, editing, savedRecord)}
      stickyHeader
      back={
        editing && (
          <Link to="/customers" {...stylex.props(buttonStyles.base)}>
            <ArrowLeftIcon aria-hidden="true" {...stylex.props(styles.backIcon)} />
            Back to customers
          </Link>
        )
      }
      actions={
        <CustomerFormActions
          application={application}
          form={form}
          formId={formId}
          pending={pending}
          saveDisabled={saveDisabled}
          disabled={disabled}
          editing={editing}
          draft={{savedRecord, onDeleted, setBlocked, deleted}}
        />
      }
    >
      <CustomerDraftFeedback pending={pending} error={error} blocked={blocked} />
      {unavailable && (
        <CustomerDatabaseRecovery
          application={application}
          error={state.error}
          disabled={recoveryDisabled}
          onError={setError}
        />
      )}
      <Form
        id={formId}
        aria-label="Customer details"
        noValidate
        onSubmit={event => {
          event.preventDefault();
          if (!saveDisabled) {
            void form.handleSubmit();
          }
        }}
        {...stylex.props(styles.form)}
      >
        <CustomerFormFields
          form={form}
          disabled={disabled}
          readOnly={deleted}
          editing={editing}
          customerNumber={customerNumber}
        />
      </Form>
    </PageShell>
  );
}

function CustomerFormActions({
  application,
  form,
  formId,
  pending,
  saveDisabled,
  disabled,
  editing,
  draft,
}: {
  application: Application;
  form: ReturnType<typeof useCustomerDraft>['form'];
  formId: string;
  pending: boolean;
  saveDisabled: boolean;
  disabled: boolean;
  editing: boolean;
  draft: Pick<
    ReturnType<typeof useCustomerDraft>,
    'savedRecord' | 'onDeleted' | 'setBlocked'
  > & {
    deleted: boolean;
  };
}) {
  const {savedRecord, deleted, onDeleted, setBlocked} = draft;
  return (
    <div {...stylex.props(styles.actions)}>
      <form.Subscribe selector={state => state.canSubmit}>
        {canSubmit => (
          <Button
            variant="primary"
            busy={pending}
            disabled={saveDisabled || !canSubmit}
            type="submit"
            form={formId}
          >
            Save
          </Button>
        )}
      </form.Subscribe>

      {!editing && (
        <Link to="/customers" {...stylex.props(buttonStyles.base)}>
          Cancel
        </Link>
      )}
      {editing && savedRecord && !deleted && (
        <DeleteCustomer
          key={`${savedRecord.reference.session}:${savedRecord.reference.id}`}
          application={application}
          record={savedRecord}
          disabled={disabled}
          busy={pending}
          onStale={() => setBlocked('stale')}
          onMissing={() => setBlocked('deleted')}
          showReload={false}
          onDeleted={onDeleted}
        />
      )}
    </div>
  );
}

function useFocusInvalidField(error: string | null, disabled: boolean) {
  useEffect(() => {
    if (error && !disabled) {
      focusInvalidField();
    }
  }, [error, disabled]);
}

function customerFormTitle(
  deleted: boolean,
  editing: boolean,
  savedRecord: CustomerRecord | null
) {
  if (deleted) {
    return 'Customer Not Found';
  }

  if (!editing) {
    return 'New Customer';
  }

  const {firstName = '', lastName = ''} = savedRecord?.customer ?? {};
  return `${firstName} ${lastName}`.trim();
}

function nextUnusedCustomerNumber(records: readonly CustomerRecord[] | undefined) {
  if (!records) {
    return '';
  }

  const usedNumbers = new Set(records.map(record => record.customer.customerNumber));
  let number = 1;
  while (usedNumbers.has(number)) {
    number++;
  }

  return String(number);
}

function CustomerDatabaseRecovery({
  application,
  error,
  disabled,
  onError,
}: {
  application: Application;
  error: string | null;
  disabled: boolean;
  onError: (message: string) => void;
}) {
  return (
    <section role="alert">
      <p>The database is unavailable. Your edits are retained.</p>
      <p>{error}</p>
      <Button
        disabled={disabled}
        onClick={() => {
          void application.reconcile();
        }}
      >
        Check database status
      </Button>
      <Button
        disabled={disabled}
        onClick={() => {
          void application.transition('retry').then(result => {
            if (result.status === 'error') {
              onError(result.error.message);
            }
          });
        }}
      >
        Retry database
      </Button>
    </section>
  );
}
