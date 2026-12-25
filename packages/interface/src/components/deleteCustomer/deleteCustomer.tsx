import {Dialog} from '@base-ui/react/dialog';
import type {CustomerRecord} from '@shop-things/contract';
import * as stylex from '@stylexjs/stylex';
import {isCancelledError, useMutation} from '@tanstack/react-query';
import {useEffect, useRef, useState} from 'react';

import type {Application} from '../../application/controller';
import {
  CustomerRequestError,
  customerKeys,
  deleteCustomerOptions,
} from '../../application/customers';
import {colors} from '../../styles/colors.stylex';
import {radii} from '../../styles/radii.stylex';
import {spacing} from '../../styles/spacing.stylex';
import Button from '../button/button';

const styles = stylex.create({
  backdrop: {
    inset: 0,
    backgroundColor: colors.backdrop,
    position: 'fixed',
    zIndex: 30,
  },
  dialog: {
    padding: spacing.space24,
    borderRadius: radii.panel,
    backgroundColor: colors.surface,
    color: colors.text,
    position: 'fixed',
    transform: 'translate(-50%, -50%)',
    zIndex: 31,
    left: '50%',
    top: '50%',
    width: 'min(440px, 90vw)',
  },
  actions: {
    gap: spacing.space12,
    display: 'flex',
    justifyContent: 'flex-end',
    marginTop: spacing.space20,
  },
});

export interface DeleteCustomerProps {
  application: Application;
  record: CustomerRecord;
  disabled: boolean;
  busy?: boolean;
  onDeleted(this: void): void;
  onMissing?(this: void): void;
  onStale?(this: void): void;
  onReloaded?(this: void): void;
  showReload?: boolean;
}

const blockingErrors = new Set([
  'STALE_REVISION',
  'CUSTOMER_DELETED',
  'STALE_SESSION',
  'DATABASE_UNAVAILABLE',
]);

function requestErrorCode(failure: unknown) {
  return failure instanceof CustomerRequestError ? failure.error.code : undefined;
}

export function customerDeletionKey(record: CustomerRecord | null) {
  return ['deleteCustomer', record?.reference.session, record?.reference.id] as const;
}

function useCustomerDeletion({
  application,
  record,
  disabled,
  onDeleted,
  onMissing,
  onStale,
  onReloaded,
}: DeleteCustomerProps) {
  const [selected, setSelected] = useState<CustomerRecord | null>(null);
  const mounted = useRef(false);
  const [reloadError, setReloadError] = useState<string | null>(null);
  const [reloading, setReloading] = useState(false);
  const mutation = useMutation({
    ...deleteCustomerOptions(application),
    mutationKey: customerDeletionKey(record),
  });
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const failure =
    mutation.variables?.revision === record.reference.revision ? mutation.error : null;
  const errorCode = requestErrorCode(failure);
  const blocked = errorCode !== undefined && blockingErrors.has(errorCode);
  const reloadDisabled = disabled || reloading;
  const deleteDisabled = disabled || mutation.isPending || blocked;
  const deleteButtonDisabled = deleteDisabled || reloading;
  async function confirmDelete() {
    if (!selected || deleteDisabled) {
      return;
    }

    const reference = selected.reference;
    const scope = application.captureSession(reference.session);
    setSelected(null);
    function current() {
      return scope.isCurrent() && mounted.current;
    }

    try {
      await mutation.mutateAsync(reference);
      if (current()) {
        onDeleted();
      }
    } catch (failure) {
      if (current()) {
        reportDeleteFailure(failure);
      }
    }
  }

  function reportDeleteFailure(failure: unknown) {
    const code = requestErrorCode(failure);
    if (code === 'STALE_REVISION') {
      onStale?.();
    } else if (code === 'CUSTOMER_DELETED') {
      onMissing?.();
    }
  }

  async function reload() {
    if (reloadDisabled) {
      return;
    }

    setReloading(true);
    setReloadError(null);
    try {
      await application.reloadCustomer(record.reference, fresh => {
        application.queryClient.setQueryData(
          customerKeys.detail(fresh.reference.session, fresh.customer.id),
          fresh
        );
        mutation.reset();
        onReloaded?.();
      });
    } catch (failure) {
      if (requestErrorCode(failure) === 'CUSTOMER_DELETED') {
        onMissing?.();
      }

      if (!isCancelledError(failure)) {
        setReloadError(
          failure instanceof Error ? failure.message : 'Could not reload the customer.'
        );
      }
    } finally {
      setReloading(false);
    }
  }

  return {
    selected,
    setSelected,
    reloadError,
    confirmDelete,
    reload,
    failure,
    errorCode,
    reloadDisabled,
    deleteButtonDisabled,
    deleting: mutation.isPending,
  };
}

export default function DeleteCustomer(props: DeleteCustomerProps) {
  const {record, disabled, busy = false, onMissing, showReload = true} = props;
  const deletion = useCustomerDeletion(props);
  const {
    selected,
    setSelected,
    reloadError,
    confirmDelete,
    reload,
    failure,
    errorCode,
    reloadDisabled,
    deleteButtonDisabled,
    deleting,
  } = deletion;
  return (
    <>
      <Button
        variant="danger"
        busy={busy}
        disabled={deleteButtonDisabled}
        onClick={() => setSelected(record)}
      >
        {deleting ? 'Deleting customer…' : 'Delete customer'}
      </Button>
      {failure && !isCancelledError(failure) && <p role="alert">{failure.message}</p>}
      {errorCode === 'STALE_REVISION' && showReload && (
        <section>
          <p>The saved customer changed. Reload before deleting again.</p>
          <Button
            disabled={reloadDisabled}
            onClick={() => {
              void reload();
            }}
          >
            Reload customer
          </Button>
        </section>
      )}
      {errorCode === 'CUSTOMER_DELETED' && (
        <section>
          <p>This customer no longer exists.</p>
          <Button disabled={disabled} onClick={() => onMissing?.()}>
            Show customer not found
          </Button>
        </section>
      )}
      {reloadError && <p role="alert">{reloadError}</p>}
      <DeleteConfirmation
        selected={selected}
        disabled={deleteButtonDisabled}
        onClose={() => setSelected(null)}
        onConfirm={confirmDelete}
      />
    </>
  );
}

function DeleteConfirmation({
  selected,
  disabled,
  onClose,
  onConfirm,
}: {
  selected: CustomerRecord | null;
  disabled: boolean;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}) {
  const customer = selected?.customer;
  return (
    <Dialog.Root
      open={selected !== null}
      onOpenChange={open => {
        if (!open) {
          onClose();
        }
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop {...stylex.props(styles.backdrop)} />
        <Dialog.Popup
          initialFocus={() => document.getElementById('delete-cancel')}
          {...stylex.props(styles.dialog)}
        >
          <Dialog.Title>Delete Customer?</Dialog.Title>
          <Dialog.Description>
            Delete{' '}
            <strong>
              {customer?.firstName} {customer?.lastName}
            </strong>{' '}
            (# {customer?.customerNumber})? This cannot be undone.
          </Dialog.Description>
          <div {...stylex.props(styles.actions)}>
            <Button id="delete-cancel" onClick={onClose}>
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={disabled}
              onClick={() => {
                void onConfirm();
              }}
            >
              Delete customer
            </Button>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
